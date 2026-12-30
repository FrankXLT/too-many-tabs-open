import type {
  ActiveRunKind,
  ActivityTone,
  BackgroundResponse,
  BookmarkReorgMode,
  BookmarkReorgScopeOptions,
  ReorgProposal,
  ReorgProposalFolder,
  ToolbarSliceRequest,
} from '../models/types';
import { GeminiError, redactSecret } from '../ai/geminiAdapter';
import { setBookmarkToolbarState } from '../bookmarks/toolbarSliceOps';
import { appendActivity } from '../storage/activityLog';
import { isPlainObject } from '../storage/envelope';
import {
  isValidFolderColorInput,
  isValidFolderColorPathKey,
  setBookmarkFolderColor,
} from '../storage/folderColorStore';
import { getSecrets } from '../storage/localStore';
import { acceptBookmarkReorganization } from './bookmarkReorgExecutor';
import { previewBookmarkReorganization, tweakBookmarkReorganization } from './bookmarkReorgPlanner';
import { clampMaxDepth, normalizeSubgroupBounds } from './hierarchyPolicy';
import { invalidReq, parseIntVal, parseReqStr, parseStrArr } from './messageValidators';

const MAX_REORG_TEXT_LEN = 500;
const SCOPE_KEYS = [
  'drainLoose',
  'mergeDuplicates',
  'purposeSubfolders',
  'renameExisting',
  'includeBookmarksBar',
  'includeMobile',
] as const;
const ALLOWED_SCOPE_KEYS: ReadonlySet<string> = new Set([
  ...SCOPE_KEYS,
  'retainToolbarQuickLaunch',
  'maxDepth',
  'minSubgroupItems',
  'softMaxSubgroupItems',
]);
const TOOLBAR_ID_ARRAY_KEYS = [
  'barBookmarkIds',
  'otherBookmarkIds',
  'barFolderIds',
  'otherFolderIds',
] as const;

export interface Wave5HandlerDeps {
  runWithActive?: <T>(kind: ActiveRunKind, fn: () => Promise<BackgroundResponse<T>>) => Promise<BackgroundResponse<T>>;
}

async function safeLog(message: string, tone: ActivityTone = 'info'): Promise<void> {
  try { await appendActivity(message, tone); } catch { /* ignore log errors */ }
}

async function scrubError(error: unknown): Promise<{ message: string; kind?: string }> {
  let secret: string | undefined;
  try { secret = (await getSecrets()).geminiApiKey?.trim(); } catch { /* ignore secret read errors */ }
  const rawMsg = error instanceof Error ? error.message : 'Background operation failed.';
  const message = redactSecret(rawMsg, secret);
  return error instanceof GeminiError ? { message, kind: error.kind } : { message };
}

async function runSafeOp<T>(fn: () => Promise<BackgroundResponse<T>>): Promise<BackgroundResponse<T>> {
  try {
    return await fn();
  } catch (error) {
    const { message, kind } = await scrubError(error);
    await safeLog(message, 'error');
    return kind ? { ok: false, error: message, kind } : { ok: false, error: message };
  }
}

function parseReqStrArr(value: unknown): string[] | undefined {
  const raw = parseStrArr(value);
  if (!raw) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = parseReqStr(item);
    if (!trimmed) return undefined;
    out.push(trimmed);
  }
  return out;
}

function parseReorgMode(value: unknown): BookmarkReorgMode | undefined {
  return value === 'existing' || value === 'category' || value === 'category_purpose' ? value : undefined;
}

function parseReorgScope(value: unknown): BookmarkReorgScopeOptions | undefined {
  if (!isPlainObject(value)) return undefined;
  for (const key of Object.keys(value)) {
    if (!ALLOWED_SCOPE_KEYS.has(key)) return undefined;
  }
  for (const key of SCOPE_KEYS) {
    if (typeof value[key] !== 'boolean') return undefined;
  }
  if (value.retainToolbarQuickLaunch !== undefined && typeof value.retainToolbarQuickLaunch !== 'boolean') {
    return undefined;
  }
  let maxDepth: BookmarkReorgScopeOptions['maxDepth'];
  if (value.maxDepth !== undefined) {
    const rawDepth = parseIntVal(value.maxDepth);
    if (rawDepth === undefined || rawDepth < 1 || rawDepth > 3) return undefined;
    maxDepth = clampMaxDepth(rawDepth, 'bookmarks');
  }
  let rawMin: number | undefined;
  if (value.minSubgroupItems !== undefined) {
    rawMin = parseIntVal(value.minSubgroupItems);
    if (rawMin === undefined || rawMin < 0) return undefined;
  }
  let rawSoftMax: number | undefined;
  if (value.softMaxSubgroupItems !== undefined) {
    if (
      typeof value.softMaxSubgroupItems !== 'number'
      || !Number.isFinite(value.softMaxSubgroupItems)
      || value.softMaxSubgroupItems < 0
    ) {
      return undefined;
    }
    rawSoftMax = value.softMaxSubgroupItems;
  }
  const bounds = rawMin !== undefined || rawSoftMax !== undefined
    ? normalizeSubgroupBounds(rawMin, rawSoftMax)
    : undefined;
  return {
    drainLoose: value.drainLoose as boolean,
    mergeDuplicates: value.mergeDuplicates as boolean,
    purposeSubfolders: value.purposeSubfolders as boolean,
    renameExisting: value.renameExisting as boolean,
    includeBookmarksBar: value.includeBookmarksBar as boolean,
    includeMobile: value.includeMobile as boolean,
    ...(typeof value.retainToolbarQuickLaunch === 'boolean'
      ? { retainToolbarQuickLaunch: value.retainToolbarQuickLaunch }
      : {}),
    ...(maxDepth !== undefined ? { maxDepth } : {}),
    ...(bounds && rawMin !== undefined ? { minSubgroupItems: bounds.minSubgroupItems } : {}),
    ...(bounds && rawSoftMax !== undefined ? { softMaxSubgroupItems: bounds.softMaxSubgroupItems } : {}),
  };
}

function isValidToolbarPosFields(obj: Record<string, unknown>): boolean {
  const rootIdxOk = obj.rootIndex === undefined || (parseIntVal(obj.rootIndex) ?? -1) >= 0;
  const lastFolderOk = obj.lastFolderIndex === undefined || (parseIntVal(obj.lastFolderIndex) ?? -2) >= -1;
  const hasFollowOk = obj.hasFollowingFolder === undefined || typeof obj.hasFollowingFolder === 'boolean';
  const isAfterOk = obj.isAfterLastFolder === undefined || typeof obj.isAfterLastFolder === 'boolean';
  const nonContradictory = !(obj.hasFollowingFolder === true && obj.isAfterLastFolder === true);
  return rootIdxOk && lastFolderOk && hasFollowOk && isAfterOk && nonContradictory;
}

function isValidProposalNode(node: unknown): boolean {
  if (!isPlainObject(node)) return false;
  if (node.kind === 'folder') return isValidProposalFolder(node);
  if (node.kind === 'bookmark') {
    return parseReqStr(node.bookmarkId) !== undefined
      && typeof node.title === 'string'
      && typeof node.url === 'string'
      && (node.originToolbarRoot === undefined || typeof node.originToolbarRoot === 'boolean')
      && isValidToolbarPosFields(node);
  }
  return false;
}

function isValidProposalFolder(node: unknown): node is ReorgProposalFolder {
  if (!isPlainObject(node) || node.kind !== 'folder') return false;
  if (typeof node.title !== 'string' || !Array.isArray(node.children)) return false;
  return node.children.every(isValidProposalNode);
}

function isValidRetainedToolbarItem(item: unknown): boolean {
  if (!isPlainObject(item)) return false;
  const rootIndex = parseIntVal(item.rootIndex);
  return parseReqStr(item.bookmarkId) !== undefined
    && typeof item.title === 'string'
    && typeof item.url === 'string'
    && item.sourceRoot === 'bookmarks-bar'
    && rootIndex !== undefined && rootIndex >= 0
    && (item.predictedCategoryKey === null || typeof item.predictedCategoryKey === 'string')
    && parseReqStrArr(item.predictedFolderPath) !== undefined
    && typeof item.reason === 'string'
    && isValidToolbarPosFields(item);
}

function parseReorgProposal(value: unknown): ReorgProposal | undefined {
  if (!isPlainObject(value)) return undefined;
  const mode = parseReorgMode(value.mode);
  const scope = parseReorgScope(value.scope);
  const removedDuplicateIds = parseReqStrArr(value.removedDuplicateIds);
  if (!mode || !scope || !Array.isArray(value.rootFolders) || !removedDuplicateIds) return undefined;
  if (!value.rootFolders.every(isValidProposalFolder)) return undefined;
  if (value.retainedToolbarItems !== undefined) {
    if (!Array.isArray(value.retainedToolbarItems) || !value.retainedToolbarItems.every(isValidRetainedToolbarItem)) {
      return undefined;
    }
    if (!scope.includeBookmarksBar && value.retainedToolbarItems.length > 0) {
      return undefined;
    }
  }
  if (value.stats !== undefined) {
    if (!isPlainObject(value.stats)) return undefined;
    if (value.stats.retainedCount !== undefined && (parseIntVal(value.stats.retainedCount) ?? -1) < 0) {
      return undefined;
    }
  }
  return { ...value, mode, scope, removedDuplicateIds } as unknown as ReorgProposal;
}

function parseToolbarSliceRequest(message: Record<string, unknown>): ToolbarSliceRequest | undefined {
  const targetKind = message.targetKind === 'folder' || message.targetKind === 'bookmark' ? message.targetKind : undefined;
  if (!targetKind || typeof message.promote !== 'boolean') return undefined;
  const bookmarkId = message.bookmarkId === undefined ? undefined : parseReqStr(message.bookmarkId);
  if ((targetKind === 'bookmark' && !bookmarkId) || (message.bookmarkId !== undefined && !bookmarkId)) return undefined;
  if (message.title !== undefined && typeof message.title !== 'string') return undefined;
  const title = typeof message.title === 'string' ? parseReqStr(message.title) : undefined;
  const req: ToolbarSliceRequest = { targetKind, promote: message.promote };
  if (bookmarkId !== undefined) req.bookmarkId = bookmarkId;
  if (title !== undefined) req.title = title;
  for (const key of TOOLBAR_ID_ARRAY_KEYS) {
    if (message[key] === undefined) continue;
    const arr = parseReqStrArr(message[key]);
    if (!arr) return undefined;
    req[key] = arr;
  }
  if (message.path !== undefined) {
    const rawPath = parseStrArr(message.path);
    if (!rawPath) return undefined;
    const trimmedPath = rawPath.map((s) => s.trim()).filter(Boolean);
    const hasFolderIds = (req.barFolderIds?.length ?? 0) > 0 || (req.otherFolderIds?.length ?? 0) > 0;
    if (trimmedPath.length === 0 && rawPath.length > 0 && !hasFolderIds && !title) return undefined;
    req.path = trimmedPath;
  }
  return req;
}

function runReorgOp<T>(
  deps: Wave5HandlerDeps | undefined,
  execute: () => Promise<BackgroundResponse<T>>,
): Promise<BackgroundResponse<T>> {
  return deps?.runWithActive ? deps.runWithActive('bookmark_reorg', execute) : runSafeOp(execute);
}

async function handlePreviewBookmarkReorg(
  message: Record<string, unknown>,
  deps?: Wave5HandlerDeps,
): Promise<BackgroundResponse<unknown>> {
  const mode = parseReorgMode(message.mode);
  const scope = parseReorgScope(message.scope);
  const guidance = typeof message.guidance === 'string' ? message.guidance.trim() : undefined;
  if (!mode || !scope || guidance === undefined || guidance.length > MAX_REORG_TEXT_LEN) {
    return invalidReq('Invalid previewBookmarkReorg parameters.');
  }
  return runReorgOp(deps, async () => ({
    ok: true,
    data: await previewBookmarkReorganization({ mode, scope, guidance }),
  }));
}

/** Handles Wave 5 bookmark toolbar slice and reorganization messages, returning `null` for other types. */
export async function handleWave5Message(
  message: Record<string, unknown>,
  deps?: Wave5HandlerDeps,
): Promise<BackgroundResponse<unknown> | null> {
  const type = typeof message.type === 'string' ? message.type : '';
  if (type === 'tmto:setBookmarkToolbarState') {
    const req = parseToolbarSliceRequest(message);
    if (!req) return invalidReq('Invalid setBookmarkToolbarState parameters.');
    return runSafeOp(async () => ({ ok: true, data: await setBookmarkToolbarState(req) }));
  }
  if (type === 'tmto:previewBookmarkReorg') return handlePreviewBookmarkReorg(message, deps);
  if (type === 'tmto:tweakBookmarkReorg') {
    const proposal = parseReorgProposal(message.proposal);
    const instruction = parseReqStr(message.instruction);
    if (!proposal || !instruction || instruction.length > MAX_REORG_TEXT_LEN) {
      return invalidReq('Invalid tweakBookmarkReorg parameters.');
    }
    return runReorgOp(deps, async () => ({
      ok: true,
      data: await tweakBookmarkReorganization(proposal, instruction),
    }));
  }
  if (type === 'tmto:acceptBookmarkReorg') {
    const proposal = parseReorgProposal(message.proposal);
    if (!proposal) return invalidReq('Invalid acceptBookmarkReorg parameters.');
    return runReorgOp(deps, async () => ({
      ok: true,
      data: await acceptBookmarkReorganization(proposal),
    }));
  }
  if (type === 'tmto:setBookmarkFolderColor') {
    const { pathKey, color } = message;
    if (!isValidFolderColorPathKey(pathKey) || (color !== null && typeof color !== 'string')) {
      return invalidReq('Invalid setBookmarkFolderColor parameters.');
    }
    if (!isValidFolderColorInput(color)) {
      return invalidReq('Invalid bookmark folder color.');
    }
    return runSafeOp(async () => ({
      ok: true,
      data: await setBookmarkFolderColor(pathKey, color),
    }));
  }
  return null;
}

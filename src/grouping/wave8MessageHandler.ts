import { BUILT_IN_AI_ACTIVITY_LABEL, DEFAULT_PREFERENCES } from '../config/constants';
import { GeminiError, redactSecret } from '../ai/geminiAdapter';
import {
  DEFAULT_REORG_SCOPE, type ActiveRunKind, type ActivityTone, type BackgroundResponse,
  type BookmarkReorgMode, type BookmarkReorgScopeOptions, type ReorgProposal, type ReorgProposalFolder,
} from '../models/types';
import {
  type AiEngineMode, type AiEngineSource, type PreparedTabItem,
  type Wave8PrecomputedBookmarkFolder, type Wave8PrecomputedCombinedAssignment,
  type Wave8PrecomputedSplitGroup, type Wave8PrecomputedStandardAssignment,
} from '../models/wave8Types';
import { appendActivity } from '../storage/activityLog';
import { isPlainObject } from '../storage/envelope';
import { getPreferences, getSecrets, getTaxonomy, savePreferences } from '../storage/localStore';
import { flushDeviceSnapshot } from '../storage/syncStore';
import { filterCategoriesByScope } from '../storage/taxonomyMigration';
import { getVirtualTree } from '../storage/virtualTreeStore';
import { extractUrlSignals, redactUrl, scrubSecretsFromText } from '../utils/urlUtils';
import { openBookmarkFolderAutoSort } from './bookmarkOps';
import { prepareBookmarkReorgAiBatch, previewBookmarkReorganization, tweakBookmarkReorganization } from './bookmarkReorgPlanner';
import { clampMaxDepth, normalizeSubgroupBounds } from './hierarchyPolicy';
import {
  invalidReq, parseFreedomMode, parseHttpUrl, parseIntVal, parseReqStr,
  parseScopeMode, parseStrArr, parseTabId, parseTabIdArr, parseWindowId,
} from './messageValidators';
import { organizeWithPipeline, prepareOrganizeAiBatch } from './organizePipeline';
import { prepareSplitCategoryAiBatch, splitCategoryIntoIntents } from './virtualTreeOps';

const MAX_REORG_TEXT_LEN = 500;
const MAX_NOTICE_LEN = 240;
const WAVE8_TYPES = new Set([
  'tmto:setAiEngineMode', 'tmto:prepareAiBatch', 'tmto:applyPrecomputedOrganize',
  'tmto:applyPrecomputedSplit', 'tmto:finalizeBookmarkReorg', 'tmto:applyPrecomputedFolderAutoSort',
]);
const REORG_BOOL_KEYS = ['drainLoose', 'mergeDuplicates', 'purposeSubfolders', 'renameExisting', 'includeBookmarksBar', 'includeMobile'] as const;

/** Dependencies injected from `backgroundRunner.ts` into the Wave 8 message handler. */
export interface Wave8HandlerDeps {
  runWithActive?: <T>(kind: ActiveRunKind, fn: () => Promise<BackgroundResponse<T>>) => Promise<BackgroundResponse<T>>;
}

const safeLog = async (msg: string, tone: ActivityTone = 'info'): Promise<void> => {
  try { await appendActivity(msg, tone); } catch { /* ignore log errors */ }
};

async function scrubError(error: unknown): Promise<{ message: string; kind?: string }> {
  let secret: string | undefined;
  try { secret = (await getSecrets()).geminiApiKey?.trim(); } catch { /* ignore secret read errors */ }
  const raw = error instanceof Error && error.message.trim() ? error.message : 'Background operation failed.';
  const message = scrubSecretsFromText(redactSecret(raw, secret));
  return error instanceof GeminiError ? { message, kind: error.kind } : { message };
}

async function runSafeOp<T>(fn: () => Promise<BackgroundResponse<T>>): Promise<BackgroundResponse<T>> {
  try { return await fn(); } catch (error) {
    const { message, kind } = await scrubError(error);
    await safeLog(message, 'error');
    return kind ? { ok: false, error: message, kind } : { ok: false, error: message };
  }
}

const runWithActiveOrSafe = <T>(
  deps: Wave8HandlerDeps | undefined, kind: ActiveRunKind, fn: () => Promise<BackgroundResponse<T>>,
): Promise<BackgroundResponse<T>> => (deps?.runWithActive ? deps.runWithActive(kind, fn) : runSafeOp(fn));

async function flushSnapshotBestEffort(): Promise<void> {
  try {
    const [allTabs, tree] = await Promise.all([chrome.tabs.query({}), getVirtualTree()]);
    await flushDeviceSnapshot(allTabs, tree);
  } catch { /* non-fatal snapshot flush */ }
}

const parseAiEngineMode = (v: unknown): AiEngineMode | undefined => (v === 'auto' || v === 'builtin' || v === 'cloud' || v === 'off' ? v : undefined);
const parseEngineSource = (v: unknown): AiEngineSource | undefined => (v === 'builtin' || v === 'cloud' || v === 'local' ? v : undefined);
const parseReorgMode = (v: unknown): BookmarkReorgMode | undefined => (v === 'existing' || v === 'category' || v === 'category_purpose' ? v : undefined);
const parseOptNotice = (v: unknown): string | undefined | null =>
  v === undefined ? undefined : (typeof v === 'string' && v.trim().length <= MAX_NOTICE_LEN ? v.trim() : null);

function parseList<T>(raw: unknown, mapItem: (obj: Record<string, unknown>) => T | undefined): T[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: T[] = [];
  for (const el of raw) {
    if (!isPlainObject(el)) return undefined;
    const parsed = mapItem(el);
    if (!parsed) return undefined;
    out.push(parsed);
  }
  return out;
}

const parseStandardAssignments = (v: unknown): Wave8PrecomputedStandardAssignment[] | undefined | null =>
  v === undefined ? undefined : (parseList(v, (o) => {
    const tabId = parseTabId(o.tabId), categoryKey = parseReqStr(o.categoryKey);
    return tabId !== undefined && categoryKey ? { tabId, categoryKey } : undefined;
  }) ?? null);

const parseCombinedAssignments = (v: unknown): Wave8PrecomputedCombinedAssignment[] | undefined | null =>
  v === undefined ? undefined : (parseList(v, (o) => {
    const tabId = parseTabId(o.tabId), categoryKey = parseReqStr(o.categoryKey);
    if (tabId === undefined || !categoryKey || (o.subgroupLabel !== undefined && typeof o.subgroupLabel !== 'string')) return undefined;
    const subgroupLabel = typeof o.subgroupLabel === 'string' ? o.subgroupLabel.trim() : undefined;
    return subgroupLabel ? { tabId, categoryKey, subgroupLabel } : { tabId, categoryKey };
  }) ?? null);

const parseSplitGroups = (v: unknown): Wave8PrecomputedSplitGroup[] | undefined =>
  parseList(v, (o) => {
    const title = parseReqStr(o.title), tabIds = parseTabIdArr(o.tabIds);
    return title && tabIds ? { title, tabIds } : undefined;
  });

const parseBookmarkFolders = (v: unknown): Wave8PrecomputedBookmarkFolder[] | undefined =>
  parseList(v, (o) => {
    const folderName = parseReqStr(o.folderName);
    if (!folderName || !Array.isArray(o.bookmarkIds) || (o.categoryKey !== undefined && typeof o.categoryKey !== 'string')) return undefined;
    const bookmarkIds = o.bookmarkIds.map(parseReqStr).filter((id): id is string => Boolean(id));
    if (bookmarkIds.length !== o.bookmarkIds.length) return undefined;
    const categoryKey = typeof o.categoryKey === 'string' && o.categoryKey.trim() ? o.categoryKey.trim() : undefined;
    return categoryKey ? { folderName, bookmarkIds, categoryKey } : { folderName, bookmarkIds };
  });

function parseReorgScope(v: unknown): BookmarkReorgScopeOptions | undefined {
  if (!isPlainObject(v) || REORG_BOOL_KEYS.some((k) => typeof v[k] !== 'boolean')) return undefined;
  if (v.retainToolbarQuickLaunch !== undefined && typeof v.retainToolbarQuickLaunch !== 'boolean') return undefined;
  const rawDepth = v.maxDepth === undefined ? undefined : parseIntVal(v.maxDepth);
  if (v.maxDepth !== undefined && (rawDepth === undefined || rawDepth < 1 || rawDepth > 3)) return undefined;
  const rawMin = v.minSubgroupItems === undefined ? undefined : parseIntVal(v.minSubgroupItems);
  if (v.minSubgroupItems !== undefined && (rawMin === undefined || rawMin < 0)) return undefined;
  let rawSoftMax: number | undefined;
  if (v.softMaxSubgroupItems !== undefined) {
    if (typeof v.softMaxSubgroupItems !== 'number' || !Number.isFinite(v.softMaxSubgroupItems) || v.softMaxSubgroupItems < 0) return undefined;
    rawSoftMax = v.softMaxSubgroupItems;
  }
  const bounds = rawMin !== undefined || rawSoftMax !== undefined ? normalizeSubgroupBounds(rawMin, rawSoftMax) : undefined;
  return {
    drainLoose: v.drainLoose as boolean, mergeDuplicates: v.mergeDuplicates as boolean,
    purposeSubfolders: v.purposeSubfolders as boolean, renameExisting: v.renameExisting as boolean,
    includeBookmarksBar: v.includeBookmarksBar as boolean, includeMobile: v.includeMobile as boolean,
    ...(typeof v.retainToolbarQuickLaunch === 'boolean' ? { retainToolbarQuickLaunch: v.retainToolbarQuickLaunch } : {}),
    ...(rawDepth !== undefined ? { maxDepth: clampMaxDepth(rawDepth, 'bookmarks') } : {}),
    ...(bounds && rawMin !== undefined ? { minSubgroupItems: bounds.minSubgroupItems } : {}),
    ...(bounds && rawSoftMax !== undefined ? { softMaxSubgroupItems: bounds.softMaxSubgroupItems } : {}),
  };
}

function isValidProposalNode(node: unknown): boolean {
  if (!isPlainObject(node)) return false;
  if (node.kind === 'folder') return isValidProposalFolder(node);
  return node.kind === 'bookmark' && parseReqStr(node.bookmarkId) !== undefined
    && typeof node.title === 'string' && typeof node.url === 'string';
}

function isValidProposalFolder(node: unknown): node is ReorgProposalFolder {
  return isPlainObject(node) && node.kind === 'folder' && typeof node.title === 'string'
    && Array.isArray(node.children) && node.children.every(isValidProposalNode);
}

function parseReorgProposal(v: unknown, fallbackMode: BookmarkReorgMode, fallbackScope: BookmarkReorgScopeOptions): ReorgProposal | undefined {
  if (!isPlainObject(v) || !parseReqStr(v.proposalId)) return undefined;
  const mode = v.mode === undefined ? fallbackMode : parseReorgMode(v.mode);
  const scope = v.scope === undefined ? fallbackScope : parseReorgScope(v.scope);
  const rawFolders = v.rootFolders !== undefined ? v.rootFolders : v.folders;
  if (!mode || !scope || !Array.isArray(rawFolders) || !rawFolders.every(isValidProposalFolder)) return undefined;
  let removedDuplicateIds: string[] = [];
  if (v.removedDuplicateIds !== undefined) {
    const parsedDupes = parseStrArr(v.removedDuplicateIds);
    if (!parsedDupes || parsedDupes.some((id) => !parseReqStr(id))) return undefined;
    removedDuplicateIds = parsedDupes.map((id) => id.trim());
  }
  if (v.retainedToolbarItems !== undefined) {
    if (!Array.isArray(v.retainedToolbarItems) || (!scope.includeBookmarksBar && v.retainedToolbarItems.length > 0)) return undefined;
    for (const item of v.retainedToolbarItems) {
      const rootIdx = isPlainObject(item) ? parseIntVal(item.rootIndex) : undefined;
      if (!isPlainObject(item) || !parseReqStr(item.bookmarkId) || typeof item.title !== 'string' || typeof item.url !== 'string'
        || item.sourceRoot !== 'bookmarks-bar' || rootIdx === undefined || rootIdx < 0) return undefined;
    }
  }
  if (v.stats !== undefined && (!isPlainObject(v.stats) || (v.stats.retainedCount !== undefined && (parseIntVal(v.stats.retainedCount) ?? -1) < 0))) {
    return undefined;
  }
  return { ...v, mode, scope, rootFolders: rawFolders, removedDuplicateIds } as unknown as ReorgProposal;
}

async function resolveReorgScopeInput(msg: Record<string, unknown>, mode: BookmarkReorgMode): Promise<BookmarkReorgScopeOptions | null> {
  const rawDepth = msg.maxDepth !== undefined ? parseIntVal(msg.maxDepth) : undefined;
  if (msg.maxDepth !== undefined && (rawDepth === undefined || rawDepth < 1 || rawDepth > 3)) return null;
  if (msg.scope !== undefined) {
    const parsed = parseReorgScope(msg.scope);
    if (!parsed) return null;
    return parsed.maxDepth === undefined && rawDepth !== undefined
      ? { ...parsed, maxDepth: clampMaxDepth(rawDepth, 'bookmarks') }
      : parsed;
  }
  const prefs = await getPreferences();
  const bounds = normalizeSubgroupBounds(prefs.minSubgroupItems, prefs.softMaxSubgroupItems);
  const kv = new Map<string, string>();
  if (typeof msg.scopeKey === 'string') {
    for (const part of msg.scopeKey.split(':')) {
      const eq = part.indexOf('=');
      if (eq > 0) kv.set(part.slice(0, eq), part.slice(eq + 1));
    }
  }
  const flag = (k: string, fallback: boolean) => (kv.get(k) === '1' ? true : (kv.get(k) === '0' ? false : fallback));
  const keyDepth = kv.has('depth') ? parseIntVal(Number(kv.get('depth'))) : undefined;
  const depth = rawDepth ?? (keyDepth !== undefined && keyDepth >= 1 && keyDepth <= 3 ? keyDepth : prefs.bookmarksMaxDepth);
  return {
    ...DEFAULT_REORG_SCOPE,
    includeBookmarksBar: flag('bar', DEFAULT_REORG_SCOPE.includeBookmarksBar),
    includeMobile: flag('mob', DEFAULT_REORG_SCOPE.includeMobile),
    drainLoose: flag('drain', DEFAULT_REORG_SCOPE.drainLoose),
    mergeDuplicates: flag('dedupe', DEFAULT_REORG_SCOPE.mergeDuplicates),
    purposeSubfolders: mode === 'category_purpose' && flag('purpose', true),
    renameExisting: flag('rename', DEFAULT_REORG_SCOPE.renameExisting),
    maxDepth: clampMaxDepth(depth, 'bookmarks'),
    minSubgroupItems: bounds.minSubgroupItems,
    softMaxSubgroupItems: bounds.softMaxSubgroupItems,
  };
}

async function collectFolderAutoSortBatch(folderId: string, windowId?: number) {
  if (!chrome.bookmarks?.getSubTree) throw new Error('Chrome bookmarks API unavailable.');
  const unresolvedItems: PreparedTabItem[] = [];
  const walk = (nodes: readonly chrome.bookmarks.BookmarkTreeNode[]) => {
    for (const node of nodes) {
      if (node.children) { walk(node.children); continue; }
      const rawUrl = parseHttpUrl(node.url);
      if (!rawUrl) continue;
      const safeUrl = scrubSecretsFromText(redactUrl(rawUrl).sanitizedUrl);
      const sig = extractUrlSignals(safeUrl);
      const safePath = sig.pathStem && sig.pathStem !== '/' ? sig.pathStem : '';
      const rawTitle = node.title?.trim() ?? '';
      const fallbackTitle = sig.subdomainHost ? `${sig.subdomainHost}${safePath}` : 'Bookmark';
      const title = rawTitle && !/^https?:\/\//i.test(rawTitle) ? scrubSecretsFromText(rawTitle) : fallbackTitle;
      unresolvedItems.push({
        tabId: unresolvedItems.length + 1, windowId: windowId ?? 0, url: safeUrl,
        title, domain: sig.registrableDomain || sig.subdomainHost || '',
        ...(safePath ? { pathHint: safePath } : {}),
      });
    }
  };
  walk(await chrome.bookmarks.getSubTree(folderId));
  const [taxonomy, secrets] = await Promise.all([getTaxonomy(), getSecrets()]);
  const categories = filterCategoriesByScope(taxonomy.categories, 'tabs').map((c) => ({
    key: c.categoryKey, label: c.label, description: c.description,
  }));
  return { unresolvedItems, categories, hasGeminiKey: Boolean(secrets.geminiApiKey?.trim()) };
}

async function resolveTargetWindowId(rawWindowId: unknown): Promise<number | undefined> {
  if (rawWindowId !== undefined) return parseWindowId(rawWindowId);
  for (const getWin of [chrome.windows?.getLastFocused, chrome.windows?.getCurrent]) {
    try {
      const win = await getWin?.();
      if (typeof win?.id === 'number' && win.id >= 0) return win.id;
    } catch { /* try next window lookup */ }
  }
  return undefined;
}

async function handlePrepareAiBatch(msg: Record<string, unknown>): Promise<BackgroundResponse<unknown>> {
  const kind = msg.kind;
  if (kind === 'organize' || kind === 'organize_intents') {
    const scopeMode = msg.scopeMode === undefined ? DEFAULT_PREFERENCES.scopeMode : parseScopeMode(msg.scopeMode);
    const freedomMode = msg.freedomMode === undefined ? DEFAULT_PREFERENCES.freedomMode : parseFreedomMode(msg.freedomMode);
    const activeWindowId = msg.activeWindowId === undefined ? undefined : parseWindowId(msg.activeWindowId);
    if (!scopeMode || !freedomMode || (msg.activeWindowId !== undefined && activeWindowId === undefined)) {
      return invalidReq('Invalid prepareAiBatch organize parameters.');
    }
    const withIntents = kind === 'organize_intents' || Boolean(msg.withIntents);
    return runSafeOp(async () => ({
      ok: true, data: await prepareOrganizeAiBatch({ scopeMode, freedomMode, ...(activeWindowId !== undefined ? { activeWindowId } : {}), withIntents }),
    }));
  }
  if (kind === 'split_category') {
    const windowId = parseWindowId(msg.windowId), categoryKey = parseReqStr(msg.categoryKey);
    if (windowId === undefined || !categoryKey) return invalidReq('Invalid prepareAiBatch split_category parameters.');
    return runSafeOp(async () => ({ ok: true, data: await prepareSplitCategoryAiBatch({ windowId, categoryKey }) }));
  }
  if (kind === 'bookmark_reorg') {
    const mode = msg.mode === undefined ? 'category' : parseReorgMode(msg.mode);
    const rawGuidance = msg.guidance ?? msg.instruction ?? '';
    if (!mode || typeof rawGuidance !== 'string' || rawGuidance.trim().length > MAX_REORG_TEXT_LEN) {
      return invalidReq('Invalid prepareAiBatch bookmark_reorg parameters.');
    }
    const scope = await resolveReorgScopeInput(msg, mode);
    if (!scope) return invalidReq('Invalid prepareAiBatch bookmark_reorg scope.');
    return runSafeOp(async () => ({ ok: true, data: await prepareBookmarkReorgAiBatch({ mode, scope, guidance: rawGuidance.trim() }) }));
  }
  if (kind === 'bookmark_autosort') {
    const folderId = parseReqStr(msg.folderId), windowId = msg.windowId === undefined ? undefined : parseWindowId(msg.windowId);
    if (!folderId || (msg.windowId !== undefined && windowId === undefined)) return invalidReq('Invalid prepareAiBatch bookmark_autosort parameters.');
    return runSafeOp(async () => ({ ok: true, data: await collectFolderAutoSortBatch(folderId, windowId) }));
  }
  return invalidReq('Unsupported prepareAiBatch kind.');
}

async function handleApplyPrecomputedOrganize(msg: Record<string, unknown>, deps?: Wave8HandlerDeps): Promise<BackgroundResponse<unknown>> {
  const scopeMode = msg.scopeMode === undefined ? DEFAULT_PREFERENCES.scopeMode : parseScopeMode(msg.scopeMode);
  const freedomMode = msg.freedomMode === undefined ? DEFAULT_PREFERENCES.freedomMode : parseFreedomMode(msg.freedomMode);
  const activeWindowId = msg.activeWindowId === undefined ? undefined : parseWindowId(msg.activeWindowId);
  const engineSource = parseEngineSource(msg.engineSource), notice = parseOptNotice(msg.notice);
  const precomputedStandard = parseStandardAssignments(msg.standardAssignments ?? msg.precomputedStandard);
  const precomputedCombined = parseCombinedAssignments(msg.combinedAssignments ?? msg.precomputedCombined);
  if (!scopeMode || !freedomMode || !engineSource || precomputedStandard === null || precomputedCombined === null || notice === null
    || (msg.activeWindowId !== undefined && activeWindowId === undefined) || (msg.withIntents !== undefined && typeof msg.withIntents !== 'boolean')) {
    return invalidReq('Invalid applyPrecomputedOrganize parameters.');
  }
  const withIntents = Boolean(msg.withIntents);
  return runWithActiveOrSafe(deps, withIntents ? 'organize_intents' : 'organize', async () => {
    const result = await organizeWithPipeline({
      scopeMode, freedomMode, ...(activeWindowId !== undefined ? { activeWindowId } : {}), withIntents,
      ...(precomputedStandard ? { precomputedStandard } : {}), ...(precomputedCombined ? { precomputedCombined } : {}),
      engineSource, skipCloud: engineSource !== 'cloud', ...(notice ? { notice } : {}),
    });
    await flushSnapshotBestEffort();
    const summary = result.emptyReason ?? `Organized ${result.groupedCount} tab(s) into ${result.newGroupsCreated} group(s) (${result.engine}).`;
    await safeLog(summary, result.emptyReason ? 'info' : (result.fallbackReason ? 'warning' : 'success'));
    return { ok: true, data: result };
  });
}

async function handleFinalizeBookmarkReorg(msg: Record<string, unknown>, deps?: Wave8HandlerDeps): Promise<BackgroundResponse<unknown>> {
  const mode = parseReorgMode(msg.mode), engineSource = parseEngineSource(msg.engineSource);
  const rawFolders = msg.folders ?? msg.precomputedFolders;
  const parsedFolders = rawFolders === undefined ? undefined : parseBookmarkFolders(rawFolders);
  const rawGuidance = msg.guidance ?? msg.instruction ?? '', notice = parseOptNotice(msg.notice);
  if (
    !mode || !engineSource || notice === null
    || (rawFolders !== undefined && !parsedFolders)
    || (engineSource !== 'local' && !parsedFolders)
    || typeof rawGuidance !== 'string' || rawGuidance.trim().length > MAX_REORG_TEXT_LEN
  ) {
    return invalidReq('Invalid finalizeBookmarkReorg parameters.');
  }
  if (msg.scope === undefined && msg.scopeKey !== undefined && !parseReqStr(msg.scopeKey)) return invalidReq('Invalid finalizeBookmarkReorg scopeKey.');
  const scope = await resolveReorgScopeInput(msg, mode);
  if (!scope) return invalidReq('Invalid finalizeBookmarkReorg scope.');
  const precomputedFolders = parsedFolders && (engineSource !== 'local' || parsedFolders.length > 0) ? parsedFolders : undefined;
  const guidance = rawGuidance.trim();
  if (msg.action === 'tweak') {
    const proposal = parseReorgProposal(msg.proposal, mode, scope);
    if (!proposal) return invalidReq('Invalid finalizeBookmarkReorg proposal.');
    return runWithActiveOrSafe(deps, 'bookmark_reorg', async () => ({
      ok: true,
      data: await tweakBookmarkReorganization(proposal, guidance, {
        engineSource, skipCloud: engineSource !== 'cloud',
        ...(precomputedFolders ? { precomputedFolders } : {}),
        ...(notice ? { notice } : {}),
      }),
    }));
  }
  return runWithActiveOrSafe(deps, 'bookmark_reorg', async () => ({
    ok: true,
    data: await previewBookmarkReorganization({
      mode, scope, guidance, engineSource, skipCloud: engineSource !== 'cloud',
      ...(precomputedFolders ? { precomputedFolders } : {}),
      ...(notice ? { notice } : {}),
    }),
  }));
}

/** Handles Wave 8 Built-in AI mode persistence, batch preparation, and precomputed apply/finalize messages. */
export async function handleWave8Message(raw: unknown, deps?: Wave8HandlerDeps): Promise<BackgroundResponse<unknown> | null> {
  if (!isPlainObject(raw) || typeof raw.type !== 'string' || !WAVE8_TYPES.has(raw.type)) return null;
  if (raw.type === 'tmto:setAiEngineMode') {
    const aiEngineMode = parseAiEngineMode(raw.mode);
    if (!aiEngineMode) return invalidReq('Invalid aiEngineMode.');
    return runSafeOp(async () => { await savePreferences({ aiEngineMode }); return { ok: true, data: { aiEngineMode } }; });
  }
  if (raw.type === 'tmto:prepareAiBatch') return handlePrepareAiBatch(raw);
  if (raw.type === 'tmto:applyPrecomputedOrganize') return handleApplyPrecomputedOrganize(raw, deps);
  if (raw.type === 'tmto:applyPrecomputedSplit') {
    const windowId = parseWindowId(raw.windowId), categoryKey = parseReqStr(raw.categoryKey);
    const engineSource = parseEngineSource(raw.engineSource), notice = parseOptNotice(raw.notice);
    const rawGroups = raw.groups ?? raw.precomputedGroups;
    const parsedGroups = rawGroups === undefined ? undefined : parseSplitGroups(rawGroups);
    if (
      windowId === undefined || !categoryKey || !engineSource || notice === null
      || (rawGroups !== undefined && !parsedGroups)
      || (engineSource !== 'local' && !parsedGroups)
    ) {
      return invalidReq('Invalid applyPrecomputedSplit parameters.');
    }
    const precomputedGroups = parsedGroups && (engineSource !== 'local' || parsedGroups.length > 0) ? parsedGroups : undefined;
    return runWithActiveOrSafe(deps, 'split', async () => {
      const res = await splitCategoryIntoIntents({
        windowId, categoryKey, ...(precomputedGroups ? { precomputedGroups } : {}),
        engineSource, skipCloud: engineSource !== 'cloud',
      });
      const suppressBuiltInNotice = notice === BUILT_IN_AI_ACTIVITY_LABEL && (res.engine !== 'ai' || res.subgroupsCreated === 0 || engineSource === 'builtin');
      const noticeTag = notice && !suppressBuiltInNotice ? `${notice} · ` : '';
      await safeLog(`${noticeTag}Split ${categoryKey}: ${res.subgroupsCreated} subgroup(s), ${res.movedTabs} tab(s) (${res.engine}).`, res.fallbackReason ? 'warning' : 'success');
      return { ok: true, data: res };
    });
  }
  if (raw.type === 'tmto:finalizeBookmarkReorg') return handleFinalizeBookmarkReorg(raw, deps);
  const folderId = parseReqStr(raw.folderId), engineSource = parseEngineSource(raw.engineSource), notice = parseOptNotice(raw.notice);
  if (!folderId || !engineSource || notice === null || (raw.withIntents !== undefined && typeof raw.withIntents !== 'boolean')) {
    return invalidReq('Invalid applyPrecomputedFolderAutoSort parameters.');
  }
  if (raw.combinedAssignments !== undefined) {
    return invalidReq('Precomputed combinedAssignments are not yet supported for folder auto-sort.');
  }
  const windowId = await resolveTargetWindowId(raw.windowId);
  if (windowId === undefined) return invalidReq('Invalid applyPrecomputedFolderAutoSort windowId.');
  return runWithActiveOrSafe(deps, 'bookmark_autosort', async () => {
    const autoSortOpts = {
      folderId, windowId, withIntents: raw.withIntents === undefined ? true : Boolean(raw.withIntents),
      engineSource, skipCloud: engineSource !== 'cloud', ...(notice ? { notice } : {}),
    };
    const data = await openBookmarkFolderAutoSort(autoSortOpts);
    const summary = data.message ?? `Opened ${data.openedTabIds.length} bookmark tab(s) with Auto-Sort.`;
    await safeLog(summary, data.message && /fell back|with fallback|already in progress/i.test(data.message) ? 'warning' : (data.openedTabIds.length > 0 ? 'success' : 'info'));
    return { ok: true, data };
  });
}

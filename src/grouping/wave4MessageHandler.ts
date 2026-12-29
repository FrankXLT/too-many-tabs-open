import type { ActiveRunKind, ActivityTone, BackgroundResponse } from '../models/types';
import { GeminiError, redactSecret } from '../ai/geminiAdapter';
import { appendActivity } from '../storage/activityLog';
import { getSecrets } from '../storage/localStore';
import {
  openBookmarkBundleAndClear,
  openBookmarkBundleKeep,
  openBookmarkFolderAsSubgroup,
  openBookmarkFolderAutoSort,
  openExternalLinkToTree,
  openSingleBookmarkToTree,
} from './bookmarkOps';
import {
  invalidReq,
  parseHttpUrl,
  parseOptNullStr,
  parseReqStr,
  parseStrArr,
  parseWindowId,
} from './messageValidators';

export interface Wave4HandlerDeps {
  runWithActive?: <T>(kind: ActiveRunKind, fn: () => Promise<BackgroundResponse<T>>) => Promise<BackgroundResponse<T>>;
}

async function safeLog(message: string, tone: ActivityTone = 'info'): Promise<void> {
  try {
    await appendActivity(message, tone);
  } catch {
    /* ignore log errors */
  }
}

async function runSafeOp<T>(fn: () => Promise<BackgroundResponse<T>>): Promise<BackgroundResponse<T>> {
  try {
    return await fn();
  } catch (error) {
    let secret: string | undefined;
    try {
      secret = (await getSecrets()).geminiApiKey?.trim();
    } catch {
      /* ignore secret read errors */
    }
    const rawMsg = error instanceof Error ? error.message : 'Background operation failed.';
    const message = redactSecret(rawMsg, secret);
    await safeLog(message, 'error');
    return error instanceof GeminiError ? { ok: false, error: message, kind: error.kind } : { ok: false, error: message };
  }
}

function normOptStr(value: string | null): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

function parseReqStrArr(value: unknown): string[] | undefined {
  const raw = parseStrArr(value);
  if (!raw) return undefined;
  const validIds: string[] = [];
  for (const item of raw) {
    const trimmed = parseReqStr(item);
    if (!trimmed) return undefined;
    validIds.push(trimmed);
  }
  return validIds;
}

async function handleBundleMessage(
  message: Record<string, unknown>,
  type: 'tmto:openBookmarkBundleKeep' | 'tmto:restoreAndClearBundle',
): Promise<BackgroundResponse<unknown>> {
  const folderId = parseReqStr(message.folderId);
  const windowId = parseWindowId(message.windowId);
  const categoryKey = parseReqStr(message.categoryKey);
  const hasSelected = type === 'tmto:restoreAndClearBundle' && message.selectedBookmarkIds !== undefined;
  const selectedIds = hasSelected ? parseReqStrArr(message.selectedBookmarkIds) : undefined;
  if (!folderId || windowId === undefined || !categoryKey || (hasSelected && !selectedIds)) {
    return invalidReq(
      type === 'tmto:openBookmarkBundleKeep'
        ? 'Invalid openBookmarkBundleKeep parameters.'
        : 'Invalid restoreAndClearBundle parameters.',
    );
  }
  return runSafeOp(async () => ({
    ok: true,
    data: type === 'tmto:openBookmarkBundleKeep'
      ? await openBookmarkBundleKeep({ folderId, windowId, categoryKey })
      : await openBookmarkBundleAndClear({
          folderId,
          windowId,
          categoryKey,
          ...(selectedIds !== undefined ? { selectedBookmarkIds: selectedIds } : {}),
        }),
  }));
}

async function handleAutoSortMessage(
  message: Record<string, unknown>,
  deps?: Wave4HandlerDeps,
): Promise<BackgroundResponse<unknown>> {
  const folderId = parseReqStr(message.folderId);
  const windowId = parseWindowId(message.windowId);
  if (!folderId || windowId === undefined || (message.withIntents !== undefined && typeof message.withIntents !== 'boolean')) {
    return invalidReq('Invalid openBookmarkFolderAutoSort parameters.');
  }
  const withIntents = Boolean(message.withIntents);
  const execute = async (): Promise<BackgroundResponse<unknown>> => {
    const data = await openBookmarkFolderAutoSort({ folderId, windowId, withIntents });
    const summary = data.message ?? `Opened ${data.openedTabIds.length} bookmark tab(s) with Auto-Sort.`;
    const isFallback = Boolean(data.message && /fell back|with fallback|already in progress/i.test(data.message));
    const tone = isFallback ? 'warning' : (data.openedTabIds.length > 0 ? 'success' : 'info');
    await safeLog(summary, tone);
    return { ok: true, data };
  };
  return deps?.runWithActive
    ? deps.runWithActive('bookmark_autosort', execute)
    : runSafeOp(execute);
}

async function handleExternalLinkMessage(message: Record<string, unknown>): Promise<BackgroundResponse<unknown>> {
  const url = parseHttpUrl(message.url);
  const windowId = parseWindowId(message.windowId);
  const title = parseOptNullStr(message.title);
  const categoryKey = parseOptNullStr(message.categoryKey);
  const subgroupId = parseOptNullStr(message.subgroupId);
  if (!url || windowId === undefined || title === undefined || categoryKey === undefined || subgroupId === undefined) {
    return invalidReq('Invalid openExternalLink parameters.');
  }
  const cleanTitle = normOptStr(title);
  return runSafeOp(async () => ({
    ok: true,
    data: await openExternalLinkToTree({
      url,
      windowId,
      ...(cleanTitle ? { title: cleanTitle } : {}),
      categoryKey: normOptStr(categoryKey),
      subgroupId: normOptStr(subgroupId),
    }),
  }));
}

/** Handles Wave 4 bookmark-open and external-link drop messages, returning `null` for non-Wave-4 types. */
export async function handleWave4Message(
  message: Record<string, unknown>,
  deps?: Wave4HandlerDeps,
): Promise<BackgroundResponse<unknown> | null> {
  const type = typeof message.type === 'string' ? message.type : '';
  if (type === 'tmto:openBookmarkBundleKeep' || type === 'tmto:restoreAndClearBundle') {
    return handleBundleMessage(message, type);
  }
  if (type === 'tmto:openSingleBookmark') {
    const bookmarkId = parseReqStr(message.bookmarkId), windowId = parseWindowId(message.windowId);
    const categoryKey = parseOptNullStr(message.categoryKey), subgroupTitle = parseOptNullStr(message.subgroupTitle);
    if (!bookmarkId || windowId === undefined || categoryKey === undefined || subgroupTitle === undefined) {
      return invalidReq('Invalid openSingleBookmark parameters.');
    }
    return runSafeOp(async () => ({
      ok: true,
      data: await openSingleBookmarkToTree({ bookmarkId, windowId, categoryKey: normOptStr(categoryKey), subgroupTitle: normOptStr(subgroupTitle) }),
    }));
  }
  if (type === 'tmto:openBookmarkFolderAsSubgroup') {
    const folderId = parseReqStr(message.folderId), windowId = parseWindowId(message.windowId);
    const targetCategoryKey = parseOptNullStr(message.targetCategoryKey);
    if (!folderId || windowId === undefined || targetCategoryKey === undefined) {
      return invalidReq('Invalid openBookmarkFolderAsSubgroup parameters.');
    }
    return runSafeOp(async () => ({
      ok: true,
      data: await openBookmarkFolderAsSubgroup({ folderId, windowId, targetCategoryKey: normOptStr(targetCategoryKey) }),
    }));
  }
  if (type === 'tmto:openBookmarkFolderAutoSort') return handleAutoSortMessage(message, deps);
  if (type === 'tmto:openExternalLink') return handleExternalLinkMessage(message);
  return null;
}

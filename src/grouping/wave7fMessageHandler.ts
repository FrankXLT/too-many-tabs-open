/**
 * Validated background message router for Wave 7F direct bookmark CRUD,
 * folder protection toggles, live tab/group operations, and sync-mobile open.
 */
import {
  bookmarkLiveTabWithUndo, createBookmarkFolderWithUndo, createBookmarkWithUndo,
  deleteBookmarkFolderWithUndo, deleteBookmarkWithUndo, deleteSavedBundleWithUndo,
  moveBookmarkWithUndo, updateBookmarkWithUndo,
} from '../bookmarks/bookmarkUndoOps';
import type { Wave7fActionResult } from '../models/wave7fTypes';
import { isPlainObject } from '../storage/envelope';
import { toggleProtectedFolderKey } from '../storage/wave7Store';
import { parseIntVal, parseNullStr, parseReqStr, parseTabId } from './messageValidators';
import {
  closeOtherTabsInGroup, moveGroupToNewWindow, openBookmarkFolderSyncMobile, openTabInTarget,
} from './wave7fOps';

const WAVE7F_TYPES = new Set([
  'tmto:moveBookmark', 'tmto:createBookmark', 'tmto:updateBookmark', 'tmto:createBookmarkFolder',
  'tmto:deleteBookmark', 'tmto:deleteBookmarkFolder', 'tmto:deleteSavedBundle', 'tmto:bookmarkLiveTab',
  'tmto:toggleProtectedFolder', 'tmto:openTabInTarget', 'tmto:moveGroupToNewWindow',
  'tmto:closeOtherTabsInGroup', 'tmto:openBookmarkFolderSyncMobile',
]);

const INVALID = Symbol('invalid');
const fail = (error: string): Wave7fActionResult => ({ ok: false, error });
const parsePosInt = (v: unknown): number | undefined => parseTabId(v);
const parseOptNonNegInt = (v: unknown): number | undefined | typeof INVALID =>
  v === undefined ? undefined : (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : INVALID);
const parseOptStr = (v: unknown): string | undefined | typeof INVALID =>
  v === undefined ? undefined : (typeof v === 'string' ? v : INVALID);
const parseOptNullNonEmptyStr = (v: unknown): string | null | undefined | typeof INVALID =>
  v === undefined ? undefined : (parseNullStr(v) ?? INVALID);

async function dispatchBookmarkCrud(msg: Record<string, unknown>, type: string): Promise<Wave7fActionResult | null> {
  if (type === 'tmto:moveBookmark') {
    const id = parseReqStr(msg.id), parentId = parseReqStr(msg.parentId), index = parseIntVal(msg.index);
    if (!id || !parentId || index === undefined) return fail('Invalid moveBookmark parameters.');
    return moveBookmarkWithUndo(id, parentId, index);
  }
  if (type === 'tmto:createBookmark') {
    const parentId = parseReqStr(msg.parentId), url = parseReqStr(msg.url), index = parseOptNonNegInt(msg.index);
    if (!parentId || typeof msg.title !== 'string' || !url || index === INVALID) return fail('Invalid createBookmark parameters.');
    return createBookmarkWithUndo(parentId, msg.title, url, index);
  }
  if (type === 'tmto:updateBookmark') {
    const id = parseReqStr(msg.id), title = parseOptStr(msg.title), url = parseOptStr(msg.url);
    if (!id || title === INVALID || url === INVALID) return fail('Invalid updateBookmark parameters.');
    if (title === undefined && url === undefined) return fail('No bookmark changes provided.');
    return updateBookmarkWithUndo(id, { ...(title !== undefined ? { title } : {}), ...(url !== undefined ? { url } : {}) });
  }
  if (type === 'tmto:createBookmarkFolder') {
    const parentId = parseReqStr(msg.parentId), title = parseReqStr(msg.title), index = parseOptNonNegInt(msg.index);
    if (!parentId || !title || index === INVALID) return fail('Invalid createBookmarkFolder parameters.');
    return createBookmarkFolderWithUndo(parentId, title, index);
  }
  if (type === 'tmto:deleteBookmark') {
    const id = parseReqStr(msg.id);
    return id ? deleteBookmarkWithUndo(id) : fail('Invalid deleteBookmark parameters.');
  }
  if (type === 'tmto:deleteBookmarkFolder') {
    const folderId = parseReqStr(msg.folderId);
    return folderId ? deleteBookmarkFolderWithUndo(folderId) : fail('Invalid deleteBookmarkFolder parameters.');
  }
  if (type === 'tmto:deleteSavedBundle') {
    const folderId = parseReqStr(msg.folderId), categoryKey = parseReqStr(msg.categoryKey);
    if (!folderId || !categoryKey) return fail('Invalid deleteSavedBundle parameters.');
    return deleteSavedBundleWithUndo(folderId, categoryKey);
  }
  return null;
}

async function dispatchLiveAndProtected(msg: Record<string, unknown>, type: string): Promise<Wave7fActionResult> {
  if (type === 'tmto:bookmarkLiveTab') {
    const windowId = parsePosInt(msg.windowId), tabId = parsePosInt(msg.tabId), categoryKey = parseNullStr(msg.categoryKey);
    if (windowId === undefined || tabId === undefined || categoryKey === undefined) {
      return fail('Invalid bookmarkLiveTab parameters.');
    }
    return bookmarkLiveTabWithUndo(windowId, tabId, categoryKey);
  }
  if (type === 'tmto:toggleProtectedFolder') {
    const pathKey = parseReqStr(msg.pathKey);
    if (!pathKey || typeof msg.isProtected !== 'boolean') return fail('Invalid toggleProtectedFolder parameters.');
    await toggleProtectedFolderKey(pathKey, msg.isProtected);
    return {
      ok: true, isProtected: msg.isProtected, pathKey,
      message: msg.isProtected ? 'Folder protected from Reorganize.' : 'Folder protection removed.',
    };
  }
  if (type === 'tmto:openTabInTarget') {
    const windowId = parsePosInt(msg.windowId), categoryKey = parseNullStr(msg.categoryKey);
    const subgroupId = parseNullStr(msg.subgroupId), insertIndex = parseOptNonNegInt(msg.insertIndex);
    if (windowId === undefined || categoryKey === undefined || subgroupId === undefined || insertIndex === INVALID) {
      return fail('Invalid openTabInTarget parameters.');
    }
    return openTabInTarget(windowId, categoryKey, subgroupId, insertIndex);
  }
  if (type === 'tmto:moveGroupToNewWindow') {
    const windowId = parsePosInt(msg.windowId), categoryKey = parseReqStr(msg.categoryKey), subgroupId = parseNullStr(msg.subgroupId);
    if (windowId === undefined || !categoryKey || subgroupId === undefined) {
      return fail('Invalid moveGroupToNewWindow parameters.');
    }
    return moveGroupToNewWindow(windowId, categoryKey, subgroupId);
  }
  if (type === 'tmto:closeOtherTabsInGroup') {
    const windowId = parsePosInt(msg.windowId), tabId = parsePosInt(msg.tabId);
    const categoryKey = parseReqStr(msg.categoryKey), subgroupId = parseNullStr(msg.subgroupId);
    if (windowId === undefined || tabId === undefined || !categoryKey || subgroupId === undefined) {
      return fail('Invalid closeOtherTabsInGroup parameters.');
    }
    return closeOtherTabsInGroup(windowId, tabId, categoryKey, subgroupId);
  }
  if (type === 'tmto:openBookmarkFolderSyncMobile') {
    const folderId = parseReqStr(msg.folderId), windowId = parsePosInt(msg.windowId);
    const targetCategoryKey = parseOptNullNonEmptyStr(msg.targetCategoryKey);
    if (!folderId || windowId === undefined || targetCategoryKey === INVALID) {
      return fail('Invalid openBookmarkFolderSyncMobile parameters.');
    }
    return openBookmarkFolderSyncMobile(folderId, windowId, targetCategoryKey);
  }
  return fail('Unsupported Wave 7F message type.');
}

/** Handles Wave 7F bookmark CRUD, protection, live tab/group, and sync-mobile messages. */
export async function handleWave7fMessage(raw: unknown): Promise<Wave7fActionResult | null> {
  let type: string;
  try {
    if (!isPlainObject(raw) || typeof raw.type !== 'string' || !WAVE7F_TYPES.has(raw.type)) return null;
    type = raw.type;
  } catch {
    return null;
  }
  try {
    return (await dispatchBookmarkCrud(raw, type)) ?? (await dispatchLiveAndProtected(raw, type));
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

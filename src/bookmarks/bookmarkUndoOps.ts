/**
 * Direct Chrome bookmark CRUD operations with validated guards and `wave5-bookmark-edit`
 * Undo snapshots. Pure index/ancestry helpers keep drag-drop slot math testable without Chrome.
 */
import type { BookmarkUndoNode, BookmarkUndoRecord, Wave7fActionResult } from '../models/types';
import { appendActivity } from '../storage/activityLog';
import { acquireMutationLock, getProvenance, getTaxonomy, pushUndoSnapshot, releaseMutationLock } from '../storage/localStore';
import { findSavedRootId, getBookmarksApi, isFolderNode, isHttpUrl } from './bookmarkStore';
import { isExcludedTmtoFolderTitle } from './bookmarkTree';
import { collectProtectedIds } from './toolbarSliceOps';
import { normalizeFolderSegment } from './unifiedBookmarkTree';

type BNode = chrome.bookmarks.BookmarkTreeNode;
type Roots = { barId: string | null; otherId: string | null; mobileId: string | null };
type TreeIdx = { byId: Map<string, BNode>; kids: Map<string, string[]> };
type LockCtx = { api: typeof chrome.bookmarks; tree: BNode[]; idx: TreeIdx; roots: Roots; protectedIds: Set<string> };
type BundleItem = { title: string; url: string; subgroupName?: string | null; originalIndex: number };

const LOCK_BUSY_ERR = 'Another bookmark or tab operation is already in progress. Try again shortly.';
const API_MISSING_ERR = 'Chrome bookmarks API is unavailable.';
const ROOT_SPECS = [
  ['bookmarks-bar', 'bookmarks bar', '1'], ['other', 'other bookmarks', '2'], ['mobile', 'mobile bookmarks', '3'],
] as const;

/**
 * Computes `chrome.bookmarks.move` `index` for a pre-removal visual insertion slot.
 * Defaults to `useChromiumPreRemoval = false` (post-removal / detach-then-splice: moving down
 * in the same parent decrements `rawVisualSlot` by 1). Pass `true` for Chromium C++
 * `BookmarkModel::Move` pre-removal semantics. Negative `rawVisualSlot` appends.
 */
export function computeBookmarkMoveApiIndex(
  fromIndex: number, rawVisualSlot: number, sameParent: boolean, siblingCount: number, useChromiumPreRemoval = false,
): number {
  const safeCount = Math.max(0, Math.floor(siblingCount));
  const maxSlot = sameParent && !useChromiumPreRemoval ? Math.max(0, safeCount - 1) : safeCount;
  if (!Number.isFinite(rawVisualSlot) || rawVisualSlot < 0) return maxSlot;
  const clamped = Math.min(Math.max(0, Math.floor(rawVisualSlot)), safeCount);
  if (useChromiumPreRemoval) return clamped;
  const adj = sameParent && fromIndex >= 0 && clamped > fromIndex ? clamped - 1 : clamped;
  return Math.min(Math.max(0, adj), maxSlot);
}

/** Computes the inverse `index` needed to move a bookmark back to `previousIndex` on Undo. */
export function computeBookmarkUndoMoveIndex(
  currentIndex: number, previousIndex: number, sameParent: boolean, useChromiumPreRemoval = false,
): number {
  const prev = Number.isFinite(previousIndex) ? Math.max(0, Math.floor(previousIndex)) : 0;
  const cur = Number.isFinite(currentIndex) ? Math.max(0, Math.floor(currentIndex)) : 0;
  return sameParent && useChromiumPreRemoval && prev > cur ? prev + 1 : prev;
}

function buildTreeIndex(tree: readonly BNode[]): TreeIdx {
  const byId = new Map<string, BNode>(), kids = new Map<string, string[]>();
  const walk = (nodes: readonly BNode[], pid?: string): void => {
    for (const n of nodes) {
      byId.set(n.id, n.parentId || !pid ? n : { ...n, parentId: pid });
      if (isFolderNode(n)) { const list = n.children ?? []; kids.set(n.id, list.map((c) => c.id)); walk(list, n.id); }
    }
  };
  walk(tree);
  return { byId, kids };
}

function resolveRoots(tree: readonly BNode[]): Roots {
  const top = (tree[0]?.children ?? []).filter(isFolderNode), used = new Set<string>();
  const out: Record<string, string | null> = { 'bookmarks-bar': null, other: null, mobile: null };
  for (const pred of [
    (n: BNode, s: (typeof ROOT_SPECS)[number]) => n.folderType === s[0],
    (n: BNode, s: (typeof ROOT_SPECS)[number]) => n.title.trim().toLowerCase() === s[1],
    (n: BNode, s: (typeof ROOT_SPECS)[number]) => n.id === s[2],
  ]) for (const s of ROOT_SPECS) if (out[s[0]] === null) {
    const hit = top.find((n) => !used.has(n.id) && pred(n, s));
    if (hit) { out[s[0]] = hit.id; used.add(hit.id); }
  }
  return { barId: out['bookmarks-bar'] ?? null, otherId: out.other ?? null, mobileId: out.mobile ?? null };
}

const isRootId = (id: string, r: Roots): boolean =>
  id === '0' || id === '1' || id === '2' || id === '3' || id === r.barId || id === r.otherId || id === r.mobileId;
const normalRootSet = (r: Roots): Set<string> => new Set([r.barId, r.otherId, r.mobileId].filter((x): x is string => Boolean(x)));
const nodeIndexInParent = (idx: TreeIdx, n: BNode): number =>
  typeof n.index === 'number' && Number.isFinite(n.index) && n.index >= 0
    ? n.index : Math.max(0, (idx.kids.get(n.parentId ?? '') ?? []).indexOf(n.id));
const shortTitle = (s: string, fb: string): string => {
  const c = s.replace(/\s+/g, ' ').trim() || fb; return c.length <= 36 ? c : `${c.slice(0, 35).trimEnd()}…`;
};
const clampCreateIndex = (idx: TreeIdx, pid: string, index: number | undefined): number | undefined =>
  typeof index === 'number' && Number.isInteger(index) && index >= 0 ? Math.min(index, (idx.kids.get(pid) ?? []).length) : undefined;

/** Returns `true` when `ancestorId` equals `candidateId` or is an ancestor of `candidateId` in `tree`. */
export function isBookmarkAncestorOrSelf(tree: readonly BNode[], ancestorId: string, candidateId: string): boolean {
  if (!ancestorId || !candidateId) return false;
  if (ancestorId === candidateId) return true;
  const { byId } = buildTreeIndex(tree), seen = new Set<string>();
  for (let cur: string | undefined = candidateId; cur && !seen.has(cur); cur = byId.get(cur)?.parentId) {
    if (cur === ancestorId) return true;
    seen.add(cur);
  }
  return false;
}

/** Captures `targetId` itself plus all nested descendants in pre-order DFS for Undo restoration. */
export function captureNodeAndSubtree(tree: readonly BNode[], targetId: string, reason: string): BookmarkUndoRecord | null {
  const idx = buildTreeIndex(tree), target = idx.byId.get(targetId);
  if (!target) return null;
  const rootNodes: BookmarkUndoNode[] = [], seen = new Set<string>();
  const walk = (n: BNode, fbPid: string, fbIdx: number): void => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    rootNodes.push({
      id: n.id, parentId: n.parentId ?? fbPid,
      index: typeof n.index === 'number' && Number.isFinite(n.index) ? n.index : fbIdx,
      title: n.title, ...(n.url !== undefined ? { url: n.url } : {}),
    });
    if (isFolderNode(n) && n.children?.length) n.children.forEach((c, i) => c && walk(c, n.id, i));
  };
  walk(target, target.parentId ?? '', nodeIndexInParent(idx, target));
  return { rootNodes, createdFolderIds: [], reason };
}

/** Recreates a captured bookmark subtree top-down by depth and index, bypassing protected-folder checks. */
export async function restoreBookmarkSubtreeExact(
  api: typeof chrome.bookmarks | null, nodes: readonly BookmarkUndoNode[],
): Promise<{ restoredCount: number; failedCount: number }> {
  if (!api || nodes.length === 0) return { restoredCount: 0, failedCount: api ? 0 : nodes.length };
  const tree = await api.getTree().catch(() => null);
  if (!tree) return { restoredCount: 0, failedCount: nodes.length };
  const idx = buildTreeIndex(tree), byId = new Map(nodes.map((n) => [n.id, n])), depths = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    if (depths.has(id)) return depths.get(id)!;
    const n = byId.get(id);
    if (!n || !byId.has(n.parentId) || seen.has(id)) return 0;
    seen.add(id); const d = 1 + depthOf(n.parentId, seen); seen.delete(id); depths.set(id, d); return d;
  };
  const ordered = [...nodes].sort((a, b) =>
    depthOf(a.id, new Set()) - depthOf(b.id, new Set()) || a.parentId.localeCompare(b.parentId) || a.index - b.index);
  const idMap = new Map<string, string>();
  let restoredCount = 0, failedCount = 0;
  for (const rec of ordered) {
    const parentId = idMap.get(rec.parentId) ?? rec.parentId, parent = idx.byId.get(parentId);
    if (!parent || !isFolderNode(parent)) { failedCount += 1; continue; }
    const siblings = idx.kids.get(parentId) ?? [];
    const index = Number.isFinite(rec.index) ? Math.min(Math.max(0, Math.floor(rec.index)), siblings.length) : siblings.length;
    try {
      const created = await api.create({ parentId, title: rec.title, index, ...(rec.url !== undefined ? { url: rec.url } : {}) });
      idMap.set(rec.id, created.id); idx.byId.set(created.id, created);
      if (rec.url === undefined) idx.kids.set(created.id, []);
      siblings.splice(index, 0, created.id); idx.kids.set(parentId, siblings); restoredCount += 1;
    } catch { failedCount += 1; }
  }
  return { restoredCount, failedCount };
}

function validateDestFolder(ctx: LockCtx, parentId: string): string | null {
  if (!parentId || parentId === '0') return 'Invalid destination folder.';
  const dest = ctx.idx.byId.get(parentId);
  if (!dest || !isFolderNode(dest)) return 'Destination folder was not found.';
  return ctx.protectedIds.has(parentId) && !normalRootSet(ctx.roots).has(parentId)
    ? 'Cannot modify TMTO Saved or TMTO Backups folders directly.' : null;
}

function validateMutableSource(ctx: LockCtx, id: string): BNode | string {
  if (!id) return 'Bookmark ID is required.';
  if (isRootId(id, ctx.roots)) return 'Cannot modify a Chrome root bookmark folder.';
  const node = ctx.idx.byId.get(id);
  if (!node) return 'Bookmark or folder was not found.';
  return ctx.protectedIds.has(id) ? 'Cannot modify items inside TMTO Saved or TMTO Backups.' : node;
}

async function withTreeLock(fn: (ctx: LockCtx) => Promise<Wave7fActionResult>, fallbackErr: string): Promise<Wave7fActionResult> {
  const api = getBookmarksApi();
  if (!api) return { ok: false, error: API_MISSING_ERR };
  const token = await acquireMutationLock();
  if (!token) return { ok: false, error: LOCK_BUSY_ERR };
  try {
    const tree = await api.getTree(), idx = buildTreeIndex(tree), roots = resolveRoots(tree);
    return await fn({ api, tree, idx, roots, protectedIds: collectProtectedIds(idx, roots) });
  } catch (err) {
    return { ok: false, error: err instanceof Error && err.message.trim() ? err.message : fallbackErr };
  } finally { await releaseMutationLock(token); }
}

async function commitBookmarkUndo(label: string, bookmarkUndo: BookmarkUndoRecord): Promise<void> {
  await pushUndoSnapshot({
    kind: 'wave5-bookmark-edit', label, createdAt: new Date().toISOString(), tabs: [],
    previousProvenance: await getProvenance(), bookmarkUndo,
  });
  await appendActivity(label, 'info').catch(() => undefined);
}

/** Moves a bookmark or folder to `parentId` at visual slot `rawVisualIndex`, recording an Undo snapshot. */
export async function moveBookmarkWithUndo(id: string, parentId: string, rawVisualIndex: number): Promise<Wave7fActionResult> {
  const cleanId = id.trim(), cleanParentId = parentId.trim();
  if (!Number.isFinite(rawVisualIndex)) return { ok: false, error: 'Invalid target bookmark index.' };
  return withTreeLock(async (ctx) => {
    const node = validateMutableSource(ctx, cleanId);
    if (typeof node === 'string') return { ok: false, error: node };
    const destErr = validateDestFolder(ctx, cleanParentId);
    if (destErr) return { ok: false, error: destErr };
    if (isFolderNode(node) && isBookmarkAncestorOrSelf(ctx.tree, cleanId, cleanParentId)) {
      return { ok: false, error: 'Cannot move a folder into itself or its descendant.' };
    }
    if (isFolderNode(node) && cleanParentId === ctx.roots.otherId && isExcludedTmtoFolderTitle(node.title)) {
      return { ok: false, error: 'That folder name is reserved by TMTO.' };
    }
    const previousParentId = node.parentId ?? '', previousIndex = nodeIndexInParent(ctx.idx, node);
    const sameParent = previousParentId === cleanParentId;
    const apiIndex = computeBookmarkMoveApiIndex(previousIndex, rawVisualIndex, sameParent, (ctx.idx.kids.get(cleanParentId) ?? []).length, true);
    if (sameParent && (apiIndex === previousIndex || apiIndex === previousIndex + 1)) {
      return { ok: true, bookmarkId: cleanId, folderId: cleanParentId, index: previousIndex, title: node.title, undoAvailable: false };
    }
    const moved = await ctx.api.move(cleanId, { parentId: cleanParentId, index: apiIndex });
    const landedIndex = typeof moved?.index === 'number' ? moved.index : apiIndex;
    const label = `Moved "${shortTitle(node.title, 'bookmark')}"`;
    await commitBookmarkUndo(label, {
      rootNodes: [{ id: cleanId, parentId: previousParentId, index: previousIndex, title: node.title, ...(node.url !== undefined ? { url: node.url } : {}) }],
      createdFolderIds: [],
      moveMeta: { bookmarkId: cleanId, previousParentId, previousIndex, newParentId: cleanParentId, newIndex: landedIndex, title: node.title },
      reason: 'move-bookmark',
    });
    return { ok: true, bookmarkId: cleanId, folderId: cleanParentId, index: landedIndex, title: node.title, undoAvailable: true, message: label };
  }, 'Failed to move bookmark.');
}

async function createNodeWithUndo(
  parentId: string, title: string, url: string | undefined, index: number | undefined,
): Promise<Wave7fActionResult> {
  const cleanParentId = parentId.trim(), cleanTitle = url !== undefined ? (title.trim() || url) : title.trim();
  if (!cleanTitle) return { ok: false, error: 'Folder name cannot be empty.' };
  return withTreeLock(async (ctx) => {
    const destErr = validateDestFolder(ctx, cleanParentId);
    if (destErr) return { ok: false, error: destErr };
    if (url === undefined && cleanParentId === ctx.roots.otherId && isExcludedTmtoFolderTitle(cleanTitle)) {
      return { ok: false, error: 'That folder name is reserved by TMTO.' };
    }
    const safeIndex = clampCreateIndex(ctx.idx, cleanParentId, index);
    const created = await ctx.api.create({
      parentId: cleanParentId, title: cleanTitle, ...(url !== undefined ? { url } : {}), ...(safeIndex !== undefined ? { index: safeIndex } : {}),
    });
    const label = url !== undefined ? `Added bookmark "${shortTitle(cleanTitle, url)}"` : `Created folder "${shortTitle(cleanTitle, 'folder')}"`;
    await commitBookmarkUndo(label, url !== undefined
      ? { rootNodes: [], createdFolderIds: [], createdBookmarkIds: [created.id], reason: 'create-bookmark' }
      : { rootNodes: [], createdFolderIds: [created.id], reason: 'create-folder' });
    return {
      ok: true, ...(url !== undefined ? { bookmarkId: created.id, folderId: cleanParentId, url: created.url ?? url } : { folderId: created.id }),
      index: created.index ?? safeIndex, title: created.title, undoAvailable: true, message: label,
    };
  }, url !== undefined ? 'Failed to create bookmark.' : 'Failed to create bookmark folder.');
}

/** Creates an `http(s)` bookmark under `parentId` with an Undo snapshot to remove it. */
export async function createBookmarkWithUndo(parentId: string, title: string, url: string, index?: number): Promise<Wave7fActionResult> {
  const cleanUrl = url.trim();
  return isHttpUrl(cleanUrl) ? createNodeWithUndo(parentId, title, cleanUrl, index) : { ok: false, error: 'Only http(s) URLs can be bookmarked.' };
}

/** Creates a new bookmark folder under `parentId` with an Undo snapshot to remove it if empty. */
export const createBookmarkFolderWithUndo = (parentId: string, title: string, index?: number): Promise<Wave7fActionResult> =>
  createNodeWithUndo(parentId, title, undefined, index);

/** Updates a bookmark's title and/or `http(s)` URL (or folder title) with an Undo snapshot. */
export async function updateBookmarkWithUndo(id: string, patch: { title?: string; url?: string }): Promise<Wave7fActionResult> {
  const cleanId = id.trim();
  if (patch.title === undefined && patch.url === undefined) return { ok: false, error: 'No bookmark changes provided.' };
  const nextTitle = patch.title !== undefined ? patch.title.trim() : undefined;
  const nextUrl = patch.url !== undefined ? patch.url.trim() : undefined;
  if (nextTitle !== undefined && nextTitle.length === 0) return { ok: false, error: 'Title cannot be empty.' };
  if (nextUrl !== undefined && !isHttpUrl(nextUrl)) return { ok: false, error: 'Only http(s) URLs are allowed.' };
  return withTreeLock(async (ctx) => {
    const node = validateMutableSource(ctx, cleanId);
    if (typeof node === 'string') return { ok: false, error: node };
    if (isFolderNode(node) && nextUrl !== undefined) return { ok: false, error: 'Cannot set a URL on a bookmark folder.' };
    if (isFolderNode(node) && node.parentId === ctx.roots.otherId && nextTitle !== undefined && isExcludedTmtoFolderTitle(nextTitle)) {
      return { ok: false, error: 'That folder name is reserved by TMTO.' };
    }
    const changes: chrome.bookmarks.UpdateChanges = {
      ...(nextTitle !== undefined && nextTitle !== node.title ? { title: nextTitle } : {}),
      ...(nextUrl !== undefined && nextUrl !== node.url ? { url: nextUrl } : {}),
    };
    if (changes.title === undefined && changes.url === undefined) {
      return { ok: true, bookmarkId: cleanId, folderId: node.parentId, title: node.title, ...(node.url ? { url: node.url } : {}), undoAvailable: false };
    }
    const updated = await ctx.api.update(cleanId, changes);
    const label = `Updated "${shortTitle(updated.title || node.title, 'bookmark')}"`;
    await commitBookmarkUndo(label, {
      rootNodes: [{ id: cleanId, parentId: node.parentId ?? '', index: nodeIndexInParent(ctx.idx, node), title: node.title, ...(node.url !== undefined ? { url: node.url } : {}) }],
      createdFolderIds: [], reason: 'update-bookmark',
    });
    return { ok: true, bookmarkId: cleanId, folderId: node.parentId, title: updated.title, ...(updated.url !== undefined ? { url: updated.url } : {}), undoAvailable: true, message: label };
  }, 'Failed to update bookmark.');
}

async function deleteNodeWithUndo(id: string, expectFolder: boolean): Promise<Wave7fActionResult> {
  const cleanId = id.trim(), reason = expectFolder ? 'delete-folder' : 'delete-bookmark';
  return withTreeLock(async (ctx) => {
    const node = validateMutableSource(ctx, cleanId);
    if (typeof node === 'string') return { ok: false, error: node };
    if (isFolderNode(node) !== expectFolder) {
      return { ok: false, error: expectFolder ? 'Target is not a bookmark folder.' : 'Use folder deletion to delete a bookmark folder.' };
    }
    const undo = captureNodeAndSubtree(ctx.tree, cleanId, reason);
    if (!undo) return { ok: false, error: expectFolder ? 'Bookmark folder was not found.' : 'Bookmark was not found.' };
    await (expectFolder ? ctx.api.removeTree(cleanId) : ctx.api.remove(cleanId));
    const label = expectFolder ? `Deleted folder "${shortTitle(node.title, 'folder')}"` : `Deleted "${shortTitle(node.title, node.url ?? 'bookmark')}"`;
    await commitBookmarkUndo(label, undo);
    return { ok: true, ...(expectFolder ? { folderId: cleanId } : { bookmarkId: cleanId, folderId: node.parentId }), title: node.title, undoAvailable: true, message: label };
  }, expectFolder ? 'Failed to delete bookmark folder.' : 'Failed to delete bookmark.');
}

/** Deletes a single leaf bookmark (refusing roots, folders, and TMTO Saved items) with Undo restore. */
export const deleteBookmarkWithUndo = (id: string): Promise<Wave7fActionResult> => deleteNodeWithUndo(id, false);

/** Deletes a non-root bookmark folder and its entire subtree with a full DFS Undo snapshot. */
export const deleteBookmarkFolderWithUndo = (folderId: string): Promise<Wave7fActionResult> => deleteNodeWithUndo(folderId, true);

function collectBundleItems(nodes: readonly BNode[], subgroupName: string | null, out: BundleItem[]): void {
  nodes.forEach((n, i) => {
    if (!n) return;
    const originalIndex = typeof n.index === 'number' && Number.isFinite(n.index) ? n.index : i;
    if (isFolderNode(n)) collectBundleItems(n.children ?? [], subgroupName ? `${subgroupName} / ${n.title}` : n.title, out);
    else if (typeof n.url === 'string' && n.url.length > 0) out.push({ title: n.title || n.url, url: n.url, subgroupName, originalIndex });
  });
}

/** Deletes a saved bundle folder strictly under `TMTO Saved` and snapshots its items for Undo restore. */
export async function deleteSavedBundleWithUndo(folderId: string, categoryKey: string): Promise<Wave7fActionResult> {
  const cleanId = folderId.trim(), cleanCat = categoryKey.trim();
  if (!cleanId || !cleanCat) return { ok: false, error: 'Folder ID and category key are required.' };
  return withTreeLock(async ({ api, tree, idx }) => {
    const savedRootId = await findSavedRootId(api);
    if (!savedRootId || cleanId === savedRootId || !isBookmarkAncestorOrSelf(tree, savedRootId, cleanId)) {
      return { ok: false, error: 'Saved bundle folder was not found under TMTO Saved.' };
    }
    const node = idx.byId.get(cleanId), parent = node?.parentId ? idx.byId.get(node.parentId) : undefined;
    if (!node || !isFolderNode(node) || !parent || parent.parentId !== savedRootId) {
      return { ok: false, error: 'Saved bundle folder was not found under a TMTO Saved category.' };
    }
    const subtreeUndo = captureNodeAndSubtree(tree, cleanId, 'delete-saved-bundle');
    if (!subtreeUndo) return { ok: false, error: 'Saved bundle folder was not found.' };
    const items: BundleItem[] = [];
    collectBundleItems(node.children ?? [], null, items);
    await api.removeTree(cleanId);
    const label = `Deleted saved bundle "${shortTitle(node.title, 'bundle')}"`;
    await commitBookmarkUndo(label, {
      ...subtreeUndo,
      restoredBundleBackup: { folderTitle: node.title, parentId: node.parentId ?? savedRootId, index: nodeIndexInParent(idx, node), categoryKey: cleanCat, items },
    });
    return { ok: true, folderId: cleanId, title: node.title, categoryKey: cleanCat, undoAvailable: true, message: label };
  }, 'Failed to delete saved bundle.');
}

/** Bookmarks a live `http(s)` tab into its matching category folder (bar/other) or Other Bookmarks root. */
export async function bookmarkLiveTabWithUndo(windowId: number, tabId: number, categoryKey: string | null): Promise<Wave7fActionResult> {
  if (!Number.isInteger(windowId) || windowId < 0 || !Number.isInteger(tabId) || tabId <= 0) {
    return { ok: false, error: 'Invalid window or tab ID.' };
  }
  const api = getBookmarksApi();
  if (!api) return { ok: false, error: API_MISSING_ERR };
  let tab: chrome.tabs.Tab;
  try { tab = await chrome.tabs.get(tabId); } catch { return { ok: false, error: 'Live tab was not found.' }; }
  if (typeof tab.windowId === 'number' && tab.windowId !== windowId) return { ok: false, error: 'Tab does not belong to this window.' };
  const url = (tab.url ?? tab.pendingUrl ?? '').trim();
  if (!isHttpUrl(url)) return { ok: false, error: 'Only http(s) tabs can be bookmarked.' };
  const tree = await api.getTree(), idx = buildTreeIndex(tree), roots = resolveRoots(tree);
  let targetParentId = roots.otherId ?? roots.barId;
  const cleanCat = categoryKey?.trim() || null;
  if (cleanCat) {
    const cat = (await getTaxonomy()).categories.find((c) => c.categoryKey === cleanCat);
    const leaf = cat?.bookmarkFolderPath ? cat.bookmarkFolderPath.split('/').filter(Boolean).at(-1) : undefined;
    const keys = new Set([cat?.label, leaf, cleanCat].map((s) => (s ? normalizeFolderSegment(s) : '')).filter(Boolean));
    for (const rootId of [roots.barId, roots.otherId]) {
      if (!rootId) continue;
      const hit = (idx.kids.get(rootId) ?? []).map((cid) => idx.byId.get(cid)).find((n): n is BNode =>
        Boolean(n && isFolderNode(n) && !(rootId === roots.otherId && isExcludedTmtoFolderTitle(n.title)) && keys.has(normalizeFolderSegment(n.title))));
      if (hit) { targetParentId = hit.id; break; }
    }
  }
  return targetParentId ? createBookmarkWithUndo(targetParentId, tab.title?.trim() || url, url) : { ok: false, error: 'Could not locate Chrome Bookmarks root folder.' };
}

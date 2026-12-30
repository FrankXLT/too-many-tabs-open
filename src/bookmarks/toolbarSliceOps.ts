/** Option A matched toolbar slice ops (zero duplicate URLs; always `api.move`) & bookmark undo/restore. */
import { BOOKMARK_BACKUPS_ROOT_NAME, BOOKMARK_SAVED_ROOT_NAME } from '../config/constants';
import type {
  BookmarkUndoNode, BookmarkUndoRecord, ToolbarPresence, ToolbarSliceRequest, ToolbarSliceResult,
} from '../models/types';
import { appendActivity } from '../storage/activityLog';
import { acquireMutationLock, getProvenance, pushUndoSnapshot, releaseMutationLock } from '../storage/localStore';
import { getBookmarksApi, isFolderNode } from './bookmarkStore';
import { isExcludedTmtoFolderTitle } from './bookmarkTree';
import { normalizeFolderSegment } from './unifiedBookmarkTree';

type BNode = chrome.bookmarks.BookmarkTreeNode;
type BApi = typeof chrome.bookmarks;
type Roots = { barId: string; otherId: string; mobileId: string | null };
type TreeIdx = { byId: Map<string, BNode>; kids: Map<string, string[]> };
type Ancestry = { rootId: string | null; path: string[]; excluded: boolean };

const ROOT_SPECS = [
  { kind: 'bookmarks-bar', title: 'bookmarks bar', id: '1' },
  { kind: 'other', title: 'other bookmarks', id: '2' },
  { kind: 'mobile', title: 'mobile bookmarks', id: '3' },
] as const;

const isProtectedTitle = (t: string): boolean => {
  const key = normalizeFolderSegment(t);
  return (
    isExcludedTmtoFolderTitle(t) ||
    key === normalizeFolderSegment(BOOKMARK_SAVED_ROOT_NAME) ||
    key === normalizeFolderSegment(BOOKMARK_BACKUPS_ROOT_NAME)
  );
};
const requireApi = (): BApi => {
  const api = getBookmarksApi();
  if (!api) throw new Error('Chrome bookmarks API is unavailable.');
  return api;
};
const isUnderOrEqual = (byId: ReadonlyMap<string, BNode>, cid: string, aid: string): boolean => {
  const seen = new Set<string>();
  for (let cur: string | undefined = cid; cur && !seen.has(cur); cur = byId.get(cur)?.parentId) {
    if (cur === aid) return true;
    seen.add(cur);
  }
  return false;
};

function indexTree(tree: readonly BNode[]): TreeIdx {
  const byId = new Map<string, BNode>();
  const kids = new Map<string, string[]>();
  const walk = (nodes: readonly BNode[], pid?: string): void => {
    for (const n of nodes) {
      byId.set(n.id, n.parentId || !pid ? n : { ...n, parentId: pid });
      if (!isFolderNode(n)) continue;
      const list = n.children ?? [];
      kids.set(n.id, list.map((c) => c.id));
      walk(list, n.id);
    }
  };
  walk(tree);
  return { byId, kids };
}

function resolveRootsSync(tree: readonly BNode[]) {
  const top = (tree[0]?.children ?? []).filter(isFolderNode);
  const used = new Set<string>();
  const out: Record<(typeof ROOT_SPECS)[number]['kind'], string | null> = { 'bookmarks-bar': null, other: null, mobile: null };
  for (const pred of [
    (n: BNode, s: (typeof ROOT_SPECS)[number]) => n.folderType === s.kind,
    (n: BNode, s: (typeof ROOT_SPECS)[number]) => n.title.trim().toLowerCase() === s.title,
    (n: BNode, s: (typeof ROOT_SPECS)[number]) => n.id === s.id,
  ]) {
    for (const s of ROOT_SPECS) {
      if (out[s.kind] !== null) continue;
      const hit = top.find((n) => !used.has(n.id) && pred(n, s));
      if (hit) { out[s.kind] = hit.id; used.add(hit.id); }
    }
  }
  return { barId: out['bookmarks-bar'], otherId: out.other, mobileId: out.mobile };
}

/** Resolves Chrome's `bookmarks-bar`, `other`, and optional `mobile` root IDs. */
export async function resolveRootIds(api: typeof chrome.bookmarks): Promise<Roots> {
  const { barId, otherId, mobileId } = resolveRootsSync(await api.getTree());
  if (!barId || !otherId) throw new Error('Could not resolve Chrome Bookmarks Bar and Other Bookmarks roots.');
  return { barId, otherId, mobileId };
}

function traceAncestry(byId: ReadonlyMap<string, BNode>, id: string, roots: Roots): Ancestry {
  const rootSet = new Set([roots.barId, roots.otherId, ...(roots.mobileId ? [roots.mobileId] : [])]);
  const node = byId.get(id);
  if (!node || rootSet.has(id)) return { rootId: node ? id : null, path: [], excluded: false };
  let excluded = node.parentId === roots.otherId && isProtectedTitle(node.title);
  const path: string[] = [];
  const seen = new Set([id]);
  for (let cur = node.parentId; cur && !seen.has(cur); ) {
    if (rootSet.has(cur)) return { rootId: cur, path: path.reverse(), excluded };
    seen.add(cur);
    const parent = byId.get(cur);
    if (!parent) break;
    if (parent.parentId === roots.otherId && isProtectedTitle(parent.title)) excluded = true;
    path.push(parent.title);
    cur = parent.parentId;
  }
  return { rootId: null, path: path.reverse(), excluded };
}

function findFolderByPath(idx: TreeIdx, rootId: string, segs: readonly string[]): string | null {
  let cur = rootId;
  for (const raw of segs) {
    const key = normalizeFolderSegment(raw);
    if (!key) continue;
    const hit = (idx.kids.get(cur) ?? []).map((id) => idx.byId.get(id))
      .find((n): n is BNode => !!n && isFolderNode(n) && normalizeFolderSegment(n.title) === key);
    if (!hit) return null;
    cur = hit.id;
  }
  return cur === rootId && segs.length > 0 ? null : cur;
}

function collectLeaves(idx: TreeIdx, folderId: string): string[] {
  const out: string[] = [];
  const walk = (id: string): void => {
    for (const cid of idx.kids.get(id) ?? []) {
      const c = idx.byId.get(cid);
      if (c) isFolderNode(c) ? walk(c.id) : out.push(c.id);
    }
  };
  walk(folderId);
  return out;
}

/** Captures a pre-order DFS undo snapshot under `rootIds`, skipping TMTO internal folders under `other`. */
export async function captureBookmarkSubtreeUndo(rootIds: readonly string[], reason: string): Promise<BookmarkUndoRecord> {
  const tree = await requireApi().getTree();
  const { byId } = indexTree(tree);
  const { otherId } = resolveRootsSync(tree);
  const rootNodes: BookmarkUndoNode[] = [];
  const seen = new Set<string>();
  const walk = (list: readonly BNode[], pid: string, skipExcluded: boolean): void => {
    for (let i = 0; i < list.length; i += 1) {
      const n = list[i];
      if (!n || seen.has(n.id) || (skipExcluded && isFolderNode(n) && isProtectedTitle(n.title))) continue;
      seen.add(n.id);
      rootNodes.push({
        id: n.id, parentId: n.parentId ?? pid, index: typeof n.index === 'number' ? n.index : i,
        title: n.title, ...(n.url !== undefined ? { url: n.url } : {}),
      });
      if (isFolderNode(n) && n.children?.length) walk(n.children, n.id, false);
    }
  };
  for (const rid of new Set(rootIds)) {
    const root = rid ? byId.get(rid) : undefined;
    if (root) walk(root.children ?? [], root.id, otherId !== null && root.id === otherId);
  }
  return { rootNodes, createdFolderIds: [], reason };
}

/** Collects bookmark roots, backup subtree, and TMTO protected folders that must not be mutated. */
export function collectProtectedIds(idx: TreeIdx, roots: ReturnType<typeof resolveRootsSync>, backupId?: string): Set<string> {
  const out = new Set<string>([roots.barId, roots.otherId, roots.mobileId].filter((id): id is string => !!id));
  const addSub = (id: string): void => { if (!out.has(id)) { out.add(id); for (const c of idx.kids.get(id) ?? []) addSub(c); } };
  if (backupId) addSub(backupId);
  for (const cid of roots.otherId ? idx.kids.get(roots.otherId) ?? [] : []) {
    const c = idx.byId.get(cid);
    if (c && isFolderNode(c) && isProtectedTitle(c.title)) addSub(c.id);
  }
  return out;
}
function computeDepths(nodes: readonly BookmarkUndoNode[]): Map<string, number> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depths = new Map<string, number>();
  const depthOf = (id: string, visiting: Set<string>): number => {
    const hit = depths.get(id);
    if (hit !== undefined) return hit;
    const n = byId.get(id);
    const d = !n || !byId.has(n.parentId) || visiting.has(id) ? 0 : (visiting.add(id), 1 + depthOf(n.parentId, visiting));
    visiting.delete(id); depths.set(id, d); return d;
  };
  for (const n of nodes) depthOf(n.id, new Set());
  return depths;
}

async function moveAndRenameNodes(
  api: BApi, nodes: readonly BookmarkUndoNode[], depths: ReadonlyMap<string, number>,
  idx: TreeIdx, idMap: ReadonlyMap<string, string>, protectedIds: ReadonlySet<string>, restored: Set<string>,
  skipMoveId?: string,
): Promise<number> {
  const ordered = nodes
    .filter((rec) => { const mid = idMap.get(rec.id); return !!mid && !protectedIds.has(mid); })
    .sort((a, b) =>
      (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0) ||
      (idMap.get(a.parentId) ?? a.parentId).localeCompare(idMap.get(b.parentId) ?? b.parentId) || a.index - b.index);
  let failed = 0;
  for (const rec of ordered) {
    const mid = idMap.get(rec.id)!, pid = idMap.get(rec.parentId) ?? rec.parentId, live = idx.byId.get(mid);
    if (!live || !idx.byId.has(pid)) { failed += 1; continue; }
    const dest = idx.kids.get(pid) ?? [];
    const curIdx = live.parentId === pid ? dest.indexOf(mid) : -1;
    const targetIdx = Math.min(Math.max(0, rec.index), live.parentId === pid ? Math.max(0, dest.length - 1) : dest.length);
    if (mid !== skipMoveId && (live.parentId !== pid || curIdx !== targetIdx)) {
      try {
        const apiIndex = live.parentId === pid && targetIdx > curIdx ? targetIdx + 1 : targetIdx;
        await api.move(mid, { parentId: pid, index: apiIndex });
        const oldList = live.parentId ? idx.kids.get(live.parentId) : undefined;
        if (oldList) { const oi = oldList.indexOf(mid); if (oi >= 0) oldList.splice(oi, 1); }
        dest.splice(targetIdx, 0, mid); idx.kids.set(pid, dest);
        idx.byId.set(mid, { ...live, parentId: pid }); restored.add(rec.id);
      } catch { failed += 1; }
    }
    const cur = idx.byId.get(mid);
    if (cur && cur.title !== rec.title) {
      try { await api.update(mid, { title: rec.title }); idx.byId.set(mid, { ...cur, title: rec.title }); restored.add(rec.id); }
      catch { failed += 1; }
    }
  }
  return failed;
}
/** Reverses a bookmark edit without acquiring `tmto:mutationLock` (caller holds lock). */
export async function restoreBookmarkEditUndo(
  record: BookmarkUndoRecord,
): Promise<{ restoredCount: number; removedBookmarks: number; removedFolders: number; failedCount: number }> {
  const api = getBookmarksApi();
  if (!api) return { restoredCount: 0, removedBookmarks: 0, removedFolders: 0, failedCount: record.rootNodes.length };
  let tree = await api.getTree(), idx = indexTree(tree);
  const protectedIds = collectProtectedIds(idx, resolveRootsSync(tree), record.backupFolderId);
  const idMap = new Map(record.rootNodes.filter((r) => idx.byId.has(r.id)).map((r) => [r.id, r.id]));
  const depths = computeDepths(record.rootNodes), restored = new Set<string>();
  const missing = record.rootNodes.filter((n) => !idMap.has(n.id))
    .sort((a, b) => Number(a.url !== undefined) - Number(b.url !== undefined) || (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0));
  let failedCount = 0, recreated = false;
  for (const rec of missing) {
    const parentId = idMap.get(rec.parentId) ?? rec.parentId;
    if (!idx.byId.has(parentId)) { failedCount += 1; continue; }
    try {
      const created = await api.create({ parentId, title: rec.title, ...(rec.url !== undefined ? { url: rec.url } : {}) });
      idMap.set(rec.id, created.id); idx.byId.set(created.id, created); restored.add(rec.id); recreated = true;
    } catch { failedCount += 1; }
  }
  if (recreated) idx = indexTree((tree = await api.getTree()));
  failedCount += await moveAndRenameNodes(api, record.rootNodes, depths, idx, idMap, protectedIds, restored, record.moveMeta?.bookmarkId);
  const origMapped = new Set(idMap.values());
  let removedBookmarks = 0;
  if (record.createdBookmarkIds?.length) {
    for (const bid of [...new Set(record.createdBookmarkIds)].reverse()) {
      if (!bid || protectedIds.has(bid) || origMapped.has(bid)) continue;
      let n: BNode | undefined;
      try { [n] = await api.get(bid); } catch { continue; }
      if (n && !n.children && !isFolderNode(n) && !!n.url) {
        try { await api.remove(bid); removedBookmarks += 1; } catch { failedCount += 1; }
      }
    }
  }
  let removedFolders = 0;
  for (const fid of [...new Set(record.createdFolderIds)].reverse()) {
    if (!fid || protectedIds.has(fid) || origMapped.has(fid)) continue;
    let n: BNode | undefined;
    try { [n] = await api.get(fid); } catch { continue; }
    if (!n || !isFolderNode(n) || !n.parentId || isProtectedTitle(n.title)) continue;
    let kids: BNode[] = [];
    try { kids = await api.getChildren(fid); } catch { failedCount += 1; continue; }
    if (kids.length === 0) {
      try { await api.remove(fid); removedFolders += 1; } catch { failedCount += 1; }
    }
  }
  return { restoredCount: restored.size, removedBookmarks, removedFolders, failedCount };
}

/** Walks `pathSegments` under `rootId` case-insensitively, creating only missing folders. */
export async function ensureFolderPath(
  api: typeof chrome.bookmarks, rootId: string, pathSegments: readonly string[], createdIds: string[],
): Promise<string> {
  let cur = rootId;
  for (const raw of pathSegments) {
    const title = raw.trim();
    const key = normalizeFolderSegment(raw);
    if (!title || !key) continue;
    const hit = (await api.getChildren(cur)).find((n) => isFolderNode(n) && normalizeFolderSegment(n.title) === key);
    if (hit) { cur = hit.id; continue; }
    const created = await api.create({ parentId: cur, title });
    createdIds.push(created.id);
    cur = created.id;
  }
  return cur;
}

/** Removes empty non-root, non-TMTO ancestor folders upward from `startFolderId`. */
export async function pruneEmptyAncestorFolders(
  api: typeof chrome.bookmarks, startFolderId: string | undefined, stopRootIds: ReadonlySet<string>,
): Promise<void> {
  const seen = new Set<string>();
  for (let cur = startFolderId; cur && !stopRootIds.has(cur) && !seen.has(cur); ) {
    seen.add(cur);
    try {
      const [n] = await api.get(cur);
      if (!n || !isFolderNode(n) || !n.parentId || isProtectedTitle(n.title) || (await api.getChildren(cur)).length !== 0) break;
      await api.remove(cur);
      cur = n.parentId;
    } catch { break; }
  }
}

async function commitUndoAndLog(label: string, undo: BookmarkUndoRecord, createdFolderIds: string[]): Promise<void> {
  await pushUndoSnapshot({
    kind: 'wave5-bookmark-edit', label, createdAt: new Date().toISOString(), tabs: [],
    previousProvenance: await getProvenance(), bookmarkUndo: { ...undo, createdFolderIds },
  });
  await appendActivity(label, 'info');
}

function relativeSubPath(byId: ReadonlyMap<string, BNode>, anc: Ancestry, pid: string | undefined, prefix: readonly string[], srcSet: ReadonlySet<string>): string[] {
  if (
    anc.path.length >= prefix.length &&
    prefix.every((s, i) => anc.path[i] !== undefined && normalizeFolderSegment(anc.path[i]!) === normalizeFolderSegment(s))
  ) {
    return anc.path.slice(prefix.length);
  }
  const rel: string[] = [];
  const seen = new Set<string>();
  for (let cur = pid; cur && !seen.has(cur); ) {
    if (srcSet.has(cur)) return rel.reverse();
    seen.add(cur);
    const f = byId.get(cur);
    if (!f) break;
    rel.push(f.title);
    cur = f.parentId;
  }
  return [];
}

const sliceLabel = (promote: boolean, title: string): string =>
  promote ? `Add "${title}" to Bookmarks Bar` : `Move "${title}" off Bookmarks Bar`;

function filterSliceNodes(
  ids: readonly string[], wantFolder: boolean, rootId: string, roots: Roots, idx: TreeIdx, stops: ReadonlySet<string>,
): BNode[] {
  const out: BNode[] = [];
  for (const id of new Set(ids)) {
    const n = idx.byId.get(id);
    if (!n || isFolderNode(n) !== wantFolder) continue;
    if (wantFolder && (stops.has(n.id) || !n.parentId)) throw new Error('Cannot move top-level bookmark root.');
    const anc = traceAncestry(idx.byId, n.id, roots);
    if (anc.excluded) throw new Error('Cannot move bookmarks or folders inside TMTO Saved or TMTO Backups.');
    if (anc.rootId === rootId) out.push(n);
  }
  return out;
}

async function moveSingleBookmark(api: BApi, req: ToolbarSliceRequest, roots: Roots, idx: TreeIdx, stops: ReadonlySet<string>): Promise<ToolbarSliceResult> {
  if (!req.bookmarkId) throw new Error('Bookmark ID is required.');
  const targetRoot = req.promote ? roots.barId : roots.otherId;
  const toolbarState: ToolbarPresence = req.promote ? 'full' : 'none';
  const [live] = await api.get(req.bookmarkId);
  if (!live || isFolderNode(live)) throw new Error('Target bookmark was not found or is a folder.');
  const anc = traceAncestry(idx.byId, live.id, roots);
  if (anc.excluded) throw new Error('Cannot promote or demote bookmarks inside TMTO Saved or TMTO Backups.');
  if (anc.rootId === targetRoot) return { promoted: req.promote, affectedCount: 0, toolbarState, undoLabel: '' };
  if (targetRoot === roots.otherId && anc.path[0] && isProtectedTitle(anc.path[0])) {
    throw new Error(`Cannot move bookmarks under "${anc.path[0]}" into Other Bookmarks.`);
  }
  const label = sliceLabel(req.promote, live.title.trim() || req.title?.trim() || live.url || 'bookmark');
  const captureRoots = anc.rootId === roots.mobileId && roots.mobileId ? [roots.barId, roots.otherId, roots.mobileId] : [roots.barId, roots.otherId];
  const undo = await captureBookmarkSubtreeUndo(captureRoots, label);
  const createdIds: string[] = [];
  let moved = false;
  try {
    await api.move(live.id, { parentId: await ensureFolderPath(api, targetRoot, anc.path, createdIds) });
    moved = true;
    await pruneEmptyAncestorFolders(api, live.parentId, stops);
  } catch (err) {
    if (moved || createdIds.length > 0) await commitUndoAndLog(label, undo, createdIds);
    throw err;
  }
  await commitUndoAndLog(label, undo, createdIds);
  return { promoted: req.promote, affectedCount: 1, toolbarState, undoLabel: label };
}

async function moveFolderSlice(api: BApi, req: ToolbarSliceRequest, roots: Roots, idx: TreeIdx, stops: ReadonlySet<string>): Promise<ToolbarSliceResult> {
  const targetRoot = req.promote ? roots.barId : roots.otherId;
  const sourceRoot = req.promote ? roots.otherId : roots.barId;
  const toolbarState: ToolbarPresence = req.promote ? 'full' : 'none';
  const segs = (req.path?.length ? req.path : req.title ? [req.title] : []).map((s) => s.trim()).filter(Boolean);
  if (segs.length === 0) throw new Error('Folder path is required.');
  if (targetRoot === roots.otherId && isProtectedTitle(segs[0]!)) throw new Error(`Cannot move "${segs[0]}" into Other Bookmarks.`);
  const srcFolders = filterSliceNodes((req.promote ? req.otherFolderIds : req.barFolderIds) ?? [], true, sourceRoot, roots, idx, stops);
  const targetExists = findFolderByPath(idx, targetRoot, segs) !== null ||
    filterSliceNodes((req.promote ? req.barFolderIds : req.otherFolderIds) ?? [], true, targetRoot, roots, idx, stops).length > 0;
  const rawBms = req.promote ? req.otherBookmarkIds : req.barBookmarkIds;
  const srcBms = filterSliceNodes(rawBms ?? srcFolders.flatMap((f) => collectLeaves(idx, f.id)), false, sourceRoot, roots, idx, stops);
  const label = sliceLabel(req.promote, req.title?.trim() || segs[segs.length - 1]!);
  const createdIds: string[] = [];
  const src = srcFolders.length === 1 && !targetExists ? srcFolders[0]! : null;
  if (src) {
    const full = [...traceAncestry(idx.byId, src.id, roots).path, src.title];
    const match = full.length === segs.length && full.every((s, i) => normalizeFolderSegment(s) === normalizeFolderSegment(segs[i]!));
    if (match && srcBms.every((bm) => isUnderOrEqual(idx.byId, bm.id, src.id))) {
      const undo = await captureBookmarkSubtreeUndo([roots.barId, roots.otherId], label);
      try {
        const targetParent = await ensureFolderPath(api, targetRoot, segs.slice(0, -1), createdIds);
        if (isUnderOrEqual(idx.byId, targetParent, src.id)) throw new Error('Cannot move a folder into its own descendant.');
        await api.move(src.id, { parentId: targetParent });
      } catch (err) {
        if (createdIds.length > 0) await commitUndoAndLog(label, undo, createdIds);
        throw err;
      }
      await pruneEmptyAncestorFolders(api, src.parentId, stops);
      await commitUndoAndLog(label, undo, createdIds);
      return { promoted: req.promote, affectedCount: collectLeaves(idx, src.id).length || 1, toolbarState, undoLabel: label };
    }
  }
  if (srcBms.length === 0) return { promoted: req.promote, affectedCount: 0, toolbarState, undoLabel: '' };
  const undo = await captureBookmarkSubtreeUndo([roots.barId, roots.otherId], label);
  const srcFolderIds = new Set(srcFolders.map((f) => f.id));
  const destCache = new Map<string, string>();
  const prunes = new Set<string>();
  let moved = 0;
  try {
    for (const bm of srcBms) {
      const [live] = await api.get(bm.id);
      if (!live || isFolderNode(live)) continue;
      const anc = traceAncestry(idx.byId, live.id, roots);
      if (anc.excluded || anc.rootId === targetRoot) continue;
      const destPath = [...segs, ...relativeSubPath(idx.byId, anc, live.parentId, segs, srcFolderIds)];
      const key = destPath.map(normalizeFolderSegment).join('\0');
      const destId = destCache.get(key) ?? (await ensureFolderPath(api, targetRoot, destPath, createdIds));
      destCache.set(key, destId);
      if (live.parentId) prunes.add(live.parentId);
      await api.move(live.id, { parentId: destId });
      moved += 1;
    }
  } catch (err) {
    if (moved > 0 || createdIds.length > 0) await commitUndoAndLog(label, undo, createdIds);
    throw err;
  }
  if (moved === 0) return { promoted: req.promote, affectedCount: 0, toolbarState, undoLabel: '' };
  for (const f of srcFolders) prunes.add(f.id);
  for (const fid of [...prunes].sort((a, b) => traceAncestry(idx.byId, b, roots).path.length - traceAncestry(idx.byId, a, roots).path.length)) {
    await pruneEmptyAncestorFolders(api, fid, stops);
  }
  await commitUndoAndLog(label, undo, createdIds);
  return { promoted: req.promote, affectedCount: moved, toolbarState, undoLabel: label };
}

/** Promotes or demotes a single bookmark or folder slice between Other Bookmarks and Bookmarks Bar. */
export async function setBookmarkToolbarState(req: ToolbarSliceRequest): Promise<ToolbarSliceResult> {
  const api = requireApi();
  const lockToken = await acquireMutationLock();
  if (!lockToken) throw new Error('Another bookmark or tab operation is already in progress. Try again shortly.');
  try {
    const roots = await resolveRootIds(api);
    const stops = new Set([roots.barId, roots.otherId, ...(roots.mobileId ? [roots.mobileId] : [])]);
    const idx = indexTree(await api.getTree());
    return req.targetKind === 'bookmark'
      ? await moveSingleBookmark(api, req, roots, idx, stops)
      : await moveFolderSlice(api, req, roots, idx, stops);
  } finally {
    await releaseMutationLock(lockToken);
  }
}

/**
 * Safe bookmark reorganization executor with rolling 2-backup retention
 * under `Other Bookmarks / TMTO Backups`, mutation locking, and Undo snapshots.
 */

import { normalizeUrlForDedupe } from '../ai/bookmarkReorgSchema';
import { BOOKMARK_BACKUPS_MAX, BOOKMARK_BACKUPS_ROOT_NAME } from '../config/constants';
import type {
  ReorgAcceptResult, ReorgProposal, ReorgProposalBookmark, ReorgProposalFolder, RetainedToolbarItem,
} from '../models/types';
import { getBookmarksApi, isFolderNode, isHttpUrl } from '../bookmarks/bookmarkStore';
import { isExcludedTmtoFolderTitle } from '../bookmarks/bookmarkTree';
import { captureBookmarkSubtreeUndo, ensureFolderPath, pruneEmptyAncestorFolders, resolveRootIds } from '../bookmarks/toolbarSliceOps';
import { buildFolderColorKey, normalizeFolderSegment } from '../bookmarks/unifiedBookmarkTree';
import { appendActivity } from '../storage/activityLog';
import { acquireMutationLock, getProvenance, pushUndoSnapshot, releaseMutationLock } from '../storage/localStore';
import * as wave7Store from '../storage/wave7Store';

type BookmarksApi = typeof chrome.bookmarks;
type BookmarkTreeNode = chrome.bookmarks.BookmarkTreeNode;

/** Options controlling bookmark reorganization execution. */
export interface AcceptReorgOptions { protectedFolderKeys?: string[] | ReadonlySet<string>; }
type ProtectedKeysStore = { getProtectedFolderKeys?: () => Promise<readonly string[]>; getWave7State: () => Promise<{ protectedFolderKeys?: readonly string[] }> };
const toProtectedKeySet = (raw?: Iterable<string>): ReadonlySet<string> => new Set(Array.from(raw ?? [], (k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean));
async function loadProtectedFolderKeys(explicit?: Iterable<string>): Promise<ReadonlySet<string>> {
  if (explicit) return toProtectedKeySet(explicit);
  try {
    const store = wave7Store as ProtectedKeysStore;
    return toProtectedKeySet(typeof store.getProtectedFolderKeys === 'function' ? await store.getProtectedFolderKeys() : (await store.getWave7State()).protectedFolderKeys);
  } catch { return new Set(); }
}

interface LiveBookmarkEntry { node: BookmarkTreeNode; parentId: string; rootId: string; }
interface ApplyContext {
  api: BookmarksApi; barId: string; otherId: string; includeBookmarksBar: boolean;
  liveBookmarks: Map<string, LiveBookmarkEntry>; processedBookmarkIds: Set<string>;
  emptiedParentIds: Set<string>; createdFolderIds: string[]; folderCache: Map<string, string>;
  appliedMoves: number; promotedCount: number; removedDuplicates: number;
}

const LOCK_BUSY_MSG = 'Another bookmark or tab operation is already in progress. Try again in a moment.';
const BACKUPS_NORM = normalizeFolderSegment(BOOKMARK_BACKUPS_ROOT_NAME);
const isProtectedTmtoFolderTitle = (title: string): boolean => isExcludedTmtoFolderTitle(title);

function formatBackupTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function compareIdsDesc(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const aNorm = a.replace(/^0+/, '') || '0';
    const bNorm = b.replace(/^0+/, '') || '0';
    return aNorm.length !== bNorm.length ? bNorm.length - aNorm.length : bNorm.localeCompare(aNorm);
  }
  return b.localeCompare(a);
}

function uniqueChildFolderTitle(existingChildren: readonly BookmarkTreeNode[], baseTitle: string): string {
  const existingLower = new Set(existingChildren.filter(isFolderNode).map((n) => n.title.trim().toLowerCase()));
  if (!existingLower.has(baseTitle.toLowerCase())) return baseTitle;
  let suffix = 2;
  while (existingLower.has(`${baseTitle} (${suffix})`.toLowerCase())) suffix += 1;
  return `${baseTitle} (${suffix})`;
}

function indexTreeNodes(nodes: readonly BookmarkTreeNode[], map: Map<string, BookmarkTreeNode>): void {
  for (const node of nodes) {
    map.set(node.id, node);
    if (node.children) indexTreeNodes(node.children, map);
  }
}

function hasValidHttpDescendant(node: BookmarkTreeNode, backupsRootId: string, skipProtected: boolean): boolean {
  if (isFolderNode(node)) {
    if (node.id === backupsRootId || (skipProtected && isProtectedTmtoFolderTitle(node.title))) return false;
    return (node.children ?? []).some((child) => hasValidHttpDescendant(child, backupsRootId, false));
  }
  return isHttpUrl(node.url);
}

async function copyBookmarkChildren(
  api: BookmarksApi, nodes: readonly BookmarkTreeNode[], destParentId: string, backupsRootId: string, skipProtected: boolean,
): Promise<void> {
  for (const node of nodes) {
    if (isFolderNode(node)) {
      if (node.id === backupsRootId || (skipProtected && isProtectedTmtoFolderTitle(node.title))) continue;
      const children = node.children ?? [];
      if (!children.some((c) => hasValidHttpDescendant(c, backupsRootId, false))) continue;
      const folder = await api.create({ parentId: destParentId, title: node.title.trim() || 'Folder' });
      await copyBookmarkChildren(api, children, folder.id, backupsRootId, false);
      continue;
    }
    if (isHttpUrl(node.url)) {
      await api.create({ parentId: destParentId, title: node.title || node.url, url: node.url });
    }
  }
}

async function pruneOldBackupFolders(api: BookmarksApi, backupsRootId: string, newestBackupId: string): Promise<number> {
  const entries = (await api.getChildren(backupsRootId)).filter(isFolderNode).map((node, index) => ({ node, index }));
  entries.sort((a, b) => {
    if (a.node.id === newestBackupId) return -1;
    if (b.node.id === newestBackupId) return 1;
    const dateDiff = (b.node.dateAdded ?? 0) - (a.node.dateAdded ?? 0);
    if (dateDiff !== 0) return dateDiff;
    return b.index !== a.index ? b.index - a.index : compareIdsDesc(a.node.id, b.node.id);
  });
  let prunedCount = 0;
  for (const entry of entries.slice(BOOKMARK_BACKUPS_MAX)) {
    try {
      await api.removeTree(entry.node.id);
      prunedCount += 1;
    } catch { /* Backup may already have been deleted by the user. */ }
  }
  return prunedCount;
}

/** Creates a timestamped backup under `Other Bookmarks / TMTO Backups`, keeping at most `BOOKMARK_BACKUPS_MAX`. */
export async function createRollingBookmarkBackup(
  api: typeof chrome.bookmarks, otherId: string, sourceRootIds: readonly string[], labelSuffix: string,
): Promise<{ backupFolderId: string; prunedCount: number }> {
  const otherChildren = await api.getChildren(otherId);
  const existingRoot = otherChildren.find((n) => isFolderNode(n) && n.title.trim() === BOOKMARK_BACKUPS_ROOT_NAME)
    ?? otherChildren.find((n) => isFolderNode(n) && normalizeFolderSegment(n.title) === BACKUPS_NORM);
  const nodeMap = new Map<string, BookmarkTreeNode>();
  indexTreeNodes(await api.getTree(), nodeMap);
  const rootsWithContent = Array.from(new Set(sourceRootIds)).flatMap((rootId) => {
    if (existingRoot && rootId === existingRoot.id) return [];
    const rootNode = nodeMap.get(rootId);
    if (!rootNode || !isFolderNode(rootNode)) return [];
    const isOther = rootId === otherId;
    const children = rootNode.children ?? [];
    return children.some((c) => hasValidHttpDescendant(c, existingRoot?.id ?? '', isOther)) ? [{ rootNode, isOther, children }] : [];
  });
  if (rootsWithContent.length === 0) return { backupFolderId: '', prunedCount: 0 };

  const backupsRootId = existingRoot
    ? existingRoot.id
    : (await api.create({ parentId: otherId, title: BOOKMARK_BACKUPS_ROOT_NAME })).id;
  const existingBackups = await api.getChildren(backupsRootId);
  const backupTitle = uniqueChildFolderTitle(existingBackups, `${formatBackupTimestamp()} (${labelSuffix.trim() || 'reorg'})`);
  const backupFolder = await api.create({ parentId: backupsRootId, title: backupTitle });
  for (const { rootNode, isOther, children } of rootsWithContent) {
    const rootCopy = await api.create({ parentId: backupFolder.id, title: rootNode.title.trim() || 'Bookmarks' });
    await copyBookmarkChildren(api, children, rootCopy.id, backupsRootId, isOther);
  }
  return { backupFolderId: backupFolder.id, prunedCount: await pruneOldBackupFolders(api, backupsRootId, backupFolder.id) };
}

function collectProtectedSubtree(node: BookmarkTreeNode, protectedIds: Set<string>): void {
  if (!isFolderNode(node)) return;
  protectedIds.add(node.id);
  for (const child of node.children ?? []) collectProtectedSubtree(child, protectedIds);
}

/** Indexes live HTTP bookmarks in participating roots while isolating TMTO and user-protected subtrees. */
export function indexLiveBookmarks(
  tree: readonly BookmarkTreeNode[], otherId: string, participatingRootSet: ReadonlySet<string>,
  mobileId?: string | null, protectedFolderKeys?: string[] | ReadonlySet<string>,
) {
  const protectedKeys = toProtectedKeySet(protectedFolderKeys);
  const liveBookmarks = new Map<string, LiveBookmarkEntry>();
  const protectedFolderIds = new Set<string>();
  const walk = (nodes: readonly BookmarkTreeNode[], parentId: string, rootId: string, isOtherTop: boolean, isMobile: boolean, path: string[]) => {
    for (const node of nodes) {
      if (isFolderNode(node)) {
        const nextPath = [...path, node.title];
        const folderKey = buildFolderColorKey(nextPath, isMobile ? 'mobile' : undefined);
        if ((isOtherTop && isProtectedTmtoFolderTitle(node.title)) || (folderKey && protectedKeys.has(folderKey))) { collectProtectedSubtree(node, protectedFolderIds); continue; }
        walk(node.children ?? [], node.id, rootId, false, isMobile, nextPath);
        continue;
      }
      if (isHttpUrl(node.url)) liveBookmarks.set(node.id, { node, parentId: node.parentId ?? parentId, rootId });
    }
  };
  for (const rootNode of tree[0]?.children ?? []) {
    if (isFolderNode(rootNode) && participatingRootSet.has(rootNode.id)) {
      const isMobile = mobileId ? rootNode.id === mobileId : rootNode.folderType === 'mobile' || normalizeFolderSegment(rootNode.title) === 'mobile bookmarks' || rootNode.id === '3';
      walk(rootNode.children ?? [], rootNode.id, rootNode.id, rootNode.id === otherId, isMobile, []);
    }
  }
  return { liveBookmarks, protectedFolderIds };
}

function collectKeptBookmarkIds(
  folders: readonly ReorgProposalFolder[],
  liveBookmarks: ReadonlyMap<string, LiveBookmarkEntry>,
  out: Set<string>,
  retainedToolbarItems: readonly RetainedToolbarItem[] = [],
): void {
  for (const folder of folders) {
    for (const child of folder.children) {
      if (child.kind === 'folder') collectKeptBookmarkIds([child], liveBookmarks, out);
      else if (liveBookmarks.has(child.bookmarkId)) out.add(child.bookmarkId);
    }
  }
  for (const item of retainedToolbarItems) {
    if (liveBookmarks.has(item.bookmarkId)) out.add(item.bookmarkId);
  }
}

async function resolveDestFolderId(destRootId: string, pathSegments: readonly string[], ctx: ApplyContext): Promise<string> {
  const safeSegments = pathSegments.map((s) => s.trim()).filter((s) => s.length > 0);
  if (safeSegments.length === 0) return destRootId;
  if (destRootId === ctx.otherId && safeSegments[0] && isProtectedTmtoFolderTitle(safeSegments[0])) {
    safeSegments[0] = `${safeSegments[0]} (User)`;
  }
  const cacheKey = `${destRootId}\0${safeSegments.join('\0')}`;
  const cached = ctx.folderCache.get(cacheKey);
  if (cached) return cached;
  const folderId = await ensureFolderPath(ctx.api, destRootId, safeSegments, ctx.createdFolderIds);
  ctx.folderCache.set(cacheKey, folderId);
  return folderId;
}

async function moveProposalBookmark(
  leaf: ReorgProposalBookmark, folder: ReorgProposalFolder, pathSegments: readonly string[], ctx: ApplyContext,
): Promise<void> {
  if (ctx.processedBookmarkIds.has(leaf.bookmarkId)) return;
  const live = ctx.liveBookmarks.get(leaf.bookmarkId);
  if (!live || isFolderNode(live.node)) return;
  ctx.processedBookmarkIds.add(leaf.bookmarkId);

  const destRootId = ctx.includeBookmarksBar && (leaf.toolbarPromoted || folder.toolbarState === 'full') ? ctx.barId : ctx.otherId;
  const destFolderId = await resolveDestFolderId(destRootId, pathSegments, ctx);
  if (live.parentId === destFolderId) return;
  const wasOnBar = live.rootId === ctx.barId;
  try {
    await ctx.api.move(leaf.bookmarkId, { parentId: destFolderId });
    ctx.emptiedParentIds.add(live.parentId);
    live.parentId = destFolderId;
    live.rootId = destRootId;
    ctx.appliedMoves += 1;
    if (destRootId === ctx.barId && !wasOnBar) ctx.promotedCount += 1;
  } catch {
    try {
      const [stillThere] = await ctx.api.get(leaf.bookmarkId);
      if (!stillThere || isFolderNode(stillThere) || !isHttpUrl(stillThere.url)) ctx.liveBookmarks.delete(leaf.bookmarkId);
    } catch { ctx.liveBookmarks.delete(leaf.bookmarkId); }
  }
}

async function applyProposalFolder(folder: ReorgProposalFolder, parentPath: readonly string[], ctx: ApplyContext): Promise<void> {
  const title = folder.title.trim();
  const nextPath = title.length > 0 ? [...parentPath, title] : [...parentPath];
  for (const child of folder.children) {
    if (child.kind === 'folder') await applyProposalFolder(child, nextPath, ctx);
    else await moveProposalBookmark(child, folder, nextPath, ctx);
  }
}

async function removeVerifiedDuplicates(proposal: ReorgProposal, keptIds: ReadonlySet<string>, ctx: ApplyContext): Promise<number> {
  if (!proposal.scope.mergeDuplicates || proposal.removedDuplicateIds.length === 0) return 0;
  const keptUrls = new Set<string>();
  for (const id of keptIds) {
    const keeper = ctx.liveBookmarks.get(id);
    if (!keeper || isFolderNode(keeper.node) || !keeper.node.url) continue;
    try {
      const [liveKeeper] = await ctx.api.get(id);
      if (liveKeeper && !isFolderNode(liveKeeper) && isHttpUrl(liveKeeper.url)) {
        keptUrls.add(normalizeUrlForDedupe(liveKeeper.url));
      } else ctx.liveBookmarks.delete(id);
    } catch { ctx.liveBookmarks.delete(id); }
  }
  for (const dupId of new Set(proposal.removedDuplicateIds)) {
    if (!dupId || keptIds.has(dupId)) continue;
    const live = ctx.liveBookmarks.get(dupId);
    if (!live || isFolderNode(live.node) || !live.node.url) continue;
    try {
      const [liveDup] = await ctx.api.get(dupId);
      if (!liveDup || isFolderNode(liveDup) || !isHttpUrl(liveDup.url) || !keptUrls.has(normalizeUrlForDedupe(liveDup.url))) continue;
      await ctx.api.remove(dupId);
      ctx.emptiedParentIds.add(liveDup.parentId ?? live.parentId);
      ctx.liveBookmarks.delete(dupId);
      ctx.removedDuplicates += 1;
    } catch { /* Bookmark may already have been deleted by the user. */ }
  }
  return ctx.removedDuplicates;
}

/** Applies a bookmark reorganization proposal safely under lock with Undo and optional rolling backup. */
export async function acceptBookmarkReorganization(
  proposal: ReorgProposal, options?: AcceptReorgOptions | string[] | ReadonlySet<string>,
): Promise<ReorgAcceptResult> {
  const api = getBookmarksApi();
  if (!api) throw new Error('Chrome bookmarks API is unavailable.');
  const token = await acquireMutationLock();
  if (!token) throw new Error(LOCK_BUSY_MSG);

  try {
    const { barId, otherId, mobileId } = await resolveRootIds(api);
    const participatingRootSet = new Set<string>([otherId]);
    if (proposal.scope.includeBookmarksBar) participatingRootSet.add(barId);
    if (proposal.scope.includeMobile && mobileId) participatingRootSet.add(mobileId);
    const participatingRootIds = Array.from(participatingRootSet);

    const modeLabel = proposal.mode === 'category_purpose' ? 'category + purpose' : proposal.mode === 'category' ? 'category' : 'existing folders';
    const undoLabel = `Reorganize bookmarks (${modeLabel})`;
    const undoRecord = await captureBookmarkSubtreeUndo(participatingRootIds, undoLabel);

    let backupFolderId: string | undefined;
    if (proposal.mode === 'category' || proposal.mode === 'category_purpose') {
      const backup = await createRollingBookmarkBackup(api, otherId, participatingRootIds, proposal.mode);
      backupFolderId = backup.backupFolderId || undefined;
    }

    const explicitKeys = Array.isArray(options) || options instanceof Set ? options : (options as AcceptReorgOptions | undefined)?.protectedFolderKeys;
    const [tree, protectedKeys] = await Promise.all([api.getTree(), loadProtectedFolderKeys(explicitKeys)]);
    const { liveBookmarks, protectedFolderIds } = indexLiveBookmarks(tree, otherId, participatingRootSet, mobileId, protectedKeys);
    const retainedItems = proposal.scope.includeBookmarksBar
      ? (proposal.retainedToolbarItems ?? []).filter((item) => liveBookmarks.get(item.bookmarkId)?.rootId === barId)
      : [];
    const keptBookmarkIds = new Set<string>();
    collectKeptBookmarkIds(proposal.rootFolders, liveBookmarks, keptBookmarkIds, retainedItems);

    const ctx: ApplyContext = {
      api, barId, otherId, includeBookmarksBar: proposal.scope.includeBookmarksBar, liveBookmarks,
      processedBookmarkIds: new Set(retainedItems.map((item) => item.bookmarkId).filter(Boolean)),
      emptiedParentIds: new Set(), createdFolderIds: [],
      folderCache: new Map(), appliedMoves: 0, promotedCount: 0, removedDuplicates: 0,
    };
    let undoCommitted = false;
    const commitUndo = async (): Promise<string[]> => {
      const uniqueCreatedIds = Array.from(new Set(ctx.createdFolderIds));
      if (!undoCommitted) {
        await pushUndoSnapshot({
          kind: 'wave5-bookmark-edit', label: undoLabel, createdAt: new Date().toISOString(), tabs: [],
          previousProvenance: await getProvenance(),
          bookmarkUndo: { ...undoRecord, createdFolderIds: uniqueCreatedIds, ...(backupFolderId ? { backupFolderId } : {}) },
        });
        undoCommitted = true;
      }
      return uniqueCreatedIds;
    };

    let uniqueCreatedIds: string[];
    try {
      for (const rootFolder of proposal.rootFolders) await applyProposalFolder(rootFolder, [], ctx);
      await removeVerifiedDuplicates(proposal, keptBookmarkIds, ctx);

      const stopRootIds = new Set<string>([barId, otherId, ...(mobileId ? [mobileId] : []), ...protectedFolderIds]);
      for (const parentId of ctx.emptiedParentIds) {
        if (!stopRootIds.has(parentId)) await pruneEmptyAncestorFolders(api, parentId, stopRootIds);
      }
      uniqueCreatedIds = await commitUndo();
    } catch (err) {
      if (!undoCommitted && (ctx.appliedMoves > 0 || ctx.removedDuplicates > 0 || ctx.createdFolderIds.length > 0)) {
        try { await commitUndo(); } catch { /* Best-effort undo snapshot before rethrowing mutation error. */ }
      }
      throw err;
    }

    try {
      const summary = [
        `moved ${ctx.appliedMoves}`, `created ${uniqueCreatedIds.length} folder(s)`,
        ...(ctx.removedDuplicates > 0 ? [`removed ${ctx.removedDuplicates} duplicate(s)`] : []),
        ...(ctx.promotedCount > 0 ? [`promoted ${ctx.promotedCount} to bar`] : []),
        ...(backupFolderId ? ['backup saved'] : []),
      ].join(', ');
      await appendActivity(`Bookmark reorg applied (${proposal.mode}): ${summary}.`, 'success');
    } catch { /* Activity logging must not fail a committed reorganization. */ }
    return {
      appliedMoves: ctx.appliedMoves, createdFolders: uniqueCreatedIds.length, removedDuplicates: ctx.removedDuplicates,
      promotedCount: ctx.promotedCount, ...(backupFolderId ? { backupFolderId } : {}), undoLabel,
    };
  } finally {
    await releaseMutationLock(token);
  }
}

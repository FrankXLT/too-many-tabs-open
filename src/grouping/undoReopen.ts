import type { ClosedTabUndoRecord, CloseGroupResult, UndoSnapshot, VirtualSubgroup, VirtualTabAssignment, VirtualTreeState } from '../models/types';
import {
  acquireMutationLock, getProvenance, getTaxonomy, peekUndoStack, popUndoSnapshot, pushUndoSnapshot, releaseMutationLock, replaceProvenance, replaceTopUndoSnapshot,
} from '../storage/localStore';
import {
  cloneVirtualTree, ensureWindowState, getVirtualTree, mutateVirtualTree, pruneEmptySubgroups,
} from '../storage/virtualTreeStore';
import { scheduleDeviceSync } from '../storage/syncStore';
import { getBookmarksApi, removeBookmarkFolders, restoreBundleItemsToFolder, saveCategoryWithSubgroups, saveTabsAsBundle, type SaveTabInput } from '../bookmarks/bookmarkStore';
import { computeBookmarkUndoMoveIndex, restoreBookmarkSubtreeExact } from '../bookmarks/bookmarkUndoOps';
import { restoreBookmarkEditUndo } from '../bookmarks/toolbarSliceOps';
import { redactUrl } from '../utils/urlUtils';
import { isTabProtected, undoLastGrouping } from './groupExecutor';
import { restoreMobileGroupUndo } from './mobileGroupBridge';
import { restoreCategoryOrder, sortWindowTabsContiguously } from './reorderOps';
import { reconcilePreviousTree, removeTabsSafe, restoreTabIndices, undoOpenedTabsSnapshot } from './undoOpenTabs';

const LOCK_BUSY_ERROR = 'Another tab operation is already in progress. Try again in a moment.';

export interface UndoActionResult {
  label: string; restoredTabs: number; remainingSteps: number; skippedClosedTabs: number; removedBookmarkFolders: number;
  closedTabs?: number; notice?: string; isBookmarkAction?: boolean; restoredCount?: number; reason?: string; ok?: boolean;
}

interface CloseCandidates {
  targetTitle: string; categoryLabel: string; targetSubgroup: VirtualSubgroup | null;
  closable: chrome.tabs.Tab[]; skippedProtected: number;
  assignmentsByTabId: Map<number, VirtualTabAssignment>; subgroupsById: Record<string, VirtualSubgroup>;
}

export { sortWindowTabsContiguously };

function collectCloseCandidates(
  windowId: number, categoryKey: string, subgroupId: string | null, tree: VirtualTreeState,
  categories: ReadonlyArray<{ categoryKey: string; label: string }>,
  protectedConfig: Parameters<typeof isTabProtected>[1], liveTabs: chrome.tabs.Tab[],
): CloseCandidates {
  const winState = tree.windows[String(windowId)];
  const subgroupsById = winState?.subgroups ?? {};
  const targetSubgroup = subgroupId !== null ? (subgroupsById[subgroupId] ?? null) : null;
  const categoryLabel = categories.find((c) => c.categoryKey === categoryKey)?.label || categoryKey;
  const targetTitle = subgroupId !== null ? (targetSubgroup?.title || categoryLabel) : categoryLabel;
  const closable: chrome.tabs.Tab[] = [];
  const assignmentsByTabId = new Map<number, VirtualTabAssignment>();
  let skippedProtected = 0;

  for (const tab of [...liveTabs].sort((a, b) => a.index - b.index)) {
    if (typeof tab.id !== 'number') continue;
    const a = winState?.assignments[String(tab.id)];
    if (!a || a.categoryKey !== categoryKey || (subgroupId !== null && a.subgroupId !== subgroupId)) continue;
    if (isTabProtected(tab, protectedConfig)) { skippedProtected += 1; continue; }
    assignmentsByTabId.set(tab.id, a);
    closable.push(tab);
  }
  return { targetTitle, categoryLabel, targetSubgroup, closable, skippedProtected, assignmentsByTabId, subgroupsById };
}

function buildClosedTabRecords(c: CloseCandidates): ClosedTabUndoRecord[] {
  return c.closable.map((tab) => {
    const a = c.assignmentsByTabId.get(tab.id!)!;
    const url = tab.url ?? tab.pendingUrl ?? '';
    return {
      url, title: tab.title?.trim() || url || 'Tab', windowId: tab.windowId, index: tab.index,
      pinned: Boolean(tab.pinned), categoryKey: a.categoryKey, assignedBy: a.assignedBy,
      subgroup: a.subgroupId && c.subgroupsById[a.subgroupId] ? { ...c.subgroupsById[a.subgroupId]! } : null,
    };
  });
}

async function saveBookmarksBeforeClose(
  c: CloseCandidates,
  subgroupId: string | null,
): Promise<{ folderIds: string[]; savedCount: number; savedUrls: string[] }> {
  const toInput = (tab: chrome.tabs.Tab): SaveTabInput => {
    const url = tab.url ?? tab.pendingUrl ?? '';
    return { title: tab.title?.trim() || url || 'Tab', url };
  };
  if (subgroupId !== null) {
    const res = await saveTabsAsBundle({
      categoryLabel: c.categoryLabel, bundleTitle: c.targetSubgroup?.title || c.categoryLabel, tabs: c.closable.map(toInput),
    });
    return { folderIds: res.folderId ? [res.folderId] : [], savedCount: res.savedCount, savedUrls: res.savedUrls };
  }
  const directTabs: SaveTabInput[] = [];
  const bySub = new Map<string, { subgroup: VirtualSubgroup; tabs: SaveTabInput[] }>();
  for (const tab of c.closable) {
    const subId = c.assignmentsByTabId.get(tab.id!)?.subgroupId;
    const sub = subId ? c.subgroupsById[subId] : undefined;
    if (!sub) directTabs.push(toInput(tab));
    else {
      const bucket = bySub.get(sub.subgroupId) ?? { subgroup: sub, tabs: [] };
      bucket.tabs.push(toInput(tab));
      bySub.set(sub.subgroupId, bucket);
    }
  }
  const subgroups = Array.from(bySub.values()).sort(
    (a, b) => a.subgroup.createdAt.localeCompare(b.subgroup.createdAt) || a.subgroup.title.localeCompare(b.subgroup.title),
  );
  return saveCategoryWithSubgroups({ categoryLabel: c.categoryLabel, directTabs, subgroups });
}

function filterClosableBySavedUrls(closable: readonly chrome.tabs.Tab[], savedUrls: readonly string[]): chrome.tabs.Tab[] {
  const counts = new Map<string, number>();
  for (const url of savedUrls) counts.set(url, (counts.get(url) ?? 0) + 1);
  return closable.filter((tab) => {
    const url = tab.url ?? tab.pendingUrl ?? '';
    const left = counts.get(url) ?? 0;
    if (left <= 0) return false;
    counts.set(url, left - 1);
    return true;
  });
}

async function reverifyClosableTabs(
  tabs: readonly chrome.tabs.Tab[],
  initialSkippedProtected: number,
): Promise<{ verified: chrome.tabs.Tab[]; skippedProtected: number }> {
  const { protectedTabs } = await getTaxonomy();
  const verified: chrome.tabs.Tab[] = [];
  let skippedProtected = initialSkippedProtected;
  for (const tab of tabs) {
    if (typeof tab.id !== 'number') continue;
    try {
      const live = await chrome.tabs.get(tab.id);
      if (isTabProtected(live, protectedTabs)) skippedProtected += 1;
      else verified.push(live);
    } catch { /* ignore already-closed tab */ }
  }
  return { verified, skippedProtected };
}

async function commitCloseMutation(
  windowId: number,
  saveBookmarks: boolean,
  undoLabel: string,
  previousProvenance: Awaited<ReturnType<typeof getProvenance>>,
  tree: VirtualTreeState,
  c: CloseCandidates,
  closableIds: readonly number[],
  folderIds: string[] | undefined,
): Promise<void> {
  try {
    await pushUndoSnapshot({
      kind: saveBookmarks ? 'wave2-save-close' : 'wave2-close-group',
      label: undoLabel, createdAt: new Date().toISOString(), tabs: [],
      previousProvenance, previousVirtualTree: cloneVirtualTree(tree), closedTabs: buildClosedTabRecords(c),
      ...(folderIds ? { createdBookmarkFolderIds: folderIds, createdBookmarkTitle: c.targetTitle } : {}),
    });
    const closedSet = new Set(closableIds);
    await mutateVirtualTree((latest) => {
      const win = latest.windows[String(windowId)];
      if (win) {
        for (const id of closableIds) delete win.assignments[String(id)];
        pruneEmptySubgroups(win);
        win.updatedAt = new Date().toISOString();
      }
      latest.detachedTabIds = latest.detachedTabIds.filter((id) => !closedSet.has(id));
    });
  } catch (err) {
    if (folderIds?.length) await removeBookmarkFolders(folderIds);
    throw err;
  }
}

async function executeCloseGroup(
  windowId: number, categoryKey: string, subgroupId: string | null, saveBookmarks: boolean,
): Promise<CloseGroupResult> {
  const lockToken = await acquireMutationLock();
  if (!lockToken) throw new Error(LOCK_BUSY_ERROR);
  try {
    const [taxonomy, tree, previousProvenance, liveTabs] = await Promise.all([
      getTaxonomy(), getVirtualTree(), getProvenance(), chrome.tabs.query({ windowId }),
    ]);
    let c = collectCloseCandidates(
      windowId, categoryKey, subgroupId, tree, taxonomy.categories, taxonomy.protectedTabs, liveTabs,
    );
    if (c.closable.length === 0) return { closedCount: 0, skippedProtected: c.skippedProtected, undoLabel: '' };

    let folderIds: string[] | undefined;
    if (saveBookmarks) {
      const saved = await saveBookmarksBeforeClose(c, subgroupId);
      if (saved.savedCount === 0 || saved.folderIds.length === 0) {
        if (saved.folderIds.length > 0) await removeBookmarkFolders(saved.folderIds);
        throw new Error('Could not save bookmarks; tabs left open.');
      }
      const savedClosable = filterClosableBySavedUrls(c.closable, saved.savedUrls);
      if (savedClosable.length === 0) {
        await removeBookmarkFolders(saved.folderIds);
        throw new Error('Could not save bookmarks; tabs left open.');
      }
      folderIds = saved.folderIds;
      c = { ...c, closable: savedClosable };
    }

    const { verified, skippedProtected } = await reverifyClosableTabs(c.closable, c.skippedProtected);
    c = { ...c, closable: verified, skippedProtected };
    if (c.closable.length === 0) {
      if (folderIds?.length) await removeBookmarkFolders(folderIds);
      return { closedCount: 0, skippedProtected: c.skippedProtected, undoLabel: '' };
    }

    const closableIds = c.closable.map((t) => t.id!);
    const undoLabel = `${saveBookmarks ? 'Saved & closed' : 'Closed'} ${c.targetTitle} (${closableIds.length} ${closableIds.length === 1 ? 'tab' : 'tabs'})`;
    await commitCloseMutation(windowId, saveBookmarks, undoLabel, previousProvenance, tree, c, closableIds, folderIds);
    await removeTabsSafe(closableIds);
    await scheduleDeviceSync();
    return {
      closedCount: closableIds.length, skippedProtected: c.skippedProtected,
      ...(folderIds ? { bookmarkFolderIds: folderIds } : {}), undoLabel,
    };
  } finally {
    await releaseMutationLock(lockToken);
  }
}

/** Closes unprotected tabs in a virtual category or subgroup and records a reopenable Undo snapshot. */
export const closeVirtualGroup = (windowId: number, categoryKey: string, subgroupId: string | null): Promise<CloseGroupResult> =>
  executeCloseGroup(windowId, categoryKey, subgroupId, false);

/** Bookmarks unprotected tabs first, then closes them and records a reversible Undo snapshot. */
export const saveAndCloseVirtualGroup = (windowId: number, categoryKey: string, subgroupId: string | null): Promise<CloseGroupResult> =>
  executeCloseGroup(windowId, categoryKey, subgroupId, true);

const BLANK_URLS = new Set(['', 'about:blank', 'chrome://newtab', 'chrome://newtab/', 'edge://newtab', 'edge://newtab/']);
const isBlankNewTabUrl = (url: string): boolean => BLANK_URLS.has(url.trim().toLowerCase());

const truncateUndoTitle = (title: string): string => { const c = title.replace(/\s+/g, ' ').trim(); return c.length <= 28 ? c : `${c.slice(0, 27).trimEnd()}…`; };

/** Closes a single unprotected tab, cleans virtual-tree state, and pushes a reopenable Undo snapshot for non-blank tabs. */
export async function closeSingleTab(windowId: number, tabId: number): Promise<CloseGroupResult> {
  const lockToken = await acquireMutationLock();
  if (!lockToken) throw new Error(LOCK_BUSY_ERROR);
  try {
    const [tab, taxonomy, previousProvenance, prevTree] = await Promise.all([
      chrome.tabs.get(tabId).catch(() => undefined), getTaxonomy(), getProvenance(), getVirtualTree(),
    ]);
    if (!tab || typeof tab.id !== 'number' || tab.windowId !== windowId) return { closedCount: 0, skippedProtected: 0, undoLabel: '' };
    if (isTabProtected(tab, taxonomy.protectedTabs)) return { closedCount: 0, skippedProtected: 1, undoLabel: '' };
    const rawUrl = tab.url ?? '';
    const url = !isBlankNewTabUrl(rawUrl) ? rawUrl : (tab.pendingUrl || rawUrl);
    const win = prevTree.windows[String(tab.windowId)];
    const assignment = win?.assignments[String(tabId)];
    const subgroup = assignment?.subgroupId && win?.subgroups[assignment.subgroupId] ? { ...win.subgroups[assignment.subgroupId]! } : null;
    try { await chrome.tabs.remove(tabId); } catch { return { closedCount: 0, skippedProtected: 0, undoLabel: '' }; }

    const displayTitle = tab.title?.trim() || redactUrl(url).sanitizedUrl;
    const undoLabel = isBlankNewTabUrl(url) ? '' : `Closed "${truncateUndoTitle(displayTitle)}"`;
    if (undoLabel) {
      await pushUndoSnapshot({
        kind: 'wave2-close-tab', label: undoLabel, createdAt: new Date().toISOString(),
        tabs: [], previousProvenance, previousVirtualTree: prevTree,
        closedTabs: [{
          url, title: displayTitle || 'Tab', windowId: tab.windowId, index: tab.index,
          pinned: Boolean(tab.pinned), categoryKey: assignment?.categoryKey ?? null, assignedBy: assignment?.assignedBy ?? 'user', subgroup,
        }],
      });
    }
    await mutateVirtualTree((latest) => {
      const w = latest.windows[String(tab.windowId)];
      if (w) {
        delete w.assignments[String(tabId)];
        pruneEmptySubgroups(w);
        w.updatedAt = new Date().toISOString();
      }
      latest.detachedTabIds = latest.detachedTabIds.filter((id) => id !== tabId);
    });
    await scheduleDeviceSync();
    return { closedCount: 1, skippedProtected: 0, undoLabel };
  } finally {
    await releaseMutationLock(lockToken);
  }
}

async function resolveReopenWindowId(origWinId: number, cache: Map<number, number | undefined>): Promise<number | undefined> {
  if (cache.has(origWinId)) return cache.get(origWinId);
  try {
    const win = await chrome.windows.get(origWinId);
    if (typeof win.id === 'number') { cache.set(origWinId, win.id); return win.id; }
  } catch { /* original window closed */ }
  try {
    const focused = await chrome.windows.getLastFocused();
    if (typeof focused.id === 'number') { cache.set(origWinId, focused.id); return focused.id; }
  } catch { /* fall through */ }
  const fallbackId = (await chrome.windows.getAll({ windowTypes: ['normal'] }))[0]?.id;
  cache.set(origWinId, fallbackId);
  return fallbackId;
}

async function reopenClosedTab(rec: ClosedTabUndoRecord, targetWinId: number | undefined): Promise<chrome.tabs.Tab | null> {
  if (!rec.url) return null;
  const props: chrome.tabs.CreateProperties = {
    ...(targetWinId !== undefined ? { windowId: targetWinId } : {}),
    url: rec.url, index: rec.index, active: false, pinned: rec.pinned,
  };
  try { return await chrome.tabs.create(props); } catch {
    try {
      const { index: _ignored, ...withoutIndex } = props;
      return await chrome.tabs.create(withoutIndex);
    } catch { return null; }
  }
}

function resolveRestoredSubgroupId(
  win: ReturnType<typeof ensureWindowState>,
  sub: VirtualSubgroup,
  subgroupIdMap: Map<string, string>,
): string {
  const key = `${win.windowId}:${sub.subgroupId}`;
  const cached = subgroupIdMap.get(key);
  if (cached) return cached;
  const existing = win.subgroups[sub.subgroupId];
  let resolvedId: string;
  if (existing && existing.parentCategoryKey === sub.parentCategoryKey && existing.title === sub.title) {
    resolvedId = existing.subgroupId;
  } else {
    const baseId = !existing ? sub.subgroupId : (globalThis.crypto?.randomUUID?.() ?? `${sub.subgroupId}-${Date.now()}`);
    resolvedId = baseId;
    let suffix = 1;
    while (win.subgroups[resolvedId]) {
      resolvedId = `${baseId}-r${suffix++}`;
    }
    win.subgroups[resolvedId] = { ...sub, subgroupId: resolvedId };
  }
  subgroupIdMap.set(key, resolvedId);
  return resolvedId;
}

async function restoreReopenedTabsInTree(
  reopened: Array<{ rec: ClosedTabUndoRecord; tab: chrome.tabs.Tab }>,
): Promise<{ updatedTree: VirtualTreeState; touchedWindows: Set<number> }> {
  const touchedWindows = new Set<number>();
  const subgroupIdMap = new Map<string, string>();
  const nowIso = new Date().toISOString();
  const updatedTree = await mutateVirtualTree((tree) => {
    for (const { rec, tab } of reopened) {
      if (typeof tab.id !== 'number') continue;
      touchedWindows.add(tab.windowId);
      if (!rec.categoryKey) continue;
      const win = ensureWindowState(tree, tab.windowId);
      const subgroupId = rec.subgroup ? resolveRestoredSubgroupId(win, rec.subgroup, subgroupIdMap) : null;
      win.assignments[String(tab.id)] = {
        tabId: tab.id, windowId: tab.windowId, categoryKey: rec.categoryKey,
        subgroupId, assignedBy: rec.assignedBy ?? 'user', updatedAt: nowIso,
      };
      win.updatedAt = nowIso;
    }
    return cloneVirtualTree(tree);
  });
  return { updatedTree, touchedWindows };
}

async function undoClosedTabsSnapshot(snapshot: UndoSnapshot): Promise<Omit<UndoActionResult, 'remainingSteps'>> {
  const closedTabs = [...(snapshot.closedTabs ?? [])].sort((a, b) => a.windowId - b.windowId || a.index - b.index);
  const winCache = new Map<number, number | undefined>();
  const reopened: Array<{ rec: ClosedTabUndoRecord; tab: chrome.tabs.Tab }> = [];
  const failedRecords: ClosedTabUndoRecord[] = [];
  for (const rec of closedTabs) {
    const created = await reopenClosedTab(rec, await resolveReopenWindowId(rec.windowId, winCache));
    if (created && typeof created.id === 'number') reopened.push({ rec, tab: created });
    else failedRecords.push(rec);
  }
  if (reopened.length === 0 && failedRecords.length > 0) {
    return { label: `Could not reopen ${failedRecords.length} tab(s)`, restoredTabs: 0, skippedClosedTabs: failedRecords.length, removedBookmarkFolders: 0 };
  }
  const { updatedTree, touchedWindows } = await restoreReopenedTabsInTree(reopened);
  const allRestored = closedTabs.length === 0 || (reopened.length === closedTabs.length && failedRecords.length === 0);
  const folderIds = Array.from(new Set((snapshot.createdBookmarkFolderIds ?? []).filter(Boolean)));
  let removedBookmarkFolders = 0;
  if (allRestored && folderIds.length > 0) { await removeBookmarkFolders(folderIds); removedBookmarkFolders = folderIds.length; }
  if (touchedWindows.size > 0) {
    const taxonomy = await getTaxonomy();
    const categoryOrder = taxonomy.categories.map((c) => c.categoryKey);
    for (const winId of touchedWindows) await sortWindowTabsContiguously(winId, updatedTree, categoryOrder, taxonomy.protectedTabs);
  }
  if (allRestored) {
    await replaceProvenance(snapshot.previousProvenance);
    await popUndoSnapshot();
  } else if (reopened.length > 0 && failedRecords.length > 0) {
    await replaceTopUndoSnapshot({ ...snapshot, closedTabs: failedRecords });
  }
  await scheduleDeviceSync();
  return { label: snapshot.label ?? 'Restored closed tabs', restoredTabs: reopened.length, skippedClosedTabs: failedRecords.length, removedBookmarkFolders };
}

async function undoVirtualTreeSnapshot(snapshot: UndoSnapshot): Promise<Omit<UndoActionResult, 'remainingSteps'>> {
  const liveTabs = await chrome.tabs.query({});
  if (snapshot.previousCategoryOrder && snapshot.previousCategoryOrder.length > 0) {
    await restoreCategoryOrder(snapshot.previousCategoryOrder);
  }
  const taxonomy = await getTaxonomy();
  if (snapshot.previousVirtualTree) {
    const prevTree = snapshot.previousVirtualTree;
    await mutateVirtualTree((latest) => {
      const reconciled = reconcilePreviousTree(prevTree, liveTabs);
      latest.schemaVersion = reconciled.schemaVersion;
      latest.windows = reconciled.windows;
      latest.detachedTabIds = reconciled.detachedTabIds;
    });
  }
  const { restoredTabs, skippedClosedTabs } = await restoreTabIndices(snapshot.tabs, liveTabs, taxonomy.protectedTabs);
  await replaceProvenance(snapshot.previousProvenance);
  await popUndoSnapshot();
  await scheduleDeviceSync();
  return { label: snapshot.label ?? 'Undid virtual tree change', restoredTabs, skippedClosedTabs, removedBookmarkFolders: 0 };
}

async function undoBookmarkEditSnapshot(snapshot: UndoSnapshot): Promise<UndoActionResult> {
  const bu = snapshot.bookmarkUndo;
  const build = (label: string, count: number, rem: number, failed: number, removed = 0, reason?: string, ok = true): UndoActionResult => ({
    ...(ok ? {} : { ok: false }), label, restoredTabs: count, restoredCount: count, remainingSteps: rem, skippedClosedTabs: failed,
    removedBookmarkFolders: removed, isBookmarkAction: true, ...(reason ? { reason } : {}),
    ...(failed > 0 ? { notice: `Could not restore ${failed} bookmark item(s)` } : {}),
  });
  const failNoPop = async (failed: number, removed: number, reason?: string) =>
    build(`Could not restore ${failed} bookmark item(s)`, 0, (await peekUndoStack()).length, failed, removed, reason, false);
  if (!bu) { await popUndoSnapshot(); return build(snapshot.label ?? 'Undid bookmark edit', 0, (await peekUndoStack()).length, 0); }
  const api = getBookmarksApi();
  if (bu.reason === 'delete-saved-bundle' && bu.rootNodes.length > 0) {
    const { restoredCount, failedCount } = await restoreBookmarkSubtreeExact(api, bu.rootNodes);
    if (failedCount > 0 && restoredCount === 0) return failNoPop(failedCount, 0, bu.reason);
    await popUndoSnapshot();
    return build(snapshot.label ?? 'Restored saved bundle', restoredCount, (await peekUndoStack()).length, failedCount, 0, bu.reason);
  }
  if (bu.restoredBundleBackup) {
    const b = bu.restoredBundleBackup;
    const categoryLabel = (await getTaxonomy()).categories.find((c) => c.categoryKey === b.categoryKey)?.label || b.categoryKey;
    const tabs = [...b.items].sort((a, x) => a.originalIndex - x.originalIndex).map((it) => ({ title: it.title, url: it.url }));
    const res = await restoreBundleItemsToFolder({ categoryLabel, bundleTitle: b.folderTitle, tabs });
    let failed = res.failedTabs.length;
    if (api && res.folderId && b.parentId && b.index >= 0) {
      try { await api.move(res.folderId, { parentId: b.parentId, index: b.index }); } catch { failed += 1; }
    }
    if (failed > 0 && res.restoredCount === 0) return failNoPop(failed, 0, bu.reason);
    await popUndoSnapshot();
    return build(snapshot.label ?? `Restored "${b.folderTitle}"`, res.restoredCount, (await peekUndoStack()).length, failed, 0, bu.reason);
  }
  const res = await restoreBookmarkEditUndo(bu);
  const removedFolders = res.removedFolders ?? 0, removedBookmarks = (res as { removedBookmarks?: number }).removedBookmarks ?? 0;
  let count = res.restoredCount + removedFolders + removedBookmarks, failed = res.failedCount;
  if (api && bu.reason === 'update-bookmark') {
    for (const r of bu.rootNodes) {
      if (r.url === undefined) continue;
      let live: chrome.bookmarks.BookmarkTreeNode | undefined;
      try { [live] = await api.get(r.id); } catch { if (res.restoredCount === 0) failed += 1; continue; }
      if (live && live.url !== r.url) {
        try { await api.update(r.id, { url: r.url }); count = Math.max(count, 1); } catch { failed += 1; }
      }
    }
  }
  if (api && bu.moveMeta) {
    const m = bu.moveMeta;
    let live: chrome.bookmarks.BookmarkTreeNode | undefined;
    try { [live] = await api.get(m.bookmarkId); } catch { if (res.restoredCount === 0) failed += 1; }
    if (live && (live.parentId !== m.previousParentId || (typeof live.index === 'number' && live.index !== m.previousIndex))) {
      const rawIdx = computeBookmarkUndoMoveIndex(live.index ?? m.newIndex, m.previousIndex, live.parentId === m.previousParentId, true);
      try {
        const siblingCount = (await api.getChildren(m.previousParentId)).length;
        await api.move(m.bookmarkId, { parentId: m.previousParentId, index: Math.min(Math.max(0, rawIdx), siblingCount) });
        count = Math.max(count, 1);
      } catch { failed += 1; }
    }
  }
  if (failed > 0 && count === 0) return failNoPop(failed, removedFolders, bu.reason);
  await popUndoSnapshot();
  return build(snapshot.label ?? 'Undid bookmark edit', count, (await peekUndoStack()).length, failed, removedFolders, bu.reason);
}

/** Reverses the newest Undo snapshot (Wave 1 native grouping, Wave 2 virtual tree / close / save-close, or Wave 4 bookmark open). */
export async function undoLastAction(): Promise<UndoActionResult> {
  const lockToken = await acquireMutationLock();
  if (!lockToken) throw new Error(LOCK_BUSY_ERROR);
  try {
    const stack = await peekUndoStack();
    const snapshot = stack[stack.length - 1] ?? null;
    if (!snapshot) return { label: '', restoredTabs: 0, remainingSteps: 0, skippedClosedTabs: 0, removedBookmarkFolders: 0 };
    if (snapshot.kind === 'wave1-group') {
      const res = await undoLastGrouping(lockToken);
      return { label: snapshot.label ?? 'Restored previous grouping', restoredTabs: res.restoredTabs, remainingSteps: res.remainingSteps, skippedClosedTabs: res.skippedClosedTabs, removedBookmarkFolders: 0 };
    }
    if (snapshot.kind === 'wave4-open-bookmarks') {
      return await undoOpenedTabsSnapshot(snapshot);
    }
    if (snapshot.kind === 'wave5-bookmark-edit') {
      return await undoBookmarkEditSnapshot(snapshot);
    }
    if (snapshot.kind === 'wave7-mobile-push' || snapshot.kind === 'wave7-mobile-dissolve') {
      const res = await restoreMobileGroupUndo(snapshot);
      await popUndoSnapshot();
      return { ...res, remainingSteps: (await peekUndoStack()).length };
    }
    const summary = snapshot.kind === 'wave2-close-group' || snapshot.kind === 'wave2-save-close' || snapshot.kind === 'wave2-close-tab'
      ? await undoClosedTabsSnapshot(snapshot)
      : await undoVirtualTreeSnapshot(snapshot);
    return { ...summary, remainingSteps: (await peekUndoStack()).length };
  } finally {
    await releaseMutationLock(lockToken);
  }
}

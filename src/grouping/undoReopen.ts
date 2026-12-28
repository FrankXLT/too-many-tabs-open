import type { ClosedTabUndoRecord, CloseGroupResult, ProtectedConfig, UndoSnapshot, VirtualSubgroup, VirtualTabAssignment, VirtualTreeState } from '../models/types';
import {
  acquireMutationLock, getProvenance, getTaxonomy, peekUndoStack, popUndoSnapshot, pushUndoSnapshot, releaseMutationLock, replaceProvenance, replaceTopUndoSnapshot,
} from '../storage/localStore';
import {
  cloneVirtualTree, computeContiguousTabOrder, ensureWindowState, getVirtualTree, mutateVirtualTree, pruneEmptySubgroups,
} from '../storage/virtualTreeStore';
import { scheduleDeviceSync } from '../storage/syncStore';
import { removeBookmarkFolders, saveCategoryWithSubgroups, saveTabsAsBundle, type SaveTabInput } from '../bookmarks/bookmarkStore';
import { redactUrl } from '../utils/urlUtils';
import { isTabProtected, undoLastGrouping } from './groupExecutor';

const LOCK_BUSY_ERROR = 'Another tab operation is already in progress. Try again in a moment.';

export interface UndoActionResult {
  label: string; restoredTabs: number; remainingSteps: number; skippedClosedTabs: number; removedBookmarkFolders: number;
}

interface CloseCandidates {
  targetTitle: string; categoryLabel: string; targetSubgroup: VirtualSubgroup | null;
  closable: chrome.tabs.Tab[]; skippedProtected: number;
  assignmentsByTabId: Map<number, VirtualTabAssignment>; subgroupsById: Record<string, VirtualSubgroup>;
}

/** Sorts unpinned tabs in `windowId` contiguously by virtual category/subgroup order without `chrome.tabs.group`. */
export async function sortWindowTabsContiguously(
  windowId: number,
  tree: VirtualTreeState,
  categoryOrder: readonly string[],
  protectedTabs?: ProtectedConfig,
): Promise<void> {
  const liveTabs = await chrome.tabs.query({ windowId });
  const pinnedCount = liveTabs.filter((tab) => tab.pinned === true).length;
  const protectedIds = protectedTabs
    ? new Set(liveTabs.filter((t) => !t.pinned && typeof t.id === 'number' && isTabProtected(t, protectedTabs)).map((t) => t.id!))
    : undefined;
  const orderedIds = computeContiguousTabOrder(liveTabs, tree.windows[String(windowId)], categoryOrder, protectedIds);
  if (orderedIds.length === 0) return;
  try {
    await chrome.tabs.move(orderedIds, { index: pinnedCount });
  } catch {
    for (let i = 0; i < orderedIds.length; i += 1) {
      const tabId = orderedIds[i];
      if (tabId !== undefined) {
        try { await chrome.tabs.move(tabId, { index: pinnedCount + i }); } catch { /* ignore vanished tab */ }
      }
    }
  }
}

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

async function removeTabsSafe(tabIds: readonly number[]): Promise<void> {
  if (tabIds.length === 0) return;
  try {
    await chrome.tabs.remove([...tabIds]);
  } catch {
    for (const id of tabIds) {
      try { await chrome.tabs.remove(id); } catch { /* ignore already-closed tab */ }
    }
  }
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

function reconcilePreviousTree(prevTree: VirtualTreeState, liveTabs: readonly chrome.tabs.Tab[]): VirtualTreeState {
  const restored = cloneVirtualTree(prevTree);
  const liveTabWin = new Map<number, number>();
  const liveWins = new Set<number>();
  for (const tab of liveTabs) {
    liveWins.add(tab.windowId);
    if (typeof tab.id === 'number') liveTabWin.set(tab.id, tab.windowId);
  }
  for (const [winKey, win] of Object.entries(restored.windows)) {
    for (const [tabKey, a] of Object.entries(win.assignments)) {
      if (liveTabWin.get(a.tabId) !== win.windowId) delete win.assignments[tabKey];
    }
    pruneEmptySubgroups(win);
    if (!liveWins.has(win.windowId) && !Object.keys(win.assignments).length && !Object.keys(win.subgroups).length) delete restored.windows[winKey];
  }
  restored.detachedTabIds = restored.detachedTabIds.filter((id) => liveTabWin.has(id));
  return restored;
}

async function restoreTabIndices(records: UndoSnapshot['tabs'], liveTabs: readonly chrome.tabs.Tab[]): Promise<{ restoredTabs: number; skippedClosedTabs: number }> {
  const liveById = new Map<number, chrome.tabs.Tab>();
  const pinnedByWin = new Map<number, number>();
  for (const tab of liveTabs) {
    if (typeof tab.id === 'number') liveById.set(tab.id, tab);
    if (tab.pinned) pinnedByWin.set(tab.windowId, (pinnedByWin.get(tab.windowId) ?? 0) + 1);
  }
  const byWin = new Map<number, UndoSnapshot['tabs']>();
  let restoredTabs = 0;
  let skippedClosedTabs = 0;
  for (const rec of records) {
    const live = liveById.get(rec.tabId);
    if (!live) { skippedClosedTabs += 1; continue; }
    if (live.pinned) { restoredTabs += 1; continue; }
    byWin.set(rec.windowId, [...(byWin.get(rec.windowId) ?? []), rec]);
  }
  for (const [winId, winRecs] of byWin.entries()) {
    const pinnedCount = pinnedByWin.get(winId) ?? 0;
    for (const rec of [...winRecs].sort((a, b) => a.index - b.index)) {
      try { await chrome.tabs.move(rec.tabId, { windowId: rec.windowId, index: Math.max(pinnedCount, rec.index) }); restoredTabs += 1; } catch { skippedClosedTabs += 1; }
    }
  }
  return { restoredTabs, skippedClosedTabs };
}

async function undoVirtualTreeSnapshot(snapshot: UndoSnapshot): Promise<Omit<UndoActionResult, 'remainingSteps'>> {
  const liveTabs = await chrome.tabs.query({});
  if (snapshot.previousVirtualTree) {
    const prevTree = snapshot.previousVirtualTree;
    await mutateVirtualTree((latest) => {
      const reconciled = reconcilePreviousTree(prevTree, liveTabs);
      latest.schemaVersion = reconciled.schemaVersion;
      latest.windows = reconciled.windows;
      latest.detachedTabIds = reconciled.detachedTabIds;
    });
  }
  const { restoredTabs, skippedClosedTabs } = await restoreTabIndices(snapshot.tabs, liveTabs);
  await replaceProvenance(snapshot.previousProvenance);
  await popUndoSnapshot();
  await scheduleDeviceSync();
  return { label: snapshot.label ?? 'Undid virtual tree change', restoredTabs, skippedClosedTabs, removedBookmarkFolders: 0 };
}

/** Reverses the newest Undo snapshot (Wave 1 native grouping or Wave 2 virtual tree / close / save-close). */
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
    const summary = snapshot.kind === 'wave2-close-group' || snapshot.kind === 'wave2-save-close' || snapshot.kind === 'wave2-close-tab'
      ? await undoClosedTabsSnapshot(snapshot)
      : await undoVirtualTreeSnapshot(snapshot);
    return { ...summary, remainingSteps: (await peekUndoStack()).length };
  } finally {
    await releaseMutationLock(lockToken);
  }
}

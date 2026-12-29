import type { ProtectedConfig, SavedBundleUndoBackup, UndoSnapshot, VirtualTreeState } from '../models/types';
import { getTaxonomy, peekUndoStack, popUndoSnapshot, replaceProvenance, replaceTopUndoSnapshot } from '../storage/localStore';
import { cloneVirtualTree, mutateVirtualTree, pruneEmptySubgroups, reconcileTreeWithTabs } from '../storage/virtualTreeStore';
import { scheduleDeviceSync } from '../storage/syncStore';
import { restoreBundleItemsToFolder } from '../bookmarks/bookmarkStore';
import { isTabProtected } from './groupExecutor';
import type { UndoActionResult } from './undoReopen';

/** Safely closes the given tab IDs and returns the IDs that were actually removed. */
export async function removeTabsSafe(tabIds: readonly number[]): Promise<number[]> {
  if (tabIds.length === 0) return [];
  try {
    await chrome.tabs.remove([...tabIds]);
    return [...tabIds];
  } catch {
    const removed: number[] = [];
    for (const id of tabIds) {
      try {
        await chrome.tabs.remove(id);
        removed.push(id);
      } catch { /* ignore already-closed tab */ }
    }
    return removed;
  }
}

/** Reconciles a captured virtual tree snapshot against currently live Chrome tabs. */
export function reconcilePreviousTree(prevTree: VirtualTreeState, liveTabs: readonly chrome.tabs.Tab[]): VirtualTreeState {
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
    if (!liveWins.has(win.windowId) && !Object.keys(win.assignments).length && !Object.keys(win.subgroups).length) {
      delete restored.windows[winKey];
    }
  }
  restored.detachedTabIds = restored.detachedTabIds.filter((id) => liveTabWin.has(id));
  return restored;
}

/** Best-effort restores pre-existing tab strip indices for non-protected live tabs. */
export async function restoreTabIndices(
  records: UndoSnapshot['tabs'],
  liveTabs: readonly chrome.tabs.Tab[],
  protectedTabs?: ProtectedConfig,
): Promise<{ restoredTabs: number; skippedClosedTabs: number }> {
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
    if (live.pinned || (protectedTabs && isTabProtected(live, protectedTabs))) { restoredTabs += 1; continue; }
    byWin.set(rec.windowId, [...(byWin.get(rec.windowId) ?? []), rec]);
  }
  for (const [winId, winRecs] of byWin.entries()) {
    const pinnedCount = pinnedByWin.get(winId) ?? 0;
    for (const rec of [...winRecs].sort((a, b) => a.index - b.index)) {
      try {
        await chrome.tabs.move(rec.tabId, { windowId: rec.windowId, index: Math.max(pinnedCount, rec.index) });
        restoredTabs += 1;
      } catch {
        skippedClosedTabs += 1;
      }
    }
  }
  return { restoredTabs, skippedClosedTabs };
}

async function restoreBackupBookmarksSafe(
  snapshot: UndoSnapshot,
): Promise<{ notice: string; failedBackup?: SavedBundleUndoBackup }> {
  const backup = snapshot.restoredBundleBackup;
  if (!backup) return { notice: '' };
  try {
    const res = await restoreBundleItemsToFolder(backup);
    if (res.failedTabs.length > 0 || (backup.tabs.length > 0 && !res.folderId)) {
      const remaining = res.failedTabs.length > 0 ? res.failedTabs : backup.tabs;
      const failedBackup: SavedBundleUndoBackup = {
        ...backup,
        ...(res.folderId ? { folderId: res.folderId } : {}),
        tabs: remaining,
      };
      return {
        notice: `Could not restore ${remaining.length} saved bookmark(s)`,
        failedBackup,
      };
    }
    return { notice: '' };
  } catch {
    return { notice: 'Could not restore saved bookmarks', failedBackup: backup };
  }
}

/** Merges a reconciled previous virtual tree with surviving kept-opened tabs, subgroups, and live mobileGroups. */
function buildRestoredVirtualTree(
  prevTree: VirtualTreeState,
  latest: VirtualTreeState,
  remainingLiveTabs: readonly chrome.tabs.Tab[],
  keptOpenedSet: ReadonlySet<number>,
): VirtualTreeState {
  const reconciled = reconcilePreviousTree(prevTree, remainingLiveTabs);
  const liveTabWin = new Map<number, number>();
  const liveWins = new Set<number>();
  for (const tab of remainingLiveTabs) {
    liveWins.add(tab.windowId);
    if (typeof tab.id === 'number') liveTabWin.set(tab.id, tab.windowId);
  }

  for (const [winKey, curWin] of Object.entries(latest.windows)) {
    const keptAssignments = Object.entries(curWin.assignments).filter(
      ([, a]) => keptOpenedSet.has(a.tabId) && liveTabWin.get(a.tabId) === curWin.windowId,
    );
    const hasLiveMobileGroups = Boolean(
      curWin.mobileGroups && Object.keys(curWin.mobileGroups).length > 0 && liveWins.has(curWin.windowId),
    );
    let targetWin = reconciled.windows[winKey];
    if (!targetWin && (keptAssignments.length > 0 || hasLiveMobileGroups)) {
      targetWin = {
        windowId: curWin.windowId,
        subgroups: {},
        collapsedCategories: [...curWin.collapsedCategories],
        assignments: {},
        updatedAt: curWin.updatedAt,
      };
      reconciled.windows[winKey] = targetWin;
    }
    if (!targetWin) continue;

    if (curWin.mobileGroups) {
      targetWin.mobileGroups = { ...curWin.mobileGroups };
    } else {
      delete targetWin.mobileGroups;
    }

    for (const [tabKey, a] of keptAssignments) {
      if (a.subgroupId && curWin.subgroups[a.subgroupId] && !targetWin.subgroups[a.subgroupId]) {
        targetWin.subgroups[a.subgroupId] = { ...curWin.subgroups[a.subgroupId]! };
      }
      targetWin.assignments[tabKey] = {
        ...a,
        subgroupId: a.subgroupId && targetWin.subgroups[a.subgroupId] ? a.subgroupId : null,
      };
    }
  }

  for (const id of latest.detachedTabIds) {
    if (keptOpenedSet.has(id) && liveTabWin.has(id) && !reconciled.detachedTabIds.includes(id)) {
      reconciled.detachedTabIds.push(id);
    }
  }
  return reconciled;
}

/** Reverses a `wave4-open-bookmarks` Undo snapshot by closing newly opened non-protected tabs and restoring state. */
export async function undoOpenedTabsSnapshot(snapshot: UndoSnapshot): Promise<UndoActionResult> {
  const candidateIds = Array.from(
    new Set((snapshot.openedTabIds ?? []).filter((id) => typeof id === 'number' && Number.isFinite(id))),
  );
  if (candidateIds.length === 0 && snapshot.restoredBundleBackup) {
    const { notice, failedBackup } = await restoreBackupBookmarksSafe(snapshot);
    if (!failedBackup) {
      await popUndoSnapshot();
    } else {
      await replaceTopUndoSnapshot({ ...snapshot, restoredBundleBackup: failedBackup });
    }
    const baseLabel = snapshot.label ?? 'Restored saved bookmarks';
    return {
      label: notice ? `${baseLabel} (${notice})` : baseLabel,
      restoredTabs: 0,
      remainingSteps: (await peekUndoStack()).length,
      skippedClosedTabs: 0,
      removedBookmarkFolders: 0,
      closedTabs: 0,
      ...(notice ? { notice } : {}),
    };
  }

  const liveTabs = await chrome.tabs.query({});
  const taxonomy = await getTaxonomy();
  const liveById = new Map<number, chrome.tabs.Tab>();
  for (const tab of liveTabs) {
    if (typeof tab.id === 'number') liveById.set(tab.id, tab);
  }
  const toCloseIds = candidateIds.filter((id) => {
    const live = liveById.get(id);
    return Boolean(live && !live.pinned && !live.audible && !isTabProtected(live, taxonomy.protectedTabs));
  });

  const closedIds = await removeTabsSafe(toCloseIds);
  const closedSet = new Set(closedIds);
  const keptOpenedSet = new Set(candidateIds.filter((id) => !closedSet.has(id)));
  const remainingLiveTabs = liveTabs.filter((t) => typeof t.id !== 'number' || !closedSet.has(t.id));
  const { notice, failedBackup } = await restoreBackupBookmarksSafe(snapshot);

  if (snapshot.previousVirtualTree) {
    const prevTree = snapshot.previousVirtualTree;
    await mutateVirtualTree((latest) => {
      const restored = buildRestoredVirtualTree(prevTree, latest, remainingLiveTabs, keptOpenedSet);
      latest.schemaVersion = restored.schemaVersion;
      latest.windows = restored.windows;
      latest.detachedTabIds = restored.detachedTabIds;
    });
  } else if (closedIds.length > 0) {
    await reconcileTreeWithTabs(remainingLiveTabs);
  }

  if (snapshot.previousVirtualTree !== undefined) {
    await replaceProvenance(snapshot.previousProvenance);
  }
  const { restoredTabs, skippedClosedTabs } = await restoreTabIndices(
    snapshot.tabs,
    remainingLiveTabs,
    taxonomy.protectedTabs,
  );
  const baseLabel = snapshot.label ?? `Closed ${closedIds.length} opened tab(s)`;
  if (!failedBackup) {
    await popUndoSnapshot();
  } else {
    const { previousVirtualTree: _ignoredPrevTree, ...restWithoutPrevTree } = snapshot;
    await replaceTopUndoSnapshot({
      ...restWithoutPrevTree,
      label: `${baseLabel} (retry bookmarks)`,
      tabs: [],
      openedTabIds: [],
      restoredBundleBackup: failedBackup,
    });
  }
  await scheduleDeviceSync();

  return {
    label: notice ? `${baseLabel} (${notice})` : baseLabel,
    restoredTabs,
    remainingSteps: (await peekUndoStack()).length,
    skippedClosedTabs,
    removedBookmarkFolders: 0,
    closedTabs: closedIds.length,
    ...(notice ? { notice } : {}),
  };
}

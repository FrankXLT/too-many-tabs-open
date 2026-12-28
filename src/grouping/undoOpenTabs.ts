import type { ProtectedConfig, UndoSnapshot, VirtualTreeState } from '../models/types';
import { getTaxonomy, peekUndoStack, popUndoSnapshot, replaceProvenance } from '../storage/localStore';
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

async function restoreBackupBookmarksSafe(snapshot: UndoSnapshot): Promise<string> {
  if (!snapshot.restoredBundleBackup) return '';
  try {
    const res = await restoreBundleItemsToFolder(snapshot.restoredBundleBackup);
    if (snapshot.restoredBundleBackup.tabs.length > 0 && !res.folderId) {
      return 'Could not restore saved bookmarks';
    }
    return '';
  } catch {
    return 'Could not restore saved bookmarks';
  }
}

/** Reverses a `wave4-open-bookmarks` Undo snapshot by closing newly opened non-protected tabs and restoring state. */
export async function undoOpenedTabsSnapshot(snapshot: UndoSnapshot): Promise<UndoActionResult> {
  const candidateIds = Array.from(
    new Set((snapshot.openedTabIds ?? []).filter((id) => typeof id === 'number' && Number.isFinite(id))),
  );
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
  const remainingLiveTabs = liveTabs.filter((t) => typeof t.id !== 'number' || !closedSet.has(t.id));
  const notice = await restoreBackupBookmarksSafe(snapshot);

  if (snapshot.previousVirtualTree) {
    const prevTree = snapshot.previousVirtualTree;
    await mutateVirtualTree((latest) => {
      const reconciled = reconcilePreviousTree(prevTree, remainingLiveTabs);
      latest.schemaVersion = reconciled.schemaVersion;
      latest.windows = reconciled.windows;
      latest.detachedTabIds = reconciled.detachedTabIds;
    });
  } else if (closedIds.length > 0) {
    await reconcileTreeWithTabs(remainingLiveTabs);
  }

  await replaceProvenance(snapshot.previousProvenance);
  const { restoredTabs, skippedClosedTabs } = await restoreTabIndices(
    snapshot.tabs,
    remainingLiveTabs,
    taxonomy.protectedTabs,
  );
  if (!notice) await popUndoSnapshot();
  await scheduleDeviceSync();

  const baseLabel = snapshot.label ?? `Closed ${closedIds.length} opened tab(s)`;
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

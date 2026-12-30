import { BOOKMARK_FOLDER_OPEN_MAX, GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN } from '../config/constants';
import type { ClosedTabUndoRecord, ProtectedConfig, VirtualSubgroup, VirtualTreeWindowState } from '../models/types';
import type { Wave7fActionResult } from '../models/wave7fTypes';
import { listDomainRules } from '../storage/domainRuleStore';
import { acquireMutationLock, generateUuid, getProvenance, getTaxonomy, pushUndoSnapshot, releaseMutationLock } from '../storage/localStore';
import { scheduleDeviceSync } from '../storage/syncStore';
import { getScopedCategoryKeys, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { cloneVirtualTree, ensureWindowState, getVirtualTree, markExpectLooseTab, mutateVirtualTree, normalizeSubgroupTitle, pruneEmptySubgroups } from '../storage/virtualTreeStore';
import { resolveBestCategoryForBookmarks } from './bookmarkOps';
import { isTabProtected } from './groupExecutor';
import { parseHttpUrl } from './messageValidators';
import { mobileScopeKey, pushToMobileGroup } from './mobileGroupBridge';
import { sortWindowTabsContiguously } from './reorderOps';
import { removeTabsSafe } from './undoOpenTabs';
import { moveTabToTarget } from './virtualTreeOps';

const LOCK_BUSY_ERROR = 'Another tab operation is already in progress. Try again in a moment.';
const isValidWinId = (id: number): boolean => Number.isInteger(id) && id >= 0;
const trimNonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null);

async function runSafe(fn: () => Promise<Wave7fActionResult>, fallbackMsg: string): Promise<Wave7fActionResult> {
  try { return await fn(); } catch (err) {
    return { ok: false, error: err instanceof Error && err.message.trim() ? err.message : fallbackMsg };
  }
}

async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const token = await acquireMutationLock();
  if (!token) throw new Error(LOCK_BUSY_ERROR);
  try { return await fn(); } finally { await releaseMutationLock(token); }
}

function collectScopedTabs(
  liveTabs: readonly chrome.tabs.Tab[], win: VirtualTreeWindowState | undefined,
  categoryKey: string, subgroupId: string | null, protectedTabs: ProtectedConfig, excludeTabId?: number,
): Array<chrome.tabs.Tab & { id: number }> {
  return [...liveTabs].sort((a, b) => a.index - b.index).filter((t): t is chrome.tabs.Tab & { id: number } => {
    if (typeof t.id !== 'number' || t.id === excludeTabId || isTabProtected(t, protectedTabs)) return false;
    const a = win?.assignments[String(t.id)];
    return Boolean(a && a.categoryKey === categoryKey && (subgroupId === null || a.subgroupId === subgroupId));
  });
}

function resolveBookmarkSubgroup(
  win: VirtualTreeWindowState, categoryKey: string, rawTitle: string, parentLabel: string | undefined, nowIso: string,
): VirtualSubgroup {
  const norm = normalizeSubgroupTitle(rawTitle, parentLabel);
  const clipped = rawTitle.trim().replace(/\s+/g, ' ').slice(0, GROUP_TITLE_MAX_LEN).trim();
  const title = norm.length >= GROUP_TITLE_MIN_LEN ? norm : (clipped.length >= GROUP_TITLE_MIN_LEN ? clipped : 'Bookmarks');
  const existing = Object.values(win.subgroups).find((s) => s.parentCategoryKey === categoryKey && s.title.toLowerCase() === title.toLowerCase());
  if (existing) { existing.collapsed = false; return existing; }
  const created: VirtualSubgroup = { subgroupId: generateUuid(), parentCategoryKey: categoryKey, title, collapsed: false, createdAt: nowIso, origin: 'bookmark' };
  win.subgroups[created.subgroupId] = created;
  return created;
}

function collectSubtreeBookmarks(node: chrome.bookmarks.BookmarkTreeNode, out: Array<{ title: string; url: string }>): void {
  if (Array.isArray(node.children)) { node.children.forEach((child) => collectSubtreeBookmarks(child, out)); return; }
  const url = parseHttpUrl(node.url);
  if (url) out.push({ title: node.title?.trim() || url, url });
}

/** Opens a new active tab in `windowId` (optionally at `insertIndex`) and assigns it in the virtual tree. */
export async function openTabInTarget(
  windowId: number, categoryKey: string | null, subgroupId: string | null, insertIndex?: number,
): Promise<Wave7fActionResult> {
  if (!isValidWinId(windowId)) return { ok: false, error: 'Invalid window ID.' };
  const validIndex = typeof insertIndex === 'number' && Number.isInteger(insertIndex) && insertIndex >= 0 ? insertIndex : undefined;
  const targetCat = trimNonEmpty(categoryKey), targetSub = targetCat !== null ? trimNonEmpty(subgroupId) : null;
  return runSafe(async () => {
    await markExpectLooseTab(windowId);
    const created = await chrome.tabs.create({ windowId, ...(validIndex !== undefined ? { index: validIndex } : {}), active: true });
    if (typeof created.id !== 'number') return { ok: false, error: 'Failed to create tab.' };
    if (targetCat !== null) {
      await moveTabToTarget(windowId, created.id, targetCat, targetSub, validIndex);
    } else {
      const tabId = created.id;
      await mutateVirtualTree((tree) => {
        if (!tree.detachedTabIds.includes(tabId)) tree.detachedTabIds.push(tabId);
        const win = tree.windows[String(windowId)];
        if (win?.assignments[String(tabId)]) { delete win.assignments[String(tabId)]; pruneEmptySubgroups(win); win.updatedAt = new Date().toISOString(); }
      });
    }
    return {
      ok: true, tabId: created.id, windowId,
      ...(typeof created.index === 'number' ? { index: created.index } : {}),
      ...(targetCat ? { categoryKey: targetCat } : {}),
    };
  }, 'Failed to open tab in target.');
}

/** Moves all non-protected open tabs in `windowId` for `categoryKey`/`subgroupId` to a new Chrome window. */
export async function moveGroupToNewWindow(
  windowId: number, categoryKey: string, subgroupId: string | null,
): Promise<Wave7fActionResult> {
  const catKey = trimNonEmpty(categoryKey);
  if (!isValidWinId(windowId) || !catKey) return { ok: false, error: 'Invalid window ID or category key.' };
  const subId = trimNonEmpty(subgroupId);
  return runSafe(() => withLock(async () => {
    const [taxonomy, tree, liveTabs] = await Promise.all([getTaxonomy(), getVirtualTree(), chrome.tabs.query({ windowId })]);
    const tabIds = collectScopedTabs(liveTabs, tree.windows[String(windowId)], catKey, subId, taxonomy.protectedTabs).map((t) => t.id);
    if (tabIds.length === 0) return { ok: false, error: 'No open tabs found in this group.' };
    const newWindowId = (await chrome.windows.create({ tabId: tabIds[0] }))?.id;
    if (typeof newWindowId !== 'number') return { ok: false, error: 'Failed to create new window.' };

    const movedIds = [tabIds[0]!], restIds = tabIds.slice(1);
    if (restIds.length > 0) {
      try { await chrome.tabs.move(restIds, { windowId: newWindowId, index: -1 }); movedIds.push(...restIds); } catch {
        for (const id of restIds) { try { await chrome.tabs.move(id, { windowId: newWindowId, index: -1 }); movedIds.push(id); } catch { /* skip */ } }
      }
    }
    const movedSet = new Set(movedIds);
    await mutateVirtualTree((latest) => {
      const oldWin = latest.windows[String(windowId)], destWin = ensureWindowState(latest, newWindowId), nowIso = new Date().toISOString();
      for (const id of movedIds) {
        const prev = oldWin?.assignments[String(id)];
        if (prev?.subgroupId && oldWin?.subgroups[prev.subgroupId] && !destWin.subgroups[prev.subgroupId]) destWin.subgroups[prev.subgroupId] = { ...oldWin.subgroups[prev.subgroupId]! };
        destWin.assignments[String(id)] = { tabId: id, windowId: newWindowId, categoryKey: prev?.categoryKey ?? catKey, subgroupId: prev?.subgroupId ?? subId, assignedBy: prev?.assignedBy ?? 'user', updatedAt: nowIso };
        if (oldWin) delete oldWin.assignments[String(id)];
      }
      latest.detachedTabIds = latest.detachedTabIds.filter((id) => !movedSet.has(id));
      if (oldWin) {
        pruneEmptySubgroups(oldWin);
        if (oldWin.mobileGroups && !Object.values(oldWin.assignments).some((a) => a.categoryKey === catKey && (subId === null || a.subgroupId === subId))) delete oldWin.mobileGroups[mobileScopeKey(catKey, subId)];
        oldWin.updatedAt = nowIso;
      }
      destWin.updatedAt = nowIso;
    });
    await scheduleDeviceSync().catch(() => undefined);
    return { ok: true, windowId: newWindowId, categoryKey: catKey, openedCount: movedIds.length, message: `Moved ${movedIds.length} ${movedIds.length === 1 ? 'tab' : 'tabs'} to new window.` };
  }), 'Failed to move group to new window.');
}

/** Closes all unprotected tabs in `categoryKey`/`subgroupId` except `tabId`, with Undo restore support. */
export async function closeOtherTabsInGroup(
  windowId: number, tabId: number, categoryKey: string, subgroupId: string | null,
): Promise<Wave7fActionResult> {
  const catKey = trimNonEmpty(categoryKey);
  if (!isValidWinId(windowId) || !Number.isInteger(tabId) || tabId <= 0 || !catKey) return { ok: false, error: 'Invalid window, tab, or category.' };
  const subId = trimNonEmpty(subgroupId);
  return runSafe(() => withLock(async () => {
    const [taxonomy, tree, previousProvenance, liveTabs] = await Promise.all([getTaxonomy(), getVirtualTree(), getProvenance(), chrome.tabs.query({ windowId })]);
    const winState = tree.windows[String(windowId)];
    const closable = collectScopedTabs(liveTabs, winState, catKey, subId, taxonomy.protectedTabs, tabId);
    if (closable.length === 0) return { ok: true, closedCount: 0, message: 'No other closeable tabs in this group.' };

    const closableIds = closable.map((t) => t.id);
    const removedIds = await removeTabsSafe(closableIds);
    if (removedIds.length === 0) return { ok: true, closedCount: 0, message: 'No other closeable tabs in this group.' };

    const removedSet = new Set(removedIds);
    const actualClosed = closable.filter((t) => removedSet.has(t.id));
    const subgroups = winState?.subgroups ?? {};
    const closedTabs: ClosedTabUndoRecord[] = actualClosed.map((t) => {
      const a = winState!.assignments[String(t.id)]!, url = t.url ?? t.pendingUrl ?? '';
      return {
        url, title: t.title?.trim() || url || 'Tab', windowId: t.windowId, index: t.index, pinned: Boolean(t.pinned),
        categoryKey: a.categoryKey, assignedBy: a.assignedBy, subgroup: a.subgroupId && subgroups[a.subgroupId] ? { ...subgroups[a.subgroupId]! } : null,
      };
    });
    const catLabel = taxonomy.categories.find((c) => c.categoryKey === catKey)?.label || catKey;
    const undoLabel = `Closed other tabs in ${subId ? (subgroups[subId]?.title || catLabel) : catLabel} (${actualClosed.length} ${actualClosed.length === 1 ? 'tab' : 'tabs'})`;

    await pushUndoSnapshot({ kind: 'wave2-close-group', label: undoLabel, createdAt: new Date().toISOString(), tabs: [], previousProvenance, previousVirtualTree: cloneVirtualTree(tree), closedTabs });
    await mutateVirtualTree((latest) => {
      const win = latest.windows[String(windowId)];
      if (win) { for (const id of removedIds) delete win.assignments[String(id)]; pruneEmptySubgroups(win); win.updatedAt = new Date().toISOString(); }
      latest.detachedTabIds = latest.detachedTabIds.filter((id) => !removedSet.has(id));
    });
    await scheduleDeviceSync().catch(() => undefined);
    return { ok: true, closedCount: removedIds.length, undoAvailable: true, categoryKey: catKey, message: undoLabel };
  }), 'Failed to close other tabs in group.');
}

/** Recursively opens valid `http(s)` bookmarks from `folderId` in `windowId` and syncs as a Mobile tab group. */
export async function openBookmarkFolderSyncMobile(
  folderId: string, windowId: number, targetCategoryKey?: string | null,
): Promise<Wave7fActionResult> {
  const cleanFolderId = trimNonEmpty(folderId);
  if (!cleanFolderId || !isValidWinId(windowId)) return { ok: false, error: 'Invalid folder or window ID.' };
  if (!chrome.bookmarks?.getSubTree) return { ok: false, error: 'Chrome Bookmarks API is unavailable.' };
  return runSafe(async () => {
    const [root] = await chrome.bookmarks.getSubTree(cleanFolderId);
    if (!root || typeof root.url === 'string') return { ok: false, error: 'Bookmark folder not found.' };
    const collected: Array<{ title: string; url: string }> = [];
    collectSubtreeBookmarks(root, collected);
    const itemsToOpen = collected.slice(0, BOOKMARK_FOLDER_OPEN_MAX);
    if (itemsToOpen.length === 0) return { ok: false, error: 'Bookmark folder has no valid http(s) bookmarks.' };

    const prepared = await withLock(async () => {
      const [taxonomy, domainRules, prevTree, previousProvenance, preTabs] = await Promise.all([
        getTaxonomy(), listDomainRules(), getVirtualTree(), getProvenance(), chrome.tabs.query({ windowId }),
      ]);
      const resolvedTarget = targetCategoryKey ? resolveCategoryKeyAlias(targetCategoryKey) : null;
      const categoryKey = resolvedTarget && getScopedCategoryKeys(taxonomy, 'tabs').has(resolvedTarget)
        ? resolvedTarget : await resolveBestCategoryForBookmarks(itemsToOpen, taxonomy.categories, domainRules);
      const openedTabIds: number[] = [];
      for (const item of itemsToOpen) {
        try { const tab = await chrome.tabs.create({ windowId, url: item.url, active: false }); if (typeof tab.id === 'number') openedTabIds.push(tab.id); } catch { /* skip */ }
      }
      if (openedTabIds.length === 0) throw new Error('Could not open any bookmark tabs.');

      const parentLabel = taxonomy.categories.find((c) => c.categoryKey === categoryKey)?.label;
      const nowIso = new Date().toISOString(), tabIdSet = new Set(openedTabIds);
      let subgroupId = '';
      const savedTree = await mutateVirtualTree((tree) => {
        const win = ensureWindowState(tree, windowId);
        win.collapsedCategories = win.collapsedCategories.filter((k) => k !== categoryKey);
        tree.detachedTabIds = tree.detachedTabIds.filter((id) => !tabIdSet.has(id));
        subgroupId = resolveBookmarkSubgroup(win, categoryKey, root.title || 'Bookmarks', parentLabel, nowIso).subgroupId;
        for (const id of openedTabIds) win.assignments[String(id)] = { tabId: id, windowId, categoryKey, subgroupId, assignedBy: 'bookmark', updatedAt: nowIso };
        win.updatedAt = nowIso;
        return cloneVirtualTree(tree);
      });
      await sortWindowTabsContiguously(windowId, savedTree, taxonomy.categories.map((c) => c.categoryKey), taxonomy.protectedTabs);
      await pushUndoSnapshot({
        kind: 'wave4-open-bookmarks', label: `Open ${root.title || 'Bookmarks'}`, createdAt: nowIso,
        tabs: preTabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number').map((t) => ({
          windowId: t.windowId, tabId: t.id, index: t.index, groupId: t.groupId, title: null, color: null, collapsed: false,
        })),
        previousProvenance, previousVirtualTree: cloneVirtualTree(prevTree), openedTabIds,
      });
      await scheduleDeviceSync().catch(() => undefined);
      return { openedTabIds, categoryKey, subgroupId };
    });

    const openedCount = prepared.openedTabIds.length;
    const countLabel = `${openedCount} ${openedCount === 1 ? 'tab' : 'tabs'}`;
    try {
      const mobile = await pushToMobileGroup({ windowId, categoryKey: prepared.categoryKey, subgroupId: prepared.subgroupId });
      if (!mobile.undoLabel && openedCount > 0) {
        const [taxonomy, liveTabs] = await Promise.all([getTaxonomy(), chrome.tabs.query({ windowId })]);
        const liveById = new Map(liveTabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number').map((t) => [t.id, t]));
        const attachIds = prepared.openedTabIds.filter((id) => {
          const tab = liveById.get(id);
          return Boolean(tab && !isTabProtected(tab, taxonomy.protectedTabs));
        });
        if (attachIds.length === 0) {
          return {
            ok: true, openedCount, mobileGroupId: mobile.groupId, windowId, categoryKey: prepared.categoryKey, undoAvailable: true,
            message: `Opened ${countLabel} (protected tabs were kept outside "${mobile.title}").`,
          };
        }
        try {
          await chrome.tabs.group({ groupId: mobile.groupId, tabIds: attachIds as [number, ...number[]] });
        } catch (attachErr) {
          const reason = attachErr instanceof Error && attachErr.message.trim() ? attachErr.message.trim() : 'unknown error';
          return {
            ok: true, openedCount, mobileGroupId: mobile.groupId, windowId, categoryKey: prepared.categoryKey, undoAvailable: true,
            message: `Opened ${countLabel} (could not attach to "${mobile.title}": ${reason}).`,
          };
        }
      }
      return {
        ok: true, openedCount, mobileGroupId: mobile.groupId, windowId, categoryKey: prepared.categoryKey, undoAvailable: true,
        message: `Opened ${countLabel} and synced "${mobile.title}" to mobile.`,
      };
    } catch (syncErr) {
      const reason = syncErr instanceof Error && syncErr.message.trim() ? syncErr.message.trim() : 'unknown error';
      return {
        ok: true, openedCount, mobileGroupId: null, windowId, categoryKey: prepared.categoryKey, undoAvailable: true,
        message: `Opened ${countLabel} (mobile group sync failed: ${reason}).`,
      };
    }
  }, 'Failed to open bookmark folder and sync mobile group.');
}

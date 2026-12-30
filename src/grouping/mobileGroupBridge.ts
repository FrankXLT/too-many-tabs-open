import { DEFAULT_PROTECTED_TABS, GROUP_TITLE_MAX_LEN, TAB_GROUP_COLORS } from '../config/constants';
import type { ProtectedConfig, TabGroupColor } from '../models/types';
import type { MobileGroupUndoRecord, UndoSnapshot, VirtualTreeWindowState } from '../models/treeTypes';
import type { FocusWindowTabResult, MobileGroupDissolveResult, MobileGroupPushResult, MobileGroupScope } from '../models/wave3Types';
import { acquireMutationLock, getTaxonomy, pushUndoSnapshot, releaseMutationLock } from '../storage/localStore';
import { ensureWindowState, getVirtualTree, mutateVirtualTree } from '../storage/virtualTreeStore';
import { isTabProtected, pickGroupColor } from './groupExecutor';

const VALID_TAB_GROUP_COLORS = new Set<TabGroupColor>(TAB_GROUP_COLORS);
const LOCK_BUSY_ERROR = 'Another tab operation is already in progress. Try again in a moment.';

type MobileUndoRestoreResult = {
  label: string; restoredTabs: number; skippedClosedTabs: number; removedBookmarkFolders: number;
};

const isValidGroupId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

function assertValidWindowId(windowId: number): void {
  if (!Number.isInteger(windowId) || windowId <= 0) throw new Error(`Invalid windowId: ${windowId}`);
}

async function withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  const lockToken = await acquireMutationLock();
  if (!lockToken) throw new Error(LOCK_BUSY_ERROR);
  try { return await fn(); } finally { await releaseMutationLock(lockToken); }
}

function isIgnorableUngroupError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /no (?:tab|group) with id|invalid tab|not in a (?:tab )?group|not found|vanished/i.test(message);
}

/** Builds the canonical per-window `mobileGroups` map key for a category or subgroup scope. */
export function mobileScopeKey(categoryKey: string, subgroupId: string | null): string {
  return subgroupId ? `sub:${subgroupId}` : `cat:${categoryKey}`;
}

/** Returns the live Chrome `tabGroupId` mapped to `scope`, or `null` if not pushed on mobile. */
export function getMobileGroupId(
  win: VirtualTreeWindowState | undefined, categoryKey: string, subgroupId: string | null,
): number | null {
  const groupId = win?.mobileGroups?.[mobileScopeKey(categoryKey, subgroupId)];
  return isValidGroupId(groupId) ? groupId : null;
}

/** Returns `true` iff at least one group in `liveTabGroups` is NOT tracked as an intentional `Mobile` group. */
export function hasNonMobileNativeGroups(
  win: VirtualTreeWindowState | undefined, liveTabGroups: ReadonlyArray<{ id: number }>,
): boolean {
  const mobileGroupIds = new Set<number>();
  if (win?.mobileGroups) {
    for (const groupId of Object.values(win.mobileGroups)) {
      if (isValidGroupId(groupId)) mobileGroupIds.add(groupId);
    }
  }
  return liveTabGroups.some((group) => !mobileGroupIds.has(group.id));
}

function pruneDeadMobileGroupEntries(win: VirtualTreeWindowState, liveGroupIds: Set<number>): boolean {
  if (!win.mobileGroups) return false;
  let mutated = false;
  for (const [scopeKey, groupId] of Object.entries(win.mobileGroups)) {
    if (!isValidGroupId(groupId) || !liveGroupIds.has(groupId)) { delete win.mobileGroups[scopeKey]; mutated = true; }
  }
  return mutated;
}

function findMajorityGroupId(tabs: readonly chrome.tabs.Tab[], liveGroupIds?: Set<number>): number | null {
  if (tabs.length === 0) return null;
  const counts = new Map<number, number>();
  let bestGroupId: number | null = null;
  let bestCount = 0;
  for (const tab of tabs) {
    if (!isValidGroupId(tab.groupId) || (liveGroupIds && !liveGroupIds.has(tab.groupId))) continue;
    const nextCount = (counts.get(tab.groupId) ?? 0) + 1;
    counts.set(tab.groupId, nextCount);
    if (nextCount > bestCount) { bestCount = nextCount; bestGroupId = tab.groupId; }
  }
  return bestGroupId !== null && bestCount * 2 > tabs.length ? bestGroupId : null;
}

/**
 * Rebinds `win.mobileGroups` entries to live Chrome tab groups by strict majority of
 * non-protected member tabs, pruning dead IDs when `liveGroupIds` is provided and never
 * promoting a subgroup's native group up to its parent category.
 */
export function rebindMobileGroupsInWindow(
  win: VirtualTreeWindowState, liveTabs: chrome.tabs.Tab[], liveGroupIds?: Set<number>,
  protectedPolicy: ProtectedConfig = DEFAULT_PROTECTED_TABS,
): boolean {
  let mutated = liveGroupIds ? pruneDeadMobileGroupEntries(win, liveGroupIds) : false;
  if (win.mobileGroups) {
    for (const k of Object.keys(win.mobileGroups)) {
      if (k.startsWith('sub:') && !win.subgroups[k.slice(4)]) {
        delete win.mobileGroups[k]; mutated = true;
      }
    }
  }
  const liveById = new Map<number, chrome.tabs.Tab>();
  for (const tab of liveTabs) if (typeof tab.id === 'number') liveById.set(tab.id, tab);

  const bySubgroup = new Map<string, chrome.tabs.Tab[]>();
  const byCategory = new Map<string, chrome.tabs.Tab[]>();
  const pushBucket = (map: Map<string, chrome.tabs.Tab[]>, key: string, tab: chrome.tabs.Tab) => {
    const list = map.get(key) ?? []; list.push(tab); map.set(key, list);
  };
  for (const a of Object.values(win.assignments)) {
    const tab = liveById.get(a.tabId);
    if (!tab || isTabProtected(tab, protectedPolicy)) continue;
    if (a.subgroupId && win.subgroups[a.subgroupId]) pushBucket(bySubgroup, a.subgroupId, tab);
    else if (a.subgroupId === null) pushBucket(byCategory, a.categoryKey, tab);
  }

  const claimedGroupIds = new Set<number>();
  for (const subId of Object.keys(win.subgroups)) {
    const bestGroupId = findMajorityGroupId(bySubgroup.get(subId) ?? [], liveGroupIds);
    if (bestGroupId === null) continue;
    claimedGroupIds.add(bestGroupId);
    const subKey = `sub:${subId}`;
    win.mobileGroups ??= {};
    if (win.mobileGroups[subKey] !== bestGroupId) { win.mobileGroups[subKey] = bestGroupId; mutated = true; }
    const parentCategoryKey = win.subgroups[subId]!.parentCategoryKey;
    const parentKey = `cat:${parentCategoryKey}`;
    if (
      win.mobileGroups[parentKey] === bestGroupId
      && !(byCategory.get(parentCategoryKey) ?? []).some((t) => t.groupId === bestGroupId)
    ) {
      delete win.mobileGroups[parentKey]; mutated = true;
    }
  }
  for (const [catKey, directMembers] of byCategory.entries()) {
    const bestGroupId = findMajorityGroupId(directMembers, liveGroupIds);
    if (bestGroupId === null || claimedGroupIds.has(bestGroupId)) continue;
    const catScope = `cat:${catKey}`;
    win.mobileGroups ??= {};
    if (win.mobileGroups[catScope] !== bestGroupId) { win.mobileGroups[catScope] = bestGroupId; mutated = true; }
  }
  return mutated;
}

/** Prunes dead `win.mobileGroups` entries and optionally rebinds scopes from live tabs. */
export async function reconcileMobileGroups(
  windowId: number, liveTabGroups: ReadonlyArray<{ id: number }>, liveTabs?: chrome.tabs.Tab[],
): Promise<boolean> {
  const liveIds = new Set(liveTabGroups.map((group) => group.id));
  const protectedPolicy = liveTabs ? (await getTaxonomy()).protectedTabs : undefined;
  return mutateVirtualTree((tree) => {
    const win = tree.windows[String(windowId)];
    if (!win) return false;
    const mutated = liveTabs
      ? rebindMobileGroupsInWindow(win, liveTabs, liveIds, protectedPolicy)
      : pruneDeadMobileGroupEntries(win, liveIds);
    if (mutated) win.updatedAt = new Date().toISOString();
    return mutated;
  });
}

function collectScopedTabIds(
  liveTabs: chrome.tabs.Tab[], win: VirtualTreeWindowState | undefined, scope: MobileGroupScope, protectedPolicy: ProtectedConfig,
): number[] {
  if (!win) return [];
  const tabIds: number[] = [];
  for (const tab of [...liveTabs].sort((a, b) => a.index - b.index)) {
    if (typeof tab.id !== 'number' || isTabProtected(tab, protectedPolicy)) continue;
    const a = win.assignments[String(tab.id)];
    if (!a || a.categoryKey !== scope.categoryKey) continue;
    if (scope.subgroupId !== null && a.subgroupId !== scope.subgroupId) continue;
    tabIds.push(tab.id);
  }
  return tabIds;
}

function resolveGroupTitle(
  scope: MobileGroupScope, win: VirtualTreeWindowState | undefined, categoryLabel: string | undefined,
): string {
  const subgroupTitle = scope.subgroupId ? win?.subgroups[scope.subgroupId]?.title?.trim() : undefined;
  const rawTitle = subgroupTitle || categoryLabel?.trim() || scope.categoryKey;
  return rawTitle.slice(0, GROUP_TITLE_MAX_LEN).trim() || scope.categoryKey.slice(0, GROUP_TITLE_MAX_LEN);
}

async function recordMobileGroup(scope: MobileGroupScope, scopeKey: string, groupId: number): Promise<void> {
  await mutateVirtualTree((nextTree) => {
    const targetWin = ensureWindowState(nextTree, scope.windowId);
    targetWin.mobileGroups ??= {};
    if (scope.subgroupId === null) {
      for (const k of Object.keys(targetWin.mobileGroups)) {
        if (k.startsWith('sub:') && targetWin.subgroups[k.slice(4)]?.parentCategoryKey === scope.categoryKey) {
          delete targetWin.mobileGroups[k];
        }
      }
    }
    targetWin.mobileGroups[scopeKey] = groupId;
    targetWin.updatedAt = new Date().toISOString();
  });
}

async function createAndLabelNativeGroup(
  windowId: number, tabIds: [number, ...number[]], title: string, color: TabGroupColor,
  onOrphaned?: (groupId: number) => Promise<void>,
): Promise<number> {
  const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
  try {
    await chrome.tabGroups.update(groupId, { title, color, collapsed: true });
    return groupId;
  } catch (updateErr) {
    let ungrouped = false;
    try { await chrome.tabs.ungroup(tabIds); ungrouped = true; } catch { ungrouped = false; }
    if (!ungrouped && onOrphaned) await onOrphaned(groupId);
    throw updateErr;
  }
}

async function ungroupTabsSafe(tabIds: number[]): Promise<number> {
  const [firstTabId, ...restTabIds] = tabIds;
  if (firstTabId === undefined) return 0;
  try {
    await chrome.tabs.ungroup([firstTabId, ...restTabIds]);
    return tabIds.length;
  } catch (err) {
    if (!isIgnorableUngroupError(err)) throw err;
    if (restTabIds.length === 0) return 0;
    let ungrouped = 0;
    for (const tabId of tabIds) {
      try {
        await chrome.tabs.ungroup([tabId]);
        ungrouped += 1;
      } catch (singleErr) {
        if (!isIgnorableUngroupError(singleErr)) throw singleErr;
      }
    }
    return ungrouped;
  }
}

async function pushMobileUndo(
  kind: 'wave7-mobile-push' | 'wave7-mobile-dissolve', label: string, mobileUndo: MobileGroupUndoRecord,
): Promise<void> {
  await pushUndoSnapshot({
    kind, label, createdAt: new Date().toISOString(), tabs: [], previousProvenance: {}, mobileUndo,
  });
}

/**
 * Wraps eligible non-protected open tabs for a virtual category or subgroup into a
 * collapsed Chrome native tab group (for Android/mobile tab-strip sync) and records its `groupId`.
 */
export async function pushToMobileGroup(scope: MobileGroupScope): Promise<MobileGroupPushResult> {
  assertValidWindowId(scope.windowId);
  return withMutationLock(async () => {
    const [taxonomy, tree, liveTabs, liveTabGroups] = await Promise.all([
      getTaxonomy(), getVirtualTree(),
      chrome.tabs.query({ windowId: scope.windowId }),
      chrome.tabGroups.query({ windowId: scope.windowId }),
    ]);

    const win = tree.windows[String(scope.windowId)];
    const scopeKey = mobileScopeKey(scope.categoryKey, scope.subgroupId);
    const tabIds = collectScopedTabIds(liveTabs, win, scope, taxonomy.protectedTabs);
    const category = taxonomy.categories.find((entry) => entry.categoryKey === scope.categoryKey);
    const title = resolveGroupTitle(scope, win, category?.label);

    const existingId = win?.mobileGroups?.[scopeKey];
    if (isValidGroupId(existingId) && liveTabGroups.some((group) => group.id === existingId)) {
      return { groupId: existingId, tabCount: tabIds.length, scopeKey, title };
    }

    const [firstTabId, ...restTabIds] = tabIds;
    if (firstTabId === undefined) {
      throw new Error(`No eligible non-protected open tabs found for "${scope.subgroupId ?? scope.categoryKey}".`);
    }

    const knownColor = category && VALID_TAB_GROUP_COLORS.has(category.color) ? category.color : undefined;
    const color = pickGroupColor(scope.categoryKey, knownColor, undefined);
    const groupId = await createAndLabelNativeGroup(
      scope.windowId, [firstTabId, ...restTabIds], title, color,
      (orphanId) => recordMobileGroup(scope, scopeKey, orphanId),
    );

    await recordMobileGroup(scope, scopeKey, groupId);
    await pushMobileUndo('wave7-mobile-push', `Sync "${title}" to Mobile`, {
      action: 'push', windowId: scope.windowId, categoryKey: scope.categoryKey, subgroupId: scope.subgroupId,
      scopeKey, groupId, title, color, tabIds,
    });
    return { groupId, tabCount: tabIds.length, scopeKey, title, undoLabel: `Synced "${title}" to Mobile` };
  });
}

function collectDissolveTargetTabs(
  liveTabs: chrome.tabs.Tab[], win: VirtualTreeWindowState | undefined, scope: MobileGroupScope,
  recordedGroupId: unknown, protectedPolicy: ProtectedConfig = DEFAULT_PROTECTED_TABS,
): { tabIds: number[]; primaryGroupId: number; ungroupedGroupIds: Set<number> } {
  const seen = new Set<number>();
  const tabIds: number[] = [];
  const groupCounts = new Map<number, number>();
  const ungroupedGroupIds = new Set<number>();
  if (isValidGroupId(recordedGroupId)) ungroupedGroupIds.add(recordedGroupId);

  for (const tab of [...liveTabs].sort((a, b) => a.index - b.index)) {
    if (typeof tab.id !== 'number' || !Number.isInteger(tab.id) || tab.id < 0 || seen.has(tab.id)) continue;
    const matchesRecorded = isValidGroupId(recordedGroupId) && tab.groupId === recordedGroupId;
    const a = win?.assignments[String(tab.id)];
    const matchesScope = Boolean(
      !isTabProtected(tab, protectedPolicy)
      && a && a.categoryKey === scope.categoryKey
      && (scope.subgroupId === null || a.subgroupId === scope.subgroupId)
      && isValidGroupId(tab.groupId),
    );
    if (!matchesRecorded && !matchesScope) continue;
    seen.add(tab.id);
    tabIds.push(tab.id);
    if (isValidGroupId(tab.groupId)) {
      ungroupedGroupIds.add(tab.groupId);
      groupCounts.set(tab.groupId, (groupCounts.get(tab.groupId) ?? 0) + 1);
    }
  }

  let primaryGroupId = isValidGroupId(recordedGroupId) ? recordedGroupId : 0;
  if (!(isValidGroupId(recordedGroupId) && groupCounts.has(recordedGroupId))) {
    let bestCount = 0;
    for (const [gId, count] of groupCounts.entries()) {
      if (count > bestCount) { bestCount = count; primaryGroupId = gId; }
    }
  }
  return { tabIds, primaryGroupId, ungroupedGroupIds };
}

async function clearDissolvedMobileGroups(
  windowId: number, scopeKey: string, subgroupId: string | null, emptiedGroupIds: Set<number>,
): Promise<void> {
  await mutateVirtualTree((nextTree) => {
    const targetWin = nextTree.windows[String(windowId)];
    if (!targetWin?.mobileGroups) return;
    let mutated = false;
    if (scopeKey in targetWin.mobileGroups) { delete targetWin.mobileGroups[scopeKey]; mutated = true; }
    for (const [k, gId] of Object.entries(targetWin.mobileGroups)) {
      if (emptiedGroupIds.has(gId) && (subgroupId === null || k.startsWith('sub:'))) {
        delete targetWin.mobileGroups[k]; mutated = true;
      }
    }
    if (mutated) targetWin.updatedAt = new Date().toISOString();
  });
}

/**
 * Ungroups a pushed Mobile Group back out of Chrome's native tab strip while leaving
 * all virtual tree assignments and subgroups intact.
 */
export async function dissolveMobileGroup(scope: MobileGroupScope): Promise<MobileGroupDissolveResult> {
  assertValidWindowId(scope.windowId);
  return withMutationLock(async () => {
    const scopeKey = mobileScopeKey(scope.categoryKey, scope.subgroupId);
    const [taxonomy, tree, liveTabs, liveTabGroups] = await Promise.all([
      getTaxonomy(), getVirtualTree(),
      chrome.tabs.query({ windowId: scope.windowId }),
      chrome.tabGroups?.query ? chrome.tabGroups.query({ windowId: scope.windowId }) : Promise.resolve([]),
    ]);
    const win = tree.windows[String(scope.windowId)];
    const { tabIds, primaryGroupId, ungroupedGroupIds } = collectDissolveTargetTabs(
      liveTabs, win, scope, win?.mobileGroups?.[scopeKey], taxonomy.protectedTabs,
    );

    const liveGroup = liveTabGroups.find((g) => g.id === primaryGroupId);
    const category = taxonomy.categories.find((entry) => entry.categoryKey === scope.categoryKey);
    const title = liveGroup?.title?.trim() || resolveGroupTitle(scope, win, category?.label);
    const knownColor = category && VALID_TAB_GROUP_COLORS.has(category.color) ? category.color : undefined;
    const color = liveGroup && VALID_TAB_GROUP_COLORS.has(liveGroup.color)
      ? liveGroup.color
      : pickGroupColor(scope.categoryKey, knownColor, undefined);

    const dissolvedSet = new Set(tabIds);
    const remainingGroupIds = new Set<number>();
    for (const tab of liveTabs) {
      if ((typeof tab.id !== 'number' || !dissolvedSet.has(tab.id)) && isValidGroupId(tab.groupId)) {
        remainingGroupIds.add(tab.groupId);
      }
    }
    const emptiedGroupIds = new Set([...ungroupedGroupIds].filter((gId) => !remainingGroupIds.has(gId)));

    // If dissolvedCount === 0, every tab in tabIds threw an ignorable closed/ungrouped error (non-ignorable errors rethrow).
    const dissolvedCount = await ungroupTabsSafe(tabIds);
    await clearDissolvedMobileGroups(
      scope.windowId, scopeKey, scope.subgroupId, dissolvedCount > 0 ? emptiedGroupIds : new Set<number>(),
    );

    if (dissolvedCount > 0) {
      await pushMobileUndo('wave7-mobile-dissolve', `Ungroup "${title}" from Mobile`, {
        action: 'dissolve', windowId: scope.windowId, categoryKey: scope.categoryKey, subgroupId: scope.subgroupId,
        scopeKey, groupId: primaryGroupId, title, color, tabIds,
      });
      return { dissolvedCount, scopeKey, undoLabel: `Ungrouped "${title}" from Mobile` };
    }
    return { dissolvedCount: 0, scopeKey };
  });
}

async function restorePushedMobileUndo(
  snapshot: UndoSnapshot, mobileUndo: MobileGroupUndoRecord,
): Promise<MobileUndoRestoreResult> {
  assertValidWindowId(mobileUndo.windowId);
  const liveTabs = await chrome.tabs.query({ windowId: mobileUndo.windowId });
  const ungroupIds = liveTabs
    .filter((tab): tab is chrome.tabs.Tab & { id: number } => typeof tab.id === 'number' && tab.groupId === mobileUndo.groupId)
    .map((tab) => tab.id);
  const ungroupedCount = await ungroupTabsSafe(ungroupIds);

  await mutateVirtualTree((tree) => {
    const win = tree.windows[String(mobileUndo.windowId)];
    if (!win?.mobileGroups) return;
    let mutated = false;
    for (const [k, gId] of Object.entries(win.mobileGroups)) {
      if (gId === mobileUndo.groupId) { delete win.mobileGroups[k]; mutated = true; }
    }
    if (mutated) win.updatedAt = new Date().toISOString();
  });

  return {
    label: snapshot.label ?? `Sync "${mobileUndo.title}" to Mobile`,
    restoredTabs: ungroupedCount,
    skippedClosedTabs: Math.max(0, mobileUndo.tabIds.length - ungroupedCount),
    removedBookmarkFolders: 0,
  };
}

async function recordRestoredMobileGroup(mobileUndo: MobileGroupUndoRecord, groupId: number): Promise<void> {
  await mutateVirtualTree((tree) => {
    const win = ensureWindowState(tree, mobileUndo.windowId);
    win.mobileGroups ??= {};
    win.mobileGroups[mobileUndo.scopeKey] = groupId;
    for (const k of Object.keys(win.mobileGroups)) {
      if (k.startsWith('sub:') && k !== mobileUndo.scopeKey && win.mobileGroups[k] === groupId && !win.subgroups[k.slice(4)]) {
        delete win.mobileGroups[k];
      }
    }
    win.updatedAt = new Date().toISOString();
  });
}

async function restoreDissolvedMobileUndo(
  snapshot: UndoSnapshot, mobileUndo: MobileGroupUndoRecord,
): Promise<MobileUndoRestoreResult> {
  assertValidWindowId(mobileUndo.windowId);
  const [taxonomy, liveTabs] = await Promise.all([getTaxonomy(), chrome.tabs.query({ windowId: mobileUndo.windowId })]);
  const liveById = new Map<number, chrome.tabs.Tab>();
  for (const tab of liveTabs) if (typeof tab.id === 'number') liveById.set(tab.id, tab);

  const seen = new Set<number>();
  const survivingIds: number[] = [];
  for (const tabId of mobileUndo.tabIds) {
    if (seen.has(tabId)) continue;
    seen.add(tabId);
    const tab = liveById.get(tabId);
    if (tab && !isTabProtected(tab, taxonomy.protectedTabs)) survivingIds.push(tabId);
  }
  const skippedClosedTabs = Math.max(0, seen.size - survivingIds.length);
  const [firstTabId, ...restTabIds] = survivingIds;
  const label = snapshot.label ?? `Ungroup "${mobileUndo.title}" from Mobile`;
  if (firstTabId === undefined) return { label, restoredTabs: 0, skippedClosedTabs, removedBookmarkFolders: 0 };

  const newGroupId = await createAndLabelNativeGroup(
    mobileUndo.windowId, [firstTabId, ...restTabIds], mobileUndo.title, mobileUndo.color,
    (orphanId) => recordRestoredMobileGroup(mobileUndo, orphanId),
  );
  await recordRestoredMobileGroup(mobileUndo, newGroupId);

  return { label, restoredTabs: survivingIds.length, skippedClosedTabs, removedBookmarkFolders: 0 };
}

/** Reverses a captured Wave 7 Mobile Group push or dissolve Undo snapshot (caller holds mutation lock). */
export async function restoreMobileGroupUndo(snapshot: UndoSnapshot): Promise<MobileUndoRestoreResult> {
  if (!snapshot.mobileUndo) {
    return { label: snapshot.label ?? 'Undid mobile group action', restoredTabs: 0, skippedClosedTabs: 0, removedBookmarkFolders: 0 };
  }
  return snapshot.mobileUndo.action === 'push'
    ? restorePushedMobileUndo(snapshot, snapshot.mobileUndo)
    : restoreDissolvedMobileUndo(snapshot, snapshot.mobileUndo);
}

/** Focuses a target Chrome window (restoring minimized windows to `'normal'`) and activates `tabId`. */
export async function focusWindowTab(windowId: number, tabId: number): Promise<FocusWindowTabResult> {
  assertValidWindowId(windowId);
  if (!Number.isInteger(tabId) || tabId <= 0) throw new Error(`Invalid tabId: ${tabId}`);
  const win = await chrome.windows.get(windowId);
  const restoredFromMinimized = win.state === 'minimized';
  await chrome.windows.update(windowId, restoredFromMinimized ? { state: 'normal', focused: true } : { focused: true });
  await chrome.tabs.update(tabId, { active: true });
  return { focused: true, restoredFromMinimized };
}

import { GROUP_TITLE_MAX_LEN, TAB_GROUP_COLORS } from '../config/constants';
import type { TabGroupColor } from '../models/types';
import type { VirtualTreeWindowState } from '../models/treeTypes';
import type {
  FocusWindowTabResult,
  MobileGroupDissolveResult,
  MobileGroupPushResult,
  MobileGroupScope,
} from '../models/wave3Types';
import { acquireMutationLock, getTaxonomy, releaseMutationLock } from '../storage/localStore';
import { ensureWindowState, getVirtualTree, mutateVirtualTree } from '../storage/virtualTreeStore';
import { isTabProtected, pickGroupColor } from './groupExecutor';

const VALID_TAB_GROUP_COLORS = new Set<TabGroupColor>(TAB_GROUP_COLORS);
const LOCK_BUSY_ERROR = 'Another tab operation is already in progress. Try again in a moment.';

function isValidGroupId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function assertValidWindowId(windowId: number): void {
  if (!Number.isInteger(windowId) || windowId <= 0) {
    throw new Error(`Invalid windowId: ${windowId}`);
  }
}

async function withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  const lockToken = await acquireMutationLock();
  if (!lockToken) {
    throw new Error(LOCK_BUSY_ERROR);
  }
  try {
    return await fn();
  } finally {
    await releaseMutationLock(lockToken);
  }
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
  win: VirtualTreeWindowState | undefined,
  categoryKey: string,
  subgroupId: string | null,
): number | null {
  const groupId = win?.mobileGroups?.[mobileScopeKey(categoryKey, subgroupId)];
  return isValidGroupId(groupId) ? groupId : null;
}

/**
 * Returns `true` iff at least one group in `liveTabGroups` is NOT tracked as an
 * intentional `On Mobile` group in `win.mobileGroups`.
 */
export function hasNonMobileNativeGroups(
  win: VirtualTreeWindowState | undefined,
  liveTabGroups: ReadonlyArray<{ id: number }>,
): boolean {
  const mobileGroupIds = new Set<number>();
  if (win?.mobileGroups) {
    for (const groupId of Object.values(win.mobileGroups)) {
      if (isValidGroupId(groupId)) mobileGroupIds.add(groupId);
    }
  }
  return liveTabGroups.some((group) => !mobileGroupIds.has(group.id));
}

/** Prunes any `win.mobileGroups` entries whose Chrome `groupId` no longer exists in `liveTabGroups`. */
export async function reconcileMobileGroups(
  windowId: number,
  liveTabGroups: ReadonlyArray<{ id: number }>,
): Promise<boolean> {
  const liveIds = new Set(liveTabGroups.map((group) => group.id));
  return mutateVirtualTree((tree) => {
    const win = tree.windows[String(windowId)];
    if (!win?.mobileGroups) return false;
    let mutated = false;
    for (const [scopeKey, groupId] of Object.entries(win.mobileGroups)) {
      if (!isValidGroupId(groupId) || !liveIds.has(groupId)) {
        delete win.mobileGroups[scopeKey];
        mutated = true;
      }
    }
    if (mutated) win.updatedAt = new Date().toISOString();
    return mutated;
  });
}

function collectScopedTabIds(
  liveTabs: chrome.tabs.Tab[],
  win: VirtualTreeWindowState | undefined,
  scope: MobileGroupScope,
  protectedPolicy: Awaited<ReturnType<typeof getTaxonomy>>['protectedTabs'],
): number[] {
  if (!win) return [];
  const sortedTabs = [...liveTabs].sort((a, b) => a.index - b.index);
  const tabIds: number[] = [];
  for (const tab of sortedTabs) {
    if (typeof tab.id !== 'number' || isTabProtected(tab, protectedPolicy)) continue;
    const assignment = win.assignments[String(tab.id)];
    if (!assignment || assignment.categoryKey !== scope.categoryKey) continue;
    if (scope.subgroupId !== null && assignment.subgroupId !== scope.subgroupId) continue;
    tabIds.push(tab.id);
  }
  return tabIds;
}

function resolveGroupTitle(
  scope: MobileGroupScope,
  win: VirtualTreeWindowState | undefined,
  categoryLabel: string | undefined,
): string {
  const subgroupTitle = scope.subgroupId ? win?.subgroups[scope.subgroupId]?.title?.trim() : undefined;
  const rawTitle = subgroupTitle || categoryLabel?.trim() || scope.categoryKey;
  const capped = rawTitle.slice(0, GROUP_TITLE_MAX_LEN).trim();
  return capped || scope.categoryKey.slice(0, GROUP_TITLE_MAX_LEN);
}

async function recordMobileGroup(
  scope: MobileGroupScope,
  scopeKey: string,
  groupId: number,
): Promise<void> {
  await mutateVirtualTree((nextTree) => {
    const targetWin = ensureWindowState(nextTree, scope.windowId);
    targetWin.mobileGroups ??= {};
    if (scope.subgroupId === null) {
      for (const existingKey of Object.keys(targetWin.mobileGroups)) {
        if (!existingKey.startsWith('sub:')) continue;
        const subId = existingKey.slice(4);
        if (targetWin.subgroups[subId]?.parentCategoryKey === scope.categoryKey) {
          delete targetWin.mobileGroups[existingKey];
        }
      }
    }
    targetWin.mobileGroups[scopeKey] = groupId;
    targetWin.updatedAt = new Date().toISOString();
  });
}

async function clearMobileGroupEntry(windowId: number, scopeKey: string): Promise<void> {
  await mutateVirtualTree((nextTree) => {
    const targetWin = nextTree.windows[String(windowId)];
    if (targetWin?.mobileGroups && scopeKey in targetWin.mobileGroups) {
      delete targetWin.mobileGroups[scopeKey];
      targetWin.updatedAt = new Date().toISOString();
    }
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
      getTaxonomy(),
      getVirtualTree(),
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

    const groupId = await chrome.tabs.group({
      tabIds: [firstTabId, ...restTabIds],
      createProperties: { windowId: scope.windowId },
    });

    try {
      await chrome.tabGroups.update(groupId, { title, color, collapsed: true });
    } catch (updateErr) {
      let ungrouped = false;
      try {
        await chrome.tabs.ungroup([firstTabId, ...restTabIds]);
        ungrouped = true;
      } catch {
        ungrouped = false;
      }
      if (!ungrouped) {
        await recordMobileGroup(scope, scopeKey, groupId);
      }
      throw updateErr;
    }

    await recordMobileGroup(scope, scopeKey, groupId);
    return { groupId, tabCount: tabIds.length, scopeKey, title };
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
    const tree = await getVirtualTree();
    const groupId = tree.windows[String(scope.windowId)]?.mobileGroups?.[scopeKey];

    let dissolvedCount = 0;
    if (isValidGroupId(groupId)) {
      const liveTabs = await chrome.tabs.query({ windowId: scope.windowId });
      const tabIds = liveTabs
        .filter((tab): tab is chrome.tabs.Tab & { id: number } => typeof tab.id === 'number' && tab.groupId === groupId)
        .map((tab) => tab.id);
      const [firstTabId, ...restTabIds] = tabIds;
      if (firstTabId !== undefined) {
        try {
          await chrome.tabs.ungroup([firstTabId, ...restTabIds]);
          dissolvedCount = tabIds.length;
        } catch (err) {
          if (!isIgnorableUngroupError(err)) throw err;
        }
      }
    }

    await clearMobileGroupEntry(scope.windowId, scopeKey);
    return { dissolvedCount, scopeKey };
  });
}

/** Focuses a target Chrome window (restoring minimized windows to `'normal'`) and activates `tabId`. */
export async function focusWindowTab(windowId: number, tabId: number): Promise<FocusWindowTabResult> {
  assertValidWindowId(windowId);
  if (!Number.isInteger(tabId) || tabId <= 0) {
    throw new Error(`Invalid tabId: ${tabId}`);
  }

  const win = await chrome.windows.get(windowId);
  const restoredFromMinimized = win.state === 'minimized';
  if (restoredFromMinimized) {
    await chrome.windows.update(windowId, { state: 'normal', focused: true });
  } else {
    await chrome.windows.update(windowId, { focused: true });
  }
  await chrome.tabs.update(tabId, { active: true });

  return { focused: true, restoredFromMinimized };
}

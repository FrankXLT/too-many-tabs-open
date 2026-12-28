import type {
  CategoryEntry, ProtectedConfig, TaxonomyEnvelope, UndoTabRecord, VirtualSubgroup, VirtualTreeState,
} from '../models/types';
import {
  acquireMutationLock, getProvenance, getTaxonomy, mutateTaxonomy, pushUndoSnapshot, releaseMutationLock,
} from '../storage/localStore';
import {
  cloneVirtualTree, compareSubgroups, computeContiguousTabOrder, getVirtualTree, mutateVirtualTree,
} from '../storage/virtualTreeStore';
import { scheduleDeviceSync, syncTaxonomyToCloud } from '../storage/syncStore';
import { isTabProtected } from './groupExecutor';

const LOCK_BUSY_ERROR = 'Another tab operation is already in progress. Try again in a moment.';

const toUndoRecords = (tabs: readonly chrome.tabs.Tab[], protectedTabs?: ProtectedConfig): UndoTabRecord[] =>
  tabs.filter((t): t is chrome.tabs.Tab & { id: number } =>
    typeof t.id === 'number' && !t.pinned && !(protectedTabs && isTabProtected(t, protectedTabs)))
    .map((t) => ({
      windowId: t.windowId, tabId: t.id, index: t.index,
      groupId: typeof t.groupId === 'number' ? t.groupId : -1, title: null, color: null, collapsed: false,
    }));

async function withLockOrThrow<T>(fn: () => Promise<T>): Promise<T> {
  const token = await acquireMutationLock();
  if (!token) throw new Error(LOCK_BUSY_ERROR);
  try { return await fn(); } finally { await releaseMutationLock(token); }
}

function assertWindowId(windowId: number): void {
  if (!Number.isInteger(windowId) || windowId < 0) throw new Error('windowId must be a non-negative integer.');
}

function assertNonEmptyString(value: string, name: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${name} must be a non-empty string.`);
}

const ordersEqual = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((key, idx) => key === b[idx]);

function applyCategoryKeyOrder(categories: readonly CategoryEntry[], order: readonly string[]): CategoryEntry[] {
  const byKey = new Map(categories.map((c) => [c.categoryKey, c]));
  const seen = new Set<string>();
  const ordered: CategoryEntry[] = [];
  for (const key of order) {
    const entry = byKey.get(key);
    if (entry && !seen.has(key)) { seen.add(key); ordered.push(entry); }
  }
  for (const c of categories) if (!seen.has(c.categoryKey)) ordered.push(c);
  return ordered;
}

/** Sorts unpinned tabs in `windowId` contiguously by virtual category/subgroup order without `chrome.tabs.group`. */
export async function sortWindowTabsContiguously(
  windowId: number, tree: VirtualTreeState, categoryOrder: readonly string[], protectedTabs?: ProtectedConfig,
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

/** Restores taxonomy category order (e.g. during Undo) while preserving any categories omitted from `order`. */
export async function restoreCategoryOrder(order: readonly string[]): Promise<TaxonomyEnvelope> {
  let changed = false;
  const saved = await mutateTaxonomy((taxonomy) => {
    const nextCategories = applyCategoryKeyOrder(taxonomy.categories, order);
    if (ordersEqual(taxonomy.categories.map((c) => c.categoryKey), nextCategories.map((c) => c.categoryKey))) {
      return taxonomy;
    }
    changed = true;
    return { ...taxonomy, categories: nextCategories };
  });
  if (changed) {
    try { await syncTaxonomyToCloud(saved); } catch { /* best-effort cloud sync */ }
  }
  return saved;
}

/** Reorders standing taxonomy categories, records Undo snapshot, and re-sorts window tabs contiguously. */
export async function reorderCategories(
  windowId: number, orderedCategoryKeys: readonly string[],
): Promise<{ moved: boolean; order: string[] }> {
  assertWindowId(windowId);
  if (!Array.isArray(orderedCategoryKeys) || orderedCategoryKeys.length === 0) {
    throw new Error('orderedCategoryKeys must be a non-empty array.');
  }
  const normalizedKeys: string[] = [];
  const seenKeys = new Set<string>();
  for (const rawKey of orderedCategoryKeys) {
    assertNonEmptyString(rawKey, 'orderedCategoryKeys entry');
    const key = rawKey.trim();
    if (seenKeys.has(key)) throw new Error(`Duplicate category key in orderedCategoryKeys: ${key}`);
    seenKeys.add(key);
    normalizedKeys.push(key);
  }
  return withLockOrThrow(async () => {
    const [previousProvenance, prevTree, windowTabs] = await Promise.all([
      getProvenance(), getVirtualTree(), chrome.tabs.query({ windowId }),
    ]);
    let prevOrder: string[] = [];
    let nextOrder: string[] = [];
    let prevProtectedTabs: ProtectedConfig | undefined;
    let didChange = false;
    const saved = await mutateTaxonomy((taxonomy) => {
      prevOrder = taxonomy.categories.map((c) => c.categoryKey);
      prevProtectedTabs = taxonomy.protectedTabs;
      const nextCategories = applyCategoryKeyOrder(taxonomy.categories, normalizedKeys);
      nextOrder = nextCategories.map((c) => c.categoryKey);
      if (ordersEqual(prevOrder, nextOrder)) return taxonomy;
      didChange = true;
      return { ...taxonomy, categories: nextCategories };
    });
    if (!didChange) return { moved: false, order: prevOrder };
    await pushUndoSnapshot({
      kind: 'wave2-move', label: 'Reorder categories', createdAt: new Date().toISOString(),
      tabs: toUndoRecords(windowTabs, prevProtectedTabs), previousProvenance,
      previousCategoryOrder: prevOrder,
    });
    try { await syncTaxonomyToCloud(saved); } catch { /* best-effort cloud sync */ }
    await sortWindowTabsContiguously(windowId, prevTree, nextOrder, saved.protectedTabs);
    await scheduleDeviceSync();
    return { moved: true, order: nextOrder };
  });
}

/** Reorders a subgroup within its category or moves it to another category with Undo and contiguous tab sort. */
export async function reorderSubgroup(
  windowId: number, subgroupId: string, targetCategoryKey: string, targetIndex: number,
): Promise<{ moved: boolean; parentCategoryKey: string }> {
  assertWindowId(windowId);
  assertNonEmptyString(subgroupId, 'subgroupId');
  assertNonEmptyString(targetCategoryKey, 'targetCategoryKey');
  const normalizedSubgroupId = subgroupId.trim();
  const normalizedTargetCategoryKey = targetCategoryKey.trim();
  if (!Number.isInteger(targetIndex) || targetIndex < 0) throw new Error('targetIndex must be a non-negative integer.');
  return withLockOrThrow(async () => {
    const [taxonomy, previousProvenance, windowTabs] = await Promise.all([
      getTaxonomy(), getProvenance(), chrome.tabs.query({ windowId }),
    ]);
    const targetCat = taxonomy.categories.find((c) => c.categoryKey === normalizedTargetCategoryKey);
    if (!targetCat) throw new Error(`Target category not found: ${normalizedTargetCategoryKey}`);
    const targetLabel = targetCat.label || normalizedTargetCategoryKey;
    const nowIso = new Date().toISOString();

    const res = await mutateVirtualTree((latest) => {
      const win = latest.windows[String(windowId)];
      const sub = win?.subgroups[normalizedSubgroupId];
      if (!win || !sub) throw new Error('Subgroup not found.');
      const prevTree = cloneVirtualTree(latest);
      const sourceCategoryKey = sub.parentCategoryKey;
      const crossCategory = sourceCategoryKey !== normalizedTargetCategoryKey;
      const byCat = (catKey: string, excludeId?: string): VirtualSubgroup[] =>
        Object.values(win.subgroups).filter((s) => s.parentCategoryKey === catKey && s.subgroupId !== excludeId).sort(compareSubgroups);

      if (!crossCategory) {
        const before = byCat(normalizedTargetCategoryKey);
        const oldIndex = before.findIndex((s) => s.subgroupId === normalizedSubgroupId);
        const remaining = before.filter((s) => s.subgroupId !== normalizedSubgroupId);
        const clamped = Math.min(targetIndex, remaining.length);
        if (clamped === oldIndex) return { moved: false as const };
        remaining.splice(clamped, 0, sub);
        remaining.forEach((s, idx) => { s.sortOrder = idx; });
      } else {
        const sourceRemaining = byCat(sourceCategoryKey, normalizedSubgroupId);
        const targetList = byCat(normalizedTargetCategoryKey, normalizedSubgroupId);
        const clamped = Math.min(targetIndex, targetList.length);
        sub.parentCategoryKey = normalizedTargetCategoryKey;
        for (const a of Object.values(win.assignments)) {
          if (a.subgroupId === normalizedSubgroupId) { a.categoryKey = normalizedTargetCategoryKey; a.updatedAt = nowIso; }
        }
        targetList.splice(clamped, 0, sub);
        targetList.forEach((s, idx) => { s.sortOrder = idx; });
        sourceRemaining.forEach((s, idx) => { s.sortOrder = idx; });
      }
      win.updatedAt = nowIso;
      return {
        moved: true as const, prevTree, savedTree: cloneVirtualTree(latest),
        subTitle: sub.title, crossCategory, targetLabel,
      };
    });

    if (!res.moved) return { moved: false, parentCategoryKey: normalizedTargetCategoryKey };
    await pushUndoSnapshot({
      kind: 'wave2-move',
      label: res.crossCategory ? `Move ${res.subTitle} to ${res.targetLabel}` : `Reorder ${res.subTitle}`,
      createdAt: nowIso, tabs: toUndoRecords(windowTabs, taxonomy.protectedTabs), previousProvenance, previousVirtualTree: res.prevTree,
    });
    await sortWindowTabsContiguously(windowId, res.savedTree, taxonomy.categories.map((c) => c.categoryKey), taxonomy.protectedTabs);
    await scheduleDeviceSync();
    return { moved: true, parentCategoryKey: normalizedTargetCategoryKey };
  });
}

import type { ProtectedConfig, VirtualTreeState, VirtualTreeWindowState } from '../models/types';
import { extractContiguousTetherPairs } from '../ai/intentHintBuilder';
import { resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { recordSubcategoryObservations } from '../storage/wave7Store';
import { isTabProtected } from './groupExecutor';
import { inferSubgroupLens, isDurableSubcategoryLens, orderDirectTabsWithTetherPairs } from './hierarchyPolicy';
import type { PrecedenceClassification } from './precedenceResolver';

/** Moves direct-category tabs in `winId` so contiguous tether pairs stay adjacent. */
export async function alignTetherPairsInWindow(
  winId: number, winState: VirtualTreeWindowState | undefined,
  wave6Hints: PrecedenceClassification['wave6Hints'], minSubgroupItems: number, protectedTabs: ProtectedConfig,
): Promise<void> {
  if (!winState || wave6Hints.size === 0) return;
  const live = (await chrome.tabs.query({ windowId: winId })).filter((t): t is chrome.tabs.Tab & { id: number } =>
    typeof t.id === 'number' && !t.pinned && !isTabProtected(t, protectedTabs)).sort((a, b) => a.index - b.index);
  const byCat = new Map<string, Array<{ id: number; index: number }>>();
  for (const t of live) {
    const a = winState.assignments[String(t.id)];
    if (a && !(a.subgroupId && winState.subgroups[a.subgroupId])) byCat.set(a.categoryKey, [...(byCat.get(a.categoryKey) ?? []), { id: t.id, index: t.index }]);
  }
  for (const direct of byCat.values()) {
    if (direct.length < 2) continue;
    const tetherPairs = extractContiguousTetherPairs(wave6Hints, direct.map((t) => t.id), minSubgroupItems);
    if (tetherPairs.length === 0) continue;
    const ordered = orderDirectTabsWithTetherPairs(direct, tetherPairs);
    if (ordered.some((t, i) => t.id !== direct[i]!.id)) {
      try { await chrome.tabs.move(ordered.map((t) => t.id), { index: direct[0]!.index }); } catch { /* best-effort */ }
    }
  }
}

/** Records durable active-subcategory observations across `touchedWins` for Wave 7 promotion. */
export function observeActiveSubcategories(tree: VirtualTreeState, touchedWins: ReadonlySet<number>): void {
  const obs = new Map<string, { categoryKey: string; subcategoryLabel: string; itemCount: number }>();
  for (const winId of touchedWins) {
    const win = tree.windows[String(winId)];
    if (!win) continue;
    const counts = new Map<string, number>();
    for (const a of Object.values(win.assignments)) if (a.subgroupId && win.subgroups[a.subgroupId]) counts.set(a.subgroupId, (counts.get(a.subgroupId) ?? 0) + 1);
    for (const [subId, itemCount] of counts.entries()) {
      const sub = win.subgroups[subId];
      if (!sub || !isDurableSubcategoryLens(inferSubgroupLens({ surface: 'tabs', label: sub.title, domains: [] }), sub.title)) continue;
      const categoryKey = resolveCategoryKeyAlias(sub.parentCategoryKey), key = `${categoryKey}::${sub.title.toLowerCase()}`;
      const prev = obs.get(key);
      if (prev) prev.itemCount += itemCount; else obs.set(key, { categoryKey, subcategoryLabel: sub.title, itemCount });
    }
  }
  if (obs.size > 0) void recordSubcategoryObservations(Array.from(obs.values())).catch(() => {});
}

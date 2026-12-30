/**
 * Pure deterministic cross-source matching, live search filtering, and
 * unopened-category rollup helpers for other local windows, other devices,
 * and saved Bookmark bundles. Zero `chrome.*` calls or mutations.
 */

import type {
  CategoryEntry, CrossSourceCategoryMatches, DeviceSyncSnapshot,
  OtherDeviceTabMatch, OtherWindowTabMatch, ProtectedConfig, SavedBookmarkBundle, TaxonomyEnvelope, VirtualTreeState,
} from '../models/types';
import { filterCategoriesByScope, getScopedCategoryKeys, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { extractUrlSignals, isGroupableUrl, matchesProtectedDomain, slugifyCategoryKey } from '../utils/urlUtils';
import { matchTabToCategory } from './domainMatcher';

type LocalTabInput = { id?: number; windowId: number; title?: string; url?: string; favIconUrl?: string; pinned?: boolean; audible?: boolean; pendingUrl?: string };

/** Input payload for building per-category cross-source matches. */
export interface BuildCrossSourceInput {
  currentWindowId: number;
  allLocalTabs: LocalTabInput[];
  tree: VirtualTreeState;
  categories: CategoryEntry[];
  remoteSnapshots: DeviceSyncSnapshot[];
  savedBundlesByCategory: Record<string, SavedBookmarkBundle[]>;
  localDeviceId?: string;
  protectedTabs?: ProtectedConfig;
}

function isProtectedLocalTab(tab: LocalTabInput, policy: ProtectedConfig | undefined): boolean {
  if (!policy) return false;
  if (policy.ignorePinned && tab.pinned) return true;
  if (policy.ignoreAudible && tab.audible) return true;
  return Boolean(
    (tab.url && matchesProtectedDomain(tab.url, policy.protectedDomains))
    || (tab.pendingUrl && matchesProtectedDomain(tab.pendingUrl, policy.protectedDomains)),
  );
}

function computeTotalCount(
  otherWindowTabs: readonly OtherWindowTabMatch[],
  otherDeviceTabs: readonly OtherDeviceTabMatch[],
  savedBundles: readonly SavedBookmarkBundle[],
): number {
  return otherWindowTabs.length + otherDeviceTabs.length + savedBundles.reduce((s, b) => s + b.items.length, 0);
}

function ensureBucket(
  buckets: Record<string, CrossSourceCategoryMatches>,
  categoryKey: string,
): CrossSourceCategoryMatches {
  const existing = buckets[categoryKey];
  if (existing) return existing;
  const created: CrossSourceCategoryMatches = {
    categoryKey,
    otherWindowTabs: [],
    otherDeviceTabs: [],
    savedBundles: [],
    totalCount: 0,
  };
  buckets[categoryKey] = created;
  return created;
}

function buildOtherWindowOrdinals(allLocalTabs: readonly LocalTabInput[], currentWindowId: number): Map<number, number> {
  const sortedIds = Array.from(
    new Set(allLocalTabs.map((t) => t.windowId).filter((id) => id !== currentWindowId)),
  ).sort((a, b) => a - b);
  return new Map(sortedIds.map((id, idx) => [id, idx + 1]));
}

function matchByUrlSignals(title: string, url: string, enabledCategories: CategoryEntry[]): string | null {
  const signals = extractUrlSignals(url);
  if (signals.isRestricted) return null;
  const matched = matchTabToCategory(
    { title, subdomainHost: signals.subdomainHost, pathStem: signals.pathStem, registrableDomain: signals.registrableDomain },
    enabledCategories,
  );
  return matched ? matched.categoryKey : null;
}

function resolveOtherWindowTab(
  tab: LocalTabInput,
  tree: VirtualTreeState,
  enabledCategories: CategoryEntry[],
): { categoryKey: string; subgroupTitle: string | null } | null {
  if (typeof tab.id !== 'number' || !tab.url || !isGroupableUrl(tab.url)) return null;
  const winState = tree.windows[String(tab.windowId)];
  const assignment = winState?.assignments[String(tab.id)];
  const subgroupTitle = assignment?.subgroupId ? winState?.subgroups[assignment.subgroupId]?.title ?? null : null;
  if (assignment?.categoryKey) return { categoryKey: assignment.categoryKey, subgroupTitle };

  const categoryKey = matchByUrlSignals(tab.title ?? '', tab.url, enabledCategories);
  return categoryKey ? { categoryKey, subgroupTitle } : null;
}

function resolveDeviceTabCategoryKey(
  rawCategory: string,
  title: string,
  url: string,
  knownKeys: ReadonlySet<string>,
  enabledCategories: CategoryEntry[],
): string | null {
  const trimmed = rawCategory.trim();
  if (trimmed) {
    const resolved = resolveCategoryKeyAlias(trimmed);
    if (knownKeys.has(resolved)) return resolved;
    const slug = resolveCategoryKeyAlias(slugifyCategoryKey(trimmed));
    if (knownKeys.has(slug)) return slug;
  }
  return matchByUrlSignals(title, url, enabledCategories);
}

/**
 * Computes contextual matches across other local Chrome windows, other synced
 * computers, and saved Bookmark bundles for every configured category.
 */
export function buildCrossSourceMatches(input: BuildCrossSourceInput): Record<string, CrossSourceCategoryMatches> {
  const buckets: Record<string, CrossSourceCategoryMatches> = {};
  for (const cat of input.categories) ensureBucket(buckets, cat.categoryKey);

  const knownKeys = getScopedCategoryKeys({ categories: input.categories } as TaxonomyEnvelope, 'tabs');
  const enabledCategories = filterCategoriesByScope(input.categories, 'tabs');
  const windowOrdinals = buildOtherWindowOrdinals(input.allLocalTabs, input.currentWindowId);

  for (const tab of input.allLocalTabs) {
    if (tab.windowId === input.currentWindowId) continue;
    if (isProtectedLocalTab(tab, input.protectedTabs)) continue;
    const resolved = resolveOtherWindowTab(tab, input.tree, enabledCategories);
    if (!resolved || typeof tab.id !== 'number' || !tab.url) continue;

    const ordinal = windowOrdinals.get(tab.windowId) ?? 1;
    ensureBucket(buckets, resolved.categoryKey).otherWindowTabs.push({
      tabId: tab.id,
      windowId: tab.windowId,
      windowLabel: `Window ${ordinal}`,
      title: tab.title || tab.url,
      url: tab.url,
      favIconUrl: tab.favIconUrl,
      categoryKey: resolved.categoryKey,
      subgroupTitle: resolved.subgroupTitle,
    });
  }

  for (const snapshot of input.remoteSnapshots) {
    if (input.localDeviceId !== undefined && snapshot.deviceId === input.localDeviceId) continue;
    for (const tab of snapshot.tabs) {
      if (!isGroupableUrl(tab.u)) continue;
      const categoryKey = resolveDeviceTabCategoryKey(tab.c, tab.t, tab.u, knownKeys, enabledCategories);
      if (!categoryKey) continue;

      ensureBucket(buckets, categoryKey).otherDeviceTabs.push({
        deviceId: snapshot.deviceId,
        deviceLabel: snapshot.deviceLabel,
        title: tab.t || tab.u,
        url: tab.u,
        categoryKey,
        subgroupTitle: tab.s ?? null,
      });
    }
  }

  for (const [categoryKey, bundles] of Object.entries(input.savedBundlesByCategory)) {
    const nonEmpty = bundles.filter((b) => b.items.length > 0);
    if (nonEmpty.length === 0 && !buckets[categoryKey]) continue;
    ensureBucket(buckets, categoryKey).savedBundles = nonEmpty;
  }

  for (const bucket of Object.values(buckets)) {
    bucket.totalCount = computeTotalCount(bucket.otherWindowTabs, bucket.otherDeviceTabs, bucket.savedBundles);
  }
  return buckets;
}

/**
 * Case-insensitive multi-word AND search matcher across candidate text fields.
 * Empty/whitespace queries return `true`; otherwise every token must match at least one field.
 */
export function matchesSearchQuery(query: string, fields: ReadonlyArray<string | null | undefined>): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const normalizedFields = fields
    .filter((f): f is string => typeof f === 'string' && f.length > 0)
    .map((f) => f.toLowerCase());

  if (normalizedFields.length === 0) return false;
  return tokens.every((token) => normalizedFields.some((field) => field.includes(token)));
}

/**
 * Filters a category's cross-source matches against the live search query and
 * recomputes `totalCount` (dropping bookmark bundles whose items all filter out).
 */
export function filterCrossSourceMatches(
  matches: CrossSourceCategoryMatches,
  query: string,
  categoryLabel: string,
): CrossSourceCategoryMatches {
  const otherWindowTabs = matches.otherWindowTabs.filter((t) =>
    matchesSearchQuery(query, [t.title, t.url, t.windowLabel, t.subgroupTitle, categoryLabel]),
  );
  const otherDeviceTabs = matches.otherDeviceTabs.filter((t) =>
    matchesSearchQuery(query, [t.title, t.url, t.deviceLabel, t.subgroupTitle, categoryLabel]),
  );
  const savedBundles: SavedBookmarkBundle[] = [];
  for (const bundle of matches.savedBundles) {
    const items = bundle.items.filter((item) =>
      matchesSearchQuery(query, [item.title, item.url, bundle.title, categoryLabel]),
    );
    if (items.length > 0) savedBundles.push({ ...bundle, items });
  }

  return {
    categoryKey: matches.categoryKey,
    otherWindowTabs,
    otherDeviceTabs,
    savedBundles,
    totalCount: computeTotalCount(otherWindowTabs, otherDeviceTabs, savedBundles),
  };
}

/**
 * Returns categories that have zero open tabs in the active window yet still
 * have at least one contextual match in other windows, devices, or bookmarks.
 */
export function getUnopenedRollupCategories(
  categories: CategoryEntry[],
  openCountsByCategory: Record<string, number>,
  matchesByCategory: Record<string, CrossSourceCategoryMatches>,
): CategoryEntry[] {
  return categories.filter(
    (cat) => (openCountsByCategory[cat.categoryKey] ?? 0) === 0 && (matchesByCategory[cat.categoryKey]?.totalCount ?? 0) > 0,
  );
}

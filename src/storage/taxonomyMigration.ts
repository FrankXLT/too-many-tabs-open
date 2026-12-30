import {
  DEFAULT_CATEGORIES,
  DEFAULT_CATEGORY_SCOPES,
  LEGACY_CATEGORY_KEY_ALIASES,
  TAB_GROUP_COLORS,
  WAVE7_HIERARCHY,
} from '../config/constants';
import type { CategoryEntry, Preferences, TabGroupColor, TaxonomyEnvelope } from '../models/types';
import { normalizeSubgroupBounds } from '../grouping/hierarchyPolicy';
import { slugifyCategoryKey as baseSlugifyCategoryKey } from '../utils/urlUtils';

const DEFAULT_ENTERTAINMENT_DESC =
  DEFAULT_CATEGORIES.find((cat) => cat.categoryKey === 'entertainment')?.description ??
  'Streaming video, music, podcasts, gaming, live sports, and entertainment.';

const LEGACY_MEDIA_DESCS = new Set<string>([
  DEFAULT_ENTERTAINMENT_DESC.toLowerCase(),
  'streaming video, music, podcasts, gaming, and sports.',
]);

/** Canonical key for the Wave 7E starter News category. */
export const WAVE7E_NEWS_CATEGORY_KEY = 'news';

/** Default exclusion hints merged onto uncustomized Research during Wave 7E migration. */
export const WAVE7E_RESEARCH_EXCLUDES: readonly string[] = [
  'breaking news',
  'daily news headlines',
  'weather forecasts',
  'live traffic alerts',
];

const LEGACY_RESEARCH_DESC =
  'News, long-form articles, wikis, tutorials, reference guides, recipes, and how-to lookups.';

const DEFAULT_RESEARCH_DESC =
  DEFAULT_CATEGORIES.find((cat) => cat.categoryKey === 'research')?.description ??
  'Long-form articles, wikis, tutorials, reference guides, recipes, and how-to lookups.';

/** Resolves legacy category key aliases case-insensitively, returning trimmed input otherwise. */
export function resolveCategoryKeyAlias(key: string): string {
  const trimmed = key.trim();
  const lower = trimmed.toLowerCase();
  return Object.hasOwn(LEGACY_CATEGORY_KEY_ALIASES, lower) ? LEGACY_CATEGORY_KEY_ALIASES[lower]! : trimmed;
}

/** Returns default tab/bookmark surface scopes for a category key after alias resolution. */
export function getDefaultCategoryScopes(categoryKey: string): { appliesToTabs: boolean; appliesToBookmarks: boolean } {
  const canonical = resolveCategoryKeyAlias(categoryKey).toLowerCase();
  const defaults = Object.hasOwn(DEFAULT_CATEGORY_SCOPES, canonical) ? DEFAULT_CATEGORY_SCOPES[canonical] : undefined;
  return defaults
    ? { appliesToTabs: defaults.appliesToTabs, appliesToBookmarks: defaults.appliesToBookmarks }
    : { appliesToTabs: true, appliesToBookmarks: true };
}

/** Returns whether a category is enabled for live tab grouping. */
export function isTabCategoryEnabled(cat: CategoryEntry): boolean {
  return cat.enabled && (cat.appliesToTabs ?? getDefaultCategoryScopes(cat.categoryKey).appliesToTabs);
}

/** Returns whether a category is enabled for bookmark organization. */
export function isBookmarkCategoryEnabled(cat: CategoryEntry): boolean {
  return cat.enabled && (cat.appliesToBookmarks ?? getDefaultCategoryScopes(cat.categoryKey).appliesToBookmarks);
}

/** Filters categories enabled for the requested surface scope (`tabs`, `bookmarks`, or `any`). */
export function filterCategoriesByScope(categories: CategoryEntry[], scope: 'tabs' | 'bookmarks' | 'any'): CategoryEntry[] {
  if (scope === 'tabs') return categories.filter(isTabCategoryEnabled);
  if (scope === 'bookmarks') return categories.filter(isBookmarkCategoryEnabled);
  return categories.filter((cat) => isTabCategoryEnabled(cat) || isBookmarkCategoryEnabled(cat));
}

/** Returns the set of canonical category keys enabled for the requested scope. */
export function getScopedCategoryKeys(taxonomy: TaxonomyEnvelope, scope: 'tabs' | 'bookmarks' | 'any'): Set<string> {
  return new Set(
    filterCategoriesByScope(taxonomy.categories, scope).map((cat) => resolveCategoryKeyAlias(cat.categoryKey)),
  );
}

/** Applies tab/bookmark surface scope flags and keeps `enabled` consistent while preserving extras. */
export function applyCategoryScopePatch(cat: CategoryEntry, appliesToTabs: boolean, appliesToBookmarks: boolean): CategoryEntry {
  return { ...cat, appliesToTabs, appliesToBookmarks, enabled: appliesToTabs || appliesToBookmarks };
}

function unionStrings(primary: readonly string[] | undefined, secondary: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const list of [primary, secondary]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
  }
  return result;
}

function normalizeCategoryForWave7(cat: CategoryEntry): {
  category: CategoryEntry;
  canonicalKey: string;
  isCanonical: boolean;
  changed: boolean;
} {
  const rawKey = cat.categoryKey;
  const canonicalKey = resolveCategoryKeyAlias(rawKey);
  const isCanonical = rawKey.trim().toLowerCase() === canonicalKey.toLowerCase();
  const isLegacyMedia = rawKey.trim().toLowerCase() === 'media' && canonicalKey === 'entertainment';

  const trimmedLabel = cat.label.trim();
  const uncustomizedLabel = isLegacyMedia && (trimmedLabel.length === 0 || trimmedLabel.toLowerCase() === 'media');
  const nextLabel = uncustomizedLabel ? 'Entertainment' : cat.label;

  const trimmedDesc = cat.description.trim();
  const shouldUpdateDesc =
    uncustomizedLabel && (trimmedDesc.length === 0 || LEGACY_MEDIA_DESCS.has(trimmedDesc.toLowerCase()));
  const nextDescription = shouldUpdateDesc ? DEFAULT_ENTERTAINMENT_DESC : cat.description;

  const defaultScopes = getDefaultCategoryScopes(canonicalKey);
  const nextTabs = cat.appliesToTabs === undefined ? defaultScopes.appliesToTabs : cat.appliesToTabs;
  const nextBookmarks = cat.appliesToBookmarks === undefined ? defaultScopes.appliesToBookmarks : cat.appliesToBookmarks;

  const changed =
    canonicalKey !== rawKey ||
    nextLabel !== cat.label ||
    nextDescription !== cat.description ||
    cat.appliesToTabs === undefined ||
    cat.appliesToBookmarks === undefined;

  const category: CategoryEntry = changed
    ? { ...cat, categoryKey: canonicalKey, label: nextLabel, description: nextDescription, appliesToTabs: nextTabs, appliesToBookmarks: nextBookmarks }
    : cat;

  return { category, canonicalKey, isCanonical, changed };
}

function appendMissingCaseInsensitive(existing: readonly string[], additions: readonly string[]): string[] {
  const seen = new Set(existing.map((item) => item.trim().toLowerCase()));
  const result = [...existing];
  for (const item of additions) {
    const normalized = item.trim().toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(item);
    }
  }
  return result;
}

function buildDefaultNewsCategory(sortOrderIndex: number, includeSortOrder: boolean): CategoryEntry | null {
  const def = DEFAULT_CATEGORIES.find((cat) => cat.categoryKey === WAVE7E_NEWS_CATEGORY_KEY);
  if (!def) return null;
  const entry: CategoryEntry = {
    ...def,
    enabled: true,
    appliesToTabs: true,
    appliesToBookmarks: true,
    excludeHints: [...def.excludeHints],
    matchDomains: [...def.matchDomains],
    keywords: [...def.keywords],
  };
  if (includeSortOrder) entry.sortOrder = sortOrderIndex;
  return entry;
}

function mergeResearchNewsExcludes(merged: CategoryEntry[]): boolean {
  let updated = false;
  for (let i = 0; i < merged.length; i += 1) {
    const cat = merged[i]!;
    if (resolveCategoryKeyAlias(cat.categoryKey).toLowerCase() !== 'research') continue;
    if (cat.label.trim().toLowerCase() !== 'research') continue;

    const descLower = cat.description.trim().toLowerCase();
    const isLegacyDesc = descLower === LEGACY_RESEARCH_DESC.toLowerCase();
    const isNewDefaultDesc = descLower === DEFAULT_RESEARCH_DESC.toLowerCase();
    const existingExcludes = Array.isArray(cat.excludeHints) ? cat.excludeHints : [];
    if (!isLegacyDesc && !isNewDefaultDesc && existingExcludes.length > 0) continue;

    const nextDescription = isLegacyDesc ? DEFAULT_RESEARCH_DESC : cat.description;
    const nextExcludeHints = appendMissingCaseInsensitive(existingExcludes, WAVE7E_RESEARCH_EXCLUDES);
    if (nextDescription !== cat.description || nextExcludeHints.length !== existingExcludes.length) {
      merged[i] = { ...cat, description: nextDescription, excludeHints: nextExcludeHints };
      updated = true;
    }
  }
  return updated;
}

function applyWave7eNewsMigration(merged: CategoryEntry[]): void {
  const hasNews = merged.some((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === WAVE7E_NEWS_CATEGORY_KEY);
  let newsPresent = hasNews;
  if (!hasNews && filterCategoriesByScope(merged, 'tabs').length < WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) {
    const includeSortOrder = merged.some((c) => typeof c.sortOrder === 'number');
    const maxSortOrder = merged.reduce(
      (max, c) => (typeof c.sortOrder === 'number' && Number.isFinite(c.sortOrder) ? Math.max(max, c.sortOrder) : max),
      -1,
    );
    const seededNews = buildDefaultNewsCategory(maxSortOrder + 1, includeSortOrder);
    if (seededNews) {
      merged.push(seededNews);
      newsPresent = true;
    }
  }
  if (newsPresent) mergeResearchNewsExcludes(merged);
}

/**
 * Migrates a taxonomy envelope to Wave 7/7E: resolves legacy `'media'` -> `'entertainment'` aliases,
 * merges duplicate entries cleanly, backfills missing surface scopes, and performs one-shot Wave 7E News seeding.
 */
export function migrateTaxonomyForWave7(taxonomy: TaxonomyEnvelope): { taxonomy: TaxonomyEnvelope; changed: boolean } {
  const merged: CategoryEntry[] = [];
  const indexByKey = new Map<string, { index: number; fromCanonical: boolean }>();
  let changed = false;

  for (const rawCat of taxonomy.categories) {
    const normalized = normalizeCategoryForWave7(rawCat);
    if (normalized.changed) changed = true;

    const lookupKey = normalized.canonicalKey.toLowerCase();
    const existing = indexByKey.get(lookupKey);
    if (!existing) {
      indexByKey.set(lookupKey, { index: merged.length, fromCanonical: normalized.isCanonical });
      merged.push(normalized.category);
      continue;
    }

    changed = true;
    const prev = merged[existing.index]!;
    const preferIncoming = normalized.isCanonical && !existing.fromCanonical;
    if (preferIncoming) existing.fromCanonical = true;

    const primary = preferIncoming ? normalized.category : prev;
    const secondary = preferIncoming ? prev : normalized.category;
    merged[existing.index] = {
      ...secondary,
      ...primary,
      categoryKey: lookupKey,
      matchDomains: unionStrings(primary.matchDomains, secondary.matchDomains),
      keywords: unionStrings(primary.keywords, secondary.keywords),
      excludeHints: unionStrings(primary.excludeHints, secondary.excludeHints),
    };
  }

  if (taxonomy.wave7eNewsSeeded !== true) {
    applyWave7eNewsMigration(merged);
    return { taxonomy: { ...taxonomy, categories: merged, wave7eNewsSeeded: true }, changed: true };
  }

  return changed ? { taxonomy: { ...taxonomy, categories: merged }, changed: true } : { taxonomy, changed: false };
}

/** Returns true if the taxonomy matches the 9 default keys/order/labels with no custom domains. */
export function isDefaultUncustomizedTaxonomy(taxonomy: TaxonomyEnvelope): boolean {
  if (taxonomy.categories.length !== DEFAULT_CATEGORIES.length) return false;
  return taxonomy.categories.every((cat, index) => {
    const def = DEFAULT_CATEGORIES[index];
    return def !== undefined && cat.categoryKey === def.categoryKey && cat.label === def.label && cat.matchDomains.length === 0;
  });
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Normalizes and clamps Wave 7 depth and subgroup-size preferences. */
export function normalizeWave7Prefs(prefs: Preferences): Preferences {
  const bounds = normalizeSubgroupBounds(prefs.minSubgroupItems, prefs.softMaxSubgroupItems);
  return {
    ...prefs,
    liveTabsMaxDepth: clampInt(prefs.liveTabsMaxDepth, 1, 2, WAVE7_HIERARCHY.DEFAULT_LIVE_MAX_DEPTH) as 1 | 2,
    bookmarksMaxDepth: clampInt(prefs.bookmarksMaxDepth, 1, 3, WAVE7_HIERARCHY.DEFAULT_BOOKMARKS_MAX_DEPTH) as 1 | 2 | 3,
    minSubgroupItems: bounds.minSubgroupItems,
    softMaxSubgroupItems: bounds.softMaxSubgroupItems,
  };
}

/** Picks the first unused tab group color (avoiding `'grey'` first), or the least-used color. */
export function nextUnusedTabGroupColor(categories: readonly CategoryEntry[]): TabGroupColor {
  const counts = new Map<TabGroupColor, number>(TAB_GROUP_COLORS.map((color) => [color, 0]));
  for (const cat of categories) {
    if (counts.has(cat.color)) counts.set(cat.color, (counts.get(cat.color) ?? 0) + 1);
  }
  const candidates: TabGroupColor[] = [...TAB_GROUP_COLORS.filter((c) => c !== 'grey'), 'grey'];
  const unused = candidates.find((color) => (counts.get(color) ?? 0) === 0);
  if (unused) return unused;

  let bestColor = candidates[0]!;
  let bestCount = counts.get(bestColor) ?? 0;
  for (const color of candidates) {
    const count = counts.get(color) ?? 0;
    if (count < bestCount) {
      bestColor = color;
      bestCount = count;
    }
  }
  return bestColor;
}

/** Generates a unique lowercase alphanumeric category key slug from a label. */
export function slugifyCategoryKey(label: string, existingKeys: ReadonlySet<string>): string {
  const base = baseSlugifyCategoryKey(label);
  if (!existingKeys.has(base)) return base;
  let suffix = 2;
  while (existingKeys.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

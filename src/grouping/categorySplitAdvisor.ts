/**
 * Pure Wave 7 two-stage category split advisor.
 * Stage 1 overflow (>=9 live tabs or >=12 bookmarks) is handled locally via
 * Layer-2 subgrouping; Stage 2 proposes promoting a durable breakaway subcategory
 * into a top-level category only when volume, share, persistence, and cap guardrails pass.
 * Zero `chrome.*` runtime dependencies.
 */

import {
  CATEGORY_SPLIT_GUARDRAIL,
  TAB_GROUP_COLORS,
  WAVE7_HIERARCHY,
} from '../config/constants';
import type { TabGroupColor } from '../models/types';
import type {
  CategorySplitSuggestion,
  SplitSuggestionSurface,
  SubcategoryPersistenceEntry,
  SubgroupLens,
} from '../models/wave7Types';
import { slugifyCategoryKey } from '../utils/urlUtils';
import { isDurableSubcategoryLens, normalizeSubgroupToken } from './hierarchyPolicy';

/** Candidate second-level slice within a parent category considered for promotion. */
export type SplitSliceCandidate = {
  label: string;
  lens: SubgroupLens;
  itemCount: number;
  domains: string[];
  tabIds?: number[];
  bookmarkIds?: string[];
};

/** Parent category candidate and its measured slices. */
export type SplitCategoryCandidate = {
  categoryKey: string;
  categoryLabel: string;
  itemCount: number;
  slices: SplitSliceCandidate[];
};

/** Full input contract for Stage 2 category split evaluation. */
export type EvaluateSplitsInput = {
  surface: SplitSuggestionSurface;
  totalEligibleItems: number;
  categories: SplitCategoryCandidate[];
  activeTabsCategoryCount: number;
  totalTaxonomyCategoryCount: number;
  existingColors: ReadonlyArray<TabGroupColor>;
  existingKeys: ReadonlySet<string>;
  persistenceBySliceKey: Readonly<Record<string, SubcategoryPersistenceEntry>>;
  bookmarkFolderNames?: ReadonlySet<string>;
  dismissedSplitIds?: ReadonlySet<string>;
};

type QualifiedDraft = {
  id: string;
  cat: SplitCategoryCandidate;
  slice: SplitSliceCandidate;
  shareOfTotal: number;
  shareOfParent: number;
  observedSessions: number;
  corroboratedByBookmarkFolder: boolean;
  appliesToTabs: boolean;
  appliesToBookmarks: boolean;
};

/** Builds the deterministic persistence map key for a `(categoryKey, subcategoryLabel)` pair. */
export function makePersistenceKey(categoryKey: string, subcategoryLabel: string): string {
  return `${categoryKey.trim().toLowerCase()}::${normalizeSubgroupToken(subcategoryLabel)}`;
}

const isBookmarksSurface = (surface: SplitSuggestionSurface): boolean =>
  surface === 'bookmarks' || surface === 'onboarding';

/** Returns true when loose items cross Stage 1 overflow (Layer-2 sub-grouping, not a split). */
export function isStage1Overflow(surface: SplitSuggestionSurface, looseItemCount: number): boolean {
  const threshold = isBookmarksSurface(surface)
    ? CATEGORY_SPLIT_GUARDRAIL.STAGE1_BOOKMARK_OVERFLOW
    : CATEGORY_SPLIT_GUARDRAIL.STAGE1_LIVE_OVERFLOW;
  return looseItemCount >= threshold;
}

/**
 * Returns true when loose item count warrants Stage 1 internal sub-grouping without
 * crossing Stage 2 category-split promotion thresholds.
 */
export function isStage1OverflowOnly(
  surface: SplitSuggestionSurface,
  looseItemCount: number,
  categoryItemCount?: number,
  totalEligibleItems?: number,
): boolean {
  if (!isStage1Overflow(surface, looseItemCount)) return false;
  if (categoryItemCount === undefined || totalEligibleItems === undefined) return true;
  if (totalEligibleItems <= 0) return true;
  const minCat = isBookmarksSurface(surface)
    ? CATEGORY_SPLIT_GUARDRAIL.STAGE2_BOOKMARK_MIN_CAT_ITEMS
    : CATEGORY_SPLIT_GUARDRAIL.STAGE2_LIVE_MIN_CAT_ITEMS;
  const meetsCatVolume =
    categoryItemCount >= minCat &&
    categoryItemCount / totalEligibleItems >= CATEGORY_SPLIT_GUARDRAIL.STAGE2_MIN_TOTAL_SHARE;
  return !meetsCatVolume;
}

function buildNormalizedFolderSet(folderNames?: ReadonlySet<string>): Set<string> {
  const normalized = new Set<string>();
  if (!folderNames) return normalized;
  for (const name of folderNames) {
    const trimmed = name.trim().toLowerCase();
    if (trimmed) normalized.add(trimmed);
    const token = normalizeSubgroupToken(name);
    if (token) normalized.add(token);
  }
  return normalized;
}

function allocateCategoryKey(sliceLabel: string, parentCategoryKey: string, usedKeys: Set<string>): string {
  const base = slugifyCategoryKey(sliceLabel);
  if (!usedKeys.has(base)) {
    usedKeys.add(base);
    return base;
  }
  const scoped = slugifyCategoryKey(`${parentCategoryKey}-${base}`);
  if (!usedKeys.has(scoped)) {
    usedKeys.add(scoped);
    return scoped;
  }
  let suffix = 2;
  while (usedKeys.has(`${scoped}-${suffix}`)) suffix += 1;
  const unique = `${scoped}-${suffix}`;
  usedKeys.add(unique);
  return unique;
}

function allocateColor(usedColors: Set<TabGroupColor>, fallbackIndex: number): TabGroupColor {
  const unused = TAB_GROUP_COLORS.find((color) => !usedColors.has(color));
  if (unused) {
    usedColors.add(unused);
    return unused;
  }
  return TAB_GROUP_COLORS[fallbackIndex % TAB_GROUP_COLORS.length] ?? 'blue';
}

function buildReason(draft: QualifiedDraft, isBookmarks: boolean): string {
  const label = draft.slice.label.trim();
  const parentPct = Math.round(draft.shareOfParent * 100);
  const totalPct = Math.round(draft.shareOfTotal * 100);
  const unit = isBookmarks ? 'bookmarks' : 'tabs';
  const scopeLabel = isBookmarks ? 'vault' : 'open tabs';
  const base = `${label} is ${draft.slice.itemCount}/${draft.cat.itemCount} ${unit} (${parentPct}%) in ${draft.cat.categoryLabel} (${totalPct}% of ${scopeLabel})`;

  if (isBookmarks) {
    return draft.appliesToTabs ? `${base}.` : `${base}; bookmarks-only to keep Live Tabs within cap.`;
  }
  if (draft.corroboratedByBookmarkFolder && draft.observedSessions >= CATEGORY_SPLIT_GUARDRAIL.STAGE2_MIN_SESSIONS) {
    return `${base}, seen across ${draft.observedSessions} sessions and bookmarks.`;
  }
  if (draft.corroboratedByBookmarkFolder) {
    return `${base}, corroborated by an existing bookmark folder.`;
  }
  return `${base}, persistent across ${draft.observedSessions} sessions.`;
}

function collectQualifiedDrafts(
  input: EvaluateSplitsInput,
  normalizedFolders: ReadonlySet<string>,
): QualifiedDraft[] {
  const isBookmarks = isBookmarksSurface(input.surface);
  const minCat = isBookmarks
    ? CATEGORY_SPLIT_GUARDRAIL.STAGE2_BOOKMARK_MIN_CAT_ITEMS
    : CATEGORY_SPLIT_GUARDRAIL.STAGE2_LIVE_MIN_CAT_ITEMS;
  const minSlice = isBookmarks
    ? CATEGORY_SPLIT_GUARDRAIL.STAGE2_BOOKMARK_MIN_SLICE_ITEMS
    : CATEGORY_SPLIT_GUARDRAIL.STAGE2_LIVE_MIN_SLICE_ITEMS;
  const surfacePrefix = input.surface === 'tabs' ? 'tabs' : input.surface === 'bookmarks' ? 'bm' : 'onb';
  const drafts: QualifiedDraft[] = [];

  for (const cat of input.categories) {
    if (cat.itemCount < minCat) continue;
    const shareOfTotal = cat.itemCount / input.totalEligibleItems;
    if (shareOfTotal < CATEGORY_SPLIT_GUARDRAIL.STAGE2_MIN_TOTAL_SHARE) continue;

    for (const slice of cat.slices) {
      if (!isDurableSubcategoryLens(slice.lens, slice.label)) continue;
      if (slice.itemCount < minSlice) continue;
      const shareOfParent = slice.itemCount / cat.itemCount;
      if (shareOfParent < CATEGORY_SPLIT_GUARDRAIL.STAGE2_MIN_SLICE_SHARE) continue;

      const token = normalizeSubgroupToken(slice.label);
      if (!token) continue;
      const id = `split::${surfacePrefix}::${cat.categoryKey}::${token}`;
      if (input.dismissedSplitIds?.has(id)) continue;

      const persistence = input.persistenceBySliceKey[makePersistenceKey(cat.categoryKey, slice.label)];
      const sessionCount = persistence?.sessionIds.length ?? 0;
      const dayCount = persistence?.dayKeys.length ?? 0;
      const observedSessions = Math.max(sessionCount, dayCount);
      const corroboratedByBookmarkFolder =
        normalizedFolders.has(token) || normalizedFolders.has(slice.label.trim().toLowerCase());

      if (
        !isBookmarks &&
        sessionCount < CATEGORY_SPLIT_GUARDRAIL.STAGE2_MIN_SESSIONS &&
        dayCount < CATEGORY_SPLIT_GUARDRAIL.STAGE2_MIN_SESSIONS &&
        !corroboratedByBookmarkFolder
      ) {
        continue;
      }

      const appliesToTabs = isBookmarks ? input.activeTabsCategoryCount < WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP : true;
      drafts.push({
        id, cat, slice, shareOfTotal, shareOfParent,
        observedSessions, corroboratedByBookmarkFolder, appliesToTabs, appliesToBookmarks: true,
      });
    }
  }

  return drafts.sort(
    (a, b) => b.slice.itemCount - a.slice.itemCount || b.shareOfParent - a.shareOfParent || a.id.localeCompare(b.id),
  );
}

/**
 * Evaluates Stage 2 category split suggestions across candidate categories.
 * Returns empty when volume, share, durability, persistence, or category-cap guardrails fail.
 */
export function evaluateCategorySplits(input: EvaluateSplitsInput): CategorySplitSuggestion[] {
  if (input.totalEligibleItems <= 0 || input.categories.length === 0) return [];
  const isBookmarks = isBookmarksSurface(input.surface);
  if (input.totalTaxonomyCategoryCount >= WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES) return [];
  if (!isBookmarks && input.activeTabsCategoryCount >= WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) return [];

  const drafts = collectQualifiedDrafts(input, buildNormalizedFolderSet(input.bookmarkFolderNames));
  if (drafts.length === 0) return [];

  const usedColors = new Set<TabGroupColor>(input.existingColors);
  const usedKeys = new Set<string>(input.existingKeys);
  const suggestions: CategorySplitSuggestion[] = [];
  let projectedTabsCount = input.activeTabsCategoryCount;
  let projectedTotalCount = input.totalTaxonomyCategoryCount;

  for (const draft of drafts) {
    if (projectedTotalCount >= WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES) break;
    if (!isBookmarks && projectedTabsCount >= WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) break;

    const appliesToTabs = isBookmarks ? projectedTabsCount < WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP : true;
    const adjustedDraft = appliesToTabs === draft.appliesToTabs ? draft : { ...draft, appliesToTabs };
    const matchingDomains = Array.from(new Set(draft.slice.domains.map((d) => d.trim().toLowerCase()).filter(Boolean)));

    suggestions.push({
      id: draft.id,
      surface: input.surface,
      parentCategoryKey: draft.cat.categoryKey,
      parentCategoryLabel: draft.cat.categoryLabel,
      subcategoryLabel: draft.slice.label.trim(),
      proposedCategoryKey: allocateCategoryKey(draft.slice.label, draft.cat.categoryKey, usedKeys),
      proposedColor: allocateColor(usedColors, suggestions.length),
      itemCount: draft.slice.itemCount,
      parentTotalCount: draft.cat.itemCount,
      shareOfTotal: draft.shareOfTotal,
      shareOfParent: draft.shareOfParent,
      observedSessions: draft.observedSessions,
      corroboratedByBookmarkFolder: draft.corroboratedByBookmarkFolder,
      matchingDomains,
      ...(draft.slice.tabIds?.length ? { matchingTabIds: [...draft.slice.tabIds] } : {}),
      ...(draft.slice.bookmarkIds?.length ? { matchingBookmarkIds: [...draft.slice.bookmarkIds] } : {}),
      appliesToTabs: adjustedDraft.appliesToTabs,
      appliesToBookmarks: adjustedDraft.appliesToBookmarks,
      reason: buildReason(adjustedDraft, isBookmarks),
    });

    projectedTotalCount += 1;
    if (adjustedDraft.appliesToTabs) projectedTabsCount += 1;
  }

  return suggestions;
}

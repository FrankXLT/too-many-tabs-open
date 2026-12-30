/**
 * Wave 7 TypeScript data contracts for category surface scopes, hierarchy depth
 * preferences, and subcategory split-to-category graduation.
 * Leaf module: zero runtime code and zero runtime imports.
 */

import type { TabGroupColor } from './types';

/** Surface on which a category can be actively targeted. */
export type CategoryScopeSurface = 'tabs' | 'bookmarks';

/** Conceptual lens used to group items into a second-level subgroup. */
export type SubgroupLens = 'subcategory' | 'purpose' | 'intent';

/** Maximum structural nesting depth supported for hierarchy preferences. */
export type DepthLevel = 1 | 2 | 3;

/** UI surface where a category split suggestion originated. */
export type SplitSuggestionSurface = 'tabs' | 'bookmarks';

/** Proposed promotion of a persistent subcategory into a top-level category. */
export type CategorySplitSuggestion = {
  id: string;
  surface: SplitSuggestionSurface;
  parentCategoryKey: string;
  parentCategoryLabel: string;
  subcategoryLabel: string;
  proposedCategoryKey: string;
  proposedColor: TabGroupColor;
  itemCount: number;
  parentTotalCount: number;
  shareOfTotal: number;
  shareOfParent: number;
  observedSessions: number;
  corroboratedByBookmarkFolder: boolean;
  matchingDomains: string[];
  matchingTabIds?: number[];
  matchingBookmarkIds?: string[];
  appliesToTabs: boolean;
  appliesToBookmarks: boolean;
  reason: string;
};

/** Session and day persistence counters for a recurring subcategory key. */
export type SubcategoryPersistenceEntry = {
  sessionIds: string[];
  dayKeys: string[];
  lastCount: number;
  lastSeenAt: number;
};

/** Persisted Wave 7 state envelope for split persistence and dismissed splits. */
export type Wave7StateEnvelope = {
  schemaVersion: 1;
  persistence: Record<string, SubcategoryPersistenceEntry>;
  dismissedSplitIds: string[];
  protectedFolderKeys?: string[];
  [key: string]: unknown;
};

/** User-configured hierarchy depth and subgroup threshold preferences. */
export type HierarchyPrefs = {
  liveTabsMaxDepth: 1 | 2;
  minSubgroupItems: number;
  softMaxSubgroupItems: number;
  bookmarksMaxDepth: DepthLevel;
};

/** Wave 7 snapshot surfaced to UI panels for hierarchy controls and split prompts. */
export type Wave7PanelSnapshot = {
  hierarchyPrefs: HierarchyPrefs;
  splitSuggestions: CategorySplitSuggestion[];
  liveTabsCategoryCount: number;
  liveTabsCategoryCap: number;
  activeTabCount: number;
  protectedFolderKeys?: string[];
};

/** Discriminated Wave 7 request messages sent from UI surfaces to background. */
export type Wave7MessageRequest =
  | { type: 'tmto:getWave7State' }
  | { type: 'tmto:setCategoryScopes'; categoryKey: string; appliesToTabs: boolean; appliesToBookmarks: boolean }
  | { type: 'tmto:setHierarchyPrefs'; liveTabsMaxDepth?: 1 | 2; minSubgroupItems?: number; softMaxSubgroupItems?: number; bookmarksMaxDepth?: DepthLevel }
  | { type: 'tmto:promoteSplit'; suggestion: CategorySplitSuggestion }
  | { type: 'tmto:dismissSplit'; splitId: string; keepAsSubgroup?: boolean };

/** Summary counts of changes applied when committing a Wave 7 update. */
export type Wave7AppliedCounts = {
  categoriesAdded: number;
  rulesAdded: number;
  splitsPromoted: number;
};

/** Standard payload returned by Wave 7 background message handlers. */
export type Wave7Response = {
  ok: boolean;
  error?: string;
  snapshot?: Wave7PanelSnapshot;
  applied?: Wave7AppliedCounts;
  updatedCategoryKey?: string;
};

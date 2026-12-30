/**
 * Wave 7 TypeScript data contracts for category surface scopes, hierarchy depth
 * preferences, subcategory split-to-category graduation, and onboarding scan/apply.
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
export type SplitSuggestionSurface = 'tabs' | 'bookmarks' | 'onboarding';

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

/** Persisted Wave 7 state envelope for split persistence and onboarding dismissal. */
export type Wave7StateEnvelope = {
  schemaVersion: 1;
  persistence: Record<string, SubcategoryPersistenceEntry>;
  dismissedSplitIds: string[];
  onboardingBannerDismissed: boolean;
  lastTunedAt?: number;
  [key: string]: unknown;
};

/** Signal source scanned during taxonomy onboarding discovery. */
export type OnboardingSource = 'bookmarks' | 'tabs' | 'tabGroups' | 'history';

/** Proposed category discovered during onboarding or split graduation. */
export type OnboardingProposedCategory = {
  key: string;
  label: string;
  color: TabGroupColor;
  appliesToTabs: boolean;
  appliesToBookmarks: boolean;
  reason: string;
  source: OnboardingSource | 'split';
  itemCount: number;
  sampleDomains: string[];
  adoptionOfExistingKey?: string;
  selected?: boolean;
};

/** Proposed domain-to-category rule discovered during onboarding scan. */
export type OnboardingProposedRule = {
  domain: string;
  categoryKey: string;
  categoryLabel: string;
  confidence: number;
  isMultiTopic?: boolean;
  reason: string;
  source: OnboardingSource;
};

/** Aggregated visit count for a single domain supplied from browser history. */
export type OnboardingHistoryDomainCount = {
  domain: string;
  visitCount: number;
};

/** Action selected by AI consolidation for unmatched bookmark folders. */
export type OnboardingAiDecisionAction =
  | 'map_to_existing'
  | 'merge_into_broad_category'
  | 'ignore_junk';

/** AI consolidation decision grouping one or more unmatched bookmark folders. */
export type OnboardingAiDecision = {
  action: OnboardingAiDecisionAction;
  folderIds: string[];
  targetCategoryKey?: string;
  mergedLabel?: string;
  reason?: string;
};

/** Unmatched bookmark folder candidate submitted for AI consolidation. */
export type OnboardingUnmatchedFolderCandidate = {
  id: string;
  title: string;
  itemCount: number;
  topDomains: string[];
};

/** Consolidated folder entry mapped into a broad or existing category. */
export type OnboardingConsolidatedFolder = {
  folderTitle: string;
  targetCategoryKey: string;
  targetCategoryLabel: string;
  itemCount: number;
};

/** Quantitative summary of sources inspected during an onboarding scan. */
export type OnboardingScanSummary = {
  bookmarkFolderCount: number;
  bookmarkCount: number;
  openTabCount: number;
  tabGroupCount: number;
  historyDomainCount: number;
  historyScanned: boolean;
  historyRevoked: boolean;
  aiConsolidated?: boolean;
};

/** Full onboarding discovery payload returned to the UI wizard. */
export type OnboardingScanResult = {
  summary: OnboardingScanSummary;
  proposedCategories: OnboardingProposedCategory[];
  proposedRules: OnboardingProposedRule[];
  splitSuggestions: CategorySplitSuggestion[];
  warnings: string[];
  consolidatedFolders?: OnboardingConsolidatedFolder[];
  consolidatedSummaryNote?: string;
};

/** User-confirmed subset of onboarding proposals to commit to taxonomy and rules. */
export type OnboardingApplySelection = {
  categories: OnboardingProposedCategory[];
  rules: OnboardingProposedRule[];
  promoteSplits: CategorySplitSuggestion[];
};

/** User-configured hierarchy depth and subgroup threshold preferences. */
export type HierarchyPrefs = {
  liveTabsMaxDepth: 1 | 2;
  minSubgroupItems: number;
  bookmarksMaxDepth: DepthLevel;
};

/** Wave 7 snapshot surfaced to UI panels for hierarchy controls and split prompts. */
export type Wave7PanelSnapshot = {
  hierarchyPrefs: HierarchyPrefs;
  splitSuggestions: CategorySplitSuggestion[];
  onboardingBannerDismissed: boolean;
  isUncustomizedDefault: boolean;
  liveTabsCategoryCount: number;
  liveTabsCategoryCap: number;
  activeTabCount: number;
};

/** Discriminated Wave 7 request messages sent from UI surfaces to background. */
export type Wave7MessageRequest =
  | { type: 'tmto:getWave7State' }
  | { type: 'tmto:setCategoryScopes'; categoryKey: string; appliesToTabs: boolean; appliesToBookmarks: boolean }
  | { type: 'tmto:setHierarchyPrefs'; liveTabsMaxDepth?: 1 | 2; minSubgroupItems?: number; bookmarksMaxDepth?: DepthLevel }
  | { type: 'tmto:promoteSplit'; suggestion: CategorySplitSuggestion }
  | { type: 'tmto:dismissSplit'; splitId: string; keepAsSubgroup?: boolean }
  | { type: 'tmto:runOnboardingScan'; historyCounts?: OnboardingHistoryDomainCount[]; historyRevoked?: boolean }
  | { type: 'tmto:applyOnboarding'; selection: OnboardingApplySelection }
  | { type: 'tmto:dismissOnboardingBanner' };

/** Summary counts of changes applied when committing an onboarding selection. */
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
  scanResult?: OnboardingScanResult;
  applied?: Wave7AppliedCounts;
  updatedCategoryKey?: string;
};

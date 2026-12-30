import { WAVE7_HIERARCHY } from '../config/constants';
import type {
  OnboardingAiDecision,
  OnboardingConsolidatedFolder,
  OnboardingProposedCategory,
  OnboardingUnmatchedFolderCandidate,
} from '../models/wave7Types';

/** Deterministic thresholds governing onboarding consolidation and pre-selection. */
export const ONBOARDING_THRESHOLDS = {
  MIN_GROUP_TABS: 5,
  MIN_SINGLE_FOLDER_ITEMS: 8,
  MIN_MERGED_OR_TAB_ITEMS: 6,
  MAX_PROPOSED_CATEGORIES: 4,
  PRECHECK_MIN_ITEMS: 10,
  LIVE_TABS_CAP: WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP,
} as const;

/** Generic archive, root, and catch-all folder titles excluded from becoming categories. */
export const JUNK_ONBOARDING_FOLDERS: ReadonlySet<string> = new Set([
  'old',
  'misc',
  'miscellaneous',
  'other',
  'others',
  'temp',
  'temporary',
  'archive',
  'archives',
  'untitled',
  'new folder',
  'bookmarks',
  'saved',
  'tmto saved',
  'to read',
  'read later',
  'links',
  'general',
  'stuff',
]);

/** Ordered synonym map rolling common bookmark folder themes into built-in categories. */
export const SEMANTIC_SYNONYM_MAP: Readonly<Record<string, readonly string[]>> = {
  finance: [
    'banking', 'bank', 'bills', 'bill', 'credit cards', 'credit card', 'loans',
    'loan', 'mortgage', 'taxes', 'tax', 'investments', 'investing', 'invest',
    'stocks', 'retirement', '401k', 'ira', 'crypto', 'budget', 'insurance',
    'payroll', 'statements', 'receipts',
  ],
  entertainment: [
    'games', 'gaming', 'elite dangerous', 'steam', 'movies', 'movie', 'tv',
    'streaming', 'video', 'videos', 'youtube', 'music', 'podcasts', 'podcast',
    'anime', 'comics',
  ],
  productivity: [
    'projects', 'project', 'work', 'tools', 'dev', 'development', 'notes',
    'tasks', 'office', 'work docs', 'cloud admin',
  ],
  shopping: [
    'deals', 'wishlist', 'orders', 'amazon', 'gear', 'parts', 'store', 'coupons',
  ],
  research: [
    'reference', 'manuals', 'manual', 'learning', 'courses', 'course', 'docs',
    'wiki', 'tutorials', 'tutorial', 'science', 'reading',
  ],
  social: ['community', 'forums', 'forum', 'reddit', 'friends', 'groups'],
  travel: [
    'flights', 'flight', 'hotels', 'hotel', 'trips', 'trip', 'vacation',
    'maps', 'airlines', 'airline',
  ],
  inbox: ['mail', 'email', 'messages', 'calendar', 'chat'],
};

type SemanticEntry = { categoryKey: string; phrase: string; isMultiWord: boolean };

const ORDERED_SEMANTIC_CATEGORIES = Object.keys(SEMANTIC_SYNONYM_MAP);

const MULTI_WORD_SEMANTICS: readonly SemanticEntry[] = ORDERED_SEMANTIC_CATEGORIES
  .flatMap((categoryKey) =>
    (SEMANTIC_SYNONYM_MAP[categoryKey] ?? [])
      .filter((phrase) => phrase.includes(' '))
      .map((phrase) => ({ categoryKey, phrase, isMultiWord: true })),
  )
  .sort((a, b) => b.phrase.length - a.phrase.length);

const SINGLE_TOKEN_SEMANTICS: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const categoryKey of ORDERED_SEMANTIC_CATEGORIES) {
    for (const term of SEMANTIC_SYNONYM_MAP[categoryKey] ?? []) {
      if (term.includes(' ')) continue;
      const list = map.get(term);
      if (list) list.push(categoryKey);
      else map.set(term, [categoryKey]);
    }
  }
  return map;
})();

/** Proposal candidate accepted by `consolidateProposals`, preserving optional multi-source hints. */
export type ConsolidateProposalInput = OnboardingProposedCategory & {
  sources?: readonly string[];
  isMergedSibling?: boolean;
};

/** Output of `consolidateProposals` ready for `OnboardingScanResult`. */
export type ConsolidateProposalsResult = {
  proposedCategories: OnboardingProposedCategory[];
  consolidatedFolders: OnboardingConsolidatedFolder[];
  consolidatedSummaryNote?: string;
};

/** Result of validating and deduplicating AI folder consolidation decisions. */
export type ResolvedAiFolderDecisions = {
  mapToExisting: Map<string, string>;
  merges: Array<{ mergedLabel: string; folderIds: string[] }>;
  ignoredIds: Set<string>;
};

/** Returns `true` when `title` is a generic junk/catch-all folder name (ignoring trailing numbers/punctuation). */
export function isJunkOnboardingFolder(title: string): boolean {
  const collapsed = title.trim().toLowerCase().replace(/\s+/g, ' ');
  const strippedEdges = collapsed.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  if (!strippedEdges) return false;
  if (JUNK_ONBOARDING_FOLDERS.has(strippedEdges)) return true;
  const withoutTrailingNums = strippedEdges.replace(/[\s\-_#()[\]./0-9]+$/g, '').trim();
  return withoutTrailingNums.length > 0 && JUNK_ONBOARDING_FOLDERS.has(withoutTrailingNums);
}

/** Normalizes folder titles by splitting separators and `and` into clean lowercase alphanumeric tokens. */
export function normalizeFolderTitleTokens(title: string): string {
  return title
    .toLowerCase()
    .replace(/[/&,|\-_]+/g, ' ')
    .replace(/\band\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Converts a category label into a lowercase hyphenated slug (`'category'` fallback). */
export function normalizeCategoryKeySlug(label: string): string {
  const slug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug : 'category';
}

/**
 * Maps a bookmark folder or tab group title into an available built-in parent category
 * using multi-word phrases first, then individual tokens, breaking ties by `SEMANTIC_SYNONYM_MAP` order.
 */
export function matchSemanticParentCategory(
  title: string,
  availableCategoryKeys: ReadonlySet<string>,
): string | null {
  const normalized = normalizeFolderTitleTokens(title);
  if (!normalized) return null;

  const scores = new Map<string, number>();
  const addHit = (categoryKey: string): void => {
    if (!availableCategoryKeys.has(categoryKey)) return;
    scores.set(categoryKey, (scores.get(categoryKey) ?? 0) + 1);
  };

  let remaining = ` ${normalized} `;
  for (const entry of MULTI_WORD_SEMANTICS) {
    if (!availableCategoryKeys.has(entry.categoryKey)) continue;
    const needle = ` ${entry.phrase} `;
    while (remaining.includes(needle)) {
      addHit(entry.categoryKey);
      remaining = remaining.replace(needle, ' ');
    }
  }

  for (const token of remaining.trim().split(' ')) {
    if (!token) continue;
    const matchedCategories = SINGLE_TOKEN_SEMANTICS.get(token);
    if (!matchedCategories) continue;
    for (const categoryKey of matchedCategories) addHit(categoryKey);
  }

  let bestKey: string | null = null;
  let bestScore = 0;
  for (const categoryKey of ORDERED_SEMANTIC_CATEGORIES) {
    const score = scores.get(categoryKey) ?? 0;
    if (score > bestScore) {
      bestScore = score;
      bestKey = categoryKey;
    }
  }
  return bestKey;
}

function matchesExistingSubgroupLabel(title: string, existingSubgroupLabels?: ReadonlySet<string>): boolean {
  if (!existingSubgroupLabels || existingSubgroupLabels.size === 0) return false;
  const trimmedLower = title.trim().toLowerCase();
  if (!trimmedLower) return false;
  const tokenNorm = normalizeFolderTitleTokens(title);
  if (existingSubgroupLabels.has(trimmedLower) || (tokenNorm && existingSubgroupLabels.has(tokenNorm))) {
    return true;
  }
  for (const existing of existingSubgroupLabels) {
    const existingLower = existing.trim().toLowerCase();
    if (existingLower === trimmedLower) return true;
    if (tokenNorm && normalizeFolderTitleTokens(existing) === tokenNorm) return true;
  }
  return false;
}

/**
 * Determines whether a Chrome Tab Group should be excluded from new-category proposals
 * and whether a small group matching an existing category is restricted to color adoption only.
 */
export function shouldExcludeTabGroup(params: {
  groupId?: number;
  title: string;
  tabCount: number;
  trackedMobileGroupIds?: ReadonlySet<number>;
  existingSubgroupLabels?: ReadonlySet<string>;
  matchedExistingCategoryKey?: string | null;
}): { exclude: boolean; allowColorAdoptionOnly: boolean } {
  if (params.groupId !== undefined && params.trackedMobileGroupIds?.has(params.groupId)) {
    return { exclude: true, allowColorAdoptionOnly: false };
  }
  if (matchesExistingSubgroupLabel(params.title, params.existingSubgroupLabels)) {
    return { exclude: true, allowColorAdoptionOnly: false };
  }
  if (params.tabCount < ONBOARDING_THRESHOLDS.MIN_GROUP_TABS) {
    return {
      exclude: true,
      allowColorAdoptionOnly: Boolean(params.matchedExistingCategoryKey),
    };
  }
  return { exclude: false, allowColorAdoptionOnly: false };
}

/** Formats a concise summary note listing rolled-up folder count and top target category labels. */
export function formatConsolidationSummaryNote(
  folders: readonly OnboardingConsolidatedFolder[],
): string | undefined {
  if (folders.length === 0) return undefined;

  const stats = new Map<string, { count: number; firstIndex: number }>();
  folders.forEach((folder, idx) => {
    const label = folder.targetCategoryLabel.trim();
    if (!label) return;
    const prev = stats.get(label);
    if (prev) prev.count += 1;
    else stats.set(label, { count: 1, firstIndex: idx });
  });

  if (stats.size === 0) return undefined;
  const orderedLabels = [...stats.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].firstIndex - b[1].firstIndex)
    .map(([label]) => label);

  const joined =
    orderedLabels.length === 1
      ? orderedLabels[0]!
      : `${orderedLabels.slice(0, -1).join(', ')} & ${orderedLabels[orderedLabels.length - 1]!}`;
  const count = folders.length;
  return `${count} folder${count === 1 ? '' : 's'} rolled into ${joined}`;
}

function meetsNewProposalThreshold(candidate: ConsolidateProposalInput): boolean {
  const hasTabGroupSource = candidate.sources
    ? candidate.sources.includes('tabGroups')
    : candidate.source === 'tabGroups';
  if (hasTabGroupSource) {
    return candidate.itemCount >= ONBOARDING_THRESHOLDS.MIN_GROUP_TABS;
  }
  const hasTabSource = candidate.sources
    ? candidate.sources.includes('tabs')
    : candidate.source === 'tabs';
  const minItems =
    hasTabSource || candidate.isMergedSibling === true
      ? ONBOARDING_THRESHOLDS.MIN_MERGED_OR_TAB_ITEMS
      : ONBOARDING_THRESHOLDS.MIN_SINGLE_FOLDER_ITEMS;
  return candidate.itemCount >= minItems;
}

/**
 * Filters, ranks, caps, and allocates Live Tabs headroom across onboarding category proposals,
 * applying conservative pre-checked selection defaults and formatting the consolidation summary note.
 */
export function consolidateProposals(params: {
  proposed: readonly ConsolidateProposalInput[];
  existingLiveTabCount: number;
  liveTabsCap?: number;
  maxNewProposals?: number;
  consolidatedFolders?: readonly OnboardingConsolidatedFolder[];
}): ConsolidateProposalsResult {
  const liveTabsCap = params.liveTabsCap ?? ONBOARDING_THRESHOLDS.LIVE_TABS_CAP;
  const maxNewProposals = params.maxNewProposals ?? ONBOARDING_THRESHOLDS.MAX_PROPOSED_CATEGORIES;
  const consolidatedFolders = [...(params.consolidatedFolders ?? [])];

  const adoptions: OnboardingProposedCategory[] = [];
  const newCandidates: ConsolidateProposalInput[] = [];

  for (const proposal of params.proposed) {
    if (proposal.adoptionOfExistingKey) {
      adoptions.push({ ...proposal, selected: true });
    } else if (meetsNewProposalThreshold(proposal)) {
      newCandidates.push(proposal);
    }
  }

  newCandidates.sort((a, b) => b.itemCount - a.itemCount || a.label.localeCompare(b.label));
  const cappedNew = newCandidates.slice(0, Math.max(0, maxNewProposals));

  let remainingLiveSlots = Math.max(0, liveTabsCap - params.existingLiveTabCount);
  const allocatedNew: OnboardingProposedCategory[] = cappedNew.map((candidate) => {
    let appliesToTabs = candidate.appliesToTabs;
    let appliesToBookmarks = candidate.appliesToBookmarks;

    if (appliesToTabs) {
      if (remainingLiveSlots > 0) {
        remainingLiveSlots -= 1;
      } else {
        appliesToTabs = false;
        appliesToBookmarks = true;
      }
    }

    const selected = Boolean(appliesToTabs && candidate.itemCount >= ONBOARDING_THRESHOLDS.PRECHECK_MIN_ITEMS);
    return {
      ...candidate,
      appliesToTabs,
      appliesToBookmarks,
      selected,
    };
  });

  return {
    proposedCategories: [...adoptions, ...allocatedNew],
    consolidatedFolders,
    consolidatedSummaryNote: formatConsolidationSummaryNote(consolidatedFolders),
  };
}

function resolveExistingKey(
  rawKey: string | undefined,
  existingCategoryByKey: ReadonlyMap<string, unknown> | ReadonlySet<string>,
): string | null {
  const trimmed = rawKey?.trim() ?? '';
  if (!trimmed) return null;
  if (existingCategoryByKey.has(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  if (existingCategoryByKey.has(lower)) return lower;
  return null;
}

/**
 * Validates AI consolidation decisions against known candidate IDs and existing categories,
 * blocks junk merged labels, and prevents a folder from being assigned more than once.
 */
export function resolveAiFolderDecisions(
  candidates: readonly OnboardingUnmatchedFolderCandidate[],
  decisions: readonly OnboardingAiDecision[],
  existingCategoryByKey: ReadonlyMap<string, unknown> | ReadonlySet<string>,
): ResolvedAiFolderDecisions {
  const validIds = new Set(candidates.map((candidate) => candidate.id));
  const assignedIds = new Set<string>();
  const mapToExisting = new Map<string, string>();
  const mergesBySlug = new Map<string, { mergedLabel: string; folderIds: string[] }>();
  const ignoredIds = new Set<string>();

  for (const decision of decisions) {
    const eligibleIds: string[] = [];
    const seenInDecision = new Set<string>();
    for (const folderId of decision.folderIds) {
      if (!validIds.has(folderId) || assignedIds.has(folderId) || seenInDecision.has(folderId)) continue;
      seenInDecision.add(folderId);
      eligibleIds.push(folderId);
    }
    if (eligibleIds.length === 0) continue;

    if (decision.action === 'map_to_existing') {
      const targetKey = resolveExistingKey(decision.targetCategoryKey, existingCategoryByKey);
      if (!targetKey) continue;
      for (const folderId of eligibleIds) {
        assignedIds.add(folderId);
        mapToExisting.set(folderId, targetKey);
      }
      continue;
    }

    if (decision.action === 'merge_into_broad_category') {
      const mergedLabel = decision.mergedLabel?.trim() ?? '';
      if (!mergedLabel || isJunkOnboardingFolder(mergedLabel)) continue;
      const slug = normalizeCategoryKeySlug(mergedLabel);
      const existingMerge = mergesBySlug.get(slug);
      if (existingMerge) {
        existingMerge.folderIds.push(...eligibleIds);
      } else {
        mergesBySlug.set(slug, { mergedLabel, folderIds: [...eligibleIds] });
      }
      for (const folderId of eligibleIds) assignedIds.add(folderId);
      continue;
    }

    if (decision.action === 'ignore_junk') {
      for (const folderId of eligibleIds) {
        assignedIds.add(folderId);
        ignoredIds.add(folderId);
      }
    }
  }

  return {
    mapToExisting,
    merges: [...mergesBySlug.values()],
    ignoredIds,
  };
}

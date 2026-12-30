/**
 * Pure hierarchy policy helpers for Wave 7 two-stage grouping, subgroup lens
 * classification, minimum floor pruning, and contiguous tether pair ordering.
 * Zero `chrome.*` runtime dependencies.
 */

import { JUNK_SUBGROUP_LABELS, WAVE7_HIERARCHY } from '../config/constants';
import type { DepthLevel, SubgroupLens } from '../models/wave7Types';

/** Minimum items required to materialize an explicit second-level subgroup header. */
export const MIN_SUBGROUP_FLOOR = WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR;

/** Generic container words that form junk subgroup names when paired with junk adjectives. */
const JUNK_CONTAINER_WORDS: ReadonlySet<string> = new Set([
  'tab', 'tabs', 'item', 'items', 'link', 'links', 'bookmark', 'bookmarks',
  'page', 'pages', 'site', 'sites', 'url', 'urls', 'group', 'groups',
  'folder', 'folders', 'subgroup', 'subgroups', 'entry', 'entries', 'stuff',
]);

const PURPOSE_ROLE_RE =
  /\b(?:dashboard|dashboards|console|consoles|admin|admins|docs|documentation|reference|references|portal|portals|login|billing|settings|tools|manuals|manual|guide|guides)\b/i;

const INTENT_CUE_RE =
  /\b(?:compare|comparison|buy|buying|parts|pricing|price|vs|review|reviews|cart|checkout|flights|flight|booking|bookings|troubleshooting|troubleshoot|research|setup|upgrade|upgrades|quotes|quote)\b/i;

const TRANSIENT_ERRAND_RE =
  /\b(?:checkout|cart|search|compare|vs|buy|quote|quotes|temp|temporary|today)\b/i;

/** Input signals used to infer the semantic lens of a candidate subgroup. */
export type InferSubgroupLensInput = {
  surface: 'tabs' | 'bookmarks';
  label: string;
  domains: string[];
  hasActiveTether?: boolean;
  hasSessionEpoch?: boolean;
};

/** Candidate cluster input for minimum-floor subgroup partitioning. */
export type SubgroupClusterInput<T> = {
  id: string;
  label: string;
  items: T[];
  isTether?: boolean;
};

/** Partitioned clusters split into explicit subgroups, adjacent tether pairs, and stragglers. */
export type PartitionedClusters<T> = {
  subgroups: Array<SubgroupClusterInput<T>>;
  contiguousPairs: T[][];
  stragglers: T[];
};

/** Clamps user-configured minimum subgroup size to `[3, 8]`, falling back to `3`. */
export function clampMinSubgroupItems(value?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return WAVE7_HIERARCHY.DEFAULT_MIN_SUBGROUP_ITEMS;
  }
  const rounded = Math.round(value);
  return Math.max(
    WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR,
    Math.min(WAVE7_HIERARCHY.MIN_SUBGROUP_MAX, rounded),
  );
}

/** Clamps maximum structural nesting depth (`1|2` for tabs, `1|2|3` for bookmarks; default `2`). */
export function clampMaxDepth(value: number | undefined, surface: 'tabs' | 'bookmarks'): DepthLevel {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return surface === 'tabs'
      ? WAVE7_HIERARCHY.DEFAULT_LIVE_MAX_DEPTH
      : WAVE7_HIERARCHY.DEFAULT_BOOKMARKS_MAX_DEPTH;
  }
  const rounded = Math.round(value);
  if (surface === 'tabs') {
    return rounded <= 1 ? 1 : 2;
  }
  if (rounded <= 1) return 1;
  if (rounded >= 3) return 3;
  return 2;
}

/** Normalizes a subgroup label into a lowercase, trimmed, punctuation-stripped token. */
export function normalizeSubgroupToken(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Returns true if a subgroup label is empty/short or generic junk like `"Misc Tabs"`. */
export function isJunkSubgroupLabel(label: string): boolean {
  const trimmed = label.trim();
  if (trimmed.length < 2) return true;
  const token = normalizeSubgroupToken(trimmed);
  if (token.length < 2) return true;
  if (JUNK_SUBGROUP_LABELS.has(token)) return true;

  const words = token.split(' ');
  const hasJunkWord = words.some((word) => JUNK_SUBGROUP_LABELS.has(word));
  if (!hasJunkWord) return false;
  return words.every((word) => JUNK_SUBGROUP_LABELS.has(word) || JUNK_CONTAINER_WORDS.has(word));
}

/** Infers whether a candidate subgroup represents a `'purpose'`, `'intent'`, or `'subcategory'` lens. */
export function inferSubgroupLens(input: InferSubgroupLensInput): SubgroupLens {
  const token = normalizeSubgroupToken(input.label);
  if (PURPOSE_ROLE_RE.test(token)) {
    return 'purpose';
  }
  if (input.surface === 'bookmarks') {
    return 'subcategory';
  }
  if (input.hasActiveTether || input.hasSessionEpoch || INTENT_CUE_RE.test(token)) {
    return 'intent';
  }
  return 'subcategory';
}

/** Returns true only for durable subject subcategories (excludes transient errand labels). */
export function isDurableSubcategoryLens(lens: SubgroupLens, label: string): boolean {
  if (lens !== 'subcategory') return false;
  if (isJunkSubgroupLabel(label)) return false;
  const token = normalizeSubgroupToken(label);
  return !TRANSIENT_ERRAND_RE.test(token);
}

/**
 * Partitions candidate clusters against the minimum subgroup floor:
 * - Junk labels are routed to `stragglers` (never creating a `"Misc"` subgroup).
 * - Clusters with `items.length >= floor` become explicit `subgroups`.
 * - Tethered pairs (`isTether && 2 <= items.length < floor`) become `contiguousPairs`.
 * - Remaining small clusters fall back to `stragglers`.
 */
export function partitionClustersByMinFloor<T>(
  clusters: ReadonlyArray<SubgroupClusterInput<T>>,
  minItems?: number,
): PartitionedClusters<T> {
  const floor = clampMinSubgroupItems(minItems);
  const subgroups: Array<SubgroupClusterInput<T>> = [];
  const contiguousPairs: T[][] = [];
  const stragglers: T[] = [];

  for (const cluster of clusters) {
    if (cluster.items.length === 0) continue;
    if (isJunkSubgroupLabel(cluster.label)) {
      stragglers.push(...cluster.items);
      continue;
    }
    if (cluster.items.length >= floor) {
      subgroups.push({ ...cluster, items: [...cluster.items] });
      continue;
    }
    if (cluster.isTether && cluster.items.length >= 2) {
      contiguousPairs.push([...cluster.items]);
      continue;
    }
    stragglers.push(...cluster.items);
  }

  return { subgroups, contiguousPairs, stragglers };
}

/**
 * Reorders direct (non-subgrouped) tabs so tethered pair members appear side-by-side
 * at the first member's position while preserving original relative order for unpaired tabs.
 */
export function orderDirectTabsWithTetherPairs<T extends { id: number }>(
  directTabs: T[],
  tetherPairs: ReadonlyArray<ReadonlyArray<number>>,
): T[] {
  if (directTabs.length <= 1 || tetherPairs.length === 0) return [...directTabs];

  const tabById = new Map<number, T>();
  const indexById = new Map<number, number>();
  directTabs.forEach((tab, index) => {
    tabById.set(tab.id, tab);
    indexById.set(tab.id, index);
  });

  const claimedIds = new Set<number>();
  const pairByAnchorId = new Map<number, T[]>();

  for (const rawPair of tetherPairs) {
    const memberIds = Array.from(new Set(rawPair)).filter(
      (id) => tabById.has(id) && !claimedIds.has(id),
    );
    if (memberIds.length < 2) continue;

    let anchorId = memberIds[0]!;
    let minIndex = indexById.get(anchorId)!;
    for (const id of memberIds) {
      claimedIds.add(id);
      const idx = indexById.get(id)!;
      if (idx < minIndex) {
        minIndex = idx;
        anchorId = id;
      }
    }
    pairByAnchorId.set(anchorId, memberIds.map((id) => tabById.get(id)!));
  }

  const ordered: T[] = [];
  for (const tab of directTabs) {
    if (!claimedIds.has(tab.id)) {
      ordered.push(tab);
      continue;
    }
    const pairedGroup = pairByAnchorId.get(tab.id);
    if (pairedGroup) {
      ordered.push(...pairedGroup);
    }
  }
  return ordered;
}

/** Returns true when another level of subgroup nesting is allowed by depth and floor bounds. */
export function canFormNestedSubgroups(
  itemCount: number,
  depth: number,
  maxDepth: DepthLevel,
  minItems?: number,
): boolean {
  const floor = clampMinSubgroupItems(minItems);
  return depth < maxDepth && itemCount >= floor;
}

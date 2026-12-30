/**
 * Pure hierarchy policy helpers for Wave 7 two-stage grouping, subgroup lens
 * classification, minimum floor pruning, and contiguous tether pair ordering.
 * Zero `chrome.*` runtime dependencies.
 */

import { JUNK_SUBGROUP_LABELS, WAVE7_HIERARCHY } from '../config/constants';
import type { DepthLevel, SubgroupLens } from '../models/wave7Types';

/** Minimum items required to materialize an explicit second-level subgroup header. */
export const MIN_SUBGROUP_FLOOR = WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR;

/** Allowed user-configurable soft-max subgroup item caps. */
export const SOFT_MAX_SUBGROUP_OPTIONS = WAVE7_HIERARCHY.SOFT_MAX_SUBGROUP_OPTIONS;

/** Normalized minimum and soft-max subgroup bounds. */
export interface SubgroupBounds {
  minSubgroupItems: number;
  softMaxSubgroupItems: number;
}

/** Generic container words that form junk subgroup names when paired with junk adjectives or indices. */
const JUNK_CONTAINER_WORDS: ReadonlySet<string> = new Set([
  'tab', 'tabs', 'item', 'items', 'link', 'links', 'bookmark', 'bookmarks',
  'page', 'pages', 'site', 'sites', 'url', 'urls', 'group', 'groups',
  'folder', 'folders', 'subgroup', 'subgroups', 'entry', 'entries', 'stuff',
  'part', 'parts', 'batch', 'batches', 'section', 'sections', 'set', 'sets',
  'cluster', 'clusters', 'bucket', 'buckets', 'collection', 'collections',
  'list', 'lists', 'category', 'categories',
]);

const BROAD_HUB_PREFIXES: readonly string[] = [
  'amazon.', 'reddit.', 'youtube.', 'github.', 'gitlab.', 'google.', 'notion.',
  'medium.', 'substack.', 'twitter.', 'wikipedia.', 'facebook.', 'instagram.',
  'linkedin.', 'pinterest.', 'tiktok.', 'ebay.', 'etsy.',
];

const TITLE_STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from',
  'has', 'have', 'he', 'in', 'is', 'it', 'its', 'of', 'on', 'or',
  'that', 'the', 'to', 'was', 'were', 'will', 'with', 'this', 'these',
  'those', 'your', 'you', 'we', 'our', 'not', 'but', 'can', 'all',
  'if', 'into', 'about', 'more', 'new', 'my', 'me', 'up', 'out',
  'so', 'no', 'yes', 'do', 'did', 'does', 'how', 'what', 'when',
  'where', 'who', 'why', 'via', 'vs',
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

/**
 * Snaps a candidate soft-max subgroup cap to `[8, 10, 12, 15, 20]` (defaulting to `12`
 * when non-finite, tie-breaking higher) and enforces `softMax >= 2 * minSubgroupItems`.
 */
export function clampSoftMaxSubgroupItems(raw: unknown, minSubgroupItems?: number): number {
  const min = clampMinSubgroupItems(minSubgroupItems);
  let snapped: number = WAVE7_HIERARCHY.DEFAULT_SOFT_MAX_SUBGROUP_ITEMS;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const clamped = Math.max(
      WAVE7_HIERARCHY.SOFT_MAX_SUBGROUP_MIN,
      Math.min(WAVE7_HIERARCHY.SOFT_MAX_SUBGROUP_MAX, raw),
    );
    let bestDist = Infinity;
    for (const option of SOFT_MAX_SUBGROUP_OPTIONS) {
      const dist = Math.abs(option - clamped);
      if (dist <= bestDist) {
        bestDist = dist;
        snapped = option;
      }
    }
  }
  const minRequired = 2 * min;
  if (snapped < minRequired) {
    return (
      SOFT_MAX_SUBGROUP_OPTIONS.find((option) => option >= minRequired) ??
      WAVE7_HIERARCHY.SOFT_MAX_SUBGROUP_MAX
    );
  }
  return snapped;
}

/** Normalizes user-provided min and soft-max subgroup bounds into a consistent pair. */
export function normalizeSubgroupBounds(minRaw: unknown, softMaxRaw: unknown): SubgroupBounds {
  const minSubgroupItems = clampMinSubgroupItems(
    typeof minRaw === 'number' ? minRaw : undefined,
  );
  const softMaxSubgroupItems = clampSoftMaxSubgroupItems(softMaxRaw, minSubgroupItems);
  return { minSubgroupItems, softMaxSubgroupItems };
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

/** Returns true if a subgroup label is empty/short, generic junk like `"Misc Tabs"`, or a numbered catch-all. */
export function isJunkSubgroupLabel(label: string): boolean {
  const trimmed = label.trim();
  if (trimmed.length < 2) return true;
  const token = normalizeSubgroupToken(trimmed);
  if (token.length < 2) return true;
  if (JUNK_SUBGROUP_LABELS.has(token)) return true;

  const words = token.split(' ');
  const isJunkOrContainer = (word: string): boolean =>
    JUNK_SUBGROUP_LABELS.has(word) || JUNK_CONTAINER_WORDS.has(word);

  if (words.length >= 2 && /^\d+$/.test(words[words.length - 1]!)) {
    if (words.slice(0, -1).every(isJunkOrContainer)) {
      return true;
    }
  }

  const hasJunkWord = words.some((word) => JUNK_SUBGROUP_LABELS.has(word));
  if (!hasJunkWord) return false;
  return words.every(isJunkOrContainer);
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

/** Extracts a bare lowercase hostname (without port or `www.`) from `item.host` or `item.url`. */
function extractBareHostname(item: { url?: string; host?: string }): string {
  const rawHost = typeof item.host === 'string' ? item.host.trim() : '';
  if (rawHost) {
    return rawHost
      .toLowerCase()
      .replace(/:\d+$/, '')
      .replace(/\.+$/, '')
      .replace(/^www\./, '');
  }
  const rawUrl = typeof item.url === 'string' ? item.url.trim() : '';
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/\.+$/, '')
      .replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Returns true for RFC1918 IPv4, loopback, `localhost`, and `.lan`/`.local`/`.internal`/`.home.arpa` hosts. */
function isPrivateOrLanHost(host: string): boolean {
  if (!host) return false;
  if (
    host === 'localhost' ||
    host.endsWith('.lan') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4Match) return false;
  const a = Number(ipv4Match[1]);
  const b = Number(ipv4Match[2]);
  const c = Number(ipv4Match[3]);
  const d = Number(ipv4Match[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Returns true when a bare hostname belongs to a broad multi-topic web hub. */
function isBroadMultiTopicHub(host: string): boolean {
  if (!host) return false;
  if (host === 'x.com' || host.endsWith('.x.com')) return true;
  return BROAD_HUB_PREFIXES.some((prefix) => host.startsWith(prefix) || host.includes(`.${prefix}`));
}

/** Extracts normalized non-stopword tokens from an item title. */
function extractTitleTokens(title: string | undefined): Set<string> {
  if (typeof title !== 'string' || !title.trim()) return new Set();
  const normalized = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!normalized) return new Set();
  const tokens = new Set<string>();
  for (const part of normalized.split(/\s+/)) {
    if (part.length >= 2 && !/^\d+$/.test(part) && !TITLE_STOPWORDS.has(part)) {
      tokens.add(part);
    }
  }
  return tokens;
}

/** Checks whether item titles form a single cohesive topic rather than distinct sub-clusters. */
function hasCohesiveTitleTokens(items: ReadonlyArray<{ title?: string }>): boolean {
  const tokenSets = items.map((item) => extractTitleTokens(item.title));
  const tokenItems = new Map<string, Set<number>>();
  tokenSets.forEach((tokens, index) => {
    for (const token of tokens) {
      let bucket = tokenItems.get(token);
      if (!bucket) {
        bucket = new Set<number>();
        tokenItems.set(token, bucket);
      }
      bucket.add(index);
    }
  });

  let maxTokenCount = 0;
  for (const indices of tokenItems.values()) {
    if (indices.size > maxTokenCount) maxTokenCount = indices.size;
  }
  if (maxTokenCount * 5 >= items.length * 2) return true;

  if (items.length >= 2) {
    let jaccardSum = 0;
    let pairCount = 0;
    for (let i = 0; i < tokenSets.length; i += 1) {
      const left = tokenSets[i]!;
      for (let j = i + 1; j < tokenSets.length; j += 1) {
        const right = tokenSets[j]!;
        let intersection = 0;
        for (const token of left) {
          if (right.has(token)) intersection += 1;
        }
        const union = left.size + right.size - intersection;
        jaccardSum += union === 0 ? 0 : intersection / union;
        pairCount += 1;
      }
    }
    if (pairCount > 0 && jaccardSum / pairCount >= 0.15) return true;
  }

  const frequentTokens = Array.from(tokenItems.entries())
    .filter(([, indices]) => indices.size >= 3)
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]));

  const covered = new Set<number>();
  let disjointTopics = 0;
  for (const [, indices] of frequentTokens) {
    let uncovered = 0;
    for (const idx of indices) {
      if (!covered.has(idx)) uncovered += 1;
    }
    if (uncovered >= 3) {
      disjointTopics += 1;
      if (disjointTopics >= 2) return false;
      for (const idx of indices) covered.add(idx);
    }
  }
  return true;
}

/**
 * Returns true when items represent a uniform single-topic cluster (e.g. a LAN homelab
 * network or a single cohesive non-hub site) that should not be forced to split.
 */
export function isUniformSingleTopicCluster(
  items: ReadonlyArray<{ url?: string; title?: string; host?: string }>,
): boolean {
  if (items.length === 0) return false;
  const hosts = items.map(extractBareHostname);

  let lanCount = 0;
  const hostCounts = new Map<string, number>();
  for (const host of hosts) {
    if (isPrivateOrLanHost(host)) lanCount += 1;
    if (host) hostCounts.set(host, (hostCounts.get(host) ?? 0) + 1);
  }
  if (lanCount * 4 >= items.length * 3) return true;

  let topHost = '';
  let topHostCount = 0;
  for (const [host, count] of hostCounts.entries()) {
    if (count > topHostCount) {
      topHost = host;
      topHostCount = count;
    }
  }
  if (!topHost || topHostCount * 5 < items.length * 4) return false;
  if (isBroadMultiTopicHub(topHost)) return false;

  return hasCohesiveTitleTokens(items);
}


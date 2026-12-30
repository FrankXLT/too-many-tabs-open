/**
 * Wave 6 pure intent-hint builder for redacted AI prompt signals and tethered
 * local intent pre-clustering. Zero storage, chrome.*, or network imports.
 */

import {
  extractEntityTokens,
  isAuthSink,
  isChameleonHub,
  isNeutralLaunchpad,
} from '../grouping/chameleonHubs';
import { clampMinSubgroupItems } from '../grouping/hierarchyPolicy';
import type { Wave6ProvenanceHint } from '../models/wave6Types';
import { scrubSecretsFromText } from '../utils/urlUtils';

const MAX_ENTITY_TOKENS = 5;
const MAX_SEARCH_QUERY_LEN = 60;
const MAX_SEARCH_LABEL_WORDS = 3;
const MAX_LABEL_LEN = 36;

/** Minimal tab fields required to build Wave 6 provenance hints. */
export interface Wave6TabInput {
  tabId: number;
  url: string;
  title: string;
}

/** Aggregated live tether, search-epoch, co-dwell, and token summary per tab ID. */
export interface Wave6TetherSummary {
  tetherGroupByTabId: ReadonlyMap<number, string>;
  parentSearchQueryByTabId: ReadonlyMap<number, string>;
  coDwellPeerTabIdByTabId: ReadonlyMap<number, number>;
  entityTokensByTabId: ReadonlyMap<number, string[]>;
}

function cleanQueryText(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = scrubSecretsFromText(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SEARCH_QUERY_LEN)
    .trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

function cleanTokens(rawTokens: readonly string[] | undefined): string[] {
  if (!rawTokens || rawTokens.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of rawTokens) {
    if (typeof token !== 'string') continue;
    const cleaned = token.trim().toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_ENTITY_TOKENS) break;
  }
  return out;
}

function toTitleCaseWord(word: string): string {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function matchExistingLabel(candidate: string, existingLabels?: readonly string[]): string {
  const lower = candidate.trim().toLowerCase();
  for (const existing of existingLabels ?? []) {
    const trimmed = existing.trim();
    if (trimmed && trimmed.toLowerCase() === lower) return trimmed;
  }
  return candidate;
}

function getTabTokensForLabel(
  tab: { title: string; url: string },
  hint?: Wave6ProvenanceHint,
): string[] {
  const raw = hint?.entityTokens && hint.entityTokens.length > 0
    ? hint.entityTokens
    : extractEntityTokens(tab.title, tab.url);
  return cleanTokens(raw).filter((token) => token.length >= 2 && !/^\d+$/.test(token));
}

function formatQueryAsLabel(query: string): string {
  const words = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_SEARCH_LABEL_WORDS)
    .map(toTitleCaseWord);
  const joined = words.join(' ').trim();
  if (joined.length <= MAX_LABEL_LEN) return joined;
  const sliced = joined.slice(0, MAX_LABEL_LEN);
  const lastSpace = sliced.lastIndexOf(' ');
  return lastSpace > 0 ? sliced.slice(0, lastSpace).trimEnd() : sliced;
}

/**
 * Returns true when a URL belongs to a Chameleon Hub, Neutral Launchpad, or Auth Sink
 * and must be quarantined from naive domain-only clustering.
 */
export function isQuarantinedFromDomainCluster(
  url: string,
  customHubs?: readonly string[],
): boolean {
  return isChameleonHub(url, customHubs) || isNeutralLaunchpad(url) || isAuthSink(url);
}

/**
 * Builds redacted Wave 6 provenance hints keyed by `tabId` for an eligible AI batch,
 * resolving `coDwellPeerIndex` relative to `eligibleTabs` and omitting out-of-batch peers.
 */
export function buildWave6HintsForTabs(
  eligibleTabs: ReadonlyArray<Wave6TabInput>,
  tetherSummary: Wave6TetherSummary,
  customHubs?: readonly string[],
): Map<number, Wave6ProvenanceHint> {
  const tabIndexById = new Map<number, number>();
  eligibleTabs.forEach((tab, idx) => {
    tabIndexById.set(tab.tabId, idx);
  });

  const hints = new Map<number, Wave6ProvenanceHint>();
  for (const tab of eligibleTabs) {
    const hint: Wave6ProvenanceHint = {};
    const tetherGroupId = tetherSummary.tetherGroupByTabId.get(tab.tabId)?.trim();
    if (tetherGroupId) hint.tetherGroupId = tetherGroupId;

    const parentSearchQuery = cleanQueryText(tetherSummary.parentSearchQueryByTabId.get(tab.tabId));
    if (parentSearchQuery) hint.parentSearchQuery = parentSearchQuery;

    const peerTabId = tetherSummary.coDwellPeerTabIdByTabId.get(tab.tabId);
    if (peerTabId !== undefined && peerTabId !== tab.tabId) {
      const peerIndex = tabIndexById.get(peerTabId);
      if (peerIndex !== undefined) hint.coDwellPeerIndex = peerIndex;
    }

    if (isChameleonHub(tab.url, customHubs)) hint.isChameleonHub = true;
    if (isNeutralLaunchpad(tab.url)) hint.isLaunchpad = true;

    const rawTokens = tetherSummary.entityTokensByTabId.get(tab.tabId)
      ?? extractEntityTokens(tab.title, tab.url);
    const entityTokens = cleanTokens(rawTokens);
    if (entityTokens.length > 0) hint.entityTokens = entityTokens;

    if (Object.keys(hint).length > 0) hints.set(tab.tabId, hint);
  }
  return hints;
}

/**
 * Augments a compact AI prompt tab entry with only defined, non-empty Wave 6 fields,
 * leaving ordinary cold tabs completely free of extra noise keys.
 */
export function applyWave6HintToSignal(
  compactEntry: Record<string, unknown>,
  hint?: Wave6ProvenanceHint,
): Record<string, unknown> {
  if (!hint) return compactEntry;

  const extras: Record<string, unknown> = {};
  if (typeof hint.tetherGroupId === 'string' && hint.tetherGroupId.trim() !== '') {
    extras.tetherGroupId = hint.tetherGroupId.trim();
  }
  const cleanQuery = cleanQueryText(hint.parentSearchQuery);
  if (cleanQuery) extras.parentSearchQuery = cleanQuery;

  if (
    typeof hint.coDwellPeerIndex === 'number'
    && Number.isInteger(hint.coDwellPeerIndex)
    && hint.coDwellPeerIndex >= 0
  ) {
    extras.coDwellPeerIndex = hint.coDwellPeerIndex;
  }
  if (hint.isChameleonHub === true) extras.isChameleonHub = true;
  if (hint.isLaunchpad === true) extras.isLaunchpad = true;

  const tokens = cleanTokens(hint.entityTokens);
  if (tokens.length > 0) extras.entityTokens = tokens;

  return Object.keys(extras).length > 0 ? { ...compactEntry, ...extras } : compactEntry;
}

/**
 * Derives a concise subgroup label for a tethered intent cluster using:
 * (a) common entity token across >= 2 tabs, (b) most common search query (<= 3 words Title Case),
 * (c) best single token from a non-Chameleon-Hub tab, or (d) `"Related"`.
 */
export function deriveTetherClusterLabel(
  tabs: ReadonlyArray<{ title: string; url: string }>,
  hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
  tabIds?: readonly number[],
  existingLabels?: readonly string[],
  customHubs?: readonly string[],
): string {
  const tokenCounts = new Map<string, number>();
  const queryCounts = new Map<string, { text: string; count: number }>();
  const resolvedHints: Array<Wave6ProvenanceHint | undefined> = tabs.map((_, idx) => {
    const tabId = tabIds?.[idx];
    return tabId !== undefined ? hints?.get(tabId) : undefined;
  });

  tabs.forEach((tab, idx) => {
    const hint = resolvedHints[idx];
    const uniqueTokens = new Set(getTabTokensForLabel(tab, hint));
    for (const token of uniqueTokens) {
      tokenCounts.set(token, (tokenCounts.get(token) ?? 0) + 1);
    }
    const query = cleanQueryText(hint?.parentSearchQuery);
    if (query) {
      const key = query.toLowerCase();
      const prev = queryCounts.get(key);
      queryCounts.set(key, { text: prev?.text ?? query, count: (prev?.count ?? 0) + 1 });
    }
  });

  let bestCommonToken: string | null = null;
  let bestCommonCount = 1;
  for (const [token, count] of tokenCounts.entries()) {
    if (count > bestCommonCount) {
      bestCommonCount = count;
      bestCommonToken = token;
    }
  }
  if (bestCommonToken) {
    return matchExistingLabel(toTitleCaseWord(bestCommonToken), existingLabels);
  }

  let bestQuery: { text: string; count: number } | null = null;
  for (const entry of queryCounts.values()) {
    if (!bestQuery || entry.count > bestQuery.count) bestQuery = entry;
  }
  if (bestQuery) {
    const queryLabel = formatQueryAsLabel(bestQuery.text);
    if (queryLabel.length >= 2) return matchExistingLabel(queryLabel, existingLabels);
  }

  let fallbackShortToken: string | null = null;
  for (let i = 0; i < tabs.length; i += 1) {
    const tab = tabs[i]!;
    const hint = resolvedHints[i];
    if (hint?.isChameleonHub || isChameleonHub(tab.url, customHubs)) continue;
    if (hint?.isLaunchpad || isNeutralLaunchpad(tab.url) || isAuthSink(tab.url)) continue;
    const tokens = getTabTokensForLabel(tab, hint);
    const strong = tokens.find((token) => token.length >= 3);
    if (strong) return matchExistingLabel(toTitleCaseWord(strong), existingLabels);
    if (!fallbackShortToken && tokens[0]) fallbackShortToken = tokens[0];
  }
  if (fallbackShortToken) {
    return matchExistingLabel(toTitleCaseWord(fallbackShortToken), existingLabels);
  }

  return matchExistingLabel('Related', existingLabels);
}

function groupTabIdsByTether(
  tabIds: readonly number[],
  hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
): number[][] {
  if (!hints || hints.size === 0 || tabIds.length === 0) return [];
  const byTether = new Map<string, number[]>();
  const tetherOrder: string[] = [];
  const seen = new Set<number>();

  for (const tabId of tabIds) {
    if (seen.has(tabId)) continue;
    seen.add(tabId);
    const tetherId = hints.get(tabId)?.tetherGroupId?.trim();
    if (!tetherId) continue;
    const list = byTether.get(tetherId);
    if (list) {
      list.push(tabId);
    } else {
      byTether.set(tetherId, [tabId]);
      tetherOrder.push(tetherId);
    }
  }

  return tetherOrder.map((id) => byTether.get(id)!).filter((group) => group.length >= 2);
}

/**
 * Extracts tethered tab-ID pairs/groups of size `2 .. minSubgroupItems - 1` so downstream
 * layout can keep them contiguous side-by-side without materializing a 2-tab subgroup header.
 */
export function extractContiguousTetherPairs(
  hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
  minSubgroupItems?: number,
): number[][];
export function extractContiguousTetherPairs(
  hints: ReadonlyMap<number, Wave6ProvenanceHint> | undefined,
  eligibleTabIds: readonly number[] | undefined,
  minSubgroupItems?: number,
): number[][];
export function extractContiguousTetherPairs(
  hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
  eligibleTabIdsOrMin?: readonly number[] | number,
  minSubgroupItems?: number,
): number[][] {
  if (!hints || hints.size === 0) return [];
  const hasTabIds = Array.isArray(eligibleTabIdsOrMin);
  const floor = clampMinSubgroupItems(
    typeof eligibleTabIdsOrMin === 'number' ? eligibleTabIdsOrMin : minSubgroupItems,
  );
  const tabIds = hasTabIds ? eligibleTabIdsOrMin : Array.from(hints.keys());
  return groupTabIdsByTether(tabIds, hints).filter((group) => group.length >= 2 && group.length < floor);
}

/**
 * Pre-clusters bucket tabs that share a non-empty `hint.tetherGroupId` (size >= 2),
 * identifying `tetherPairs` (`2 .. minSubgroupItems - 1`) for contiguous ordering while leaving
 * all non-tethered tabs and cold Chameleon Hub siblings in `unclustered`.
 */
export function buildTetheredLocalIntentClusters<
  T extends { tabId: number; url: string; title: string },
>(
  bucketTabs: readonly T[],
  hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
  existingSubgroupLabels?: readonly string[],
  customHubs?: readonly string[],
  minSubgroupItems?: number,
): { clusters: Array<{ label: string; tabIds: number[] }>; unclustered: T[]; tetherPairs: number[][] } {
  const floor = clampMinSubgroupItems(minSubgroupItems);
  const tabById = new Map<number, T>();
  for (const tab of bucketTabs) tabById.set(tab.tabId, tab);

  const tetherGroups = groupTabIdsByTether(
    bucketTabs.map((tab) => tab.tabId),
    hints,
  );
  const clusteredTabIds = new Set<number>();
  const clusters: Array<{ label: string; tabIds: number[] }> = [];
  const tetherPairs: number[][] = [];

  for (const tabIds of tetherGroups) {
    const groupTabs = tabIds.map((id) => tabById.get(id)!).filter(Boolean);
    if (groupTabs.length < 2) continue;
    for (const id of tabIds) clusteredTabIds.add(id);
    if (groupTabs.length < floor) tetherPairs.push(tabIds);
    const label = deriveTetherClusterLabel(groupTabs, hints, tabIds, existingSubgroupLabels, customHubs);
    clusters.push({ label, tabIds });
  }

  const unclustered = bucketTabs.filter((tab) => !clusteredTabIds.has(tab.tabId));
  return { clusters, unclustered, tetherPairs };
}

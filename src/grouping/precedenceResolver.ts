/**
 * Wave 6 4-tier classification precedence resolver, quarantine-safe domain
 * learning collector, and auto-route decision helper.
 */

import { applyWave6HintToSignal, buildWave6HintsForTabs, isQuarantinedFromDomainCluster } from '../ai/intentHintBuilder';
import { isNeutralLaunchpad } from './chameleonHubs';
import type { DomainRule, EligibleTabInfo, TabSignalContext, TaxonomyEnvelope, VirtualTreeState } from '../models/types';
import type { PrecedenceDecision, ScopedRule, Wave6ProvenanceHint } from '../models/wave6Types';
import { matchDomainRuleSync, normalizeRuleDomain } from '../storage/domainRuleStore';
import type { ActiveTetherSummary } from '../storage/provenanceTracker';
import { matchScopedRuleSync } from '../storage/scopedRuleStore';
import { getScopedCategoryKeys, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';

/** Output of running the strict 4-tier precedence ladder across eligible tabs. */
export interface PrecedenceClassification {
  pinnedByTabId: Map<number, PrecedenceDecision>;
  dragLockedTabIds: Set<number>;
  tetheredUnpinnedTabIds: Set<number>;
  unpinnedTabs: EligibleTabInfo[];
  wave6Hints: Map<number, Wave6ProvenanceHint>;
}

/** Category group shape accepted by `collectQuarantineSafeLearnEntries`. */
export type LearnGroupInput = {
  categoryKey?: string;
  target?: string;
  tabIds?: readonly number[];
  tabs?: readonly number[];
  intents?: ReadonlyArray<{ tabs: readonly number[] }>;
};

/** Minimal tab record shape needed to read a URL during domain learning. */
export type LearnTabLike = { url?: string; pendingUrl?: string };

const isHttpUrl = (rawUrl?: string): rawUrl is string => {
  try { const p = rawUrl ? new URL(rawUrl).protocol.toLowerCase() : ''; return p === 'http:' || p === 'https:'; } catch { return false; }
};

function recordTetherPeer(
  tier12ByTether: Map<string, PrecedenceDecision>,
  tetherGroupId: string | undefined,
  url: string,
  decision: PrecedenceDecision,
): void {
  if (!tetherGroupId || isNeutralLaunchpad(url)) return;
  const prev = tier12ByTether.get(tetherGroupId);
  if (!prev || decision.tier < prev.tier) tier12ByTether.set(tetherGroupId, decision);
}

/**
 * Classifies eligible tabs using the strict 4-Tier Precedence Ladder:
 * 1. Session Manual Drag Lock (`dragLockByTabId`)
 * 2. Scoped Compound Rule (`matchScopedRuleSync`)
 * 3. Active Cross-Domain Intent Tether (`tetherGroupByTabId`, inheriting Tier 1/2 non-launchpad peer category if present)
 * 4. Broad Host Rule (`matchDomainRuleSync` for standalone cold tabs)
 */
export function classifyTabsWithPrecedence(
  tabs: readonly EligibleTabInfo[],
  hostRules: readonly DomainRule[],
  scopedRules: readonly ScopedRule[],
  taxonomy: TaxonomyEnvelope,
  tetherSummary: ActiveTetherSummary,
  customHubs: readonly string[] = [],
): PrecedenceClassification {
  const enabledKeys = getScopedCategoryKeys(taxonomy, 'tabs');
  const wave6Hints = buildWave6HintsForTabs(tabs, tetherSummary, customHubs);
  const pinnedByTabId = new Map<number, PrecedenceDecision>();
  const dragLockedTabIds = new Set<number>();
  const tetheredUnpinnedTabIds = new Set<number>();
  const unpinnedTabs: EligibleTabInfo[] = [];
  const tier12ByTether = new Map<string, PrecedenceDecision>();
  const remainingAfterTier2: EligibleTabInfo[] = [];

  for (const tab of tabs) {
    const tetherGroupId = tetherSummary.tetherGroupByTabId.get(tab.tabId);
    const tetherExtra = tetherGroupId ? { tetherGroupId } : {};
    const lock = tetherSummary.dragLockByTabId.get(tab.tabId);
    const lockCategoryKey = lock ? resolveCategoryKeyAlias(lock.categoryKey) : '';
    if (lock && enabledKeys.has(lockCategoryKey)) {
      const decision: PrecedenceDecision = {
        tabId: tab.tabId, tier: 1, categoryKey: lockCategoryKey, subgroupId: lock.subgroupId ?? null,
        reason: 'Session manual drag lock', assignedBy: 'user', pinned: true, ...tetherExtra,
      };
      pinnedByTabId.set(tab.tabId, decision);
      dragLockedTabIds.add(tab.tabId);
      recordTetherPeer(tier12ByTether, tetherGroupId, tab.url, decision);
      continue;
    }

    const scopedMatch = matchScopedRuleSync(tab.url, tab.title, scopedRules, taxonomy);
    const scopedCategoryKey = scopedMatch ? resolveCategoryKeyAlias(scopedMatch.categoryKey) : '';
    if (scopedMatch && enabledKeys.has(scopedCategoryKey)) {
      const decision: PrecedenceDecision = {
        tabId: tab.tabId, tier: 2, categoryKey: scopedCategoryKey, subgroupId: null,
        reason: `Scoped rule (${scopedMatch.displayLabel})`, assignedBy: 'rule', pinned: scopedMatch.pinned, ...tetherExtra,
      };
      pinnedByTabId.set(tab.tabId, decision);
      recordTetherPeer(tier12ByTether, tetherGroupId, tab.url, decision);
      continue;
    }

    remainingAfterTier2.push(tab);
  }

  for (const tab of remainingAfterTier2) {
    const tetherGroupId = tetherSummary.tetherGroupByTabId.get(tab.tabId);
    if (tetherGroupId) {
      tetheredUnpinnedTabIds.add(tab.tabId);
      const peer = tier12ByTether.get(tetherGroupId);
      if (peer) {
        pinnedByTabId.set(tab.tabId, {
          tabId: tab.tabId, tier: 3, categoryKey: peer.categoryKey, subgroupId: null,
          reason: `Inherited from tethered peer (${tetherGroupId})`, assignedBy: 'opener', pinned: false, tetherGroupId,
        });
      } else {
        unpinnedTabs.push(tab);
      }
      continue;
    }

    const hostMatch = matchDomainRuleSync(tab.url, hostRules, taxonomy, undefined, customHubs);
    const hostCategoryKey = hostMatch ? resolveCategoryKeyAlias(hostMatch.rule.categoryKey) : '';
    if (hostMatch && (hostMatch.confidence === 'pinned' || hostMatch.confidence === 'high') && enabledKeys.has(hostCategoryKey)) {
      pinnedByTabId.set(tab.tabId, {
        tabId: tab.tabId, tier: 4, categoryKey: hostCategoryKey, subgroupId: null,
        reason: hostMatch.confidence === 'pinned' ? 'Pinned domain rule' : 'High-confidence domain rule',
        assignedBy: 'rule', pinned: hostMatch.confidence === 'pinned',
      });
      continue;
    }

    unpinnedTabs.push(tab);
  }

  return { pinnedByTabId, dragLockedTabIds, tetheredUnpinnedTabIds, unpinnedTabs, wave6Hints };
}

/** Projects `PrecedenceDecision` entries into a `tabId -> categoryKey` map. */
export function toCategoryKeyMap(decisions: ReadonlyMap<number, PrecedenceDecision>): Map<number, string> {
  const out = new Map<number, string>();
  for (const [tabId, decision] of decisions.entries()) out.set(tabId, resolveCategoryKeyAlias(decision.categoryKey));
  return out;
}

/** Returns true when any category in `decisions` reaches `minTabs` tabs. */
export function hasLargeCategoryBucket(decisions: ReadonlyMap<number, PrecedenceDecision>, minTabs: number): boolean {
  const counts = new Map<string, number>();
  for (const decision of decisions.values()) {
    const catKey = resolveCategoryKeyAlias(decision.categoryKey);
    const next = (counts.get(catKey) ?? 0) + 1;
    if (next >= minTabs) return true;
    counts.set(catKey, next);
  }
  return false;
}

/** Rebuilds redacted `TabSignalContext` payloads for an unmatched sub-batch with local peer indices. */
export function buildBatchStandardSignals(
  tabs: readonly EligibleTabInfo[],
  tetherSummary: ActiveTetherSummary,
  customHubs: readonly string[] = [],
): TabSignalContext[] {
  const batchHints = buildWave6HintsForTabs(tabs, tetherSummary, customHubs);
  return tabs.map((tab, idx) => {
    const {
      tetherGroupId: _tg, parentSearchQuery: _pq, coDwellPeerIndex: _cd,
      isChameleonHub: _ch, isLaunchpad: _lp, entityTokens: _et, ...base
    } = tab.signal;
    return applyWave6HintToSignal({ ...base, i: idx }, batchHints.get(tab.tabId)) as unknown as TabSignalContext;
  });
}

/**
 * Computes strict-majority domain learning entries from grouped tabs while
 * quarantining Chameleon Hubs, Neutral Launchpads, and Auth Sinks.
 */
export function collectQuarantineSafeLearnEntries(
  groups: ReadonlyArray<LearnGroupInput>,
  tabById: ReadonlyMap<number, LearnTabLike>,
  customHubs: readonly string[] = [],
): Array<{ urlOrDomain: string; categoryKey: string; source: 'organize' }> {
  const domainCounts = new Map<string, Map<string, number>>();
  for (const group of groups) {
    const rawKey = (group.categoryKey ?? group.target ?? '').trim();
    const categoryKey = rawKey ? resolveCategoryKeyAlias(rawKey) : '';
    if (!categoryKey) continue;
    const tabIds = [...(group.tabIds ?? group.tabs ?? []), ...(group.intents?.flatMap((i) => i.tabs) ?? [])];
    for (const tabId of tabIds) {
      const tab = tabById.get(tabId);
      const url = (tab?.url || tab?.pendingUrl || '').trim();
      if (!isHttpUrl(url) || isQuarantinedFromDomainCluster(url, customHubs)) continue;
      const domain = normalizeRuleDomain(url);
      if (!domain) continue;
      const counts = domainCounts.get(domain) ?? new Map<string, number>();
      counts.set(categoryKey, (counts.get(categoryKey) ?? 0) + 1);
      domainCounts.set(domain, counts);
    }
  }

  const learnEntries: Array<{ urlOrDomain: string; categoryKey: string; source: 'organize' }> = [];
  for (const [domain, counts] of domainCounts.entries()) {
    let total = 0, bestKey = '', bestCount = 0;
    for (const [categoryKey, count] of counts.entries()) {
      total += count;
      if (count > bestCount) { bestCount = count; bestKey = categoryKey; }
    }
    if (bestKey && bestCount * 2 > total) learnEntries.push({ urlOrDomain: domain, categoryKey: bestKey, source: 'organize' });
  }
  return learnEntries;
}

/** Collects quarantine-safe domain learning entries from a committed `VirtualTreeState`. */
export function collectTreeLearnEntries(
  verifiedTabWin: ReadonlyMap<number, number>,
  savedTree: VirtualTreeState,
  pinnedByTabId: ReadonlyMap<number, PrecedenceDecision>,
  tabById: ReadonlyMap<number, LearnTabLike>,
  customHubs: readonly string[] = [],
  tetheredTabIds?: ReadonlySet<number>,
): Array<{ urlOrDomain: string; categoryKey: string; source: 'organize' }> {
  const byCat = new Map<string, number[]>();
  for (const [tabId, winId] of verifiedTabWin.entries()) {
    const dec = pinnedByTabId.get(tabId);
    const rawCatKey = savedTree.windows[String(winId)]?.assignments[String(tabId)]?.categoryKey;
    const catKey = rawCatKey ? resolveCategoryKeyAlias(rawCatKey) : '';
    if (catKey && !dec?.pinned && dec?.tier !== 3 && !tetheredTabIds?.has(tabId)) {
      byCat.set(catKey, [...(byCat.get(catKey) ?? []), tabId]);
    }
  }
  const groups: LearnGroupInput[] = Array.from(byCat, ([categoryKey, tabIds]) => ({ categoryKey, tabIds }));
  return collectQuarantineSafeLearnEntries(groups, tabById, customHubs);
}

/**
 * Resolves an immediate 0ms auto-route decision for a newly opened or navigated tab:
 * Tier 1 drag lock blocks auto-routing (`null`), Tier 2 scoped rule beats Tier 4 pinned broad rule.
 */
export function resolveAutoRouteDecision(
  tab: { id?: number; url?: string; pendingUrl?: string; title?: string },
  hostRules: readonly DomainRule[],
  scopedRules: readonly ScopedRule[],
  taxonomy: TaxonomyEnvelope,
  tetherSummary?: ActiveTetherSummary | null,
  customHubs: readonly string[] = [],
): PrecedenceDecision | null {
  const url = (tab.url || tab.pendingUrl || '').trim();
  if (!isHttpUrl(url)) return null;
  const tabId = typeof tab.id === 'number' ? tab.id : -1;
  const enabledKeys = getScopedCategoryKeys(taxonomy, 'tabs');

  if (tabId >= 0) {
    const lock = tetherSummary?.dragLockByTabId.get(tabId);
    if (lock && enabledKeys.has(resolveCategoryKeyAlias(lock.categoryKey))) return null;
  }

  const scopedMatch = matchScopedRuleSync(url, (tab.title ?? '').trim(), scopedRules, taxonomy);
  const scopedCategoryKey = scopedMatch ? resolveCategoryKeyAlias(scopedMatch.categoryKey) : '';
  if (scopedMatch && enabledKeys.has(scopedCategoryKey)) {
    return {
      tabId, tier: 2, categoryKey: scopedCategoryKey, subgroupId: null,
      reason: `Scoped rule (${scopedMatch.displayLabel})`, assignedBy: 'rule', pinned: scopedMatch.pinned,
    };
  }

  const hostMatch = matchDomainRuleSync(url, hostRules, taxonomy, undefined, customHubs);
  const hostCategoryKey = hostMatch ? resolveCategoryKeyAlias(hostMatch.rule.categoryKey) : '';
  if (hostMatch?.confidence === 'pinned' && enabledKeys.has(hostCategoryKey)) {
    return {
      tabId, tier: 4, categoryKey: hostCategoryKey, subgroupId: null,
      reason: 'Pinned domain rule', assignedBy: 'rule', pinned: true,
    };
  }
  return null;
}

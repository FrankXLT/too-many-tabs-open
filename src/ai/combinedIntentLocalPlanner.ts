/**
 * Deterministic local combined intent planner with paired minSubgroupItems +
 * softMaxSubgroupItems pressure, uniform single-topic protection, and
 * category lookup helpers shared with combinedIntentSchema.
 */

import { GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN } from '../config/constants';
import { extractEntityTokens } from '../grouping/chameleonHubs';
import { matchTabToCategory } from '../grouping/domainMatcher';
import { clampMaxDepth, isJunkSubgroupLabel, isUniformSingleTopicCluster, normalizeSubgroupBounds } from '../grouping/hierarchyPolicy';
import type { CategoryEntry, EligibleTabInfo, TaxonomyEnvelope } from '../models/types';
import type { CombinedCategoryProposal, CombinedGroupingPlan, CombinedIntentProposal } from '../models/wave3Types';
import type { Wave6ProvenanceHint } from '../models/wave6Types';
import { getScopedCategoryKeys, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { scrubSecretsFromText } from '../utils/urlUtils';
import type { CombinedHierarchyOptions } from './combinedIntentSchema';
import { buildTetheredLocalIntentClusters, isQuarantinedFromDomainCluster } from './intentHintBuilder';
import { truncateAtWordBoundary } from './promptBuilder';

export const MAX_INTENTS_PER_CATEGORY = 8;
export const INTENT_SPLIT_MIN_TABS = 4;

const GENERIC_PATH_PARTS = new Set([
  'drive', 'folders', 'file', 'document', 'spreadsheets', 'presentation', 'blob', 'tree', 'issues', 'pull', 'pulls',
  'wiki', 'dp', 'gp', 'watch', 'search', 'u', '0', '1', 'd', 'r', 's', 'p', 'v', 'edit', 'view', 'users', 'user',
  'projects', 'repos', 'channels', 'shorts', 'comments', 'product', 'products', 'orgs', 'app', 'web', 'home', 'index', 'page', 'pages',
]);

/** Resolved category lookup index for tab-scoped categories. */
export interface CategoryLookups { enabledCategories: CategoryEntry[]; fallbackKey: string; byKeyOrLabel: Map<string, string>; }

interface BucketContext {
  tabById: ReadonlyMap<number, EligibleTabInfo>;
  minSubgroupItems: number;
  softMaxSubgroupItems: number;
  wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>;
  customHubs?: readonly string[];
}

/** Filters taxonomy categories to enabled tab-scoped entries, falling back to enabled/all categories. */
export function resolveTabScopedCategories(categories: CategoryEntry[], taxonomy?: TaxonomyEnvelope): CategoryEntry[] {
  const scopedKeys = getScopedCategoryKeys(taxonomy ?? ({ categories } as TaxonomyEnvelope), 'tabs');
  const scoped = categories.filter(
    (cat) => cat.enabled && cat.appliesToTabs !== false && scopedKeys.has(resolveCategoryKeyAlias(cat.categoryKey)),
  );
  if (scoped.length > 0) return scoped;
  const enabled = categories.filter((cat) => cat.enabled);
  return enabled.length > 0 ? enabled : categories;
}

/** Builds normalized key/label lookup maps and fallback key for tab-scoped categories. */
export function resolveCategoryLookups(taxonomy: TaxonomyEnvelope): CategoryLookups {
  const enabledCategories = resolveTabScopedCategories(taxonomy.categories, taxonomy);
  const byKeyOrLabel = new Map<string, string>();
  for (const cat of enabledCategories) {
    const canonical = resolveCategoryKeyAlias(cat.categoryKey);
    byKeyOrLabel.set(canonical.trim().toLowerCase(), canonical);
    const rawLower = cat.categoryKey.trim().toLowerCase();
    if (!byKeyOrLabel.has(rawLower)) byKeyOrLabel.set(rawLower, canonical);
    const labelLower = cat.label.trim().toLowerCase();
    if (!byKeyOrLabel.has(labelLower)) byKeyOrLabel.set(labelLower, canonical);
  }
  const prod = enabledCategories.find((cat) => resolveCategoryKeyAlias(cat.categoryKey) === 'productivity');
  const first = prod ?? enabledCategories[0];
  return { enabledCategories, fallbackKey: first ? resolveCategoryKeyAlias(first.categoryKey) : 'productivity', byKeyOrLabel };
}

/** Resolves a raw category key or label into a canonical enabled categoryKey. */
export function resolveTargetKey(rawTarget: string | undefined, lookups: CategoryLookups): string | null {
  const trimmed = rawTarget?.trim();
  if (!trimmed) return null;
  const aliased = resolveCategoryKeyAlias(trimmed);
  return lookups.byKeyOrLabel.get(aliased.toLowerCase()) ?? lookups.byKeyOrLabel.get(trimmed.toLowerCase()) ?? null;
}

function formatCleanLabel(raw: string): string {
  const cleaned = scrubSecretsFromText(raw).replace(/[_/.-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const titled = cleaned.split(' ').filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  const truncated = truncateAtWordBoundary(titled, GROUP_TITLE_MAX_LEN);
  return truncated.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(truncated) ? truncated : '';
}

function formatDomainStemLabel(domain: string): string {
  const clean = domain.trim().toLowerCase();
  if (!clean) return '';
  const first = clean.split('.')[0] ?? clean;
  return formatCleanLabel(first.length >= GROUP_TITLE_MIN_LEN ? first : clean);
}

function getMeaningfulTokens(tab: EligibleTabInfo, hint?: Wave6ProvenanceHint, excluded?: ReadonlySet<string>): string[] {
  const raw = hint?.entityTokens?.length ? hint.entityTokens : extractEntityTokens(tab.title, tab.url);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const token = r.trim().toLowerCase();
    if (token.length < 3 || /^\d+$/.test(token) || seen.has(token) || excluded?.has(token) || isJunkSubgroupLabel(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

function buildLabelTokens(label: string): Set<string> {
  return new Set(label.toLowerCase().split(/[^a-z0-9]+/).filter((p) => p.length >= 2 && !/^\d+$/.test(p)));
}

function pushToMap<K, V>(map: Map<K, V[]>, key: K, val: V): void {
  const list = map.get(key);
  if (list) list.push(val);
  else map.set(key, [val]);
}

function findTopTokenCluster(
  tabIds: readonly number[],
  ctx: Pick<BucketContext, 'tabById' | 'wave6Hints'>,
  minItems: number,
  excluded?: ReadonlySet<string>,
): { token: string; tabIds: number[] } | null {
  const counts = new Map<string, number[]>();
  for (const id of tabIds) {
    const tab = ctx.tabById.get(id);
    if (!tab) continue;
    for (const token of getMeaningfulTokens(tab, ctx.wave6Hints?.get(id), excluded)) pushToMap(counts, token, id);
  }
  const top = Array.from(counts.entries())
    .filter(([, ids]) => ids.length >= minItems)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
  return top ? { token: top[0], tabIds: top[1] } : null;
}

function computeIntentSignature(intent: CombinedIntentProposal, ctx: BucketContext) {
  const memberIds = new Set(intent.tabs);
  const openerIds = new Set<number>();
  const tetherIds = new Set<string>();
  const domains = new Set<string>();
  const hosts = new Set<string>();
  const tokenCounts = new Map<string, number>();

  for (const id of intent.tabs) {
    const tab = ctx.tabById.get(id);
    if (!tab) continue;
    if (tab.openerTabId !== undefined) openerIds.add(tab.openerTabId);
    const tetherId = ctx.wave6Hints?.get(id)?.tetherGroupId?.trim();
    if (tetherId) tetherIds.add(tetherId);
    if (!isQuarantinedFromDomainCluster(tab.url, ctx.customHubs)) {
      if (tab.registrableDomain.trim()) domains.add(tab.registrableDomain.trim().toLowerCase());
      if (tab.subdomainHost.trim()) hosts.add(tab.subdomainHost.trim().toLowerCase());
    }
    for (const token of getMeaningfulTokens(tab, ctx.wave6Hints?.get(id))) tokenCounts.set(token, (tokenCounts.get(token) ?? 0) + 1);
  }
  const tokens = buildLabelTokens(intent.label);
  const minHits = intent.tabs.length <= 2 ? 1 : 2;
  for (const [token, count] of tokenCounts.entries()) if (count >= minHits) tokens.add(token);
  return { memberIds, openerIds, tetherIds, domains, hosts, tokens };
}

function scoreStragglerMatch(tab: EligibleTabInfo, sig: ReturnType<typeof computeIntentSignature>, ctx: BucketContext): number {
  let score = 0;
  const hint = ctx.wave6Hints?.get(tab.tabId);
  if (sig.openerIds.has(tab.tabId) || (tab.openerTabId !== undefined && (sig.memberIds.has(tab.openerTabId) || sig.openerIds.has(tab.openerTabId)))) {
    score += 3;
  }
  const tetherId = hint?.tetherGroupId?.trim();
  if (tetherId && sig.tetherIds.has(tetherId)) score += 3;
  if (!isQuarantinedFromDomainCluster(tab.url, ctx.customHubs)) {
    const sub = tab.subdomainHost.trim().toLowerCase();
    const reg = tab.registrableDomain.trim().toLowerCase();
    if ((sub && sig.hosts.has(sub)) || (reg && sig.domains.has(reg))) score += 2;
  }
  for (const token of getMeaningfulTokens(tab, hint)) if (sig.tokens.has(token)) score += 1;
  return score;
}

function foldMatchingStragglers(directTabs: number[], intents: CombinedIntentProposal[], ctx: BucketContext): number[] {
  if (directTabs.length <= ctx.softMaxSubgroupItems || intents.length === 0) return directTabs;
  const candidates = intents
    .map((intent) => {
      const clusterTabs = intent.tabs.map((id) => ctx.tabById.get(id)).filter((t): t is EligibleTabInfo => Boolean(t));
      const hasRoom = intent.tabs.length < ctx.softMaxSubgroupItems || isUniformSingleTopicCluster(
        clusterTabs.map((t) => ({ url: t.url, title: t.title, host: t.subdomainHost })),
      );
      return hasRoom ? { intent, sig: computeIntentSignature(intent, ctx) } : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  if (candidates.length === 0) return directTabs;

  const remaining: number[] = [];
  for (const tabId of directTabs) {
    const tab = ctx.tabById.get(tabId);
    if (!tab) continue;
    let bestIntent: CombinedIntentProposal | null = null;
    let bestScore = 0;
    for (const { intent, sig } of candidates) {
      const score = scoreStragglerMatch(tab, sig, ctx);
      if (score > bestScore) { bestScore = score; bestIntent = intent; }
    }
    if (bestIntent && bestScore >= 1) bestIntent.tabs.push(tabId);
    else remaining.push(tabId);
  }
  return remaining;
}

function pickBestLooseCluster(remainingIds: readonly number[], ctx: BucketContext): { label: string; tabIds: number[] } | null {
  const byTether = new Map<string, number[]>();
  for (const tabId of remainingIds) {
    const tab = ctx.tabById.get(tabId);
    if (!tab) continue;
    if (tab.openerTabId !== undefined) pushToMap(byTether, `op:${tab.openerTabId}`, tabId);
    const tetherId = ctx.wave6Hints?.get(tabId)?.tetherGroupId?.trim();
    if (tetherId) pushToMap(byTether, `tether:${tetherId}`, tabId);
  }
  let best: { label: string; tabIds: number[] } | null = null;
  for (const tabIds of byTether.values()) {
    if (tabIds.length < ctx.minSubgroupItems) continue;
    const top = findTopTokenCluster(tabIds, ctx, 1);
    const label = top ? formatCleanLabel(top.token) : '';
    if (label && (!best || tabIds.length > best.tabIds.length)) best = { label, tabIds };
  }
  const topToken = findTopTokenCluster(remainingIds, ctx, ctx.minSubgroupItems);
  const tokenLabel = topToken ? formatCleanLabel(topToken.token) : '';
  if (topToken && tokenLabel && (!best || topToken.tabIds.length > best.tabIds.length)) {
    best = { label: tokenLabel, tabIds: topToken.tabIds };
  }
  return best;
}

function applyLooseRemainderPressure(directTabs: number[], intents: CombinedIntentProposal[], ctx: BucketContext): number[] {
  if (directTabs.length <= ctx.softMaxSubgroupItems) return directTabs;
  let remaining = foldMatchingStragglers(directTabs, intents, ctx);
  while (remaining.length > ctx.softMaxSubgroupItems && intents.length < MAX_INTENTS_PER_CATEGORY) {
    const candidate = pickBestLooseCluster(remaining, ctx);
    if (!candidate) break;
    const claimed = new Set(candidate.tabIds);
    const existing = intents.find((item) => item.label.toLowerCase() === candidate.label.toLowerCase());
    if (existing) existing.tabs.push(...candidate.tabIds);
    else intents.push({ label: candidate.label, tabs: [...candidate.tabIds] });
    remaining = remaining.filter((id) => !claimed.has(id));
  }
  return remaining;
}

function extractPathStemKey(rawUrl: string): string {
  try {
    for (const seg of new URL(rawUrl).pathname.split('/')) {
      const lower = seg.trim().toLowerCase();
      if (!lower || lower.length < 3 || GENERIC_PATH_PARTS.has(lower)) continue;
      if (/^\d+$/.test(lower) || /^(?=[a-z0-9_-]*\d)[a-z0-9_-]{8,}$/.test(lower)) continue;
      return lower;
    }
  } catch { /* ignore invalid URL */ }
  return '';
}

function qualifySubLabel(parentLabel: string, rawSub: string, takenLabels: ReadonlySet<string>): string {
  const cleanSub = formatCleanLabel(rawSub);
  if (!cleanSub) return '';
  const parentLower = parentLabel.toLowerCase();
  if (cleanSub.toLowerCase() !== parentLower && !takenLabels.has(cleanSub.toLowerCase())) return cleanSub;
  const combined = formatCleanLabel(`${parentLabel} ${cleanSub}`);
  if (!combined || combined.toLowerCase() === parentLower || takenLabels.has(combined.toLowerCase())) return '';
  return combined;
}

function buildGroupSplitCandidates(
  clusterTabs: readonly EligibleTabInfo[], parentLabel: string, minItems: number,
  takenLabels: ReadonlySet<string>, keyFn: (tab: EligibleTabInfo) => string, labelFn: (key: string) => string,
): { subIntents: CombinedIntentProposal[]; leftovers: number[] } | null {
  const buckets = new Map<string, number[]>();
  const leftovers: number[] = [];
  for (const tab of clusterTabs) {
    const key = keyFn(tab);
    if (!key) leftovers.push(tab.tabId);
    else pushToMap(buckets, key, tab.tabId);
  }
  const subIntents: CombinedIntentProposal[] = [];
  const localTaken = new Set(takenLabels);
  for (const [key, tabIds] of Array.from(buckets.entries()).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    const label = qualifySubLabel(parentLabel, labelFn(key), localTaken);
    if (tabIds.length >= minItems && label) { subIntents.push({ label, tabs: [...tabIds] }); localTaken.add(label.toLowerCase()); }
    else leftovers.push(...tabIds);
  }
  return subIntents.length >= 2 ? { subIntents, leftovers } : null;
}

function splitBySecondaryTokens(
  clusterTabs: readonly EligibleTabInfo[], parentLabel: string, takenLabels: ReadonlySet<string>, ctx: BucketContext,
): { subIntents: CombinedIntentProposal[]; leftovers: number[] } | null {
  const excluded = buildLabelTokens(parentLabel);
  let remainingIds = clusterTabs.map((t) => t.tabId);
  const subIntents: CombinedIntentProposal[] = [];
  const localTaken = new Set(takenLabels);
  while (remainingIds.length >= ctx.minSubgroupItems) {
    const top = findTopTokenCluster(remainingIds, ctx, ctx.minSubgroupItems, excluded);
    if (!top) break;
    const label = qualifySubLabel(parentLabel, top.token, localTaken);
    if (!label) { excluded.add(top.token); continue; }
    const claimed = new Set(top.tabIds);
    subIntents.push({ label, tabs: [...top.tabIds] });
    localTaken.add(label.toLowerCase());
    remainingIds = remainingIds.filter((id) => !claimed.has(id));
  }
  return subIntents.length >= 2 ? { subIntents, leftovers: remainingIds } : null;
}

function splitOversizedIntent(
  intent: CombinedIntentProposal, clusterTabs: readonly EligibleTabInfo[],
  maxNewSubIntents: number, takenLabels: ReadonlySet<string>, ctx: BucketContext,
): { subIntents: CombinedIntentProposal[]; leftovers: number[] } | null {
  if (maxNewSubIntents < 2) return null;
  const candidates = [
    buildGroupSplitCandidates(
      clusterTabs, intent.label, ctx.minSubgroupItems, takenLabels,
      (t) => (!isQuarantinedFromDomainCluster(t.url, ctx.customHubs) ? t.subdomainHost.trim().toLowerCase() : ''),
      formatDomainStemLabel,
    ),
    buildGroupSplitCandidates(clusterTabs, intent.label, ctx.minSubgroupItems, takenLabels, (t) => extractPathStemKey(t.url), (s) => s),
    splitBySecondaryTokens(clusterTabs, intent.label, takenLabels, ctx),
  ].filter((c): c is { subIntents: CombinedIntentProposal[]; leftovers: number[] } => Boolean(c));
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.leftovers.length - b.leftovers.length || b.subIntents.length - a.subIntents.length);
  const best = candidates[0]!;
  if (best.subIntents.length <= maxNewSubIntents) return best;
  return {
    subIntents: best.subIntents.slice(0, maxNewSubIntents),
    leftovers: [...best.leftovers, ...best.subIntents.slice(maxNewSubIntents).flatMap((s) => s.tabs)],
  };
}

function applyOversizedSplitPressure(
  directTabs: number[], intents: CombinedIntentProposal[], ctx: BucketContext,
): { intents: CombinedIntentProposal[]; directTabs: number[] } {
  const nextIntents: CombinedIntentProposal[] = [];
  const nextDirect = [...directTabs];
  for (let i = 0; i < intents.length; i += 1) {
    const intent = intents[i]!;
    const clusterTabs = intent.tabs.map((id) => ctx.tabById.get(id)).filter((t): t is EligibleTabInfo => Boolean(t));
    const shouldSplit = intent.tabs.length > ctx.softMaxSubgroupItems && intent.tabs.length >= 2 * ctx.minSubgroupItems
      && !isUniformSingleTopicCluster(clusterTabs.map((t) => ({ url: t.url, title: t.title, host: t.subdomainHost })));
    if (!shouldSplit) { nextIntents.push(intent); continue; }
    const takenLabels = new Set([...nextIntents, ...intents.slice(i + 1)].map((item) => item.label.toLowerCase()));
    const availableSlots = MAX_INTENTS_PER_CATEGORY - nextIntents.length - (intents.length - i - 1);
    const split = splitOversizedIntent(intent, clusterTabs, availableSlots, takenLabels, ctx);
    if (!split) { nextIntents.push(intent); continue; }
    nextIntents.push(...split.subIntents);
    nextDirect.push(...split.leftovers);
  }
  return { intents: nextIntents, directTabs: nextDirect };
}

function toTabSetKey(tabIds: readonly number[]): string {
  return [...tabIds].sort((a, b) => a - b).join(',');
}

function reconcileBucketCoverage(
  bucketTabs: readonly EligibleTabInfo[], intents: CombinedIntentProposal[], directTabs: number[],
  minSubgroupItems: number, tetherPairKeys: ReadonlySet<string>,
): { intents: CombinedIntentProposal[]; directTabs: number[] } {
  const validIds = new Set(bucketTabs.map((t) => t.tabId));
  const seen = new Set<number>();
  const cleanIntents: CombinedIntentProposal[] = [];
  for (const intent of intents) {
    const label = truncateAtWordBoundary(scrubSecretsFromText(intent.label), GROUP_TITLE_MAX_LEN);
    if (label.length < GROUP_TITLE_MIN_LEN || isJunkSubgroupLabel(label)) continue;
    const localSeen = new Set<number>();
    const tabs = intent.tabs.filter((id) => {
      if (!validIds.has(id) || seen.has(id) || localSeen.has(id)) return false;
      localSeen.add(id);
      return true;
    });
    if (tabs.length < minSubgroupItems && !tetherPairKeys.has(toTabSetKey(tabs))) continue;
    for (const id of tabs) seen.add(id);
    cleanIntents.push({ label, tabs });
  }
  const cleanDirect = directTabs.filter((id) => validIds.has(id) && !seen.has(id) && Boolean(seen.add(id)));
  for (const tab of bucketTabs) if (!seen.has(tab.tabId)) { seen.add(tab.tabId); cleanDirect.push(tab.tabId); }
  return { intents: cleanIntents, directTabs: cleanDirect };
}

/** Builds a local category bucket proposal with tethered/domain clustering and paired subgroup pressure. */
export function buildLocalBucketProposal(
  target: string, bucketTabs: EligibleTabInfo[], wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
  customHubs?: readonly string[], options?: CombinedHierarchyOptions,
): CombinedCategoryProposal {
  const { minSubgroupItems, softMaxSubgroupItems } = normalizeSubgroupBounds(options?.minSubgroupItems, options?.softMaxSubgroupItems);
  if (clampMaxDepth(options?.maxDepth, 'tabs') === 1 || bucketTabs.length < Math.max(INTENT_SPLIT_MIN_TABS, minSubgroupItems)) {
    return { target, tabs: bucketTabs.map((t) => t.tabId), intents: [] };
  }
  const ctx: BucketContext = {
    tabById: new Map(bucketTabs.map((t) => [t.tabId, t])),
    minSubgroupItems, softMaxSubgroupItems, wave6Hints, customHubs,
  };
  const existingLabels = Array.from(new Set(bucketTabs.map((t) => t.currentGroupTitle?.trim() ?? '').filter(Boolean)));
  const { clusters: tetheredClusters, unclustered, tetherPairs } = buildTetheredLocalIntentClusters(
    bucketTabs, wave6Hints, existingLabels, customHubs, minSubgroupItems,
  );
  const tetherPairKeys = new Set(tetherPairs.map(toTabSetKey));
  const byDomain = new Map<string, number[]>();
  let directTabs: number[] = [];
  for (const tab of unclustered) {
    const domain = !isQuarantinedFromDomainCluster(tab.url, customHubs) ? tab.registrableDomain.trim().toLowerCase() : '';
    if (!domain) directTabs.push(tab.tabId);
    else pushToMap(byDomain, domain, tab.tabId);
  }
  const domainClusters: Array<{ label: string; tabIds: number[] }> = [];
  for (const [domain, tabIds] of byDomain.entries()) {
    const label = formatDomainStemLabel(domain);
    if (tabIds.length >= minSubgroupItems && label) domainClusters.push({ label, tabIds });
    else directTabs.push(...tabIds);
  }
  tetheredClusters.sort((a, b) => b.tabIds.length - a.tabIds.length);
  domainClusters.sort((a, b) => b.tabIds.length - a.tabIds.length);
  const intents: CombinedIntentProposal[] = [];
  for (const cluster of [...tetheredClusters, ...domainClusters]) {
    if (cluster.tabIds.length < minSubgroupItems && !tetherPairKeys.has(toTabSetKey(cluster.tabIds))) {
      directTabs.push(...cluster.tabIds);
      continue;
    }
    const label = truncateAtWordBoundary(scrubSecretsFromText(cluster.label), GROUP_TITLE_MAX_LEN);
    if (label.length < GROUP_TITLE_MIN_LEN || isJunkSubgroupLabel(label)) { directTabs.push(...cluster.tabIds); continue; }
    const existing = intents.find((item) => item.label.toLowerCase() === label.toLowerCase());
    if (existing) existing.tabs.push(...cluster.tabIds);
    else if (intents.length < MAX_INTENTS_PER_CATEGORY) intents.push({ label, tabs: [...cluster.tabIds] });
    else directTabs.push(...cluster.tabIds);
  }
  directTabs = applyLooseRemainderPressure(directTabs, intents, ctx);
  const split = applyOversizedSplitPressure(directTabs, intents, ctx);
  const reconciled = reconcileBucketCoverage(bucketTabs, split.intents, split.directTabs, minSubgroupItems, tetherPairKeys);
  return { target, tabs: reconciled.directTabs, intents: reconciled.intents };
}

/** Deterministic offline fallback combining domain rules, fallback matchers, and Wave 6/7 intent clustering. */
export function buildLocalCombinedPlan(
  eligibleTabs: EligibleTabInfo[], taxonomy: TaxonomyEnvelope, localCategoryByTabId: ReadonlyMap<number, string>,
  wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>, customHubs?: readonly string[], options?: CombinedHierarchyOptions,
): CombinedGroupingPlan {
  if (eligibleTabs.length === 0) return { groups: [], droppedNotes: [] };
  const lookups = resolveCategoryLookups(taxonomy);
  const seenTabIds = new Set<number>();
  const byCategory = new Map<string, EligibleTabInfo[]>();
  for (const tab of eligibleTabs) {
    if (seenTabIds.has(tab.tabId)) continue;
    seenTabIds.add(tab.tabId);
    const localKey = resolveTargetKey(localCategoryByTabId.get(tab.tabId), lookups);
    const matched = matchTabToCategory(tab, lookups.enabledCategories);
    const matchedKey = localKey ?? (matched ? resolveCategoryKeyAlias(matched.categoryKey) : lookups.fallbackKey);
    pushToMap(byCategory, matchedKey, tab);
  }
  const groups: CombinedCategoryProposal[] = [];
  for (const cat of lookups.enabledCategories) {
    const key = resolveCategoryKeyAlias(cat.categoryKey);
    const bucketTabs = byCategory.get(key);
    if (bucketTabs && bucketTabs.length > 0) {
      groups.push(buildLocalBucketProposal(key, bucketTabs, wave6Hints, customHubs, options));
      byCategory.delete(key);
    }
  }
  return { groups, droppedNotes: [] };
}

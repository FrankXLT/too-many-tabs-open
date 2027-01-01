import { BUILT_IN_AI_ACTIVITY_LABEL, DEFAULT_GEMINI_MODEL, GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN } from '../config/constants';
import type {
  AiEngineSource, CategoryEntry, EligibleTabInfo, FreedomMode, GeminiThinkingLevel, GroupPlanInput, GroupingPlan, GroupProposal,
  OrganizeRunResult, PreparedTabItem, ScopeMode, SplitCategoryResult, UndoTabRecord, VirtualSubgroup, VirtualTreeState,
  Wave6ProvenanceHint, Wave8PrecomputedSplitGroup,
} from '../models/types';
import { extractUrlSignals, isGroupableUrl, parseSearchQuery, redactUrl, scrubSecretsFromText, slugifyCategoryKey } from '../utils/urlUtils';
import { filterCachedModels, isUsableGeminiTextModel, redactSecret, requestGroupingPlan } from '../ai/geminiAdapter';
import { buildTetheredLocalIntentClusters, isQuarantinedFromDomainCluster } from '../ai/intentHintBuilder';
import { buildFourSignalTabs, validateGroupPlan, type RawTabForSignals, type StripNeighborTab } from '../ai/promptBuilder';
import { acquireMutationLock, generateUuid, getModelCache, getPreferences, getProvenance, getSecrets, getTaxonomy, pushUndoSnapshot, releaseMutationLock } from '../storage/localStore';
import { cloneVirtualTree, ensureWindowState, getVirtualTree, mutateVirtualTree, normalizeSubgroupTitle, pruneEmptySubgroups, reconcileTreeWithTabs } from '../storage/virtualTreeStore';
import { appendActivity } from '../storage/activityLog';
import { readCustomHubsSafe } from '../storage/domainRuleStore';
import { scheduleDeviceSync } from '../storage/syncStore';
import { getScopedCategoryKeys, isTabCategoryEnabled, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { buildLocalGroupPlan } from './domainMatcher';
import { isTabProtected } from './groupExecutor';
import { clampMaxDepth, isJunkSubgroupLabel, isUniformSingleTopicCluster, normalizeSubgroupBounds } from './hierarchyPolicy';
import { rebindMobileGroupsInWindow } from './mobileGroupBridge';
import { sortWindowTabsContiguously } from './undoReopen';

const LOCK_BUSY_MSG = 'Another tab operation is already in progress. Try again in a moment.';
const toUndoRecords = (tabs: readonly chrome.tabs.Tab[]): UndoTabRecord[] =>
  tabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number')
    .map((t) => ({ windowId: t.windowId, tabId: t.id, index: t.index, groupId: typeof t.groupId === 'number' ? t.groupId : -1, title: null, color: null, collapsed: false }));
const formatTitle = (raw: string): string =>
  raw.trim().split(/[-_\s]+/).filter(Boolean).map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' ').slice(0, GROUP_TITLE_MAX_LEN).trim();
const extractPathSegment = (pathStem: string): string =>
  pathStem.split('/').map((s) => s.trim().toLowerCase()).find((s) => s && s !== 'redacted' && s.length >= 2 && /[a-z]/.test(s)) ?? '';
const pickMultiClusters = (buckets: Map<string, number[]>, total: number, minItems = 3): Array<[string, number[]]> => {
  const multi = Array.from(buckets.entries()).filter(([label, idxs]) => idxs.length >= minItems && !isJunkSubgroupLabel(label));
  return multi.length >= 2 || (multi.length >= 1 && multi.reduce((s, [, idxs]) => s + idxs.length, 0) < total) ? multi : [];
};

function buildEligibleTabs(
  tabs: readonly chrome.tabs.Tab[], tree: VirtualTreeState, categories: readonly CategoryEntry[], protectedConfig: Parameters<typeof isTabProtected>[1], filterFn?: (tab: chrome.tabs.Tab & { id: number }) => boolean,
): { eligibleTabs: EligibleTabInfo[]; skippedProtectedCount: number } {
  const catByKey = new Map(categories.map((c) => [c.categoryKey, c])), idByKey = new Map<string, number>(), groupTitleById = new Map<number, string>();
  let nextId = 1, skippedProtectedCount = 0;
  const getSynthId = (key: string): number => idByKey.get(key) ?? (() => { const id = nextId++; idByKey.set(key, id); groupTitleById.set(id, catByKey.get(key)?.label ?? key); return id; })();
  const byWin = new Map<number, StripNeighborTab[]>(), rawEligible: RawTabForSignals[] = [];
  for (const tab of [...tabs].sort((a, b) => a.windowId - b.windowId || a.index - b.index)) {
    if (isTabProtected(tab, protectedConfig)) { skippedProtectedCount += 1; continue; }
    if (!isGroupableUrl(tab.url) || typeof tab.id !== 'number') continue;
    const url = tab.url ?? '', a = tree.windows[String(tab.windowId)]?.assignments[String(tab.id)], vgId = a ? getSynthId(a.categoryKey) : -1;
    byWin.set(tab.windowId, [...(byWin.get(tab.windowId) ?? []), { tabId: tab.id, index: tab.index, url, groupId: vgId }]);
    if (filterFn && !filterFn(tab as chrome.tabs.Tab & { id: number })) continue;
    const sig = extractUrlSignals(url);
    rawEligible.push({ tabId: tab.id, windowId: tab.windowId, index: tab.index, url, title: tab.title?.trim() || (sig.subdomainHost ? `${sig.subdomainHost}${sig.pathStem === '/' ? '' : sig.pathStem}` : url), groupId: vgId, openerTabId: tab.openerTabId });
  }
  const signals = buildFourSignalTabs(rawEligible, byWin, groupTitleById), eligibleTabs: EligibleTabInfo[] = [];
  rawEligible.forEach((raw, idx) => {
    const signal = signals[idx]; if (!signal) return;
    const sig = extractUrlSignals(raw.url), a = tree.windows[String(raw.windowId)]?.assignments[String(raw.tabId)], cat = a ? catByKey.get(a.categoryKey) : undefined;
    eligibleTabs.push({
      tabId: raw.tabId, windowId: raw.windowId, index: raw.index, url: raw.url, title: raw.title, groupId: raw.groupId, openerTabId: raw.openerTabId,
      currentGroupTitle: cat?.label ?? a?.categoryKey ?? null, currentGroupColor: cat?.color ?? null, currentGroupKey: a?.categoryKey ?? null,
      isManualGroup: Boolean(a && !cat?.enabled), subdomainHost: sig.subdomainHost, pathStem: sig.pathStem, registrableDomain: sig.registrableDomain, signal,
    });
  });
  return { eligibleTabs, skippedProtectedCount };
}

async function resolvePlanWithAi(
  input: GroupPlanInput, eligibleTabs: EligibleTabInfo[], requireMulti: boolean, fallbackFn: () => GroupingPlan, fetchImpl?: typeof fetch,
): Promise<{ plan: GroupingPlan; engine: 'ai' | 'local'; fallbackReason?: string; modelUsed?: string; thinkingLevel?: GeminiThinkingLevel; elapsedMs?: number }> {
  const [secrets, modelCache] = await Promise.all([getSecrets(), getModelCache()]);
  const cached = filterCachedModels(modelCache?.models ?? []), saved = secrets.geminiModel?.trim() ?? '';
  const modelId = saved && isUsableGeminiTextModel(saved) && (cached.length === 0 || cached.some((m) => m.id === saved)) ? saved : (cached[0]?.id ?? DEFAULT_GEMINI_MODEL);
  const apiKey = secrets.geminiApiKey?.trim() ?? '';
  if (!apiKey) return { plan: fallbackFn(), engine: 'local', fallbackReason: 'No Gemini API key saved — used local rules.' };
  let thinkingLevel: GeminiThinkingLevel | undefined, elapsedMs: number | undefined;
  try {
    const aiPlan = await requestGroupingPlan(apiKey, modelId, input, fetchImpl, { tabWindowIds: eligibleTabs.map((t) => t.windowId), onComplete: (meta) => { thinkingLevel = meta.thinkingLevel; elapsedMs = meta.elapsedMs; } });
    if (requireMulti && aiPlan.groups.length <= 1) return { plan: fallbackFn(), engine: 'local', fallbackReason: 'Gemini returned <= 1 group — used local split rules.' };
    return { plan: requireMulti ? validateGroupPlan(aiPlan, input) : aiPlan, engine: 'ai', modelUsed: modelId, thinkingLevel, elapsedMs };
  } catch (error) {
    return { plan: fallbackFn(), engine: 'local', fallbackReason: redactSecret(error instanceof Error && error.message.trim() ? error.message.trim() : 'Gemini grouping unavailable.', apiKey) };
  }
}

interface SplitClusterDraft { title: string; indices: number[]; note: string; }
const SPLIT_STOPWORDS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'your', 'you', 'are', 'was', 'not', 'but', 'can', 'all', 'into', 'more', 'new', 'how', 'what', 'when', 'where', 'who', 'why', 'www', 'http', 'https', 'com', 'org', 'net', 'html', 'redacted']);
const getTabDomain = (t: EligibleTabInfo): string => t.registrableDomain || t.subdomainHost || extractUrlSignals(t.url).registrableDomain;
const pushBucket = (map: Map<string, number[]>, key: string, idx: number) => { if (key) map.set(key, [...(map.get(key) ?? []), idx]); };
const extractSplitKeywords = (text: string): string[] =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !SPLIT_STOPWORDS.has(w) && !isJunkSubgroupLabel(w));

function greedyKeywordBuckets(indices: number[], tabs: readonly EligibleTabInfo[], minItems: number): Array<{ label: string; indices: number[] }> {
  const unclaimed = new Set(indices), out: Array<{ label: string; indices: number[] }> = [];
  while (unclaimed.size >= minItems) {
    const byKw = new Map<string, number[]>();
    for (const idx of unclaimed) for (const kw of new Set(extractSplitKeywords(tabs[idx]!.title))) pushBucket(byKw, kw, idx);
    const best = Array.from(byKw.entries()).filter(([, ids]) => ids.length >= minItems).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
    if (!best) break;
    out.push({ label: formatTitle(best[0]), indices: best[1] });
    best[1].forEach((i) => unclaimed.delete(i));
  }
  return out;
}

function tryAddCluster(rawTitle: string, idxs: number[], note: string, clusters: SplitClusterDraft[], used: Set<number>, existingTitles: Set<string>, minItems: number, fallbackTitle?: string): boolean {
  if (idxs.length < minItems) return false;
  let title = formatTitle(rawTitle);
  if (existingTitles.has(title.toLowerCase()) && fallbackTitle) title = fallbackTitle.slice(0, GROUP_TITLE_MAX_LEN).trim();
  if (title.length < GROUP_TITLE_MIN_LEN || isJunkSubgroupLabel(title) || existingTitles.has(title.toLowerCase())) return false;
  existingTitles.add(title.toLowerCase()); clusters.push({ title, indices: [...idxs], note }); idxs.forEach((i) => used.add(i));
  return true;
}

function applyLooseRemainderPressure(clusters: SplitClusterDraft[], remaining: number[], tabs: readonly EligibleTabInfo[], used: Set<number>, existingTitles: Set<string>, customHubs: readonly string[] | undefined, minItems: number, softMaxItems: number): number[] {
  const meta = clusters.map((cluster) => ({
    cluster,
    domains: new Set(cluster.indices.map((i) => tabs[i]!).filter((t) => !isQuarantinedFromDomainCluster(t.url, customHubs)).map(getTabDomain).filter(Boolean)),
    tokens: new Set(extractSplitKeywords(cluster.title)),
  }));
  const folded = new Set<number>();
  for (const idx of remaining) {
    if (remaining.length - folded.size <= softMaxItems) break;
    const t = tabs[idx]!, dom = !isQuarantinedFromDomainCluster(t.url, customHubs) ? getTabDomain(t) : '', kws = extractSplitKeywords(`${t.title} ${t.pathStem}`);
    const target = meta.find((m) => m.cluster.indices.length < softMaxItems && ((dom && m.domains.has(dom)) || kws.some((k) => m.tokens.has(k))));
    if (target) { target.cluster.indices.push(idx); used.add(idx); folded.add(idx); }
  }
  let rem = remaining.filter((i) => !folded.has(i));
  const tryCarve = (buckets: Array<[string, number[], string]>): boolean => {
    let carved = false;
    for (const [label, idxs, note] of buckets.sort((a, b) => b[1].length - a[1].length)) {
      if (rem.length <= softMaxItems || clusters.length >= 7) break;
      if (tryAddCluster(label, idxs, note, clusters, used, existingTitles, minItems)) { const claimed = new Set(idxs); rem = rem.filter((i) => !claimed.has(i)); carved = true; }
    }
    return carved;
  };
  while (rem.length > softMaxItems && clusters.length < 7) {
    const byDom = new Map<string, number[]>(), byHost = new Map<string, number[]>(), bySeg = new Map<string, number[]>();
    for (const i of rem) {
      const t = tabs[i]!;
      if (!isQuarantinedFromDomainCluster(t.url, customHubs)) pushBucket(byDom, getTabDomain(t), i);
      if (t.subdomainHost && !isQuarantinedFromDomainCluster(`https://${t.subdomainHost}`, customHubs)) pushBucket(byHost, t.subdomainHost, i);
      pushBucket(bySeg, extractPathSegment(t.pathStem || extractUrlSignals(t.url).pathStem), i);
    }
    const carved = tryCarve(Array.from(byDom.entries()).map(([d, ids]) => [d.split('.')[0] ?? d, ids, `Tabs from ${d}.`]))
      || tryCarve(Array.from(byHost.entries()).map(([h, ids]) => [h.split('.')[0] ?? h, ids, `Tabs from ${h}.`]))
      || tryCarve(Array.from(bySeg.entries()).map(([s, ids]) => [s, ids, `Tabs under /${s}.`]))
      || tryCarve(greedyKeywordBuckets(rem, tabs, minItems).map((b) => [b.label, b.indices, `Tabs matching ${b.label}.`]));
    if (!carved) break;
  }
  return rem;
}

function findSplitBuckets(indices: number[], tabs: readonly EligibleTabInfo[], minItems: number): Array<{ label: string; indices: number[] }> {
  const isViable = (b: Array<{ label: string; indices: number[] }>) => b.length >= 2 || (b.length === 1 && indices.length - b[0]!.indices.length >= minItems);
  const byHost = new Map<string, number[]>();
  for (const i of indices) pushBucket(byHost, tabs[i]!.subdomainHost, i);
  const hostBuckets = Array.from(byHost.entries()).filter(([, ids]) => ids.length >= minItems).map(([h, ids]) => ({ label: formatTitle(h.split('.')[0] ?? h), indices: ids }));
  if (isViable(hostBuckets)) return hostBuckets;
  for (let depth = 0; depth < 3; depth += 1) {
    const bySeg = new Map<string, number[]>();
    for (const i of indices) pushBucket(bySeg, (tabs[i]!.pathStem || extractUrlSignals(tabs[i]!.url).pathStem).split('/').filter((s) => s && s !== 'redacted' && s.length >= 2 && /[a-z]/i.test(s))[depth]?.toLowerCase() ?? '', i);
    const segBuckets = Array.from(bySeg.entries()).filter(([, ids]) => ids.length >= minItems).map(([s, ids]) => ({ label: formatTitle(s), indices: ids }));
    if (isViable(segBuckets)) return segBuckets;
  }
  return greedyKeywordBuckets(indices, tabs, minItems);
}

function applyOversizedSplitPressure(clusters: SplitClusterDraft[], remaining: number[], tabs: readonly EligibleTabInfo[], existingTitles: Set<string>, minItems: number, softMaxItems: number): { clusters: SplitClusterDraft[]; remaining: number[] } {
  const nextClusters: SplitClusterDraft[] = [], nextRem = [...remaining];
  for (const c of clusters) {
    const uniform = c.indices.length > softMaxItems && c.indices.length >= 2 * minItems && isUniformSingleTopicCluster(c.indices.map((i) => ({ url: tabs[i]!.url, title: tabs[i]!.title, host: tabs[i]!.subdomainHost })));
    if (c.indices.length <= softMaxItems || c.indices.length < 2 * minItems || uniform) { nextClusters.push(c); continue; }
    const added = new Set<string>(), subs: SplitClusterDraft[] = [], claimed = new Set<number>();
    for (const b of findSplitBuckets(c.indices, tabs, minItems)) {
      const cand = [b.label, `${c.title} ${b.label}`.slice(0, GROUP_TITLE_MAX_LEN).trim()].find((t) => t.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(t) && !existingTitles.has(t.toLowerCase()) && !added.has(t.toLowerCase()));
      if (!cand) continue;
      added.add(cand.toLowerCase()); subs.push({ title: cand, indices: [...b.indices], note: `Focused split from ${c.title}.` }); b.indices.forEach((i) => claimed.add(i));
    }
    const leftover = c.indices.filter((i) => !claimed.has(i));
    if (subs.length >= 2 || (subs.length === 1 && leftover.length >= minItems)) {
      added.forEach((t) => existingTitles.add(t)); nextClusters.push(...subs);
      if (leftover.length >= minItems) nextClusters.push({ ...c, indices: leftover }); else nextRem.push(...leftover);
    } else nextClusters.push(c);
  }
  return { clusters: nextClusters, remaining: nextRem };
}

/** Deterministic offline fallback for Split into Intents when Gemini is unavailable. */
export function buildLocalSplitPlan(parentCategory: CategoryEntry, tabs: EligibleTabInfo[], wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>, customHubs?: readonly string[], minSubgroupItems?: number, softMaxSubgroupItems?: number): GroupingPlan {
  if (tabs.length === 0) return { groups: [] };
  const { minSubgroupItems: minItems, softMaxSubgroupItems: softMaxItems } = normalizeSubgroupBounds(minSubgroupItems, softMaxSubgroupItems);
  const clusters: SplitClusterDraft[] = [], used = new Set<number>(), existingTitles = new Set<string>();
  if (wave6Hints?.size) {
    const idxById = new Map(tabs.map((t, i) => [t.tabId, i]));
    for (const tc of buildTetheredLocalIntentClusters(tabs, wave6Hints, undefined, customHubs, minItems).clusters) {
      const idxs = tc.tabIds.map((id) => idxById.get(id)).filter((i): i is number => i !== undefined), title = tc.label.slice(0, GROUP_TITLE_MAX_LEN).trim();
      if (idxs.length >= minItems && title.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(title) && !existingTitles.has(title.toLowerCase())) {
        existingTitles.add(title.toLowerCase()); clusters.push({ title, indices: idxs, note: 'Tethered intent cluster.' }); idxs.forEach((i) => used.add(i));
      }
    }
  }
  const byDomain = new Map<string, number[]>();
  tabs.forEach((t, i) => { if (!used.has(i) && !isQuarantinedFromDomainCluster(t.url, customHubs)) pushBucket(byDomain, getTabDomain(t), i); });
  const domClusters = pickMultiClusters(byDomain, tabs.length, minItems);
  if (domClusters.length > 0) {
    for (const [domain, idxs] of domClusters) tryAddCluster(domain.split('.')[0] ?? domain, idxs, `Tabs from ${domain}.`, clusters, used, existingTitles, minItems, domain);
  } else if (byDomain.size <= 1) {
    const bySeg = new Map<string, number[]>();
    tabs.forEach((t, i) => { if (!used.has(i) && !isQuarantinedFromDomainCluster(t.url, customHubs)) pushBucket(bySeg, extractPathSegment(t.pathStem || extractUrlSignals(t.url).pathStem), i); });
    for (const [seg, idxs] of pickMultiClusters(bySeg, tabs.length, minItems)) tryAddCluster(seg, idxs, `Tabs under /${seg}.`, clusters, used, existingTitles, minItems);
  }
  let remaining = tabs.map((_, i) => i).filter((i) => !used.has(i));
  if (remaining.length > softMaxItems) remaining = applyLooseRemainderPressure(clusters, remaining, tabs, used, existingTitles, customHubs, minItems, softMaxItems);
  const balanced = applyOversizedSplitPressure(clusters, remaining, tabs, existingTitles, minItems, softMaxItems);
  const groups: GroupProposal[] = balanced.clusters.map((c) => ({ categoryKey: parentCategory.categoryKey, title: c.title, isStandingBase: false, purposeNote: c.note, tabIndices: c.indices }));
  if (balanced.remaining.length > 0 || groups.length === 0) {
    groups.push({ categoryKey: parentCategory.categoryKey, title: parentCategory.label, isStandingBase: true, purposeNote: 'Remaining tabs in category.', tabIndices: balanced.remaining.length > 0 ? balanced.remaining : tabs.map((_, i) => i) });
  }
  return { groups };
}

/** Organizes eligible tabs into virtual Categories using Gemini 4 (with local fallback) without native groups. */
export async function organizeVirtualWindows(options: { scope: 'window' | 'all'; freedomMode: FreedomMode; activeWindowId?: number; fetchImpl?: typeof fetch }): Promise<OrganizeRunResult> {
  const scopeMode: ScopeMode = options.scope === 'all' ? 'clean_all_windows' : 'clean_window';
  const [taxonomy, allLiveTabs] = await Promise.all([getTaxonomy(), chrome.tabs.query({})]);
  const normalIds = options.scope === 'all' && typeof chrome.windows?.getAll === 'function'
    ? new Set((await chrome.windows.getAll({ windowTypes: ['normal'] })).map((w) => w.id).filter((id): id is number => typeof id === 'number')) : new Set<number>();
  const participatingTabs = options.scope === 'all'
    ? (normalIds.size > 0 ? allLiveTabs.filter((t) => normalIds.has(t.windowId)) : allLiveTabs)
    : (options.activeWindowId !== undefined ? allLiveTabs.filter((t) => t.windowId === options.activeWindowId) : await chrome.tabs.query({ currentWindow: true }));
  const tree = await reconcileTreeWithTabs(allLiveTabs), tabKeys = getScopedCategoryKeys(taxonomy, 'tabs');
  const enabledCats = taxonomy.categories.filter((c) => isTabCategoryEnabled(c) && tabKeys.has(resolveCategoryKeyAlias(c.categoryKey)));
  const { eligibleTabs, skippedProtectedCount } = buildEligibleTabs(participatingTabs, tree, taxonomy.categories, taxonomy.protectedTabs);
  if (eligibleTabs.length === 0) return { engine: 'local', scopeMode, freedomMode: options.freedomMode, groupedCount: 0, skippedProtectedCount, unchangedCount: 0, newGroupsCreated: 0, emptyReason: 'No eligible tabs to organize.' };
  const input: GroupPlanInput = { mode: 'group', scopeMode, freedomMode: options.freedomMode, parentCategoryKey: null, existingManualGroups: [], recentCorrections: [], categories: enabledCats.map(({ categoryKey, label, description, excludeHints }) => ({ categoryKey, label, description, excludeHints })), tabs: eligibleTabs.map((t) => t.signal) };
  const ai = await resolvePlanWithAi(input, eligibleTabs, false, () => buildLocalGroupPlan(input, eligibleTabs, enabledCats), options.fetchImpl);
  const lockToken = await acquireMutationLock();
  if (!lockToken) return { engine: ai.engine, scopeMode, freedomMode: options.freedomMode, groupedCount: 0, skippedProtectedCount, unchangedCount: eligibleTabs.length, newGroupsCreated: 0, fallbackReason: LOCK_BUSY_MSG, ...(ai.modelUsed ? { modelUsed: ai.modelUsed, thinkingLevel: ai.thinkingLevel, elapsedMs: ai.elapsedMs } : {}) };
  try {
    const [freshTaxonomy, freshAllTabs, previousProvenance] = await Promise.all([getTaxonomy(), chrome.tabs.query({}), getProvenance()]);
    const liveById = new Map(freshAllTabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number').map((t) => [t.id, t]));
    const freshTabKeys = getScopedCategoryKeys(freshTaxonomy, 'tabs');
    const catLookup = new Map(freshTaxonomy.categories.filter((c) => isTabCategoryEnabled(c) && freshTabKeys.has(resolveCategoryKeyAlias(c.categoryKey))).flatMap((c) => [[c.categoryKey.toLowerCase(), c], [c.label.toLowerCase(), c]]));
    const verifiedTabIds = new Set<number>(); let newlyProtected = 0, groupedCount = 0, newGroupsCreated = 0;
    for (const t of eligibleTabs) {
      const live = liveById.get(t.tabId); if (!live || live.windowId !== t.windowId) continue;
      if (isTabProtected(live, freshTaxonomy.protectedTabs)) newlyProtected += 1; else if (isGroupableUrl(live.url)) verifiedTabIds.add(t.tabId);
    }
    const touchedWins = new Set<number>(), nowIso = new Date().toISOString();
    const { prevTree, savedTree } = await mutateVirtualTree((latest) => {
      const prevTree = cloneVirtualTree(latest); groupedCount = 0; newGroupsCreated = 0; touchedWins.clear();
      for (const prop of ai.plan.groups) {
        const targetKey = (catLookup.get(resolveCategoryKeyAlias(prop.categoryKey).toLowerCase()) ?? catLookup.get(prop.title.trim().toLowerCase()))?.categoryKey ?? (prop.categoryKey.trim() || slugifyCategoryKey(prop.title));
        for (const idx of prop.tabIndices) {
          const tab = eligibleTabs[idx]; if (!tab || !verifiedTabIds.has(tab.tabId)) continue;
          const win = ensureWindowState(latest, tab.windowId), existing = win.assignments[String(tab.tabId)];
          touchedWins.add(tab.windowId); latest.detachedTabIds = latest.detachedTabIds.filter((id) => id !== tab.tabId);
          if (existing?.categoryKey === targetKey) { win.assignments[String(tab.tabId)] = { ...existing, subgroupId: existing.subgroupId && win.subgroups[existing.subgroupId] ? existing.subgroupId : null }; continue; }
          if (!Object.values(win.assignments).some((a) => a.categoryKey === targetKey)) newGroupsCreated += 1;
          win.assignments[String(tab.tabId)] = { tabId: tab.tabId, windowId: tab.windowId, categoryKey: targetKey, subgroupId: null, assignedBy: ai.engine === 'ai' ? 'ai' : 'rule', updatedAt: nowIso };
          win.updatedAt = nowIso; groupedCount += 1;
        }
      }
      for (const winId of touchedWins) { const win = ensureWindowState(latest, winId); pruneEmptySubgroups(win); rebindMobileGroupsInWindow(win, freshAllTabs.filter((t) => t.windowId === winId), undefined, freshTaxonomy.protectedTabs); }
      return { prevTree, savedTree: cloneVirtualTree(latest) };
    });
    const order = freshTaxonomy.categories.map((c) => c.categoryKey);
    if (groupedCount > 0) await pushUndoSnapshot({ kind: 'wave2-organize', label: options.scope === 'all' ? 'Organize all windows' : 'Organize window', createdAt: nowIso, tabs: toUndoRecords(freshAllTabs.filter((t) => touchedWins.has(t.windowId))), previousProvenance, previousVirtualTree: prevTree });
    for (const winId of touchedWins) await sortWindowTabsContiguously(winId, savedTree, order, freshTaxonomy.protectedTabs);
    await scheduleDeviceSync();
    return { engine: ai.engine, scopeMode, freedomMode: options.freedomMode, groupedCount, skippedProtectedCount: skippedProtectedCount + newlyProtected, unchangedCount: Math.max(0, verifiedTabIds.size - groupedCount), newGroupsCreated, ...(ai.fallbackReason ? { fallbackReason: ai.fallbackReason } : {}), ...(ai.modelUsed ? { modelUsed: ai.modelUsed, thinkingLevel: ai.thinkingLevel, elapsedMs: ai.elapsedMs } : {}) };
  } finally { await releaseMutationLock(lockToken); }
}

type SplitContext =
  | { ok: false; reason: string; categoryLabel: string; categoryKey: string; minItems: number }
  | { ok: true; category: CategoryEntry; keyLower: string; matchesCat: (k?: string) => boolean; eligibleTabs: EligibleTabInfo[]; windowTabs: chrome.tabs.Tab[]; customHubs: string[]; minItems: number; softMaxItems: number; prefs: Awaited<ReturnType<typeof getPreferences>> };

async function loadSplitContext(windowId: number, categoryKey: string, readOnly: boolean): Promise<SplitContext> {
  const [taxonomy, allLiveTabs, windowTabs, customHubs, prefs] = await Promise.all([getTaxonomy(), chrome.tabs.query({}), chrome.tabs.query({ windowId }), readCustomHubsSafe(), getPreferences()]);
  const { minSubgroupItems: minItems, softMaxSubgroupItems: softMaxItems } = normalizeSubgroupBounds(prefs.minSubgroupItems, prefs.softMaxSubgroupItems);
  const keyLower = resolveCategoryKeyAlias(categoryKey).toLowerCase(), tabKeys = getScopedCategoryKeys(taxonomy, 'tabs');
  const category = taxonomy.categories.find((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === keyLower);
  if (clampMaxDepth(prefs.liveTabsMaxDepth, 'tabs') === 1) return { ok: false, reason: 'Increase Max Depth to 2 in Settings to split subgroups.', categoryLabel: category?.label ?? categoryKey, categoryKey: category?.categoryKey ?? categoryKey, minItems };
  if (!category || !isTabCategoryEnabled(category) || !tabKeys.has(resolveCategoryKeyAlias(category.categoryKey))) return { ok: false, reason: `Category "${category?.label ?? categoryKey}" is not enabled for live tabs.`, categoryLabel: category?.label ?? categoryKey, categoryKey: category?.categoryKey ?? categoryKey, minItems };
  const matchesCat = (k?: string) => Boolean(k && resolveCategoryKeyAlias(k).toLowerCase() === keyLower);
  const tree = readOnly ? await getVirtualTree() : await reconcileTreeWithTabs(allLiveTabs), winState = tree.windows[String(windowId)];
  const { eligibleTabs } = buildEligibleTabs(windowTabs, tree, taxonomy.categories, taxonomy.protectedTabs, (t) => matchesCat(winState?.assignments[String(t.id)]?.categoryKey));
  if (eligibleTabs.length < minItems) return { ok: false, reason: `Need at least ${minItems} tabs to split.`, categoryLabel: category.label, categoryKey: category.categoryKey, minItems };
  return { ok: true, category, keyLower, matchesCat, eligibleTabs, windowTabs, customHubs, minItems, softMaxItems, prefs };
}

/** Strictly read-only batch preparation helper for Wave 8 Chrome Built-in AI (`LanguageModel`) category splitting. */
export async function prepareSplitCategoryAiBatch(options: { windowId: number; categoryKey: string }): Promise<{
  ok: boolean; reason?: string; categoryLabel: string; categoryKey: string; items: PreparedTabItem[]; minSubgroupItems: number; hasGeminiKey: boolean;
}> {
  const [ctx, secrets] = await Promise.all([loadSplitContext(options.windowId, options.categoryKey, true), getSecrets()]);
  const hasGeminiKey = Boolean(secrets.geminiApiKey?.trim());
  if (!ctx.ok) return { ok: false, reason: ctx.reason, categoryLabel: ctx.categoryLabel, categoryKey: ctx.categoryKey, items: [], minSubgroupItems: ctx.minItems, hasGeminiKey };
  const openerDomains = new Map<number, string>();
  for (const t of ctx.windowTabs) {
    if (typeof t.id !== 'number' || !isGroupableUrl(t.url)) continue;
    const sig = extractUrlSignals(t.url ?? ''), dom = sig.registrableDomain || sig.subdomainHost;
    if (dom) openerDomains.set(t.id, dom);
  }
  const items: PreparedTabItem[] = ctx.eligibleTabs.map((t) => {
    const sig = extractUrlSignals(t.url), domain = t.registrableDomain || t.subdomainHost || sig.registrableDomain || sig.subdomainHost;
    const pathHint = (t.pathStem && t.pathStem !== '/') ? t.pathStem : (sig.pathStem && sig.pathStem !== '/' ? sig.pathStem : undefined);
    const referrerDomain = t.openerTabId !== undefined ? openerDomains.get(t.openerTabId) : undefined;
    const rawQuery = parseSearchQuery(t.url) ?? undefined, queryHint = rawQuery ? scrubSecretsFromText(rawQuery) : undefined;
    return {
      tabId: t.tabId, windowId: t.windowId, url: scrubSecretsFromText(redactUrl(t.url).sanitizedUrl), title: scrubSecretsFromText(t.signal.title || t.title), domain,
      ...(pathHint ? { pathHint } : {}), ...(referrerDomain ? { referrerDomain } : {}), ...(queryHint ? { queryHint } : {}),
    };
  });
  return { ok: true, categoryLabel: ctx.category.label, categoryKey: ctx.category.categoryKey, items, minSubgroupItems: ctx.minItems, hasGeminiKey };
}

function buildPrecomputedSplitPlan(
  precomputed: readonly Wave8PrecomputedSplitGroup[], eligibleTabs: readonly EligibleTabInfo[], category: CategoryEntry, minItems: number, engineSource?: AiEngineSource,
): { plan: GroupingPlan; engine: 'ai' | 'local'; modelUsed?: string } {
  const idxById = new Map(eligibleTabs.map((t, i) => [t.tabId, i])), seenIds = new Set<number>(), seenTitles = new Set<string>(), groups: GroupProposal[] = [];
  for (const g of precomputed) {
    const title = normalizeSubgroupTitle(g.title, category.label);
    if (title.length < GROUP_TITLE_MIN_LEN || isJunkSubgroupLabel(title) || seenTitles.has(title.toLowerCase())) continue;
    const uniqueIdxs = Array.from(new Set(g.tabIds.map((id) => (!seenIds.has(id) ? idxById.get(id) : undefined)).filter((i): i is number => i !== undefined)));
    if (uniqueIdxs.length < minItems) continue;
    uniqueIdxs.forEach((i) => seenIds.add(eligibleTabs[i]!.tabId)); seenTitles.add(title.toLowerCase());
    groups.push({ categoryKey: category.categoryKey, title, isStandingBase: false, purposeNote: '', tabIndices: uniqueIdxs });
  }
  const rem = eligibleTabs.map((_, i) => i).filter((i) => !seenIds.has(eligibleTabs[i]!.tabId));
  if (rem.length > 0 || groups.length === 0) groups.push({ categoryKey: category.categoryKey, title: category.label, isStandingBase: true, purposeNote: 'Remaining tabs in category.', tabIndices: rem });
  const usedAi = groups.some((g) => !g.isStandingBase) && (engineSource === 'builtin' || engineSource === 'cloud');
  return { plan: { groups }, engine: usedAi ? 'ai' : 'local', ...(usedAi && engineSource === 'builtin' ? { modelUsed: 'chrome-local-ai' } : {}) };
}

/** Splits tabs in one virtual Category into named Level-2 Intent Subgroups (Gemini, Chrome local AI, or local fallback). */
export async function splitCategoryIntoIntents(options: {
  windowId: number; categoryKey: string; fetchImpl?: typeof fetch; precomputedGroups?: Wave8PrecomputedSplitGroup[]; engineSource?: AiEngineSource; skipCloud?: boolean;
}): Promise<SplitCategoryResult> {
  const ctx = await loadSplitContext(options.windowId, options.categoryKey, false);
  if (!ctx.ok) return { engine: 'local', subgroupsCreated: 0, movedTabs: 0, fallbackReason: ctx.reason };
  const { category, keyLower, matchesCat, eligibleTabs, customHubs, minItems, softMaxItems, prefs } = ctx;
  const blockCloud = Boolean(options.skipCloud) || prefs.aiEngineMode === 'builtin' || prefs.aiEngineMode === 'off' || (options.engineSource !== undefined && options.engineSource !== 'cloud');
  const input: GroupPlanInput = { mode: 'split', scopeMode: 'clean_window', freedomMode: 'balanced', parentCategoryKey: category.categoryKey, categories: [{ categoryKey: category.categoryKey, label: category.label, description: category.description, excludeHints: category.excludeHints }], existingManualGroups: [], recentCorrections: [], tabs: eligibleTabs.map((t) => t.signal), minSubgroupItems: minItems, softMaxSubgroupItems: softMaxItems };
  const ai: { plan: GroupingPlan; engine: 'ai' | 'local'; fallbackReason?: string; modelUsed?: string; thinkingLevel?: GeminiThinkingLevel } = options.precomputedGroups && options.precomputedGroups.length > 0 && (options.engineSource === 'builtin' || options.engineSource === 'cloud')
    ? buildPrecomputedSplitPlan(options.precomputedGroups, eligibleTabs, category, minItems, options.engineSource)
    : blockCloud ? { plan: buildLocalSplitPlan(category, eligibleTabs, undefined, customHubs, minItems, softMaxItems), engine: 'local' }
      : await resolvePlanWithAi(input, eligibleTabs, true, () => buildLocalSplitPlan(category, eligibleTabs, undefined, customHubs, minItems, softMaxItems), options.fetchImpl);
  if (ai.plan.groups.length <= 1 && ai.plan.groups.every((g) => g.isStandingBase)) return { engine: 'local', subgroupsCreated: 0, movedTabs: 0, fallbackReason: ai.fallbackReason ?? 'No distinct intent clusters found.' };
  const lockToken = await acquireMutationLock();
  if (!lockToken) return { engine: ai.engine, subgroupsCreated: 0, movedTabs: 0, fallbackReason: LOCK_BUSY_MSG };
  try {
    const [freshTaxonomy, freshWindowTabs, previousProvenance] = await Promise.all([getTaxonomy(), chrome.tabs.query({ windowId: options.windowId }), getProvenance()]);
    const freshCat = freshTaxonomy.categories.find((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === keyLower) ?? category;
    const liveById = new Map<number, chrome.tabs.Tab>(freshWindowTabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number' && t.windowId === options.windowId).map((t) => [t.id, t]));
    const allSubs = !ai.plan.groups.some((p) => p.isStandingBase && p.tabIndices.length > 0) && ai.plan.groups.length >= 2, nowIso = new Date().toISOString();
    let subgroupsCreated = 0, movedTabs = 0;
    const { prevTree, savedTree } = await mutateVirtualTree((latest) => {
      const prevTree = cloneVirtualTree(latest), win = ensureWindowState(latest, options.windowId); subgroupsCreated = 0; movedTabs = 0;
      const isSurvivor = (tab: EligibleTabInfo | undefined): tab is EligibleTabInfo => { const live = tab && liveById.get(tab.tabId); return Boolean(tab && live && !isTabProtected(live, freshTaxonomy.protectedTabs) && isGroupableUrl(live.url) && matchesCat(win.assignments[String(tab.tabId)]?.categoryKey)); };
      const setTab = (tab: EligibleTabInfo, subgroupId: string | null) => { win.assignments[String(tab.tabId)] = { tabId: tab.tabId, windowId: options.windowId, categoryKey: freshCat.categoryKey, subgroupId, assignedBy: ai.engine === 'ai' ? 'ai' : 'rule', updatedAt: nowIso }; };
      for (const prop of (allSubs ? ai.plan.groups : ai.plan.groups.filter((p) => !p.isStandingBase))) {
        const survivors = prop.tabIndices.map((i) => eligibleTabs[i]).filter(isSurvivor); if (survivors.length === 0) continue;
        const title = normalizeSubgroupTitle(prop.title, freshCat.label);
        if (survivors.length < minItems || title.length < GROUP_TITLE_MIN_LEN || isJunkSubgroupLabel(title)) { survivors.forEach((t) => setTab(t, null)); continue; }
        const subgroupId = generateUuid();
        win.subgroups[subgroupId] = { subgroupId, parentCategoryKey: freshCat.categoryKey, title, collapsed: false, ...(prop.purposeNote ? { purposeNote: prop.purposeNote } : {}), createdAt: nowIso, origin: ai.engine };
        subgroupsCreated += 1; for (const t of survivors) { setTab(t, subgroupId); movedTabs += 1; }
      }
      if (!allSubs) ai.plan.groups.filter((p) => p.isStandingBase).forEach((p) => p.tabIndices.map((i) => eligibleTabs[i]).filter(isSurvivor).forEach((t) => setTab(t, null)));
      pruneEmptySubgroups(win); rebindMobileGroupsInWindow(win, freshWindowTabs, undefined, freshTaxonomy.protectedTabs);
      if (subgroupsCreated > 0) win.updatedAt = nowIso;
      return { prevTree, savedTree: cloneVirtualTree(latest) };
    });
    if (subgroupsCreated > 0) {
      await pushUndoSnapshot({ kind: 'wave2-split', label: `Split ${freshCat.label}`, createdAt: nowIso, tabs: toUndoRecords(freshWindowTabs), previousProvenance, previousVirtualTree: prevTree });
      await sortWindowTabsContiguously(options.windowId, savedTree, freshTaxonomy.categories.map((c) => c.categoryKey), freshTaxonomy.protectedTabs);
      if (options.engineSource === 'builtin' && ai.engine === 'ai') await appendActivity(`${BUILT_IN_AI_ACTIVITY_LABEL} · Split ${freshCat.label} into ${subgroupsCreated} subgroup(s)`, 'success').catch(() => {});
      await scheduleDeviceSync();
    }
    return { engine: ai.engine, subgroupsCreated, movedTabs, ...(ai.fallbackReason ? { fallbackReason: ai.fallbackReason } : {}), ...(ai.modelUsed ? { modelUsed: ai.modelUsed, thinkingLevel: ai.thinkingLevel } : {}) };
  } finally { await releaseMutationLock(lockToken); }
}

async function withLockOrThrow<T>(fn: () => Promise<T>): Promise<T> {
  const token = await acquireMutationLock();
  if (!token) throw new Error(LOCK_BUSY_MSG);
  try { return await fn(); } finally { await releaseMutationLock(token); }
}

/** Dissolves a subgroup into its parent Category (keeping tabs open) and records Undo. */
export async function dissolveSubgroupUp(windowId: number, subgroupId: string): Promise<{ movedTabs: number; parentLabel: string }> {
  return withLockOrThrow(async () => {
    const [previousProvenance, taxonomy, windowTabs] = await Promise.all([getProvenance(), getTaxonomy(), chrome.tabs.query({ windowId })]);
    const nowIso = new Date().toISOString();
    const res = await mutateVirtualTree((tree) => {
      const prevTree = cloneVirtualTree(tree), win = tree.windows[String(windowId)], subgroup = win?.subgroups[subgroupId];
      if (!win || !subgroup) throw new Error('Subgroup not found.');
      const parentLabel = taxonomy.categories.find((c) => c.categoryKey === subgroup.parentCategoryKey)?.label ?? subgroup.parentCategoryKey;
      let movedTabs = 0;
      for (const a of Object.values(win.assignments)) if (a.subgroupId === subgroupId) { a.subgroupId = null; a.updatedAt = nowIso; movedTabs += 1; }
      delete win.subgroups[subgroupId]; pruneEmptySubgroups(win); rebindMobileGroupsInWindow(win, windowTabs, undefined, taxonomy.protectedTabs);
      win.updatedAt = nowIso;
      return { prevTree, savedTree: cloneVirtualTree(tree), movedTabs, parentLabel, subgroupTitle: subgroup.title };
    });
    await pushUndoSnapshot({ kind: 'wave2-dissolve', label: `Dissolve ${res.subgroupTitle}`, createdAt: nowIso, tabs: toUndoRecords(windowTabs), previousProvenance, previousVirtualTree: res.prevTree });
    await sortWindowTabsContiguously(windowId, res.savedTree, taxonomy.categories.map((c) => c.categoryKey), taxonomy.protectedTabs);
    await scheduleDeviceSync();
    return { movedTabs: res.movedTabs, parentLabel: res.parentLabel };
  });
}

/** Renames a subgroup after validating bounds and stripping redundant parent prefixes. */
export async function renameSubgroup(windowId: number, subgroupId: string, rawTitle: string): Promise<VirtualSubgroup> {
  const taxonomy = await getTaxonomy();
  const updated = await mutateVirtualTree((tree) => {
    const win = tree.windows[String(windowId)], subgroup = win?.subgroups[subgroupId];
    if (!win || !subgroup) throw new Error('Subgroup not found.');
    const normalized = normalizeSubgroupTitle(rawTitle, taxonomy.categories.find((c) => c.categoryKey === subgroup.parentCategoryKey)?.label);
    if (normalized.length < GROUP_TITLE_MIN_LEN) throw new Error(`Subgroup title must be at least ${GROUP_TITLE_MIN_LEN} characters.`);
    subgroup.title = normalized; win.updatedAt = new Date().toISOString();
    return { ...subgroup };
  });
  await scheduleDeviceSync();
  return updated;
}

/** Moves a tab to Ungrouped (`categoryKey === null`) or into a Category/Subgroup with Undo. */
export async function moveTabToTarget(windowId: number, tabId: number, categoryKey: string | null, subgroupId: string | null, targetIndex?: number): Promise<void> {
  return withLockOrThrow(async () => {
    const [previousProvenance, taxonomy, windowTabs] = await Promise.all([getProvenance(), getTaxonomy(), chrome.tabs.query({ windowId })]);
    const nowIso = new Date().toISOString();
    const res = await mutateVirtualTree((tree) => {
      const prevTree = cloneVirtualTree(tree), win = ensureWindowState(tree, windowId), prev = win.assignments[String(tabId)];
      const validSub = categoryKey !== null && subgroupId && win.subgroups[subgroupId]?.parentCategoryKey === categoryKey ? subgroupId : null;
      if (categoryKey === null) { delete win.assignments[String(tabId)]; if (!tree.detachedTabIds.includes(tabId)) tree.detachedTabIds.push(tabId); }
      else { win.assignments[String(tabId)] = { tabId, windowId, categoryKey, subgroupId: validSub, assignedBy: 'user', updatedAt: nowIso }; tree.detachedTabIds = tree.detachedTabIds.filter((id) => id !== tabId); }
      pruneEmptySubgroups(win); win.updatedAt = nowIso;
      const honorIndex = typeof targetIndex === 'number' && Number.isInteger(targetIndex) && targetIndex >= 0 && (categoryKey === null || (prev?.categoryKey === categoryKey && (prev?.subgroupId ?? null) === validSub));
      return { prevTree, savedTree: cloneVirtualTree(tree), honorIndex };
    });
    await pushUndoSnapshot({ kind: 'wave2-move', label: categoryKey === null ? 'Move tab to Ungrouped' : `Move tab to ${categoryKey}`, createdAt: nowIso, tabs: toUndoRecords(windowTabs), previousProvenance, previousVirtualTree: res.prevTree });
    if (res.honorIndex && targetIndex !== undefined) await chrome.tabs.move(tabId, { windowId, index: targetIndex });
    else await sortWindowTabsContiguously(windowId, res.savedTree, taxonomy.categories.map((c) => c.categoryKey), taxonomy.protectedTabs);
    await scheduleDeviceSync();
  });
}

/** Pulls live tabs from other windows into `targetWindowId` without duplicating or losing state. */
export async function pullTabsFromOtherWindow(sourceTabIds: number[], targetWindowId: number, categoryKey: string, subgroupId: string | null): Promise<{ movedCount: number }> {
  const uniqueIds = Array.from(new Set(sourceTabIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (uniqueIds.length === 0) return { movedCount: 0 };
  return withLockOrThrow(async () => {
    const taxonomy = await getTaxonomy(), eligible: Array<chrome.tabs.Tab & { id: number }> = [];
    for (const id of uniqueIds) {
      try { const tab = await chrome.tabs.get(id); if (typeof tab.id === 'number' && !isTabProtected(tab, taxonomy.protectedTabs)) eligible.push(tab as chrome.tabs.Tab & { id: number }); } catch { /* skip vanished tab */ }
    }
    if (eligible.length === 0) return { movedCount: 0 };
    const toMove = eligible.filter((t) => t.windowId !== targetWindowId).map((t) => t.id), verifiedIds = new Set(eligible.filter((t) => t.windowId === targetWindowId).map((t) => t.id));
    const recordMoved = (res: chrome.tabs.Tab | chrome.tabs.Tab[] | undefined) => { for (const m of (Array.isArray(res) ? res : res ? [res] : [])) if (typeof m?.id === 'number' && m.windowId === targetWindowId) verifiedIds.add(m.id); };
    if (toMove.length > 0) {
      try { recordMoved(await chrome.tabs.move(toMove, { windowId: targetWindowId, index: -1 })); } catch {
        for (const id of toMove) { try { recordMoved(await chrome.tabs.move(id, { windowId: targetWindowId, index: -1 })); } catch { /* skip */ } }
      }
    }
    const movedIds = Array.from(verifiedIds);
    if (movedIds.length === 0) return { movedCount: 0 };
    const updatedTree = await mutateVirtualTree((tree) => {
      const targetWin = ensureWindowState(tree, targetWindowId), validSub = subgroupId && targetWin.subgroups[subgroupId]?.parentCategoryKey === categoryKey ? subgroupId : null, nowIso = new Date().toISOString();
      for (const tabId of movedIds) {
        for (const win of Object.values(tree.windows)) if (win.windowId !== targetWindowId && win.assignments[String(tabId)]) { delete win.assignments[String(tabId)]; pruneEmptySubgroups(win); win.updatedAt = nowIso; }
        tree.detachedTabIds = tree.detachedTabIds.filter((id) => id !== tabId);
        targetWin.assignments[String(tabId)] = { tabId, windowId: targetWindowId, categoryKey, subgroupId: validSub, assignedBy: 'user', updatedAt: nowIso };
      }
      targetWin.updatedAt = nowIso; return cloneVirtualTree(tree);
    });
    await sortWindowTabsContiguously(targetWindowId, updatedTree, taxonomy.categories.map((c) => c.categoryKey), taxonomy.protectedTabs);
    await scheduleDeviceSync();
    return { movedCount: movedIds.length };
  });
}

export {
  openTabsFromOtherDevice, restoreBookmarkItemToTree, restoreAndClearBookmarkBundle, ungroupNativeStrip, openLooseTab,
} from './crossSourceOpenOps';

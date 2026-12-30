import { DEFAULT_GEMINI_MODEL, GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN } from '../config/constants';
import type {
  CategoryEntry, EligibleTabInfo, FreedomMode, GeminiThinkingLevel, GroupPlanInput, GroupingPlan, GroupProposal,
  OrganizeRunResult, RestoreBookmarkResult, ScopeMode, SplitCategoryResult, UndoTabRecord, VirtualSubgroup,
  VirtualTabAssignment, VirtualTreeState, VirtualTreeWindowState, Wave6ProvenanceHint,
} from '../models/types';
import { extractUrlSignals, isGroupableUrl, slugifyCategoryKey } from '../utils/urlUtils';
import { filterCachedModels, isUsableGeminiTextModel, redactSecret, requestGroupingPlan } from '../ai/geminiAdapter';
import { buildTetheredLocalIntentClusters, isQuarantinedFromDomainCluster } from '../ai/intentHintBuilder';
import { buildFourSignalTabs, validateGroupPlan, type RawTabForSignals, type StripNeighborTab } from '../ai/promptBuilder';
import { consumeBookmarkItems, getBookmarkItemById, getBundleByFolderId, parseSavedBundleMeta } from '../bookmarks/bookmarkStore';
import { getPreferences, acquireMutationLock, generateUuid, getModelCache, getProvenance, getSecrets, getTaxonomy, pushUndoSnapshot, releaseMutationLock } from '../storage/localStore';
import { cloneVirtualTree, ensureWindowState, markExpectLooseTab, mutateVirtualTree, normalizeSubgroupTitle, pruneEmptySubgroups, reconcileTreeWithTabs } from '../storage/virtualTreeStore';
import { readCustomHubsSafe } from '../storage/domainRuleStore';
import { scheduleDeviceSync } from '../storage/syncStore';
import { getScopedCategoryKeys, isTabCategoryEnabled, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { buildLocalGroupPlan } from './domainMatcher';
import { isTabProtected } from './groupExecutor';
import { clampMaxDepth, clampMinSubgroupItems, isJunkSubgroupLabel } from './hierarchyPolicy';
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

function findOrCreateSubgroup(win: VirtualTreeWindowState, categoryKey: string, title: string, origin: VirtualSubgroup['origin'], nowIso: string) {
  const existing = Object.values(win.subgroups).find((s) => s.parentCategoryKey === categoryKey && s.title.toLowerCase() === title.toLowerCase());
  if (existing) return { subgroupId: existing.subgroupId, title: existing.title, created: false };
  const subgroupId = generateUuid();
  win.subgroups[subgroupId] = { subgroupId, parentCategoryKey: categoryKey, title, collapsed: false, createdAt: nowIso, origin };
  return { subgroupId, title, created: true };
}

function buildEligibleTabs(
  tabs: readonly chrome.tabs.Tab[], tree: VirtualTreeState, categories: readonly CategoryEntry[], protectedConfig: Parameters<typeof isTabProtected>[1], filterFn?: (tab: chrome.tabs.Tab & { id: number }) => boolean,
): { eligibleTabs: EligibleTabInfo[]; skippedProtectedCount: number } {
  const catByKey = new Map(categories.map((c) => [c.categoryKey, c]));
  const idByKey = new Map<string, number>();
  const groupTitleById = new Map<number, string>();
  let nextId = 1;
  const getSynthId = (key: string): number => idByKey.get(key) ?? (() => {
    const id = nextId++; idByKey.set(key, id); groupTitleById.set(id, catByKey.get(key)?.label ?? key); return id;
  })();
  const byWin = new Map<number, StripNeighborTab[]>();
  const rawEligible: RawTabForSignals[] = [];
  let skippedProtectedCount = 0;

  for (const tab of [...tabs].sort((a, b) => a.windowId - b.windowId || a.index - b.index)) {
    if (isTabProtected(tab, protectedConfig)) { skippedProtectedCount += 1; continue; }
    if (!isGroupableUrl(tab.url) || typeof tab.id !== 'number') continue;
    const url = tab.url ?? '';
    const vgId = (() => { const a = tree.windows[String(tab.windowId)]?.assignments[String(tab.id)]; return a ? getSynthId(a.categoryKey) : -1; })();
    byWin.set(tab.windowId, [...(byWin.get(tab.windowId) ?? []), { tabId: tab.id, index: tab.index, url, groupId: vgId }]);
    if (filterFn && !filterFn(tab as chrome.tabs.Tab & { id: number })) continue;
    const sig = extractUrlSignals(url);
    rawEligible.push({ tabId: tab.id, windowId: tab.windowId, index: tab.index, url, title: tab.title?.trim() || (sig.subdomainHost ? `${sig.subdomainHost}${sig.pathStem === '/' ? '' : sig.pathStem}` : url), groupId: vgId, openerTabId: tab.openerTabId });
  }
  const signals = buildFourSignalTabs(rawEligible, byWin, groupTitleById);
  const eligibleTabs: EligibleTabInfo[] = [];
  rawEligible.forEach((raw, idx) => {
    const signal = signals[idx];
    if (!signal) return;
    const sig = extractUrlSignals(raw.url);
    const a = tree.windows[String(raw.windowId)]?.assignments[String(raw.tabId)];
    const cat = a ? catByKey.get(a.categoryKey) : undefined;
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
  const cached = filterCachedModels(modelCache?.models ?? []);
  const saved = secrets.geminiModel?.trim() ?? '';
  const modelId = saved && isUsableGeminiTextModel(saved) && (cached.length === 0 || cached.some((m) => m.id === saved)) ? saved : (cached[0]?.id ?? DEFAULT_GEMINI_MODEL);
  const apiKey = secrets.geminiApiKey?.trim() ?? '';
  if (!apiKey) return { plan: fallbackFn(), engine: 'local', fallbackReason: 'No Gemini API key saved — used local rules.' };
  let thinkingLevel: GeminiThinkingLevel | undefined, elapsedMs: number | undefined;
  try {
    const aiPlan = await requestGroupingPlan(apiKey, modelId, input, fetchImpl, {
      tabWindowIds: eligibleTabs.map((t) => t.windowId),
      onComplete: (meta) => { thinkingLevel = meta.thinkingLevel; elapsedMs = meta.elapsedMs; },
    });
    if (requireMulti && aiPlan.groups.length <= 1) return { plan: fallbackFn(), engine: 'local', fallbackReason: 'Gemini returned <= 1 group — used local split rules.' };
    return { plan: requireMulti ? validateGroupPlan(aiPlan, input) : aiPlan, engine: 'ai', modelUsed: modelId, thinkingLevel, elapsedMs };
  } catch (error) {
    const raw = error instanceof Error && error.message.trim() ? error.message.trim() : 'Gemini grouping unavailable.';
    return { plan: fallbackFn(), engine: 'local', fallbackReason: redactSecret(raw, apiKey) };
  }
}

async function createGroupableTabs<T extends { url: string }>(items: readonly T[], windowId: number): Promise<Array<{ item: T; tabId: number }>> {
  const opened: Array<{ item: T; tabId: number }> = [];
  for (const item of items) {
    if (!isGroupableUrl(item.url)) continue;
    try { const tab = await chrome.tabs.create({ windowId, url: item.url, active: false }); if (typeof tab.id === 'number') opened.push({ item, tabId: tab.id }); } catch { /* skip */ }
  }
  return opened;
}

async function assignOpenedTabsAndSort(
  windowId: number, items: Array<{ tabId: number; subgroupId: string | null }>, categoryKey: string, assignedBy: VirtualTabAssignment['assignedBy'],
  buildSubgroups?: (win: VirtualTreeWindowState, nowIso: string) => void, beforeSort?: () => Promise<void>,
): Promise<void> {
  const [taxonomy, updatedTree] = await Promise.all([
    getTaxonomy(),
    mutateVirtualTree((tree) => {
      const win = ensureWindowState(tree, windowId);
      const nowIso = new Date().toISOString();
      buildSubgroups?.(win, nowIso);
      for (const item of items) win.assignments[String(item.tabId)] = { tabId: item.tabId, windowId, categoryKey, subgroupId: item.subgroupId, assignedBy, updatedAt: nowIso };
      win.updatedAt = nowIso;
      return cloneVirtualTree(tree);
    }),
  ]);
  if (beforeSort) await beforeSort();
  await sortWindowTabsContiguously(windowId, updatedTree, taxonomy.categories.map((c) => c.categoryKey), taxonomy.protectedTabs);
  await scheduleDeviceSync();
}

/** Deterministic offline fallback for Split into Intents when Gemini is unavailable. */
export function buildLocalSplitPlan(
  parentCategory: CategoryEntry, tabs: EligibleTabInfo[], wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
  customHubs?: readonly string[], minSubgroupItems?: number,
): GroupingPlan {
  if (tabs.length === 0) return { groups: [] };
  const minItems = clampMinSubgroupItems(minSubgroupItems);
  const clusters: Array<{ title: string; indices: number[]; note: string }> = [];
  const used = new Set<number>();
  if (wave6Hints?.size) {
    const idxById = new Map(tabs.map((t, i) => [t.tabId, i]));
    for (const tc of buildTetheredLocalIntentClusters(tabs, wave6Hints, undefined, customHubs, minItems).clusters) {
      const idxs = tc.tabIds.map((id) => idxById.get(id)).filter((i): i is number => i !== undefined);
      const title = tc.label.slice(0, GROUP_TITLE_MAX_LEN).trim();
      if (idxs.length >= minItems && title.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(title)) { clusters.push({ title, indices: idxs, note: 'Tethered intent cluster.' }); idxs.forEach((i) => used.add(i)); }
    }
  }
  const byDomain = new Map<string, number[]>();
  tabs.forEach((t, i) => { if (!used.has(i) && !isQuarantinedFromDomainCluster(t.url, customHubs)) { const d = t.registrableDomain || t.subdomainHost || extractUrlSignals(t.url).registrableDomain; if (d) byDomain.set(d, [...(byDomain.get(d) ?? []), i]); } });
  const domClusters = pickMultiClusters(byDomain, tabs.length, minItems);
  if (domClusters.length > 0) {
    for (const [domain, idxs] of domClusters) {
      const first = domain.split('.')[0] ?? domain;
      let title = formatTitle(first.length >= GROUP_TITLE_MIN_LEN ? first : domain);
      if (clusters.some((c) => c.title.toLowerCase() === title.toLowerCase())) title = domain.slice(0, GROUP_TITLE_MAX_LEN).trim();
      if (title.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(title)) { clusters.push({ title, indices: idxs, note: `Tabs from ${domain}.` }); idxs.forEach((i) => used.add(i)); }
    }
  } else if (byDomain.size <= 1) {
    const bySeg = new Map<string, number[]>();
    tabs.forEach((t, i) => { if (!used.has(i) && !isQuarantinedFromDomainCluster(t.url, customHubs)) { const seg = extractPathSegment(t.pathStem || extractUrlSignals(t.url).pathStem); if (seg) bySeg.set(seg, [...(bySeg.get(seg) ?? []), i]); } });
    for (const [seg, idxs] of pickMultiClusters(bySeg, tabs.length, minItems)) {
      const title = formatTitle(seg);
      if (title.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(title)) { clusters.push({ title, indices: idxs, note: `Tabs under /${seg}.` }); idxs.forEach((i) => used.add(i)); }
    }
  }
  const groups: GroupProposal[] = clusters.map((c) => ({ categoryKey: parentCategory.categoryKey, title: c.title, isStandingBase: false, purposeNote: c.note, tabIndices: c.indices }));
  const remaining = tabs.map((_, i) => i).filter((i) => !used.has(i));
  if (remaining.length > 0 || groups.length === 0) {
    groups.push({ categoryKey: parentCategory.categoryKey, title: parentCategory.label, isStandingBase: true, purposeNote: 'Remaining tabs in category.', tabIndices: remaining.length > 0 ? remaining : tabs.map((_, i) => i) });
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
  const tree = await reconcileTreeWithTabs(allLiveTabs);
  const tabKeys = getScopedCategoryKeys(taxonomy, 'tabs');
  const enabledCats = taxonomy.categories.filter((c) => isTabCategoryEnabled(c) && tabKeys.has(resolveCategoryKeyAlias(c.categoryKey)));
  const { eligibleTabs, skippedProtectedCount } = buildEligibleTabs(participatingTabs, tree, taxonomy.categories, taxonomy.protectedTabs);
  if (eligibleTabs.length === 0) return { engine: 'local', scopeMode, freedomMode: options.freedomMode, groupedCount: 0, skippedProtectedCount, unchangedCount: 0, newGroupsCreated: 0, emptyReason: 'No eligible tabs to organize.' };
  const input: GroupPlanInput = {
    mode: 'group', scopeMode, freedomMode: options.freedomMode, parentCategoryKey: null, existingManualGroups: [], recentCorrections: [],
    categories: enabledCats.map(({ categoryKey, label, description, excludeHints }) => ({ categoryKey, label, description, excludeHints })), tabs: eligibleTabs.map((t) => t.signal),
  };
  const ai = await resolvePlanWithAi(input, eligibleTabs, false, () => buildLocalGroupPlan(input, eligibleTabs, enabledCats), options.fetchImpl);
  const lockToken = await acquireMutationLock();
  if (!lockToken) return { engine: ai.engine, scopeMode, freedomMode: options.freedomMode, groupedCount: 0, skippedProtectedCount, unchangedCount: eligibleTabs.length, newGroupsCreated: 0, fallbackReason: LOCK_BUSY_MSG, ...(ai.modelUsed ? { modelUsed: ai.modelUsed, thinkingLevel: ai.thinkingLevel, elapsedMs: ai.elapsedMs } : {}) };
  try {
    const [freshTaxonomy, freshAllTabs, previousProvenance] = await Promise.all([getTaxonomy(), chrome.tabs.query({}), getProvenance()]);
    const liveById = new Map(freshAllTabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number').map((t) => [t.id, t]));
    const freshTabKeys = getScopedCategoryKeys(freshTaxonomy, 'tabs');
    const catLookup = new Map(freshTaxonomy.categories.filter((c) => isTabCategoryEnabled(c) && freshTabKeys.has(resolveCategoryKeyAlias(c.categoryKey))).flatMap((c) => [[c.categoryKey.toLowerCase(), c], [c.label.toLowerCase(), c]]));
    const verifiedTabIds = new Set<number>();
    let newlyProtected = 0, groupedCount = 0, newGroupsCreated = 0;
    for (const t of eligibleTabs) {
      const live = liveById.get(t.tabId);
      if (!live || live.windowId !== t.windowId) continue;
      if (isTabProtected(live, freshTaxonomy.protectedTabs)) newlyProtected += 1;
      else if (isGroupableUrl(live.url)) verifiedTabIds.add(t.tabId);
    }
    const touchedWins = new Set<number>();
    const nowIso = new Date().toISOString();
    const { prevTree, savedTree } = await mutateVirtualTree((latest) => {
      const prevTree = cloneVirtualTree(latest);
      groupedCount = 0; newGroupsCreated = 0; touchedWins.clear();
      for (const prop of ai.plan.groups) {
        const targetKey = (catLookup.get(resolveCategoryKeyAlias(prop.categoryKey).toLowerCase()) ?? catLookup.get(prop.title.trim().toLowerCase()))?.categoryKey ?? (prop.categoryKey.trim() || slugifyCategoryKey(prop.title));
        for (const idx of prop.tabIndices) {
          const tab = eligibleTabs[idx];
          if (!tab || !verifiedTabIds.has(tab.tabId)) continue;
          const win = ensureWindowState(latest, tab.windowId);
          const existing = win.assignments[String(tab.tabId)];
          touchedWins.add(tab.windowId);
          latest.detachedTabIds = latest.detachedTabIds.filter((id) => id !== tab.tabId);
          if (existing?.categoryKey === targetKey) { win.assignments[String(tab.tabId)] = { ...existing, subgroupId: existing.subgroupId && win.subgroups[existing.subgroupId] ? existing.subgroupId : null }; continue; }
          if (!Object.values(win.assignments).some((a) => a.categoryKey === targetKey)) newGroupsCreated += 1;
          win.assignments[String(tab.tabId)] = { tabId: tab.tabId, windowId: tab.windowId, categoryKey: targetKey, subgroupId: null, assignedBy: ai.engine === 'ai' ? 'ai' : 'rule', updatedAt: nowIso };
          win.updatedAt = nowIso; groupedCount += 1;
        }
      }
      for (const winId of touchedWins) pruneEmptySubgroups(ensureWindowState(latest, winId));
      return { prevTree, savedTree: cloneVirtualTree(latest) };
    });
    const order = freshTaxonomy.categories.map((c) => c.categoryKey);
    if (groupedCount > 0) await pushUndoSnapshot({ kind: 'wave2-organize', label: options.scope === 'all' ? 'Organize all windows' : 'Organize window', createdAt: nowIso, tabs: toUndoRecords(freshAllTabs.filter((t) => touchedWins.has(t.windowId))), previousProvenance, previousVirtualTree: prevTree });
    for (const winId of touchedWins) await sortWindowTabsContiguously(winId, savedTree, order, freshTaxonomy.protectedTabs);
    await scheduleDeviceSync();
    return { engine: ai.engine, scopeMode, freedomMode: options.freedomMode, groupedCount, skippedProtectedCount: skippedProtectedCount + newlyProtected, unchangedCount: Math.max(0, verifiedTabIds.size - groupedCount), newGroupsCreated, ...(ai.fallbackReason ? { fallbackReason: ai.fallbackReason } : {}), ...(ai.modelUsed ? { modelUsed: ai.modelUsed, thinkingLevel: ai.thinkingLevel, elapsedMs: ai.elapsedMs } : {}) };
  } finally { await releaseMutationLock(lockToken); }
}

/** Splits tabs in one virtual Category into named Level-2 Intent Subgroups (Gemini or local fallback). */
export async function splitCategoryIntoIntents(options: { windowId: number; categoryKey: string; fetchImpl?: typeof fetch }): Promise<SplitCategoryResult> {
  const [taxonomy, allLiveTabs, windowTabs, customHubs, prefs] = await Promise.all([getTaxonomy(), chrome.tabs.query({}), chrome.tabs.query({ windowId: options.windowId }), readCustomHubsSafe(), getPreferences()]);
  const minItems = clampMinSubgroupItems(prefs.minSubgroupItems);
  if (clampMaxDepth(prefs.liveTabsMaxDepth, 'tabs') === 1) return { engine: 'local', subgroupsCreated: 0, movedTabs: 0, fallbackReason: 'Increase Max Depth to 2 in Settings to split subgroups.' };
  const keyLower = resolveCategoryKeyAlias(options.categoryKey).toLowerCase();
  const tabKeys = getScopedCategoryKeys(taxonomy, 'tabs');
  const category = taxonomy.categories.find((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === keyLower);
  if (!category || !isTabCategoryEnabled(category) || !tabKeys.has(resolveCategoryKeyAlias(category.categoryKey))) {
    return { engine: 'local', subgroupsCreated: 0, movedTabs: 0, fallbackReason: `Category "${category?.label ?? options.categoryKey}" is not enabled for live tabs.` };
  }
  const matchesCat = (k?: string) => Boolean(k && resolveCategoryKeyAlias(k).toLowerCase() === keyLower);
  const tree = await reconcileTreeWithTabs(allLiveTabs);
  const winState = tree.windows[String(options.windowId)];
  const { eligibleTabs } = buildEligibleTabs(windowTabs, tree, taxonomy.categories, taxonomy.protectedTabs, (t) => matchesCat(winState?.assignments[String(t.id)]?.categoryKey));
  if (eligibleTabs.length < minItems) return { engine: 'local', subgroupsCreated: 0, movedTabs: 0, fallbackReason: `Need at least ${minItems} tabs to split.` };
  const input: GroupPlanInput = {
    mode: 'split', scopeMode: 'clean_window', freedomMode: 'balanced', parentCategoryKey: category.categoryKey,
    categories: [{ categoryKey: category.categoryKey, label: category.label, description: category.description, excludeHints: category.excludeHints }],
    existingManualGroups: [], recentCorrections: [], tabs: eligibleTabs.map((t) => t.signal),
  };
  const ai = await resolvePlanWithAi(input, eligibleTabs, true, () => buildLocalSplitPlan(category, eligibleTabs, undefined, customHubs, minItems), options.fetchImpl);
  if (ai.plan.groups.length <= 1 && ai.plan.groups.every((g) => g.isStandingBase)) return { engine: 'local', subgroupsCreated: 0, movedTabs: 0, fallbackReason: ai.fallbackReason ?? 'No distinct intent clusters found.' };
  const lockToken = await acquireMutationLock();
  if (!lockToken) return { engine: ai.engine, subgroupsCreated: 0, movedTabs: 0, fallbackReason: LOCK_BUSY_MSG };
  try {
    const [freshTaxonomy, freshWindowTabs, previousProvenance] = await Promise.all([getTaxonomy(), chrome.tabs.query({ windowId: options.windowId }), getProvenance()]);
    const freshCat = freshTaxonomy.categories.find((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === keyLower) ?? category;
    const liveById = new Map<number, chrome.tabs.Tab>(freshWindowTabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number' && t.windowId === options.windowId).map((t) => [t.id, t]));
    const allSubs = !ai.plan.groups.some((p) => p.isStandingBase && p.tabIndices.length > 0) && ai.plan.groups.length >= 2;
    const nowIso = new Date().toISOString();
    let subgroupsCreated = 0, movedTabs = 0;
    const { prevTree, savedTree } = await mutateVirtualTree((latest) => {
      const prevTree = cloneVirtualTree(latest);
      const win = ensureWindowState(latest, options.windowId);
      subgroupsCreated = 0; movedTabs = 0;
      const isSurvivor = (tab: EligibleTabInfo | undefined): tab is EligibleTabInfo => {
        if (!tab) return false;
        const live = liveById.get(tab.tabId);
        return Boolean(live && !isTabProtected(live, freshTaxonomy.protectedTabs) && isGroupableUrl(live.url) && matchesCat(win.assignments[String(tab.tabId)]?.categoryKey));
      };
      const setTab = (tab: EligibleTabInfo, subgroupId: string | null) => { win.assignments[String(tab.tabId)] = { tabId: tab.tabId, windowId: options.windowId, categoryKey: freshCat.categoryKey, subgroupId, assignedBy: ai.engine === 'ai' ? 'ai' : 'rule', updatedAt: nowIso }; };
      for (const prop of (allSubs ? ai.plan.groups : ai.plan.groups.filter((p) => !p.isStandingBase))) {
        const survivors = prop.tabIndices.map((i) => eligibleTabs[i]).filter(isSurvivor);
        if (survivors.length === 0) continue;
        const title = normalizeSubgroupTitle(prop.title, freshCat.label);
        if (survivors.length < minItems || title.length < GROUP_TITLE_MIN_LEN || isJunkSubgroupLabel(title)) { survivors.forEach((t) => setTab(t, null)); continue; }
        const subgroupId = generateUuid();
        win.subgroups[subgroupId] = { subgroupId, parentCategoryKey: freshCat.categoryKey, title, collapsed: false, ...(prop.purposeNote ? { purposeNote: prop.purposeNote } : {}), createdAt: nowIso, origin: ai.engine };
        subgroupsCreated += 1;
        for (const t of survivors) { setTab(t, subgroupId); movedTabs += 1; }
      }
      if (!allSubs) ai.plan.groups.filter((p) => p.isStandingBase).forEach((p) => p.tabIndices.map((i) => eligibleTabs[i]).filter(isSurvivor).forEach((t) => setTab(t, null)));
      pruneEmptySubgroups(win);
      if (subgroupsCreated > 0) win.updatedAt = nowIso;
      return { prevTree, savedTree: cloneVirtualTree(latest) };
    });
    if (subgroupsCreated > 0) {
      await pushUndoSnapshot({ kind: 'wave2-split', label: `Split ${freshCat.label}`, createdAt: nowIso, tabs: toUndoRecords(freshWindowTabs), previousProvenance, previousVirtualTree: prevTree });
      await sortWindowTabsContiguously(options.windowId, savedTree, freshTaxonomy.categories.map((c) => c.categoryKey), freshTaxonomy.protectedTabs);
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
      const prevTree = cloneVirtualTree(tree);
      const win = tree.windows[String(windowId)];
      const subgroup = win?.subgroups[subgroupId];
      if (!win || !subgroup) throw new Error('Subgroup not found.');
      const parentLabel = taxonomy.categories.find((c) => c.categoryKey === subgroup.parentCategoryKey)?.label ?? subgroup.parentCategoryKey;
      let movedTabs = 0;
      for (const a of Object.values(win.assignments)) if (a.subgroupId === subgroupId) { a.subgroupId = null; a.updatedAt = nowIso; movedTabs += 1; }
      delete win.subgroups[subgroupId];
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
    const win = tree.windows[String(windowId)];
    const subgroup = win?.subgroups[subgroupId];
    if (!win || !subgroup) throw new Error('Subgroup not found.');
    const normalized = normalizeSubgroupTitle(rawTitle, taxonomy.categories.find((c) => c.categoryKey === subgroup.parentCategoryKey)?.label);
    if (normalized.length < GROUP_TITLE_MIN_LEN) throw new Error(`Subgroup title must be at least ${GROUP_TITLE_MIN_LEN} characters.`);
    subgroup.title = normalized;
    win.updatedAt = new Date().toISOString();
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
      const prevTree = cloneVirtualTree(tree);
      const win = ensureWindowState(tree, windowId);
      const prev = win.assignments[String(tabId)];
      const validSub = categoryKey !== null && subgroupId && win.subgroups[subgroupId]?.parentCategoryKey === categoryKey ? subgroupId : null;
      if (categoryKey === null) { delete win.assignments[String(tabId)]; if (!tree.detachedTabIds.includes(tabId)) tree.detachedTabIds.push(tabId); }
      else { win.assignments[String(tabId)] = { tabId, windowId, categoryKey, subgroupId: validSub, assignedBy: 'user', updatedAt: nowIso }; tree.detachedTabIds = tree.detachedTabIds.filter((id) => id !== tabId); }
      pruneEmptySubgroups(win);
      win.updatedAt = nowIso;
      const honorIndex = typeof targetIndex === 'number' && Number.isInteger(targetIndex) && targetIndex >= 0
        && (categoryKey === null || (prev?.categoryKey === categoryKey && (prev?.subgroupId ?? null) === validSub));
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
    const taxonomy = await getTaxonomy();
    const eligible: Array<chrome.tabs.Tab & { id: number }> = [];
    for (const id of uniqueIds) {
      try {
        const tab = await chrome.tabs.get(id);
        if (typeof tab.id === 'number' && !isTabProtected(tab, taxonomy.protectedTabs)) eligible.push(tab as chrome.tabs.Tab & { id: number });
      } catch { /* skip vanished tab */ }
    }
    if (eligible.length === 0) return { movedCount: 0 };
    const toMove = eligible.filter((t) => t.windowId !== targetWindowId).map((t) => t.id);
    const verifiedIds = new Set(eligible.filter((t) => t.windowId === targetWindowId).map((t) => t.id));
    const recordMoved = (res: chrome.tabs.Tab | chrome.tabs.Tab[] | undefined) => {
      for (const m of (Array.isArray(res) ? res : res ? [res] : [])) if (typeof m?.id === 'number' && m.windowId === targetWindowId) verifiedIds.add(m.id);
    };
    if (toMove.length > 0) {
      try { recordMoved(await chrome.tabs.move(toMove, { windowId: targetWindowId, index: -1 })); } catch {
        for (const id of toMove) { try { recordMoved(await chrome.tabs.move(id, { windowId: targetWindowId, index: -1 })); } catch { /* skip */ } }
      }
    }
    const movedIds = Array.from(verifiedIds);
    if (movedIds.length === 0) return { movedCount: 0 };
    const updatedTree = await mutateVirtualTree((tree) => {
      const targetWin = ensureWindowState(tree, targetWindowId);
      const validSub = subgroupId && targetWin.subgroups[subgroupId]?.parentCategoryKey === categoryKey ? subgroupId : null;
      const nowIso = new Date().toISOString();
      for (const tabId of movedIds) {
        for (const win of Object.values(tree.windows)) if (win.windowId !== targetWindowId && win.assignments[String(tabId)]) { delete win.assignments[String(tabId)]; pruneEmptySubgroups(win); win.updatedAt = nowIso; }
        tree.detachedTabIds = tree.detachedTabIds.filter((id) => id !== tabId);
        targetWin.assignments[String(tabId)] = { tabId, windowId: targetWindowId, categoryKey, subgroupId: validSub, assignedBy: 'user', updatedAt: nowIso };
      }
      targetWin.updatedAt = nowIso;
      return cloneVirtualTree(tree);
    });
    await sortWindowTabsContiguously(targetWindowId, updatedTree, taxonomy.categories.map((c) => c.categoryKey), taxonomy.protectedTabs);
    await scheduleDeviceSync();
    return { movedCount: movedIds.length };
  });
}

/** Opens local copies of synced remote-device tabs and recreates shared subgroup if >= 2 items match. */
export async function openTabsFromOtherDevice(items: Array<{ title: string; url: string; subgroupTitle: string | null }>, targetWindowId: number, categoryKey: string): Promise<{ openedCount: number; createdSubgroupTitle: string | null }> {
  const opened = (await createGroupableTabs(items, targetWindowId)).map(({ item, tabId }) => ({ tabId, subTitle: item.subgroupTitle ? normalizeSubgroupTitle(item.subgroupTitle) : '' }));
  if (opened.length === 0) return { openedCount: 0, createdSubgroupTitle: null };
  const counts = new Map<string, number>();
  opened.forEach((e) => { if (e.subTitle.length >= GROUP_TITLE_MIN_LEN) counts.set(e.subTitle, (counts.get(e.subTitle) ?? 0) + 1); });
  let createdSubgroupTitle: string | null = null;
  const assignItems: Array<{ tabId: number; subgroupId: string | null }> = [];
  await assignOpenedTabsAndSort(targetWindowId, assignItems, categoryKey, 'user', (win, nowIso) => {
    const subMap = new Map<string, string>();
    for (const [title, count] of counts.entries()) if (count >= 2) { const res = findOrCreateSubgroup(win, categoryKey, title, 'user', nowIso); subMap.set(title.toLowerCase(), res.subgroupId); createdSubgroupTitle ??= res.title; }
    opened.forEach((e) => assignItems.push({ tabId: e.tabId, subgroupId: e.subTitle ? (subMap.get(e.subTitle.toLowerCase()) ?? null) : null }));
  });
  return { openedCount: opened.length, createdSubgroupTitle };
}

/** Restores a single saved bookmark item into `categoryKey` while leaving the Bookmark folder intact. */
export async function restoreBookmarkItemToTree(bookmarkId: string, windowId: number, categoryKey: string, subgroupTitle?: string | null): Promise<RestoreBookmarkResult> {
  const item = await getBookmarkItemById(bookmarkId);
  if (!item || !isGroupableUrl(item.url)) return { openedCount: 0, createdSubgroupTitle: null, clearedFolder: false };
  const tabId = (await chrome.tabs.create({ windowId, url: item.url, active: true })).id;
  if (typeof tabId !== 'number') return { openedCount: 0, createdSubgroupTitle: null, clearedFolder: false };
  const cleanSub = subgroupTitle ? normalizeSubgroupTitle(subgroupTitle) : '';
  let createdSubgroupTitle: string | null = null;
  const assignItems: Array<{ tabId: number; subgroupId: string | null }> = [];
  await assignOpenedTabsAndSort(windowId, assignItems, categoryKey, 'bookmark', (win, nowIso) => {
    let subgroupId: string | null = null;
    if (cleanSub.length >= GROUP_TITLE_MIN_LEN) { const res = findOrCreateSubgroup(win, categoryKey, cleanSub, 'bookmark', nowIso); subgroupId = res.subgroupId; if (res.created) createdSubgroupTitle = res.title; }
    assignItems.push({ tabId, subgroupId });
  });
  return { openedCount: 1, createdSubgroupTitle, clearedFolder: false };
}

/** Restores selected (or all) bookmarks from a saved bundle, creating a Subgroup if >= 2 open, and consumes them. */
export async function restoreAndClearBookmarkBundle(folderId: string, windowId: number, categoryKey: string, selectedBookmarkIds?: string[]): Promise<RestoreBookmarkResult> {
  const bundle = await getBundleByFolderId(folderId);
  if (!bundle) return { openedCount: 0, createdSubgroupTitle: null, clearedFolder: false };
  const selected = selectedBookmarkIds && selectedBookmarkIds.length > 0 ? new Set(selectedBookmarkIds) : null;
  const opened = await createGroupableTabs(selected ? bundle.items.filter((i) => selected.has(i.bookmarkId)) : bundle.items, windowId);
  if (opened.length === 0) return { openedCount: 0, createdSubgroupTitle: null, clearedFolder: false };
  const catLabel = (await getTaxonomy()).categories.find((c) => c.categoryKey === categoryKey)?.label ?? categoryKey;
  const isDirect = parseSavedBundleMeta(bundle.title, catLabel).isDirectCategory
    || (Boolean(bundle.categoryFolderTitle) && parseSavedBundleMeta(bundle.title, bundle.categoryFolderTitle!).isDirectCategory);
  const subTitle = isDirect ? '' : normalizeSubgroupTitle(bundle.title.replace(/\s*\(\d{4}-\d{2}-\d{2}(?:\s+#?\d+)?\)(?:\s*\(\d+\))?\s*$/, ''), catLabel);
  let createdSubgroupTitle: string | null = null, clearedFolder = false;
  const assignItems: Array<{ tabId: number; subgroupId: string | null }> = [];
  await assignOpenedTabsAndSort(windowId, assignItems, categoryKey, 'bookmark', (win, nowIso) => {
    let subgroupId: string | null = null;
    if (!isDirect && opened.length >= 2 && subTitle.length >= GROUP_TITLE_MIN_LEN) { const res = findOrCreateSubgroup(win, categoryKey, subTitle, 'bookmark', nowIso); subgroupId = res.subgroupId; createdSubgroupTitle = res.title; }
    opened.forEach(({ tabId }) => assignItems.push({ tabId, subgroupId }));
  }, async () => { clearedFolder = await consumeBookmarkItems(folderId, opened.map(({ item }) => item.bookmarkId), true); });
  return { openedCount: opened.length, createdSubgroupTitle, clearedFolder };
}

/** Flattens any legacy native Chrome tab groups in `windowId` without closing tabs. */
export async function ungroupNativeStrip(windowId: number): Promise<{ ungroupedCount: number }> {
  const groupedIds = (await chrome.tabs.query({ windowId })).filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number' && typeof t.groupId === 'number' && t.groupId !== -1).map((t) => t.id);
  if (groupedIds.length === 0) return { ungroupedCount: 0 };
  await chrome.tabs.ungroup(groupedIds as [number, ...number[]]);
  return { ungroupedCount: groupedIds.length };
}

/** Opens a new loose tab in `windowId` guarded against opener inheritance and marked detached. */
export async function openLooseTab(windowId: number): Promise<number | null> {
  await markExpectLooseTab(windowId);
  const tabId = (await chrome.tabs.create({ windowId, active: true })).id ?? null;
  if (tabId !== null) {
    await mutateVirtualTree((tree) => {
      if (!tree.detachedTabIds.includes(tabId)) tree.detachedTabIds.push(tabId);
      const win = tree.windows[String(windowId)];
      if (win?.assignments[String(tabId)]) { delete win.assignments[String(tabId)]; pruneEmptySubgroups(win); win.updatedAt = new Date().toISOString(); }
    });
  }
  return tabId;
}

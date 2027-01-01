import { BUILT_IN_AI_ACTIVITY_LABEL, DEFAULT_GEMINI_MODEL, GROUP_TITLE_MIN_LEN } from '../config/constants';
import type {
  ActiveRunKind, ActiveRunPhase, ActiveRunState, AiEngineSource, CategoryEntry, CombinedGroupingPlan, EligibleTabInfo, FreedomMode,
  GeminiThinkingLevel, GroupPlanInput, GroupingPlan, OrganizeRunResult, OrganizeTimingMetrics, PrecedenceDecision, PreparedTabItem,
  ProtectedConfig, ScopeMode, TaxonomyEnvelope, UndoSnapshotKind, UndoTabRecord, VirtualTabAssignment, VirtualTreeState,
  VirtualTreeWindowState, Wave8PrecomputedCombinedAssignment, Wave8PrecomputedStandardAssignment,
} from '../models/types';
import { extractUrlSignals, isGroupableUrl, parseSearchQuery, redactUrl, scrubSecretsFromText, slugifyCategoryKey } from '../utils/urlUtils';
import { filterCachedModels, isUsableGeminiTextModel, redactSecret, requestGroupingPlan } from '../ai/geminiAdapter';
import { buildFourSignalTabs, type RawTabForSignals, type StripNeighborTab } from '../ai/promptBuilder';
import { buildLocalCombinedPlan, requestCombinedGroupingPlan } from '../ai/combinedIntentSchema';
import { buildWave6HintsForTabs } from '../ai/intentHintBuilder';
import { listDomainRules, readCustomHubsSafe, recordDomainLearn } from '../storage/domainRuleStore';
import { acquireMutationLock, generateUuid, getModelCache, getPreferences, getProvenance, getSecrets, getTaxonomy, pushUndoSnapshot, releaseMutationLock } from '../storage/localStore';
import { computeActiveTetherGroups, createEmptyDwellProvenanceState, flushQualifiedDwell, getDwellProvenance, type ActiveTetherSummary } from '../storage/provenanceTracker';
import { listScopedRules } from '../storage/scopedRuleStore';
import { getScopedCategoryKeys, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { cloneVirtualTree, ensureWindowState, getVirtualTree, mutateVirtualTree, normalizeSubgroupTitle, pruneEmptySubgroups, reconcileTreeWithTabs } from '../storage/virtualTreeStore';
import { appendActivity, updateActiveRunPhase } from '../storage/activityLog';
import { isReopenInProgress, saveWindowFingerprint, scheduleWindowFingerprintSave } from '../storage/windowPersistence';
import { scheduleDeviceSync } from '../storage/syncStore';
import { applyCurrentGroupGravity, buildLocalGroupPlan } from './domainMatcher';
import { isTabProtected } from './groupExecutor';
import { clampMaxDepth, isJunkSubgroupLabel, normalizeSubgroupBounds } from './hierarchyPolicy';
import { rebindMobileGroupsInWindow } from './mobileGroupBridge';
import { alignTetherPairsInWindow, observeActiveSubcategories } from './organizePostCommit';
import { buildBatchStandardSignals, classifyTabsWithPrecedence, collectTreeLearnEntries, hasLargeCategoryBucket, resolveAutoRouteDecision, toCategoryKeyMap, type PrecedenceClassification } from './precedenceResolver';
import { sortWindowTabsContiguously } from './reorderOps';

const LOCK_BUSY_MSG = 'Another tab operation is already in progress. Try again in a moment.';
const INTENT_SPLIT_MIN_TABS = 4;
export interface OrganizePipelineOptions {
  scopeMode: ScopeMode; freedomMode: FreedomMode; activeWindowId?: number; tabIds?: readonly number[];
  skipUndoPush?: boolean; undoOverride?: { kind: UndoSnapshotKind; label: string; openedTabIds: number[] };
  withIntents?: boolean; activeRunKind?: ActiveRunKind; onPhase?: (phase: ActiveRunPhase, detail?: string) => void;
  precomputedStandard?: Wave8PrecomputedStandardAssignment[]; precomputedCombined?: Wave8PrecomputedCombinedAssignment[];
  engineSource?: AiEngineSource; skipCloud?: boolean; notice?: string;
}
type StandardAssignment = { categoryKey: string; assignedBy: 'rule' | 'ai' | 'user' | 'opener'; subgroupId?: string | null };
type HierarchyBounds = { minSubgroupItems: number; softMaxSubgroupItems: number; maxDepth: 1 | 2 };
interface PipelineResolution {
  engine: 'ai' | 'local'; modelId: string; localCount: number; aiCount: number; geminiMs: number;
  fallbackReason?: string; thinkingLevel?: GeminiThinkingLevel;
  standardAssignments?: Map<number, StandardAssignment>; combinedPlan?: CombinedGroupingPlan;
}
const isHttpOrHttpsUrl = (rawUrl: string | undefined): rawUrl is string => {
  try { const p = rawUrl ? new URL(rawUrl).protocol.toLowerCase() : ''; return p === 'http:' || p === 'https:'; } catch { return false; }
};
const toUndoRecords = (tabs: readonly chrome.tabs.Tab[]): UndoTabRecord[] =>
  tabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number')
    .map((t) => ({ windowId: t.windowId, tabId: t.id, index: t.index, groupId: typeof t.groupId === 'number' ? t.groupId : -1, title: null, color: null, collapsed: false }));

async function readGeminiCreds(): Promise<{ apiKey: string; modelId: string }> {
  const [secrets, modelCache] = await Promise.all([getSecrets(), getModelCache()]);
  const cached = filterCachedModels(modelCache?.models ?? []), saved = secrets.geminiModel?.trim() ?? '';
  const modelId = saved && isUsableGeminiTextModel(saved) && (cached.length === 0 || cached.some((m) => m.id === saved)) ? saved : (cached[0]?.id ?? DEFAULT_GEMINI_MODEL);
  return { apiKey: secrets.geminiApiKey?.trim() ?? '', modelId };
}

async function queryParticipatingTabs(scopeMode: ScopeMode, allLiveTabs: chrome.tabs.Tab[], activeWindowId?: number, tabIds?: readonly number[]): Promise<chrome.tabs.Tab[]> {
  let tabs: chrome.tabs.Tab[];
  if (scopeMode === 'clean_all_windows') {
    const normalIds = typeof chrome.windows?.getAll === 'function'
      ? new Set((await chrome.windows.getAll({ windowTypes: ['normal'] })).map((w) => w.id).filter((id): id is number => typeof id === 'number')) : new Set<number>();
    tabs = normalIds.size > 0 ? allLiveTabs.filter((t) => normalIds.has(t.windowId)) : allLiveTabs;
  } else tabs = activeWindowId !== undefined ? allLiveTabs.filter((t) => t.windowId === activeWindowId) : await chrome.tabs.query({ currentWindow: true });
  if (!tabIds) return tabs;
  const allowedIds = new Set(tabIds);
  return tabs.filter((t) => typeof t.id === 'number' && allowedIds.has(t.id));
}

function buildPipelineEligibleTabs(
  participatingTabs: readonly chrome.tabs.Tab[], tree: VirtualTreeState, categories: readonly CategoryEntry[],
  protectedTabs: ProtectedConfig, scopeMode: ScopeMode, tetherSummary: ActiveTetherSummary, customHubs: readonly string[],
): { eligibleTabs: EligibleTabInfo[]; stripNeighbors: StripNeighborTab[]; skippedProtectedCount: number } {
  const catByKey = new Map(categories.flatMap((c) => [[c.categoryKey, c], [resolveCategoryKeyAlias(c.categoryKey), c]]));
  const idByKey = new Map<string, number>(), groupTitleById = new Map<number, string>();
  let nextId = 1, skippedProtectedCount = 0;
  const getSynthId = (key: string) => idByKey.get(key) ?? (() => { const id = nextId++; idByKey.set(key, id); groupTitleById.set(id, (catByKey.get(key) ?? catByKey.get(resolveCategoryKeyAlias(key)))?.label ?? key); return id; })();
  const byWin = new Map<number, StripNeighborTab[]>(), stripNeighbors: StripNeighborTab[] = [], rawEligible: RawTabForSignals[] = [];
  for (const tab of [...participatingTabs].sort((a, b) => a.windowId - b.windowId || a.index - b.index)) {
    if (isTabProtected(tab, protectedTabs)) { skippedProtectedCount += 1; continue; }
    const url = isGroupableUrl(tab.url) ? (tab.url ?? '') : (tab.pendingUrl ?? '');
    if (!isGroupableUrl(url) || typeof tab.id !== 'number') continue;
    const assignment = tree.windows[String(tab.windowId)]?.assignments[String(tab.id)];
    const vgId = assignment ? getSynthId(assignment.categoryKey) : -1;
    const stripTab: StripNeighborTab = { tabId: tab.id, index: tab.index, url, groupId: vgId };
    byWin.set(tab.windowId, [...(byWin.get(tab.windowId) ?? []), stripTab]); stripNeighbors.push(stripTab);
    if (scopeMode === 'organize_ungrouped' && assignment) continue;
    const sig = extractUrlSignals(url);
    rawEligible.push({ tabId: tab.id, windowId: tab.windowId, index: tab.index, url, title: tab.title?.trim() || (sig.subdomainHost ? `${sig.subdomainHost}${sig.pathStem === '/' ? '' : sig.pathStem}` : url), groupId: vgId, openerTabId: tab.openerTabId });
  }
  const signals = buildFourSignalTabs(rawEligible, byWin, groupTitleById, buildWave6HintsForTabs(rawEligible, tetherSummary, customHubs));
  const eligibleTabs: EligibleTabInfo[] = [];
  rawEligible.forEach((raw, idx) => {
    const signal = signals[idx]; if (!signal) return;
    const sig = extractUrlSignals(raw.url), a = tree.windows[String(raw.windowId)]?.assignments[String(raw.tabId)];
    const cat = a ? (catByKey.get(a.categoryKey) ?? catByKey.get(resolveCategoryKeyAlias(a.categoryKey))) : undefined;
    eligibleTabs.push({
      tabId: raw.tabId, windowId: raw.windowId, index: raw.index, url: raw.url, title: raw.title, groupId: raw.groupId, openerTabId: raw.openerTabId,
      currentGroupTitle: cat?.label ?? a?.categoryKey ?? null, currentGroupColor: cat?.color ?? null, currentGroupKey: a?.categoryKey ?? null,
      isManualGroup: Boolean(a && !cat?.enabled), subdomainHost: sig.subdomainHost, pathStem: sig.pathStem, registrableDomain: sig.registrableDomain, signal,
    });
  });
  return { eligibleTabs, stripNeighbors, skippedProtectedCount };
}

function mapStandardPlanAssignments(plan: GroupingPlan, unmatchedTabs: readonly EligibleTabInfo[], enabledCats: readonly CategoryEntry[], assignedBy: 'rule' | 'ai'): Map<number, StandardAssignment> {
  const out = new Map<number, StandardAssignment>(), catLookup = new Map(enabledCats.flatMap((c) => [[c.categoryKey.toLowerCase(), c.categoryKey], [c.label.toLowerCase(), c.categoryKey]]));
  for (const prop of plan.groups) {
    const targetKey = catLookup.get(prop.categoryKey.trim().toLowerCase()) ?? catLookup.get(prop.title.trim().toLowerCase()) ?? (prop.categoryKey.trim() || slugifyCategoryKey(prop.title));
    for (const idx of prop.tabIndices) { const tab = unmatchedTabs[idx]; if (tab && !out.has(tab.tabId)) out.set(tab.tabId, { categoryKey: targetKey, assignedBy }); }
  }
  return out;
}

const resolvePrecomputedModel = async (usedAi: boolean, engineSource?: AiEngineSource): Promise<{ engine: 'ai' | 'local'; modelId: string }> => ({
  engine: usedAi ? 'ai' : 'local',
  modelId: usedAi ? (engineSource === 'builtin' ? 'chrome-local-ai' : (await readGeminiCreds()).modelId) : 'local-rules',
});

async function resolveStandardOrganize(
  options: OrganizePipelineOptions, classification: PrecedenceClassification, enabledCats: CategoryEntry[],
  tetherSummary: ActiveTetherSummary, customHubs: readonly string[], onNetPhase: (p: 'sending' | 'waiting') => void,
): Promise<PipelineResolution> {
  const standardAssignments = new Map<number, StandardAssignment>();
  for (const [id, d] of classification.pinnedByTabId.entries()) standardAssignments.set(id, { categoryKey: d.categoryKey, assignedBy: d.assignedBy, ...(d.tier === 1 ? { subgroupId: d.subgroupId } : {}) });
  const unmatchedTabs = classification.unpinnedTabs;
  if (unmatchedTabs.length === 0) return { engine: 'local', modelId: 'local-rules', localCount: standardAssignments.size, aiCount: 0, geminiMs: 0, standardAssignments };
  const input: GroupPlanInput = {
    mode: 'group', scopeMode: options.scopeMode, freedomMode: options.freedomMode, parentCategoryKey: null,
    categories: enabledCats.map(({ categoryKey, label, description, excludeHints }) => ({ categoryKey, label, description, excludeHints })),
    existingManualGroups: [], recentCorrections: [], tabs: buildBatchStandardSignals(unmatchedTabs, tetherSummary, customHubs),
  };
  const fillLocal = () => {
    for (const [id, entry] of mapStandardPlanAssignments(buildLocalGroupPlan(input, [...unmatchedTabs], enabledCats, customHubs), unmatchedTabs, enabledCats, 'rule').entries()) if (!standardAssignments.has(id)) standardAssignments.set(id, entry);
  };
  const fallbackLocal = (reason: string | undefined, geminiMs: number): PipelineResolution => { fillLocal(); return { engine: 'local', modelId: 'local-rules', localCount: standardAssignments.size, aiCount: 0, geminiMs, ...(reason ? { fallbackReason: reason } : {}), standardAssignments }; };
  if (options.precomputedStandard) {
    const unmatchedIds = new Set(unmatchedTabs.map((t) => t.tabId)), catByLower = new Map(enabledCats.map((c) => [resolveCategoryKeyAlias(c.categoryKey).toLowerCase(), resolveCategoryKeyAlias(c.categoryKey)]));
    let aiCount = 0;
    for (const item of options.precomputedStandard) {
      if (!unmatchedIds.has(item.tabId) || standardAssignments.has(item.tabId)) continue;
      const targetKey = catByLower.get(resolveCategoryKeyAlias(item.categoryKey).toLowerCase());
      if (targetKey) { standardAssignments.set(item.tabId, { categoryKey: targetKey, assignedBy: options.engineSource === 'local' ? 'rule' : 'ai' }); aiCount += 1; }
    }
    fillLocal();
    const { engine, modelId } = await resolvePrecomputedModel(aiCount > 0 && (options.engineSource === 'builtin' || options.engineSource === 'cloud'), options.engineSource);
    return { engine, modelId, localCount: standardAssignments.size - aiCount, aiCount, geminiMs: 0, standardAssignments };
  }
  if (options.skipCloud) return fallbackLocal(undefined, 0);
  const { apiKey, modelId } = await readGeminiCreds();
  if (!apiKey) return fallbackLocal('No Gemini API key saved — used local rules.', 0);
  const tG0 = performance.now();
  let thinkingLevel: GeminiThinkingLevel | undefined;
  try {
    const rawPlan = await requestGroupingPlan(apiKey, modelId, input, undefined, { tabWindowIds: unmatchedTabs.map((t) => t.windowId), onPhase: onNetPhase, onComplete: (meta) => { thinkingLevel = meta.thinkingLevel; } });
    const aiMatched = mapStandardPlanAssignments(applyCurrentGroupGravity([...unmatchedTabs], rawPlan, options.scopeMode, enabledCats), unmatchedTabs, enabledCats, 'ai');
    for (const [id, entry] of aiMatched.entries()) standardAssignments.set(id, entry);
    return { engine: 'ai', modelId, localCount: classification.pinnedByTabId.size, aiCount: aiMatched.size, geminiMs: Math.max(0, Math.round(performance.now() - tG0)), thinkingLevel, standardAssignments };
  } catch (error) {
    return fallbackLocal(redactSecret(error instanceof Error && error.message.trim() ? error.message.trim() : 'Gemini grouping unavailable.', apiKey), Math.max(0, Math.round(performance.now() - tG0)));
  }
}

async function resolveCombinedOrganize(
  options: OrganizePipelineOptions, eligibleTabs: EligibleTabInfo[], stripNeighbors: StripNeighborTab[], taxonomy: TaxonomyEnvelope,
  classification: PrecedenceClassification, customHubs: readonly string[], bounds: HierarchyBounds, onNetPhase: (p: 'sending' | 'waiting') => void,
): Promise<PipelineResolution> {
  const localCategoryByTabId = toCategoryKeyMap(classification.pinnedByTabId);
  if (options.precomputedCombined) {
    const eligibleById = new Map(eligibleTabs.map((t) => [t.tabId, t])), scopedKeys = getScopedCategoryKeys(taxonomy, 'tabs');
    const catByKey = new Map(taxonomy.categories.filter((c) => scopedKeys.has(resolveCategoryKeyAlias(c.categoryKey))).map((c) => [resolveCategoryKeyAlias(c.categoryKey), c]));
    const matchedIds = new Set<number>(), buckets = new Map<string, { tabs: number[]; intents: Map<string, { label: string; tabs: number[] }> }>();
    const getBucket = (k: string) => buckets.get(k) ?? (() => { const b: { tabs: number[]; intents: Map<string, { label: string; tabs: number[] }> } = { tabs: [], intents: new Map() }; buckets.set(k, b); return b; })();
    for (const item of options.precomputedCombined) {
      if (!eligibleById.has(item.tabId) || matchedIds.has(item.tabId)) continue;
      const d = classification.pinnedByTabId.get(item.tabId);
      if (d && d.tier <= 2 && d.pinned) continue;
      const rawKey = resolveCategoryKeyAlias(item.categoryKey);
      if (!catByKey.has(rawKey)) continue;
      const targetKey = localCategoryByTabId.get(item.tabId) ?? rawKey;
      const subTitle = bounds.maxDepth > 1 && !classification.dragLockedTabIds.has(item.tabId) && item.subgroupLabel ? normalizeSubgroupTitle(item.subgroupLabel, catByKey.get(targetKey)?.label) : '';
      matchedIds.add(item.tabId);
      const b = getBucket(targetKey);
      if (subTitle.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(subTitle)) {
        const k = subTitle.toLowerCase(), cur = b.intents.get(k) ?? { label: subTitle, tabs: [] }; cur.tabs.push(item.tabId); b.intents.set(k, cur);
      } else b.tabs.push(item.tabId);
    }
    for (const b of buckets.values()) for (const [k, intent] of b.intents.entries()) if (intent.tabs.length < bounds.minSubgroupItems) { b.tabs.push(...intent.tabs); b.intents.delete(k); }
    const missing = eligibleTabs.filter((t) => !matchedIds.has(t.tabId));
    for (const lg of (missing.length > 0 ? buildLocalCombinedPlan(missing, taxonomy, localCategoryByTabId, classification.wave6Hints, customHubs, bounds).groups : [])) {
      const b = getBucket(lg.target); b.tabs.push(...lg.tabs);
      for (const li of lg.intents) { const k = li.label.toLowerCase(), cur = b.intents.get(k) ?? { label: li.label, tabs: [] }; cur.tabs.push(...li.tabs); b.intents.set(k, cur); }
    }
    const groups = Array.from(buckets.entries()).map(([target, b]) => ({ target, tabs: b.tabs, intents: Array.from(b.intents.values()) }));
    const aiCount = matchedIds.size, { engine, modelId } = await resolvePrecomputedModel(aiCount > 0 && (options.engineSource === 'builtin' || options.engineSource === 'cloud'), options.engineSource);
    return { engine, modelId, localCount: eligibleTabs.length - aiCount, aiCount, geminiMs: 0, combinedPlan: { groups, droppedNotes: [] } };
  }
  const splitMin = Math.max(INTENT_SPLIT_MIN_TABS, bounds.minSubgroupItems), hasLargeLocalBucket = bounds.maxDepth > 1 && hasLargeCategoryBucket(classification.pinnedByTabId, splitMin);
  if (options.skipCloud || (classification.unpinnedTabs.length === 0 && !hasLargeLocalBucket && (bounds.maxDepth === 1 || classification.tetheredUnpinnedTabIds.size === 0))) {
    return { engine: 'local', modelId: 'local-rules', localCount: options.skipCloud ? eligibleTabs.length : localCategoryByTabId.size, aiCount: 0, geminiMs: 0, combinedPlan: buildLocalCombinedPlan(eligibleTabs, taxonomy, localCategoryByTabId, classification.wave6Hints, customHubs, bounds) };
  }
  const { apiKey, modelId } = await readGeminiCreds();
  const fallbackLocal = (reason: string, geminiMs: number): PipelineResolution => ({
    engine: 'local', modelId: 'local-rules', localCount: eligibleTabs.length, aiCount: 0, geminiMs, fallbackReason: reason,
    combinedPlan: buildLocalCombinedPlan(eligibleTabs, taxonomy, localCategoryByTabId, classification.wave6Hints, customHubs, bounds),
  });
  if (!apiKey) return fallbackLocal('No Gemini API key saved — used local rules.', 0);
  const tG0 = performance.now();
  try {
    const res = await requestCombinedGroupingPlan({ apiKey, modelId, eligibleTabs, stripNeighbors, taxonomy, pinnedByTabId: localCategoryByTabId, wave6Hints: classification.wave6Hints, ...bounds, onPhase: onNetPhase });
    const localCount = localCategoryByTabId.size;
    return { engine: 'ai', modelId: res.modelId, localCount, aiCount: Math.max(0, eligibleTabs.length - localCount), geminiMs: Math.max(0, Math.round(performance.now() - tG0)), thinkingLevel: res.thinkingLevel, combinedPlan: res.plan };
  } catch (error) {
    return fallbackLocal(redactSecret(error instanceof Error && error.message.trim() ? error.message.trim() : 'Gemini grouping unavailable.', apiKey), Math.max(0, Math.round(performance.now() - tG0)));
  }
}

function assignTabInWindow(
  tree: VirtualTreeState, win: VirtualTreeWindowState, tabId: number, windowId: number,
  categoryKey: string, subgroupId: string | null, assignedBy: VirtualTabAssignment['assignedBy'], nowIso: string, preserveSubgroup: boolean,
): { changed: boolean; createdGroup: boolean } {
  const existing = win.assignments[String(tabId)];
  tree.detachedTabIds = tree.detachedTabIds.filter((id) => id !== tabId);
  if (preserveSubgroup && existing?.categoryKey === categoryKey) {
    win.assignments[String(tabId)] = { ...existing, subgroupId: existing.subgroupId && win.subgroups[existing.subgroupId] ? existing.subgroupId : null };
    return { changed: false, createdGroup: false };
  }
  const createdGroup = !Object.values(win.assignments).some((a) => a.categoryKey === categoryKey);
  const changed = existing?.categoryKey !== categoryKey || (existing.subgroupId ?? null) !== subgroupId;
  win.assignments[String(tabId)] = { tabId, windowId, categoryKey, subgroupId, assignedBy, updatedAt: nowIso };
  win.updatedAt = nowIso;
  return { changed, createdGroup };
}

function applyCombinedToTree(
  tree: VirtualTreeState, plan: CombinedGroupingPlan, verifiedTabWin: Map<number, number>, taxonomy: TaxonomyEnvelope,
  classification: PrecedenceClassification, engine: 'ai' | 'local', nowIso: string, bounds: HierarchyBounds,
): { groupedCount: number; newGroupsCreated: number; subgroupsCreated: number; touchedWins: Set<number> } {
  const catLabels = new Map(taxonomy.categories.flatMap((c) => [[c.categoryKey, c.label], [resolveCategoryKeyAlias(c.categoryKey), c.label]]));
  const touchedWins = new Set<number>();
  let groupedCount = 0, newGroupsCreated = 0, subgroupsCreated = 0;
  const findOrCreateSub = (win: VirtualTreeWindowState, catKey: string, label: string): string | null => {
    const title = normalizeSubgroupTitle(label, catLabels.get(catKey) ?? catLabels.get(resolveCategoryKeyAlias(catKey)));
    if (title.length < GROUP_TITLE_MIN_LEN || isJunkSubgroupLabel(title)) return null;
    const existing = Object.values(win.subgroups).find((s) => s.parentCategoryKey === catKey && s.title.toLowerCase() === title.toLowerCase());
    if (existing) return existing.subgroupId;
    const subgroupId = generateUuid();
    win.subgroups[subgroupId] = { subgroupId, parentCategoryKey: catKey, title, collapsed: false, createdAt: nowIso, origin: engine === 'ai' ? 'ai' : 'local' };
    subgroupsCreated += 1; return subgroupId;
  };
  const place = (tabId: number, catKey: string, subId: string | null) => {
    const winId = verifiedTabWin.get(tabId); if (winId === undefined) return;
    const win = ensureWindowState(tree, winId); touchedWins.add(winId);
    const d = classification.pinnedByTabId.get(tabId), targetCat = d?.tier === 1 ? d.categoryKey : catKey;
    const targetSub = d?.tier === 1 ? (d.subgroupId && win.subgroups[d.subgroupId] ? d.subgroupId : null) : subId;
    const assignedBy: VirtualTabAssignment['assignedBy'] = d?.tier === 1 ? 'user' : (d && d.categoryKey === catKey && !subId ? d.assignedBy : (engine === 'ai' ? 'ai' : 'rule'));
    const res = assignTabInWindow(tree, win, tabId, winId, targetCat, targetSub, assignedBy, nowIso, false);
    if (res.changed) groupedCount += 1; if (res.createdGroup) newGroupsCreated += 1;
  };
  for (const group of plan.groups) {
    for (const intent of group.intents) {
      const byWin = new Map<number, number[]>();
      for (const id of intent.tabs) {
        if (classification.dragLockedTabIds.has(id)) { place(id, group.target, null); continue; }
        const w = verifiedTabWin.get(id); if (w !== undefined) byWin.set(w, [...(byWin.get(w) ?? []), id]);
      }
      for (const [winId, winTabIds] of byWin.entries()) {
        const subId = bounds.maxDepth > 1 && winTabIds.length >= bounds.minSubgroupItems && !isJunkSubgroupLabel(intent.label)
          ? findOrCreateSub(ensureWindowState(tree, winId), group.target, intent.label) : null;
        for (const tabId of winTabIds) place(tabId, group.target, subId);
      }
    }
    for (const tabId of group.tabs) place(tabId, group.target, null);
  }
  return { groupedCount, newGroupsCreated, subgroupsCreated, touchedWins };
}

function applyStandardToTree(
  tree: VirtualTreeState, assignments: ReadonlyMap<number, StandardAssignment>, verifiedTabWin: Map<number, number>, nowIso: string,
): { groupedCount: number; newGroupsCreated: number; touchedWins: Set<number> } {
  const touchedWins = new Set<number>(); let groupedCount = 0, newGroupsCreated = 0;
  for (const [tabId, entry] of assignments.entries()) {
    const winId = verifiedTabWin.get(tabId); if (winId === undefined) continue;
    touchedWins.add(winId);
    const win = ensureWindowState(tree, winId), isLocked = entry.assignedBy === 'user';
    const subId = isLocked && entry.subgroupId && win.subgroups[entry.subgroupId] ? entry.subgroupId : null;
    const res = assignTabInWindow(tree, win, tabId, winId, entry.categoryKey, subId, entry.assignedBy, nowIso, !isLocked);
    if (res.changed) groupedCount += 1; if (res.createdGroup) newGroupsCreated += 1;
  }
  return { groupedCount, newGroupsCreated, touchedWins };
}

async function commitUnderLock(
  options: OrganizePipelineOptions, eligibleTabs: readonly EligibleTabInfo[], classification: PrecedenceClassification,
  resolution: PipelineResolution, customHubs: readonly string[], bounds: HierarchyBounds,
): Promise<{ groupedCount: number; newlyProtected: number; newGroupsCreated: number; verifiedCount: number; lockFailed?: boolean }> {
  const lockToken = await acquireMutationLock();
  if (!lockToken) return { groupedCount: 0, newlyProtected: 0, newGroupsCreated: 0, verifiedCount: eligibleTabs.length, lockFailed: true };
  try {
    const [freshTaxonomy, freshAllTabs, previousProvenance] = await Promise.all([getTaxonomy(), chrome.tabs.query({}), getProvenance()]);
    const liveById = new Map(freshAllTabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number').map((t) => [t.id, t]));
    const verifiedTabWin = new Map<number, number>(); let newlyProtected = 0;
    for (const t of eligibleTabs) {
      const live = liveById.get(t.tabId); if (!live || live.windowId !== t.windowId) continue;
      if (isTabProtected(live, freshTaxonomy.protectedTabs)) newlyProtected += 1;
      else { const u = isGroupableUrl(live.url) ? (live.url ?? '') : (live.pendingUrl ?? ''); if (isGroupableUrl(u)) verifiedTabWin.set(t.tabId, live.windowId); }
    }
    const nowIso = new Date().toISOString();
    let groupedCount = 0, newGroupsCreated = 0, subgroupsCreated = 0, touchedWins = new Set<number>();
    const { prevTree, savedTree } = await mutateVirtualTree((latest) => {
      const prevTree = cloneVirtualTree(latest);
      if (resolution.combinedPlan) ({ groupedCount, newGroupsCreated, subgroupsCreated, touchedWins } = applyCombinedToTree(latest, resolution.combinedPlan, verifiedTabWin, freshTaxonomy, classification, resolution.engine, nowIso, bounds));
      else if (resolution.standardAssignments) ({ groupedCount, newGroupsCreated, touchedWins } = applyStandardToTree(latest, resolution.standardAssignments, verifiedTabWin, nowIso));
      for (const winId of touchedWins) { const win = ensureWindowState(latest, winId); pruneEmptySubgroups(win); rebindMobileGroupsInWindow(win, freshAllTabs.filter((t) => t.windowId === winId), undefined, freshTaxonomy.protectedTabs); }
      return { prevTree, savedTree: cloneVirtualTree(latest) };
    });
    if (options.undoOverride) {
      const openedSet = new Set(options.undoOverride.openedTabIds);
      const undoTabs = freshAllTabs.filter((t) => (touchedWins.has(t.windowId) || t.windowId === options.activeWindowId) && !(typeof t.id === 'number' && openedSet.has(t.id)));
      await pushUndoSnapshot({ kind: options.undoOverride.kind, label: options.undoOverride.label, createdAt: nowIso, tabs: toUndoRecords(undoTabs), previousProvenance, previousVirtualTree: prevTree, openedTabIds: options.undoOverride.openedTabIds });
    } else if (!options.skipUndoPush && (groupedCount > 0 || subgroupsCreated > 0)) {
      const label = options.withIntents ? 'Organize + Intents' : (options.scopeMode === 'clean_all_windows' ? 'Organize all windows' : 'Organize window');
      await pushUndoSnapshot({ kind: 'wave2-organize', label, createdAt: nowIso, tabs: toUndoRecords(freshAllTabs.filter((t) => touchedWins.has(t.windowId))), previousProvenance, previousVirtualTree: prevTree });
    }
    const order = freshTaxonomy.categories.map((c) => c.categoryKey);
    for (const winId of touchedWins) {
      await sortWindowTabsContiguously(winId, savedTree, order, freshTaxonomy.protectedTabs);
      await alignTetherPairsInWindow(winId, savedTree.windows[String(winId)], classification.wave6Hints, bounds.minSubgroupItems, freshTaxonomy.protectedTabs);
      await saveWindowFingerprint(winId, undefined, savedTree);
    }
    const learnEntries = collectTreeLearnEntries(verifiedTabWin, savedTree, classification.pinnedByTabId, liveById, customHubs, classification.tetheredUnpinnedTabIds);
    if (learnEntries.length > 0) await recordDomainLearn(learnEntries, freshTaxonomy, undefined, customHubs);
    observeActiveSubcategories(savedTree, touchedWins);
    return { groupedCount, newlyProtected, newGroupsCreated, verifiedCount: verifiedTabWin.size };
  } finally { await releaseMutationLock(lockToken); }
}

async function loadPipelineContext(options: Pick<OrganizePipelineOptions, 'scopeMode' | 'activeWindowId' | 'tabIds'>, readOnly: boolean) {
  const [taxonomy, allLiveTabs, customHubs, prefs] = await Promise.all([getTaxonomy(), chrome.tabs.query({}), readCustomHubsSafe(), getPreferences()]);
  const { minSubgroupItems, softMaxSubgroupItems } = normalizeSubgroupBounds(prefs.minSubgroupItems, prefs.softMaxSubgroupItems);
  const bounds: HierarchyBounds = { minSubgroupItems, softMaxSubgroupItems, maxDepth: clampMaxDepth(prefs.liveTabsMaxDepth, 'tabs') === 1 ? 1 : 2 };
  const dwellState = await flushQualifiedDwell(undefined, customHubs).catch(() => createEmptyDwellProvenanceState());
  const tetherSummary = computeActiveTetherGroups(allLiveTabs, dwellState);
  const participatingTabs = await queryParticipatingTabs(options.scopeMode, allLiveTabs, options.activeWindowId, options.tabIds);
  const tree = readOnly ? await getVirtualTree() : await reconcileTreeWithTabs(allLiveTabs);
  const scopedKeys = getScopedCategoryKeys(taxonomy, 'tabs');
  const enabledCats = taxonomy.categories.filter((c) => scopedKeys.has(resolveCategoryKeyAlias(c.categoryKey)));
  const { eligibleTabs, stripNeighbors, skippedProtectedCount } = buildPipelineEligibleTabs(participatingTabs, tree, taxonomy.categories, taxonomy.protectedTabs, options.scopeMode, tetherSummary, customHubs);
  const classification = eligibleTabs.length > 0
    ? await Promise.all([listDomainRules(taxonomy), listScopedRules(taxonomy).catch(() => [])]).then(([h, s]) => classifyTabsWithPrecedence(eligibleTabs, h, s, taxonomy, tetherSummary, customHubs)) : null;
  return { taxonomy, allLiveTabs, customHubs, prefs, bounds, tetherSummary, enabledCats, eligibleTabs, stripNeighbors, skippedProtectedCount, classification };
}

/** Strictly read-only batch preparation helper for Wave 8 Chrome Built-in AI (`LanguageModel`). */
export async function prepareOrganizeAiBatch(options: {
  scopeMode: ScopeMode; freedomMode: FreedomMode; activeWindowId?: number; withIntents?: boolean; tabIds?: readonly number[];
}): Promise<{
  eligibleCount: number; unresolvedItems: PreparedTabItem[]; categories: Array<{ key: string; label: string; description: string }>;
  localResolvedCount: number; hasGeminiKey: boolean; skippedProtectedCount: number; minSubgroupItems: number; maxDepth: 1 | 2;
}> {
  const [ctx, creds] = await Promise.all([loadPipelineContext(options, true), readGeminiCreds()]);
  const categories = Array.from(new Map(ctx.enabledCats.map((c) => { const k = resolveCategoryKeyAlias(c.categoryKey); return [k, { key: k, label: c.label, description: c.description }]; })).values());
  if (!ctx.classification || ctx.eligibleTabs.length === 0) {
    return { eligibleCount: 0, unresolvedItems: [], categories, localResolvedCount: 0, hasGeminiKey: Boolean(creds.apiKey), skippedProtectedCount: ctx.skippedProtectedCount, minSubgroupItems: ctx.bounds.minSubgroupItems, maxDepth: ctx.bounds.maxDepth };
  }
  const cls = ctx.classification, openerDomains = new Map<number, string>();
  for (const t of ctx.allLiveTabs) {
    if (typeof t.id !== 'number' || !isGroupableUrl(t.url)) continue;
    const sig = extractUrlSignals(t.url ?? ''), dom = sig.registrableDomain || sig.subdomainHost;
    if (dom) openerDomains.set(t.id, dom);
  }
  const sourceTabs = options.withIntents ? ctx.eligibleTabs.filter((t) => { const d = cls.pinnedByTabId.get(t.tabId); return !(d && d.tier <= 2 && d.pinned); }) : cls.unpinnedTabs;
  const unresolvedItems: PreparedTabItem[] = sourceTabs.map((t) => {
    const sig = extractUrlSignals(t.url), domain = t.registrableDomain || t.subdomainHost || sig.registrableDomain || sig.subdomainHost;
    const pathHint = (t.pathStem && t.pathStem !== '/') ? t.pathStem : (sig.pathStem && sig.pathStem !== '/' ? sig.pathStem : undefined);
    const referrerDomain = t.openerTabId !== undefined ? openerDomains.get(t.openerTabId) : undefined;
    const rawQuery = cls.wave6Hints.get(t.tabId)?.parentSearchQuery ?? parseSearchQuery(t.url) ?? undefined, queryHint = rawQuery ? scrubSecretsFromText(rawQuery) : undefined;
    const preAssignedCategoryKey = options.withIntents ? cls.pinnedByTabId.get(t.tabId)?.categoryKey : undefined;
    return {
      tabId: t.tabId, windowId: t.windowId, url: scrubSecretsFromText(redactUrl(t.url).sanitizedUrl), title: scrubSecretsFromText(t.signal.title || t.title), domain,
      ...(pathHint ? { pathHint } : {}), ...(referrerDomain ? { referrerDomain } : {}), ...(queryHint ? { queryHint } : {}), ...(preAssignedCategoryKey ? { preAssignedCategoryKey } : {}),
    };
  });
  return { eligibleCount: ctx.eligibleTabs.length, unresolvedItems, categories, localResolvedCount: cls.pinnedByTabId.size, hasGeminiKey: Boolean(creds.apiKey), skippedProtectedCount: ctx.skippedProtectedCount, minSubgroupItems: ctx.bounds.minSubgroupItems, maxDepth: ctx.bounds.maxDepth };
}

/**
 * Runs the Wave 3 rules-first organize pipeline (standard or one-pass `withIntents`),
 * tracking live phases, timing metrics, Undo, contiguous sort, window fingerprints, and rule learning.
 */
export async function organizeWithPipeline(options: OrganizePipelineOptions): Promise<OrganizeRunResult> {
  const t0 = performance.now(), startedAtMs = Date.now(), startedAt = new Date(startedAtMs).toISOString();
  const kind = options.activeRunKind ?? (options.withIntents ? 'organize_intents' : 'organize'), mode = options.withIntents ? 'group_and_split' : 'group';
  const setPhase = async (phase: ActiveRunPhase, detail?: string, extra?: Partial<ActiveRunState>) => {
    options.onPhase?.(phase, detail);
    await updateActiveRunPhase({ running: phase !== 'complete' && phase !== 'error' && phase !== 'idle', kind, startedAt, startedAtMs, phase, completedElapsedMs: extra?.completedElapsedMs ?? null, phaseMessage: detail ?? null, ...extra });
  };
  const onNetPhase = (p: 'sending' | 'waiting') => { options.onPhase?.(p); void updateActiveRunPhase({ phase: p }); };
  const finish = async (res: OrganizeRunResult, fallbackReason?: string, emptyReason?: string): Promise<OrganizeRunResult> => {
    const m = res.metrics!;
    await setPhase('complete', undefined, { running: false, completedElapsedMs: m.totalMs, phaseMessage: null });
    const stats = `localRules=${m.localRulesMs}ms, gemini=${m.geminiMs}ms, total=${m.totalMs}ms, local=${m.localCount}, ai=${m.aiCount}, model=${m.modelId}`;
    const notice = options.notice?.trim() ?? '';
    const aiTag = options.engineSource === 'builtin' && res.engine === 'ai' && !notice.includes(BUILT_IN_AI_ACTIVITY_LABEL) ? `${BUILT_IN_AI_ACTIVITY_LABEL} · ` : '';
    const suppressNotice = options.notice === BUILT_IN_AI_ACTIVITY_LABEL && (Boolean(emptyReason) || res.engine !== 'ai');
    const noticeTag = notice && !suppressNotice ? ` · ${notice}` : '';
    const msg = emptyReason ? `${emptyReason}${noticeTag} (${stats})` : `${fallbackReason ? `${fallbackReason} ` : ''}${aiTag}Organized ${res.groupedCount} tab(s) · ${stats}${noticeTag}`;
    await appendActivity(msg, emptyReason ? 'info' : (fallbackReason ? 'warning' : (res.groupedCount > 0 ? 'success' : 'info')));
    try { await scheduleDeviceSync(); } catch { /* best-effort */ }
    return res;
  };
  try {
    await setPhase('local_rules');
    const ctx = await loadPipelineContext(options, false);
    if (!ctx.classification || ctx.eligibleTabs.length === 0) {
      const localRulesMs = Math.max(0, Math.round(performance.now() - t0));
      const metrics: OrganizeTimingMetrics = { localRulesMs, geminiMs: 0, totalMs: localRulesMs, localCount: 0, aiCount: 0, modelId: 'local-rules', mode };
      return finish({ engine: 'local', scopeMode: options.scopeMode, freedomMode: options.freedomMode, groupedCount: 0, skippedProtectedCount: ctx.skippedProtectedCount, unchangedCount: 0, newGroupsCreated: 0, emptyReason: 'No eligible tabs to organize.', elapsedMs: localRulesMs, metrics }, undefined, 'No eligible tabs to organize.');
    }
    const localRulesMs = Math.max(0, Math.round(performance.now() - t0));
    const blockCloud = Boolean(options.skipCloud) || (options.engineSource !== undefined && options.engineSource !== 'cloud') || ctx.prefs.aiEngineMode === 'builtin' || ctx.prefs.aiEngineMode === 'off';
    const runOpts = { ...options, skipCloud: blockCloud };
    const resolution = options.withIntents
      ? await resolveCombinedOrganize(runOpts, ctx.eligibleTabs, ctx.stripNeighbors, ctx.taxonomy, ctx.classification, ctx.customHubs, ctx.bounds, onNetPhase)
      : await resolveStandardOrganize(runOpts, ctx.classification, ctx.enabledCats, ctx.tetherSummary, ctx.customHubs, onNetPhase);
    const committed = await commitUnderLock(options, ctx.eligibleTabs, ctx.classification, resolution, ctx.customHubs, ctx.bounds);
    const totalMs = Math.max(0, Math.round(performance.now() - t0));
    const metrics: OrganizeTimingMetrics = { localRulesMs, geminiMs: resolution.geminiMs, totalMs, localCount: resolution.localCount, aiCount: resolution.aiCount, modelId: resolution.modelId, mode };
    if (committed.lockFailed) {
      await setPhase('error', LOCK_BUSY_MSG, { running: false, completedElapsedMs: totalMs });
      await appendActivity(LOCK_BUSY_MSG, 'warning');
      return { engine: resolution.engine, scopeMode: options.scopeMode, freedomMode: options.freedomMode, groupedCount: 0, skippedProtectedCount: ctx.skippedProtectedCount, unchangedCount: ctx.eligibleTabs.length, newGroupsCreated: 0, fallbackReason: LOCK_BUSY_MSG, elapsedMs: totalMs, metrics };
    }
    return finish({
      engine: resolution.engine, scopeMode: options.scopeMode, freedomMode: options.freedomMode, groupedCount: committed.groupedCount,
      skippedProtectedCount: ctx.skippedProtectedCount + committed.newlyProtected, unchangedCount: Math.max(0, committed.verifiedCount - committed.groupedCount),
      newGroupsCreated: committed.newGroupsCreated, elapsedMs: totalMs, metrics,
      ...(resolution.fallbackReason ? { fallbackReason: resolution.fallbackReason } : {}), ...(resolution.engine === 'ai' ? { modelUsed: resolution.modelId, thinkingLevel: resolution.thinkingLevel } : {}),
    }, resolution.fallbackReason);
  } catch (error) {
    const secret = (await getSecrets().catch(() => ({} as { geminiApiKey?: string }))).geminiApiKey?.trim();
    const scrubbed = redactSecret(error instanceof Error && error.message.trim() ? error.message.trim() : 'Organize pipeline failed.', secret);
    await setPhase('error', scrubbed, { running: false, completedElapsedMs: Math.max(0, Math.round(performance.now() - t0)) }).catch(() => {});
    await appendActivity(scrubbed, 'error').catch(() => {});
    throw new Error(scrubbed);
  }
}

async function resolveTabAutoRoute(tab: chrome.tabs.Tab, taxonomy: TaxonomyEnvelope, liveTabs: readonly chrome.tabs.Tab[]): Promise<PrecedenceDecision | null> {
  const [hostRules, scopedRules, customHubs, dwellState] = await Promise.all([listDomainRules(taxonomy), listScopedRules(taxonomy).catch(() => []), readCustomHubsSafe(), getDwellProvenance().catch(() => createEmptyDwellProvenanceState())]);
  return resolveAutoRouteDecision(tab, hostRules, scopedRules, taxonomy, computeActiveTetherGroups(liveTabs, dwellState), customHubs);
}

/**
 * Auto-routes a tab matching a Tier 2 scoped rule or Tier 4 pinned broad rule in 0 ms,
 * respecting Tier 1 drag locks, protected/pinned/detached tabs, and manual drags unless URL changed.
 */
export async function maybeAutoRoutePinnedTab(tab: chrome.tabs.Tab, options?: { urlChanged?: boolean }): Promise<boolean> {
  if (typeof tab.id !== 'number' || tab.id <= 0 || typeof tab.windowId !== 'number' || tab.pinned || !isHttpOrHttpsUrl(tab.url) || isReopenInProgress(tab.windowId)) return false;
  const tabId = tab.id, windowId = tab.windowId, [taxonomy, tree] = await Promise.all([getTaxonomy(), getVirtualTree()]);
  if (isTabProtected(tab, taxonomy.protectedTabs) || tree.detachedTabIds.includes(tabId)) return false;
  const decision = await resolveTabAutoRoute(tab, taxonomy, [tab]), pre = tree.windows[String(windowId)]?.assignments[String(tabId)];
  if (!decision || pre?.categoryKey === decision.categoryKey || (pre?.assignedBy === 'user' && !options?.urlChanged)) return false;
  const lockToken = await acquireMutationLock();
  if (!lockToken) return false;
  let applied = false;
  try {
    if (isReopenInProgress(windowId)) return false;
    const [freshTaxonomy, liveTabs] = await Promise.all([getTaxonomy(), chrome.tabs.query({ windowId })]), liveTab = liveTabs.find((t) => t.id === tabId);
    if (!liveTab || liveTab.pinned || !isHttpOrHttpsUrl(liveTab.url) || isTabProtected(liveTab, freshTaxonomy.protectedTabs)) return false;
    const freshDecision = await resolveTabAutoRoute(liveTab, freshTaxonomy, liveTabs);
    if (!freshDecision) return false;
    const liveKey = freshDecision.categoryKey;
    const savedTree = await mutateVirtualTree((latest) => {
      if (latest.detachedTabIds.includes(tabId)) return latest;
      const win = ensureWindowState(latest, windowId), cur = win.assignments[String(tabId)];
      if (cur?.categoryKey === liveKey || (cur?.assignedBy === 'user' && !options?.urlChanged)) return latest;
      const nowIso = new Date().toISOString();
      win.assignments[String(tabId)] = { tabId, windowId, categoryKey: liveKey, subgroupId: null, assignedBy: 'rule', updatedAt: nowIso };
      win.updatedAt = nowIso; applied = true; return cloneVirtualTree(latest);
    });
    if (!applied) return false;
    await sortWindowTabsContiguously(windowId, savedTree, freshTaxonomy.categories.map((c) => c.categoryKey), freshTaxonomy.protectedTabs);
  } finally { await releaseMutationLock(lockToken); }
  scheduleWindowFingerprintSave(windowId);
  try { await scheduleDeviceSync(); } catch { /* best-effort */ }
  return true;
}

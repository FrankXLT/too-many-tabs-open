import { DEFAULT_GEMINI_MODEL } from '../config/constants';
import type {
  ActivityTone, CategoryEntry, EligibleTabInfo, FreedomMode, GeminiThinkingLevel, GroupPlanInput, GroupingPlan,
  ManualGroupTarget, OrganizeRunResult, ProtectedConfig, ProvenanceEntry, ScopeMode, TabGroupColor, UndoTabRecord,
} from '../models/types';
import { extractUrlSignals, isGroupableUrl, matchesProtectedDomain, redactUrl } from '../utils/urlUtils';
import {
  acquireMutationLock, getModelCache, getPreferences, getProvenance, getSecrets, getTaxonomy, peekUndoStack,
  popUndoSnapshot, pushUndoSnapshot, releaseMutationLock, replaceProvenance, setProvenanceEntries,
} from '../storage/localStore';
import { getScopedCategoryKeys, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { appendActivity } from '../storage/activityLog';
import { buildFourSignalTabs, type RawTabForSignals, type StripNeighborTab } from '../ai/promptBuilder';
import { GeminiError, getPreferredThinkingLevel, isUsableGeminiTextModel, redactSecret, requestGroupingPlan } from '../ai/geminiAdapter';
import { applyCurrentGroupGravity, buildLocalGroupPlan } from './domainMatcher';

const NON_GREY_COLORS: readonly TabGroupColor[] = ['blue', 'orange', 'green', 'purple', 'cyan', 'red', 'yellow', 'pink'];

async function logStep(msg: string, tone: ActivityTone = 'info'): Promise<void> {
  try { await appendActivity(msg, tone); } catch { /* ignore log errors */ }
}

interface OrganizeContext {
  eligibleTabs: EligibleTabInfo[];
  allWindowTabsByWindow: Map<number, StripNeighborTab[]>;
  groupTitleById: Map<number, string>;
  existingManualGroups: ManualGroupTarget[];
  skippedProtectedCount: number;
}

interface InternalContext extends OrganizeContext {
  tabGroups: chrome.tabGroups.TabGroup[];
  tabGroupById: Map<number, chrome.tabGroups.TabGroup>;
  catByKeyOrLabel: Map<string, CategoryEntry>;
}

interface PlannedWindowMove {
  windowId: number; title: string; color: TabGroupColor; existingGroupId: number | undefined; tabIds: [number, ...number[]];
}

const getNoneGroupId = (): number => chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1;
const toNonEmptyTabIds = (ids: number[]): [number, ...number[]] | null => (ids[0] === undefined ? null : [ids[0], ...ids.slice(1)]);

function bucketBy<T, K>(items: T[], getKey: (item: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const key = getKey(item);
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  }
  return map;
}

async function queryTabGroupsSafe(): Promise<chrome.tabGroups.TabGroup[]> {
  try { return chrome.tabGroups?.query ? await chrome.tabGroups.query({}) : []; } catch { return []; }
}

async function queryParticipatingTabs(scopeMode: ScopeMode, activeWindowId?: number): Promise<chrome.tabs.Tab[]> {
  if (scopeMode === 'clean_all_windows') {
    const normalIds = new Set((await chrome.windows.getAll({ windowTypes: ['normal'] })).map((w) => w.id).filter((id): id is number => typeof id === 'number'));
    return normalIds.size === 0 ? [] : (await chrome.tabs.query({})).filter((tab) => normalIds.has(tab.windowId));
  }
  return activeWindowId !== undefined ? chrome.tabs.query({ windowId: activeWindowId }) : chrome.tabs.query({ currentWindow: true });
}

/** Returns true if a tab must be excluded by protected-tab policy. */
export function isTabProtected(tab: chrome.tabs.Tab, policy: ProtectedConfig): boolean {
  return (policy.ignorePinned && Boolean(tab.pinned))
    || (policy.ignoreAudible && Boolean(tab.audible))
    || matchesProtectedDomain(tab.url ?? '', policy.protectedDomains)
    || matchesProtectedDomain(tab.pendingUrl ?? '', policy.protectedDomains);
}

/** Picks a deterministic non-grey native Chrome tab group color. */
export function pickGroupColor(
  categoryKeyOrTitle: string, knownCategoryColor: TabGroupColor | undefined, manualColor: TabGroupColor | undefined,
): TabGroupColor {
  if (knownCategoryColor) return knownCategoryColor;
  if (manualColor) return manualColor;
  let hash = 0;
  for (let i = 0; i < categoryKeyOrTitle.length; i += 1) hash = (hash * 31 + categoryKeyOrTitle.charCodeAt(i)) | 0;
  return NON_GREY_COLORS[Math.abs(hash) % NON_GREY_COLORS.length] ?? 'blue';
}

async function collectOrganizeState(
  scopeMode: ScopeMode, policy: ProtectedConfig, enabledCategories: CategoryEntry[], activeWindowId?: number,
): Promise<InternalContext> {
  const noneGroupId = getNoneGroupId();
  const [rawTabs, tabGroups] = await Promise.all([queryParticipatingTabs(scopeMode, activeWindowId), queryTabGroupsSafe()]);
  const participatingWindowIds = new Set<number>(rawTabs.map((t) => t.windowId));
  if (activeWindowId !== undefined) participatingWindowIds.add(activeWindowId);

  const tabGroupById = new Map<number, chrome.tabGroups.TabGroup>();
  const groupTitleById = new Map<number, string>();
  const existingManualGroups: ManualGroupTarget[] = [];
  const seenManualTitles = new Set<string>();

  for (const group of tabGroups) {
    tabGroupById.set(group.id, group);
    const title = group.title?.trim() ?? '';
    if (!title) continue;
    groupTitleById.set(group.id, title);
    const inScope = participatingWindowIds.size === 0 || participatingWindowIds.has(group.windowId);
    if (inScope && !seenManualTitles.has(title.toLowerCase())) {
      seenManualTitles.add(title.toLowerCase());
      existingManualGroups.push({ title, color: group.color, groupId: group.id, windowId: group.windowId });
    }
  }

  const catByKeyOrLabel = new Map<string, CategoryEntry>(
    enabledCategories.flatMap((c) => [[c.categoryKey.trim().toLowerCase(), c], [c.label.trim().toLowerCase(), c]]),
  );
  const allWindowTabsByWindow = new Map<number, StripNeighborTab[]>();
  const rawEligible: RawTabForSignals[] = [];
  let skippedProtectedCount = 0;

  for (const tab of [...rawTabs].sort((a, b) => a.windowId - b.windowId || a.index - b.index)) {
    if (isTabProtected(tab, policy)) { skippedProtectedCount += 1; continue; }
    if (!isGroupableUrl(tab.url) || typeof tab.id !== 'number') continue;
    const url = tab.url ?? '';
    const groupId = typeof tab.groupId === 'number' ? tab.groupId : noneGroupId;
    const stripList = allWindowTabsByWindow.get(tab.windowId) ?? [];
    stripList.push({ tabId: tab.id, index: tab.index, url, groupId });
    allWindowTabsByWindow.set(tab.windowId, stripList);
    if (scopeMode === 'organize_ungrouped' && groupId !== noneGroupId) continue;
    const sig = extractUrlSignals(url);
    const fallbackTitle = sig.subdomainHost
      ? `${sig.subdomainHost}${sig.pathStem === '/' ? '' : sig.pathStem}`
      : redactUrl(url).sanitizedUrl;
    rawEligible.push({ tabId: tab.id, windowId: tab.windowId, index: tab.index, url, title: tab.title?.trim() || fallbackTitle, groupId, openerTabId: tab.openerTabId });
  }

  const signals = buildFourSignalTabs(rawEligible, allWindowTabsByWindow, groupTitleById);
  const eligibleTabs: EligibleTabInfo[] = [];
  rawEligible.forEach((raw, idx) => {
    const signal = signals[idx];
    if (!signal) return;
    const urlSignals = extractUrlSignals(raw.url);
    const groupInfo = raw.groupId !== noneGroupId ? tabGroupById.get(raw.groupId) : undefined;
    const currentGroupTitle = groupInfo?.title?.trim() || null;
    const matchedCat = currentGroupTitle ? catByKeyOrLabel.get(currentGroupTitle.toLowerCase()) : undefined;
    eligibleTabs.push({
      tabId: raw.tabId, windowId: raw.windowId, index: raw.index, url: raw.url, title: raw.title,
      groupId: raw.groupId, openerTabId: raw.openerTabId, currentGroupTitle,
      currentGroupColor: groupInfo?.color ?? null, currentGroupKey: matchedCat?.categoryKey ?? null,
      isManualGroup: currentGroupTitle !== null && !matchedCat,
      subdomainHost: urlSignals.subdomainHost, pathStem: urlSignals.pathStem, registrableDomain: urlSignals.registrableDomain, signal,
    });
  });

  return { eligibleTabs, allWindowTabsByWindow, groupTitleById, existingManualGroups, skippedProtectedCount, tabGroups, tabGroupById, catByKeyOrLabel };
}

/** Collects filtered eligible tabs, window strip context, and existing tab groups. */
export async function collectOrganizeContext(
  scopeMode: ScopeMode, policy: ProtectedConfig, enabledCategories: CategoryEntry[], activeWindowId?: number,
): Promise<OrganizeContext> {
  const { eligibleTabs, allWindowTabsByWindow, groupTitleById, existingManualGroups, skippedProtectedCount } =
    await collectOrganizeState(scopeMode, policy, enabledCategories, activeWindowId);
  return { eligibleTabs, allWindowTabsByWindow, groupTitleById, existingManualGroups, skippedProtectedCount };
}

function planChromeMutations(plan: GroupingPlan, ctx: InternalContext, engine: 'ai' | 'local') {
  const manualByTitle = new Map(ctx.existingManualGroups.map((m) => [m.title.toLowerCase(), m]));
  const existingByWinTitle = new Map<number, Map<string, number>>();
  for (const g of ctx.tabGroups) {
    const title = g.title?.trim().toLowerCase();
    if (!title) continue;
    const winMap = existingByWinTitle.get(g.windowId) ?? new Map<string, number>();
    if (!winMap.has(title)) winMap.set(title, g.id);
    existingByWinTitle.set(g.windowId, winMap);
  }

  const moves: PlannedWindowMove[] = [];
  const undoRecords: UndoTabRecord[] = [];
  const provenancePatch: Record<string, ProvenanceEntry> = {};
  const nowIso = new Date().toISOString();

  for (const proposal of plan.groups) {
    const matchedCat = ctx.catByKeyOrLabel.get(proposal.categoryKey.toLowerCase()) ?? ctx.catByKeyOrLabel.get(proposal.title.toLowerCase());
    const color = pickGroupColor(proposal.categoryKey || proposal.title, matchedCat?.color, manualByTitle.get(proposal.title.toLowerCase())?.color);
    const proposalTabs: EligibleTabInfo[] = [];
    for (const idx of proposal.tabIndices) {
      const tab = ctx.eligibleTabs[idx];
      if (tab) proposalTabs.push(tab);
    }
    for (const [windowId, winTabs] of bucketBy(proposalTabs, (t) => t.windowId).entries()) {
      const existingGroupId = existingByWinTitle.get(windowId)?.get(proposal.title.trim().toLowerCase());
      const tabsToMove = existingGroupId !== undefined ? winTabs.filter((t) => t.groupId !== existingGroupId) : winTabs;
      const nonEmptyIds = toNonEmptyTabIds(tabsToMove.map((t) => t.tabId));
      if (!nonEmptyIds) continue;
      moves.push({ windowId, title: proposal.title, color, existingGroupId, tabIds: nonEmptyIds });
      for (const tab of tabsToMove) {
        provenancePatch[String(tab.tabId)] = {
          assignedBy: engine === 'ai' ? 'ai' : 'rule',
          assignedGroupKey: proposal.categoryKey,
          updatedAt: nowIso,
        };
        const prevGroup = tab.groupId !== getNoneGroupId() ? ctx.tabGroupById.get(tab.groupId) : undefined;
        undoRecords.push({
          windowId: tab.windowId, tabId: tab.tabId, index: tab.index, groupId: tab.groupId,
          title: prevGroup?.title ?? null, color: prevGroup?.color ?? null, collapsed: Boolean(prevGroup?.collapsed),
        });
      }
    }
  }
  return { moves, undoRecords, provenancePatch };
}

async function verifyPlannedMutations(
  moves: PlannedWindowMove[],
  undoRecords: UndoTabRecord[],
  liveGroups: chrome.tabGroups.TabGroup[],
  protectedPolicy: ProtectedConfig,
): Promise<{ moves: PlannedWindowMove[]; undoRecords: UndoTabRecord[]; groupedCount: number; newlyProtectedCount: number }> {
  const liveGroupById = new Map(liveGroups.map((g) => [g.id, g]));
  const tabCache = new Map<number, chrome.tabs.Tab | null>();
  const getLiveTab = async (tabId: number): Promise<chrome.tabs.Tab | null> => {
    if (tabCache.has(tabId)) return tabCache.get(tabId) ?? null;
    try {
      const live = await chrome.tabs.get(tabId);
      tabCache.set(tabId, live);
      return live;
    } catch {
      tabCache.set(tabId, null);
      return null;
    }
  };

  const verifiedMoves: PlannedWindowMove[] = [];
  const verifiedTabIds = new Set<number>();
  const protectedTabIds = new Set<number>();
  let groupedCount = 0;

  for (const move of moves) {
    const liveExistingGroupId = move.existingGroupId !== undefined && liveGroupById.has(move.existingGroupId)
      ? move.existingGroupId
      : undefined;
    const validIds: number[] = [];
    for (const tabId of move.tabIds) {
      const liveTab = await getLiveTab(tabId);
      if (!liveTab || liveTab.windowId !== move.windowId) continue;
      if (isTabProtected(liveTab, protectedPolicy)) { protectedTabIds.add(tabId); continue; }
      if (!isGroupableUrl(liveTab.url)) continue;
      if (liveExistingGroupId !== undefined && liveTab.groupId === liveExistingGroupId) continue;
      validIds.push(tabId);
      verifiedTabIds.add(tabId);
    }
    const nonEmptyIds = toNonEmptyTabIds(validIds);
    if (!nonEmptyIds) continue;
    groupedCount += nonEmptyIds.length;
    verifiedMoves.push({ ...move, existingGroupId: liveExistingGroupId, tabIds: nonEmptyIds });
  }

  const noneGroupId = getNoneGroupId();
  const verifiedUndoRecords: UndoTabRecord[] = [];
  for (const rec of undoRecords) {
    if (!verifiedTabIds.has(rec.tabId)) continue;
    const liveTab = tabCache.get(rec.tabId);
    if (!liveTab) continue;
    const liveGroupId = typeof liveTab.groupId === 'number' ? liveTab.groupId : noneGroupId;
    const livePrevGroup = liveGroupId !== noneGroupId ? liveGroupById.get(liveGroupId) : undefined;
    verifiedUndoRecords.push({
      windowId: liveTab.windowId,
      tabId: rec.tabId,
      index: typeof liveTab.index === 'number' ? liveTab.index : rec.index,
      groupId: liveGroupId,
      title: livePrevGroup?.title ?? null,
      color: livePrevGroup?.color ?? null,
      collapsed: Boolean(livePrevGroup?.collapsed),
    });
  }

  return { moves: verifiedMoves, undoRecords: verifiedUndoRecords, groupedCount, newlyProtectedCount: protectedTabIds.size };
}

async function applyPlannedMoves(moves: PlannedWindowMove[], provenancePatch: Record<string, ProvenanceEntry>): Promise<number> {
  let newGroupsCreated = 0;
  const createdByWinTitle = new Map<string, number>();
  const appliedProvenance: Record<string, ProvenanceEntry> = {};

  try {
    for (const move of moves) {
      const cacheKey = `${move.windowId}::${move.title.trim().toLowerCase()}`;
      const targetGroupId = move.existingGroupId ?? createdByWinTitle.get(cacheKey);
      if (targetGroupId !== undefined) {
        await chrome.tabs.group({ groupId: targetGroupId, tabIds: move.tabIds });
      } else {
        const createdId = await chrome.tabs.group({ tabIds: move.tabIds, createProperties: { windowId: move.windowId } });
        createdByWinTitle.set(cacheKey, createdId);
        newGroupsCreated += 1;
        await chrome.tabGroups.update(createdId, { title: move.title, color: move.color });
      }
      for (const tabId of move.tabIds) {
        const entry = provenancePatch[String(tabId)];
        if (entry) appliedProvenance[String(tabId)] = entry;
      }
    }
  } finally {
    if (Object.keys(appliedProvenance).length > 0) await setProvenanceEntries(appliedProvenance);
  }
  return newGroupsCreated;
}

/** Runs on-demand tab grouping/cleaning via Gemini (with instant local fallback) and records Undo. */
export async function runOrganize(options?: {
  scopeMode?: ScopeMode; freedomMode?: FreedomMode; activeWindowId?: number; fetchImpl?: typeof fetch;
}): Promise<OrganizeRunResult> {
  const [taxonomy, secrets, modelCache, preferences] = await Promise.all([getTaxonomy(), getSecrets(), getModelCache(), getPreferences()]);
  const scopeMode = options?.scopeMode ?? preferences.scopeMode;
  const freedomMode = options?.freedomMode ?? preferences.freedomMode;
  await logStep(`Scanning tabs (${scopeMode}, ${freedomMode})...`);
  const tabCategoryKeys = getScopedCategoryKeys(taxonomy, 'tabs');
  const enabledCategories = taxonomy.categories.filter((c) => c.enabled && c.appliesToTabs !== false && tabCategoryKeys.has(resolveCategoryKeyAlias(c.categoryKey)));
  const ctx = await collectOrganizeState(scopeMode, taxonomy.protectedTabs, enabledCategories, options?.activeWindowId);

  if (ctx.eligibleTabs.length === 0) {
    const emptyReason = scopeMode === 'organize_ungrouped' ? 'No ungrouped tabs to organize.' : 'No eligible tabs to clean.';
    await logStep(emptyReason);
    return {
      engine: 'local', scopeMode, freedomMode, groupedCount: 0, skippedProtectedCount: ctx.skippedProtectedCount,
      unchangedCount: 0, newGroupsCreated: 0, emptyReason,
    };
  }
  await logStep(`Found ${ctx.eligibleTabs.length} eligible tabs (${ctx.skippedProtectedCount} protected untouched).`);

  const input: GroupPlanInput = {
    mode: 'group', scopeMode, freedomMode, parentCategoryKey: null,
    categories: enabledCategories.map(({ categoryKey, label, description, excludeHints }) => ({ categoryKey, label, description, excludeHints })),
    existingManualGroups: ctx.existingManualGroups.map(({ title, color }) => ({ title, color })),
    recentCorrections: [], tabs: ctx.eligibleTabs.map((t) => t.signal),
  };

  const apiKey = secrets.geminiApiKey?.trim() ?? '';
  const savedModel = secrets.geminiModel?.trim() ?? '';
  const cachedModels = modelCache?.models ?? [];
  const usableSaved = Boolean(savedModel && isUsableGeminiTextModel(savedModel)
    && (cachedModels.length === 0 || cachedModels.some((m) => m.id === savedModel)));
  const modelId = usableSaved ? savedModel : (cachedModels[0]?.id ?? DEFAULT_GEMINI_MODEL);
  let engine: 'ai' | 'local' = 'local';
  let fallbackReason: string | undefined;
  let modelUsed: string | undefined;
  const initialThinking = getPreferredThinkingLevel(modelId);
  let activeThinking: GeminiThinkingLevel = initialThinking;
  let elapsedMs: number | undefined;
  let plan: GroupingPlan;
  if (apiKey) {
    const startedAt = Date.now();
    await logStep(`Calling ${modelId} (thinking: ${initialThinking}, ${freedomMode})...`);
    try {
      plan = await requestGroupingPlan(apiKey, modelId, input, options?.fetchImpl, {
        tabWindowIds: ctx.eligibleTabs.map((t) => t.windowId),
        onThinkingRetry: (reason, fallbackLevel) => { activeThinking = fallbackLevel; void logStep(`HTTP 400 on MINIMAL — retrying ${fallbackLevel} (${redactSecret(reason, apiKey)}).`, 'warning'); },
        onSchemaRetry: (reason) => { void logStep(`HTTP 400 on schema — retrying plain JSON (${redactSecret(reason, apiKey)}).`, 'warning'); },
        onComplete: (meta) => { activeThinking = meta.thinkingLevel; elapsedMs = meta.elapsedMs; },
      });
      engine = 'ai';
      modelUsed = modelId;
      const tookMs = elapsedMs ?? (Date.now() - startedAt);
      elapsedMs = tookMs;
      await logStep(`${modelId} (thinking: ${activeThinking}) returned ${plan.groups.length} groups in ${tookMs} ms.`, 'success');
    } catch (error) {
      const rawReason = error instanceof GeminiError ? error.message : 'Gemini grouping unavailable.';
      fallbackReason = redactSecret(rawReason, apiKey);
      await logStep(`${fallbackReason} Falling back to local rules.`, 'warning');
      plan = buildLocalGroupPlan(input, ctx.eligibleTabs, enabledCategories);
    }
  } else {
    fallbackReason = 'No Gemini API key saved — used local domain rules.';
    await logStep('No Gemini API key saved — using local domain rules.', 'warning');
    plan = buildLocalGroupPlan(input, ctx.eligibleTabs, enabledCategories);
  }

  const finalPlan = applyCurrentGroupGravity(ctx.eligibleTabs, plan, scopeMode, enabledCategories);
  const lockToken = await acquireMutationLock();
  if (!lockToken) {
    await logStep('Another tab operation is already in progress.', 'warning');
    return {
      engine, scopeMode, freedomMode, groupedCount: 0, skippedProtectedCount: ctx.skippedProtectedCount,
      unchangedCount: ctx.eligibleTabs.length, newGroupsCreated: 0,
      fallbackReason: 'Another tab operation is already in progress. Try again in a moment.',
      ...(modelUsed ? { modelUsed, thinkingLevel: activeThinking, elapsedMs } : {}),
    };
  }

  try {
    const [previousProvenance, latestTaxonomy, liveGroups] = await Promise.all([getProvenance(), getTaxonomy(), queryTabGroupsSafe()]);
    const planned = planChromeMutations(finalPlan, ctx, engine);
    const verified = await verifyPlannedMutations(planned.moves, planned.undoRecords, liveGroups, latestTaxonomy.protectedTabs);
    if (verified.undoRecords.length > 0) await pushUndoSnapshot({ kind: 'wave1-group', createdAt: new Date().toISOString(), tabs: verified.undoRecords, previousProvenance });
    const newGroupsCreated = await applyPlannedMoves(verified.moves, planned.provenancePatch);
    await logStep(verified.groupedCount > 0 ? `Applied ${verified.groupedCount} tab moves (${newGroupsCreated} new groups).` : 'All eligible tabs already organized.', 'success');
    return {
      engine, scopeMode, freedomMode, groupedCount: verified.groupedCount,
      skippedProtectedCount: ctx.skippedProtectedCount + verified.newlyProtectedCount,
      unchangedCount: ctx.eligibleTabs.length - verified.groupedCount, newGroupsCreated,
      ...(fallbackReason ? { fallbackReason } : {}), ...(modelUsed ? { modelUsed, thinkingLevel: activeThinking, elapsedMs } : {}),
    };
  } finally {
    await releaseMutationLock(lockToken);
  }
}

async function filterLiveTabIds(tabIds: readonly number[]): Promise<{ liveIds: [number, ...number[]] | null; closedIds: number[] }> {
  const live: number[] = [];
  const closedIds: number[] = [];
  for (const id of tabIds) {
    try { await chrome.tabs.get(id); live.push(id); } catch { closedIds.push(id); }
  }
  return { liveIds: toNonEmptyTabIds(live), closedIds };
}

async function restoreGroupBucket(bucket: UndoTabRecord[], skippedClosedIds: Set<number>): Promise<void> {
  const sample = bucket[0];
  const tabIds = toNonEmptyTabIds(bucket.map((r) => r.tabId).filter((id) => !skippedClosedIds.has(id)));
  if (!sample || !tabIds) return;
  const groupInto = async (ids: [number, ...number[]]): Promise<number> => {
    let targetId: number | undefined;
    try {
      const existing = await chrome.tabGroups.get(sample.groupId);
      if (existing.windowId === sample.windowId) targetId = existing.id;
    } catch { /* group vanished */ }
    return targetId !== undefined
      ? chrome.tabs.group({ groupId: targetId, tabIds: ids })
      : chrome.tabs.group({ tabIds: ids, createProperties: { windowId: sample.windowId } });
  };
  let groupedId: number | undefined;
  try {
    groupedId = await groupInto(tabIds);
  } catch {
    const { liveIds, closedIds } = await filterLiveTabIds(tabIds);
    closedIds.forEach((id) => skippedClosedIds.add(id));
    if (!liveIds) return;
    try { groupedId = await groupInto(liveIds); } catch { groupedId = undefined; }
  }
  if (groupedId !== undefined) {
    try { await chrome.tabGroups.update(groupedId, { title: sample.title ?? '', color: sample.color ?? 'grey', collapsed: sample.collapsed }); } catch { /* ignore */ }
  }
}

async function restoreGroupsAndIndices(
  liveRecords: UndoTabRecord[],
  noneGroupId: number,
): Promise<{ restoredTabs: number; skippedDuringRestore: number }> {
  const skippedClosedIds = new Set<number>();
  const toUngroupIds = toNonEmptyTabIds(liveRecords.filter((r) => r.groupId === noneGroupId).map((r) => r.tabId));
  if (toUngroupIds) {
    try { await chrome.tabs.ungroup(toUngroupIds); } catch {
      const { liveIds, closedIds } = await filterLiveTabIds(toUngroupIds);
      closedIds.forEach((id) => skippedClosedIds.add(id));
      if (liveIds) { try { await chrome.tabs.ungroup(liveIds); } catch { /* ignore vanished tabs/window */ } }
    }
  }
  for (const bucket of bucketBy(liveRecords.filter((r) => r.groupId !== noneGroupId), (r) => `${r.windowId}:${r.groupId}`).values()) {
    await restoreGroupBucket(bucket, skippedClosedIds);
  }
  for (const winRecords of bucketBy(liveRecords, (r) => r.windowId).values()) {
    winRecords.sort((a, b) => a.index - b.index);
    for (const rec of winRecords) {
      if (skippedClosedIds.has(rec.tabId)) continue;
      try { await chrome.tabs.move(rec.tabId, { windowId: rec.windowId, index: rec.index }); } catch {
        try { await chrome.tabs.get(rec.tabId); } catch { skippedClosedIds.add(rec.tabId); }
      }
    }
  }
  return { restoredTabs: liveRecords.filter((r) => !skippedClosedIds.has(r.tabId)).length, skippedDuringRestore: skippedClosedIds.size };
}

/** Reverses the most recent organize/clean batch using the session Undo ring buffer. */
export async function undoLastGrouping(heldLockToken?: string): Promise<{ restoredTabs: number; remainingSteps: number; skippedClosedTabs: number }> {
  const lockToken = heldLockToken ?? await acquireMutationLock();
  if (!lockToken) {
    await logStep('Undo skipped — another tab operation is in progress.', 'warning');
    return { restoredTabs: 0, remainingSteps: (await peekUndoStack()).length, skippedClosedTabs: 0 };
  }
  try {
    const stack = await peekUndoStack();
    const snapshot = stack[stack.length - 1] ?? null;
    if (!snapshot) {
      await logStep('Nothing to undo.');
      return { restoredTabs: 0, remainingSteps: 0, skippedClosedTabs: 0 };
    }
    if (snapshot.kind !== 'wave1-group') return { restoredTabs: 0, remainingSteps: stack.length, skippedClosedTabs: 0 };
    await logStep('Undoing last grouping...');
    const { closedIds } = await filterLiveTabIds(snapshot.tabs.map((r) => r.tabId));
    const closedSet = new Set(closedIds);
    const liveRecords = snapshot.tabs.filter((r) => !closedSet.has(r.tabId));
    const { restoredTabs, skippedDuringRestore } = await restoreGroupsAndIndices(liveRecords, getNoneGroupId());
    await popUndoSnapshot();
    await replaceProvenance(snapshot.previousProvenance);
    const remainingSteps = (await peekUndoStack()).length;
    const skippedClosedTabs = closedIds.length + skippedDuringRestore;
    await logStep(`Undo restored ${restoredTabs} tabs (${skippedClosedTabs} closed skipped, ${remainingSteps} left).`, restoredTabs > 0 ? 'success' : 'info');
    return { restoredTabs, remainingSteps, skippedClosedTabs };
  } finally {
    if (!heldLockToken) await releaseMutationLock(lockToken);
  }
}

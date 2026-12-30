import { TAB_GROUP_COLORS, WAVE7_HIERARCHY } from '../config/constants';
import type { ActivityTone, TabGroupColor, Wave7Response } from '../models/types';
import type { CategorySplitSuggestion, OnboardingAiDecision, OnboardingHistoryDomainCount, OnboardingProposedCategory, OnboardingProposedRule, OnboardingSource, SplitSuggestionSurface, Wave7AppliedCounts } from '../models/wave7Types';
import { redactSecret } from '../ai/geminiAdapter';
import { consolidateOnboardingFoldersWithAi } from '../ai/onboardingAiConsolidator';
import { appendActivity } from '../storage/activityLog';
import { listDomainRules, normalizeRuleDomain, pinDomainRule, readCustomHubsSafe } from '../storage/domainRuleStore';
import { isPlainObject } from '../storage/envelope';
import { getSecrets, getTaxonomy, mutateTaxonomy } from '../storage/localStore';
import { migrateTaxonomyForWave7, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { getVirtualTree } from '../storage/virtualTreeStore';
import { dismissSplitSuggestion, getWave7PanelSnapshot, getWave7State, markOnboardingTuned, promoteCategorySplit, setOnboardingBannerDismissed, updateCategoryScopes, updateHierarchyPrefs } from '../storage/wave7Store';
import { scrubSecretsFromText } from '../utils/urlUtils';
import { parseReqStr } from './messageValidators';
import { analyzeBrowserForOnboarding, extractUnmatchedFolderCandidates, mergeOnboardingSelectionIntoTaxonomy } from './onboardingAnalyzer';

const CTRL_RE = /[\x00-\x1f\x7f]/, WS_CTRL_RE = /[\s\x00-\x1f\x7f]/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const COLORS = new Set<TabGroupColor>(TAB_GROUP_COLORS);
const SOURCES = new Set<OnboardingSource>(['bookmarks', 'tabs', 'tabGroups', 'history']);
const SURFACES = new Set<SplitSuggestionSurface>(['tabs', 'bookmarks', 'onboarding']);
const WAVE7_TYPES = new Set(['tmto:getWave7State', 'tmto:setCategoryScopes', 'tmto:setHierarchyPrefs', 'tmto:promoteSplit', 'tmto:dismissSplit', 'tmto:runOnboardingScan', 'tmto:applyOnboarding', 'tmto:dismissOnboardingBanner']);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isFin = (v: unknown, min = 0, max = Infinity): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isIntIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const fail = (error: string): Wave7Response => ({ ok: false, error });
const okSnap = async (extra?: Omit<Wave7Response, 'ok' | 'snapshot'>): Promise<Wave7Response> => ({ ok: true, snapshot: await getWave7PanelSnapshot(), ...extra });
const safeLog = async (msg: string, tone: ActivityTone = 'info'): Promise<void> => { try { await appendActivity(msg, tone); } catch { /* ignore */ } };
const parseSafeStr = (v: unknown, maxLen: number, allowSpaces: boolean): string | undefined => {
  const s = parseReqStr(v);
  return s && s.length <= maxLen && !(allowSpaces ? CTRL_RE : WS_CTRL_RE).test(s) && !FORBIDDEN_KEYS.has(s.toLowerCase()) ? s : undefined;
};
const parseCategoryKey = (v: unknown): string | undefined => parseSafeStr(v, 64, false);
const parseReason = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= 240 && !CTRL_RE.test(v) ? v.trim() : undefined);

async function sanitizeError(error: unknown): Promise<string> {
  let secret: string | undefined;
  try { secret = (await getSecrets()).geminiApiKey?.trim(); } catch { /* ignore */ }
  const raw = error instanceof Error && error.message.trim() ? error.message : 'Background operation failed.';
  return scrubSecretsFromText(redactSecret(raw, secret));
}

async function runSafeOp(fn: () => Promise<Wave7Response>): Promise<Wave7Response> {
  try { return await fn(); } catch (error) {
    const message = await sanitizeError(error);
    await safeLog(message, 'error');
    return fail(message);
  }
}

function hasForbiddenKeys(value: unknown, depth = 0): boolean {
  if (depth > 10) return true;
  if (Array.isArray(value)) return value.some((item) => hasForbiddenKeys(item, depth + 1));
  if (typeof value !== 'object' || value === null) return false;
  if (!isPlainObject(value)) return true;
  return Object.getOwnPropertyNames(value).some((k) => FORBIDDEN_KEYS.has(k) || hasForbiddenKeys(value[k], depth + 1));
}

function sanitizeDomainOnly(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || WS_CTRL_RE.test(trimmed)) return null;
  if (trimmed.includes('://')) return normalizeRuleDomain(trimmed);
  const hostPart = trimmed.split(/[/?#]/, 1)[0] ?? '';
  if (!hostPart || hostPart.includes('@')) return null;
  try { return normalizeRuleDomain(new URL(`http://${hostPart}`).hostname); } catch { return null; }
}

function parseMappedList<T>(raw: unknown, maxItems: number, mapFn: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(raw) || raw.length > maxItems) return undefined;
  const out: T[] = [];
  for (const item of raw) { const parsed = mapFn(item); if (parsed === undefined) return undefined; out.push(parsed); }
  return out;
}
const parseDomainList = (raw: unknown, maxItems: number): string[] | undefined => {
  const list = parseMappedList(raw, maxItems, (x) => sanitizeDomainOnly(x) ?? undefined);
  return list ? [...new Set(list)] : undefined;
};

function parseSplitSuggestion(raw: unknown): CategorySplitSuggestion | undefined {
  if (!isPlainObject(raw)) return undefined;
  const id = parseSafeStr(raw.id, 128, false), parentCategoryKey = parseCategoryKey(raw.parentCategoryKey);
  const parentCategoryLabel = parseSafeStr(raw.parentCategoryLabel, 80, true), subcategoryLabel = parseSafeStr(raw.subcategoryLabel, 80, true);
  const proposedCategoryKey = parseCategoryKey(raw.proposedCategoryKey), matchingDomains = parseDomainList(raw.matchingDomains, 50);
  const reason = parseReason(raw.reason);
  const tabIds = raw.matchingTabIds === undefined ? undefined : parseMappedList(raw.matchingTabIds, 200, (n) => (isIntIn(n, 1, 1e9) ? n : undefined));
  const bmIds = raw.matchingBookmarkIds === undefined ? undefined : parseMappedList(raw.matchingBookmarkIds, 200, (s) => parseSafeStr(s, 64, false));
  if (!id || !parentCategoryKey || !parentCategoryLabel || !subcategoryLabel || !proposedCategoryKey || !matchingDomains || reason === undefined
    || (raw.matchingTabIds !== undefined && !tabIds) || (raw.matchingBookmarkIds !== undefined && !bmIds)
    || !SURFACES.has(raw.surface as SplitSuggestionSurface) || !COLORS.has(raw.proposedColor as TabGroupColor)
    || !isBool(raw.corroboratedByBookmarkFolder) || !isBool(raw.appliesToTabs) || !isBool(raw.appliesToBookmarks)
    || ![raw.itemCount, raw.parentTotalCount, raw.shareOfTotal, raw.shareOfParent, raw.observedSessions].every((n) => isFin(n))
  ) return undefined;
  return {
    id, surface: raw.surface as SplitSuggestionSurface, parentCategoryKey, parentCategoryLabel, subcategoryLabel, proposedCategoryKey,
    proposedColor: raw.proposedColor as TabGroupColor, itemCount: raw.itemCount as number, parentTotalCount: raw.parentTotalCount as number,
    shareOfTotal: raw.shareOfTotal as number, shareOfParent: raw.shareOfParent as number, observedSessions: raw.observedSessions as number,
    corroboratedByBookmarkFolder: raw.corroboratedByBookmarkFolder, matchingDomains, appliesToTabs: raw.appliesToTabs,
    appliesToBookmarks: raw.appliesToBookmarks, reason, ...(tabIds ? { matchingTabIds: tabIds } : {}), ...(bmIds ? { matchingBookmarkIds: bmIds } : {}),
  };
}

function parseProposedCategory(raw: unknown): OnboardingProposedCategory | undefined {
  if (!isPlainObject(raw)) return undefined;
  const key = parseCategoryKey(raw.key), label = parseSafeStr(raw.label, 80, true);
  const sampleDomains = parseDomainList(raw.sampleDomains, 20), reason = parseReason(raw.reason);
  const adoption = raw.adoptionOfExistingKey === undefined ? undefined : parseCategoryKey(raw.adoptionOfExistingKey);
  if (!key || !label || !sampleDomains || reason === undefined || (raw.adoptionOfExistingKey !== undefined && !adoption)
    || !COLORS.has(raw.color as TabGroupColor) || (raw.source !== 'split' && !SOURCES.has(raw.source as OnboardingSource))
    || !isBool(raw.appliesToTabs) || !isBool(raw.appliesToBookmarks) || !isFin(raw.itemCount)
    || (raw.selected !== undefined && !isBool(raw.selected))
  ) return undefined;
  return {
    key, label, color: raw.color as TabGroupColor, appliesToTabs: raw.appliesToTabs, appliesToBookmarks: raw.appliesToBookmarks,
    reason, source: raw.source as OnboardingSource | 'split', itemCount: raw.itemCount, sampleDomains,
    ...(adoption ? { adoptionOfExistingKey: adoption } : {}),
    ...(isBool(raw.selected) ? { selected: raw.selected } : {}),
  };
}

function parseProposedRule(raw: unknown): OnboardingProposedRule | undefined {
  if (!isPlainObject(raw)) return undefined;
  const domain = sanitizeDomainOnly(raw.domain), categoryKey = parseCategoryKey(raw.categoryKey);
  const categoryLabel = parseSafeStr(raw.categoryLabel, 80, true), reason = parseReason(raw.reason);
  if (!domain || !categoryKey || !categoryLabel || reason === undefined || !SOURCES.has(raw.source as OnboardingSource)
    || !isFin(raw.confidence, 0, 1) || (raw.isMultiTopic !== undefined && !isBool(raw.isMultiTopic))) return undefined;
  return { domain, categoryKey, categoryLabel, confidence: raw.confidence, reason, source: raw.source as OnboardingSource, ...(raw.isMultiTopic !== undefined ? { isMultiTopic: raw.isMultiTopic } : {}) };
}

function parseHistoryCounts(raw: unknown): OnboardingHistoryDomainCount[] | undefined {
  if (raw === undefined) return [];
  const entries = parseMappedList(raw, 200, (e) => {
    if (!isPlainObject(e)) return undefined;
    const domain = sanitizeDomainOnly(e.domain);
    return domain && isFin(e.visitCount, 1) ? { domain, visitCount: Math.round(e.visitCount) } : undefined;
  });
  if (!entries) return undefined;
  const totals = new Map<string, number>();
  for (const e of entries) totals.set(e.domain, (totals.get(e.domain) ?? 0) + e.visitCount);
  return [...totals.entries()].slice(0, 40).map(([domain, visitCount]) => ({ domain, visitCount }));
}

function dedupeSplits(splits: readonly CategorySplitSuggestion[]): CategorySplitSuggestion[] {
  const seenIds = new Set<string>(), seenKeys = new Set<string>(), out: CategorySplitSuggestion[] = [];
  for (const split of splits) {
    const idKey = split.id.trim(), rawKey = split.proposedCategoryKey.trim().toLowerCase();
    const canonicalKey = resolveCategoryKeyAlias(rawKey).toLowerCase();
    if (seenIds.has(idKey) || seenKeys.has(rawKey) || seenKeys.has(canonicalKey)) continue;
    seenIds.add(idKey); seenKeys.add(rawKey); seenKeys.add(canonicalKey);
    out.push(split);
  }
  return out;
}

async function readGeminiSecret(): Promise<string | undefined> {
  try { return (await getSecrets()).geminiApiKey?.trim() || undefined; } catch { return undefined; }
}

function extractVirtualTreeExclusions(virtualTree: Awaited<ReturnType<typeof getVirtualTree>>): {
  trackedMobileGroupIds: Set<number>;
  existingSubgroupLabels: Set<string>;
} {
  const trackedMobileGroupIds = new Set<number>();
  const existingSubgroupLabels = new Set<string>();
  for (const winState of Object.values(virtualTree.windows)) {
    for (const gid of Object.values(winState.mobileGroups ?? {})) {
      if (typeof gid === 'number' && Number.isInteger(gid) && gid >= 0) trackedMobileGroupIds.add(gid);
    }
    for (const sg of Object.values(winState.subgroups ?? {})) {
      const label = sg.title.trim().toLowerCase();
      if (label) existingSubgroupLabels.add(label);
    }
  }
  return { trackedMobileGroupIds, existingSubgroupLabels };
}

async function handleRunOnboardingScan(msg: Record<string, unknown>): Promise<Wave7Response> {
  const historyCounts = parseHistoryCounts(msg.historyCounts);
  if (!historyCounts || (msg.historyRevoked !== undefined && !isBool(msg.historyRevoked))) return fail('Invalid runOnboardingScan parameters.');
  const historyRevoked = Boolean(msg.historyRevoked);
  return runSafeOp(async () => {
    const getBm = (): Promise<chrome.bookmarks.BookmarkTreeNode[]> => (typeof chrome !== 'undefined' && chrome.bookmarks?.getTree ? chrome.bookmarks.getTree() : Promise.resolve([]));
    const getTabs = (): Promise<chrome.tabs.Tab[]> => (typeof chrome !== 'undefined' && chrome.tabs?.query ? chrome.tabs.query({}) : Promise.resolve([]));
    const getGroups = (): Promise<chrome.tabGroups.TabGroup[]> => (typeof chrome !== 'undefined' && chrome.tabGroups?.query ? chrome.tabGroups.query({}) : Promise.resolve([]));
    const [rawTax, wave7State, customHubs, virtualTree, geminiApiKey, browserResults] = await Promise.all([
      getTaxonomy(), getWave7State(), readCustomHubsSafe(), getVirtualTree(), readGeminiSecret(), Promise.allSettled([getBm(), getTabs(), getGroups()]),
    ]);
    const [bmRes, tabRes, grpRes] = browserResults;
    const warnings: string[] = [];
    if (bmRes.status === 'rejected') warnings.push('Bookmarks could not be read during onboarding scan.');
    if (tabRes.status === 'rejected') warnings.push('Open tabs could not be queried during onboarding scan.');
    if (grpRes.status === 'rejected') warnings.push('Chrome tab groups could not be queried during onboarding scan.');
    const bookmarkTree = bmRes.status === 'fulfilled' ? bmRes.value : [];
    const openTabs = tabRes.status === 'fulfilled' ? tabRes.value : [];
    const tabGroups = grpRes.status === 'fulfilled' ? grpRes.value : [];
    const taxonomy = migrateTaxonomyForWave7(rawTax).taxonomy;
    const existingDomains = new Set((await listDomainRules(taxonomy, 'any')).map((r) => r.domain));
    const { trackedMobileGroupIds, existingSubgroupLabels } = extractVirtualTreeExclusions(virtualTree);
    const unmatchedFolders = extractUnmatchedFolderCandidates({ taxonomy, bookmarkTree, customHubs });

    let aiDecisions: OnboardingAiDecision[] | undefined;
    let aiConsolidated = false;
    if (geminiApiKey && unmatchedFolders.length > 0) {
      const aiResult = await consolidateOnboardingFoldersWithAi({
        apiKey: geminiApiKey,
        existingCategories: taxonomy.categories.map((c) => ({ categoryKey: c.categoryKey, label: c.label })),
        unmatchedFolders,
      });
      if (aiResult.usedAi && aiResult.decisions.length > 0) {
        aiDecisions = aiResult.decisions;
        aiConsolidated = true;
      }
    }

    const scanResult = analyzeBrowserForOnboarding({
      taxonomy, existingDomains, bookmarkTree, openTabs, tabGroups, historyCounts,
      historyScanned: historyCounts.length > 0 || historyRevoked, historyRevoked,
      persistenceBySliceKey: wave7State.persistence, customHubs, trackedMobileGroupIds, existingSubgroupLabels,
      ...(aiDecisions ? { aiConsolidationDecisions: aiDecisions, aiConsolidated } : {}),
    });
    return okSnap({ scanResult: { ...scanResult, warnings: [...warnings, ...scanResult.warnings] } });
  });
}

async function handleApplyOnboarding(msg: Record<string, unknown>): Promise<Wave7Response> {
  if (!isPlainObject(msg.selection)) return fail('Invalid applyOnboarding selection.');
  const categories = parseMappedList(msg.selection.categories, WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES, parseProposedCategory);
  const rules = parseMappedList(msg.selection.rules, 40, parseProposedRule);
  const promoteSplits = parseMappedList(msg.selection.promoteSplits, WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES, parseSplitSuggestion);
  if (!categories || !rules || !promoteSplits) return fail('Invalid applyOnboarding selection.');
  const uniqueSplits = dedupeSplits(promoteSplits);
  return runSafeOp(async () => {
    let mergedApplied: Wave7AppliedCounts = { categoriesAdded: 0, rulesAdded: 0, splitsPromoted: 0 };
    await mutateTaxonomy((current) => {
      const migrated = migrateTaxonomyForWave7(current).taxonomy;
      const merged = mergeOnboardingSelectionIntoTaxonomy(migrated, { categories, rules, promoteSplits: [] });
      mergedApplied = merged.applied;
      return merged.taxonomy;
    });
    let splitsPromoted = 0, splitRules = 0, pinnedRules = 0;
    const splitErrors: string[] = [], capWarnings: string[] = [];
    for (const split of uniqueSplits) {
      try {
        const res = await promoteCategorySplit(split);
        if (!res.alreadyPromoted) splitsPromoted += 1;
        splitRules += res.migratedRules;
      } catch (error) {
        const errMsg = await sanitizeError(error);
        if (/category cap \(\d+\) reached|maximum taxonomy categories \(\d+\) reached/i.test(errMsg)) capWarnings.push(errMsg);
        else splitErrors.push(errMsg);
      }
    }
    const latestTax = migrateTaxonomyForWave7(await getTaxonomy()).taxonomy;
    for (const rule of rules) {
      const targetKey = resolveCategoryKeyAlias(rule.categoryKey).toLowerCase();
      const target = latestTax.categories.find((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === targetKey || c.label.trim().toLowerCase() === rule.categoryLabel.trim().toLowerCase());
      if (target) try { if ((await pinDomainRule(rule.domain, target.categoryKey, latestTax)).ok) pinnedRules += 1; } catch { /* cap */ }
    }
    await markOnboardingTuned();
    const applied: Wave7AppliedCounts = { categoriesAdded: mergedApplied.categoriesAdded, rulesAdded: Math.max(mergedApplied.rulesAdded, pinnedRules) + splitRules, splitsPromoted };
    if (splitErrors.length > 0) {
      const errorText = splitErrors.join(' ');
      await safeLog(`Applied onboarding setup with split warning(s): ${errorText}`, 'warning');
      return { ok: false, error: errorText, snapshot: await getWave7PanelSnapshot(), applied };
    }
    if (capWarnings.length > 0) {
      await safeLog(`Applied onboarding setup (${applied.categoriesAdded} category(s), ${applied.rulesAdded} rule(s), ${applied.splitsPromoted} split(s); ${capWarnings[0]}).`, 'warning');
      return okSnap({ applied });
    }
    await safeLog(`Applied onboarding setup (${applied.categoriesAdded} category(s), ${applied.rulesAdded} rule(s), ${applied.splitsPromoted} split(s)).`, 'success');
    return okSnap({ applied });
  });
}

async function dispatchWave7Message(msg: Record<string, unknown>, type: string): Promise<Wave7Response> {
  if (type === 'tmto:getWave7State') return runSafeOp(() => okSnap());
  if (type === 'tmto:dismissOnboardingBanner') return runSafeOp(async () => { await setOnboardingBannerDismissed(true); return okSnap(); });
  if (type === 'tmto:setCategoryScopes') {
    const categoryKey = parseCategoryKey(msg.categoryKey);
    if (!categoryKey || !isBool(msg.appliesToTabs) || !isBool(msg.appliesToBookmarks)) return fail('Invalid setCategoryScopes parameters.');
    const { appliesToTabs, appliesToBookmarks } = msg;
    return runSafeOp(async () => {
      const tax = await updateCategoryScopes(categoryKey, appliesToTabs, appliesToBookmarks);
      const cat = tax.categories.find((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === resolveCategoryKeyAlias(categoryKey).toLowerCase());
      const updatedCategoryKey = cat?.categoryKey ?? resolveCategoryKeyAlias(categoryKey);
      await safeLog(`Updated "${cat?.label ?? updatedCategoryKey}" scopes (Tabs: ${appliesToTabs ? 'on' : 'off'}, Bookmarks: ${appliesToBookmarks ? 'on' : 'off'}).`, 'info');
      return okSnap({ updatedCategoryKey });
    });
  }
  if (type === 'tmto:setHierarchyPrefs') {
    const { liveTabsMaxDepth, bookmarksMaxDepth, minSubgroupItems } = msg;
    const okLive = liveTabsMaxDepth === undefined || liveTabsMaxDepth === 1 || liveTabsMaxDepth === 2;
    const okBm = bookmarksMaxDepth === undefined || bookmarksMaxDepth === 1 || bookmarksMaxDepth === 2 || bookmarksMaxDepth === 3;
    const okMin = minSubgroupItems === undefined || isIntIn(minSubgroupItems, WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR, WAVE7_HIERARCHY.MIN_SUBGROUP_MAX);
    if ((liveTabsMaxDepth === undefined && bookmarksMaxDepth === undefined && minSubgroupItems === undefined) || !okLive || !okBm || !okMin) return fail('Invalid setHierarchyPrefs parameters.');
    return runSafeOp(async () => {
      await updateHierarchyPrefs({ ...(liveTabsMaxDepth !== undefined ? { liveTabsMaxDepth } : {}), ...(bookmarksMaxDepth !== undefined ? { bookmarksMaxDepth } : {}), ...(minSubgroupItems !== undefined ? { minSubgroupItems } : {}) });
      return okSnap();
    });
  }
  if (type === 'tmto:promoteSplit') {
    const suggestion = parseSplitSuggestion(msg.suggestion);
    if (!suggestion) return fail('Invalid promoteSplit suggestion.');
    return runSafeOp(async () => {
      const res = await promoteCategorySplit(suggestion);
      if (res.alreadyPromoted) {
        await safeLog(`"${suggestion.subcategoryLabel}" is already in category "${res.categoryKey}".`, 'info');
        return okSnap({ applied: { categoriesAdded: 0, rulesAdded: 0, splitsPromoted: 0 } });
      }
      await safeLog(`Promoted "${suggestion.subcategoryLabel}" into category "${res.categoryKey}" (${res.migratedRules} rule(s)).`, 'success');
      return okSnap({ applied: { categoriesAdded: 1, rulesAdded: res.migratedRules, splitsPromoted: 1 } });
    });
  }
  if (type === 'tmto:dismissSplit') {
    const splitId = parseSafeStr(msg.splitId, 128, false);
    if (!splitId || (msg.keepAsSubgroup !== undefined && !isBool(msg.keepAsSubgroup))) return fail('Invalid dismissSplit parameters.');
    const keepAsSubgroup = msg.keepAsSubgroup === true;
    return runSafeOp(async () => {
      await dismissSplitSuggestion(splitId, keepAsSubgroup);
      await safeLog(keepAsSubgroup ? `Kept "${splitId}" as subgroup.` : 'Dismissed category split suggestion.', 'info');
      return okSnap();
    });
  }
  return type === 'tmto:runOnboardingScan' ? handleRunOnboardingScan(msg) : handleApplyOnboarding(msg);
}

/** Handles Wave 7 category scope, hierarchy preference, split graduation, and onboarding messages. */
export async function handleWave7Message(raw: unknown): Promise<Wave7Response | null> {
  if (!isPlainObject(raw) || typeof raw.type !== 'string' || !WAVE7_TYPES.has(raw.type)) return null;
  if (hasForbiddenKeys(raw)) return fail('Invalid request payload.');
  return dispatchWave7Message(raw, raw.type);
}

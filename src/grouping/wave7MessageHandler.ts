import { TAB_GROUP_COLORS, WAVE7_HIERARCHY } from '../config/constants';
import type { ActivityTone, HierarchyPrefs, TabGroupColor, Wave7Response } from '../models/types';
import type { CategorySplitSuggestion, SplitSuggestionSurface } from '../models/wave7Types';
import { redactSecret } from '../ai/geminiAdapter';
import { appendActivity } from '../storage/activityLog';
import { normalizeRuleDomain } from '../storage/domainRuleStore';
import { isPlainObject } from '../storage/envelope';
import { getSecrets } from '../storage/localStore';
import { resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { dismissSplitSuggestion, getWave7PanelSnapshot, promoteCategorySplit, updateCategoryScopes, updateHierarchyPrefs } from '../storage/wave7Store';
import { scrubSecretsFromText } from '../utils/urlUtils';
import { parseReqStr } from './messageValidators';

const CTRL_RE = /[\x00-\x1f\x7f]/, WS_CTRL_RE = /[\s\x00-\x1f\x7f]/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const COLORS = new Set<TabGroupColor>(TAB_GROUP_COLORS);
const SURFACES = new Set<SplitSuggestionSurface>(['tabs', 'bookmarks']);
const WAVE7_TYPES = new Set(['tmto:getWave7State', 'tmto:setCategoryScopes', 'tmto:setHierarchyPrefs', 'tmto:promoteSplit', 'tmto:dismissSplit']);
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

async function dispatchWave7Message(msg: Record<string, unknown>, type: string): Promise<Wave7Response> {
  if (type === 'tmto:getWave7State') return runSafeOp(() => okSnap());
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
    const { liveTabsMaxDepth, bookmarksMaxDepth, minSubgroupItems, softMaxSubgroupItems } = msg;
    const okLive = liveTabsMaxDepth === undefined || liveTabsMaxDepth === 1 || liveTabsMaxDepth === 2;
    const okBm = bookmarksMaxDepth === undefined || bookmarksMaxDepth === 1 || bookmarksMaxDepth === 2 || bookmarksMaxDepth === 3;
    const okMin = minSubgroupItems === undefined || isIntIn(minSubgroupItems, WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR, WAVE7_HIERARCHY.MIN_SUBGROUP_MAX);
    const okSoftMax = softMaxSubgroupItems === undefined || isIntIn(softMaxSubgroupItems, WAVE7_HIERARCHY.SOFT_MAX_SUBGROUP_MIN, WAVE7_HIERARCHY.SOFT_MAX_SUBGROUP_MAX);
    if (
      (liveTabsMaxDepth === undefined && bookmarksMaxDepth === undefined && minSubgroupItems === undefined && softMaxSubgroupItems === undefined)
      || !okLive || !okBm || !okMin || !okSoftMax
    ) {
      return fail('Invalid setHierarchyPrefs parameters.');
    }
    const patch: Partial<HierarchyPrefs> = {};
    if (liveTabsMaxDepth === 1 || liveTabsMaxDepth === 2) patch.liveTabsMaxDepth = liveTabsMaxDepth;
    if (bookmarksMaxDepth === 1 || bookmarksMaxDepth === 2 || bookmarksMaxDepth === 3) patch.bookmarksMaxDepth = bookmarksMaxDepth;
    if (isIntIn(minSubgroupItems, WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR, WAVE7_HIERARCHY.MIN_SUBGROUP_MAX)) patch.minSubgroupItems = minSubgroupItems;
    if (isIntIn(softMaxSubgroupItems, WAVE7_HIERARCHY.SOFT_MAX_SUBGROUP_MIN, WAVE7_HIERARCHY.SOFT_MAX_SUBGROUP_MAX)) patch.softMaxSubgroupItems = softMaxSubgroupItems;
    return runSafeOp(async () => {
      await updateHierarchyPrefs(patch);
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
  return fail('Unsupported Wave 7 message type.');
}

/** Handles Wave 7 category scope, hierarchy preference, and split graduation messages. */
export async function handleWave7Message(raw: unknown): Promise<Wave7Response | null> {
  if (!isPlainObject(raw) || typeof raw.type !== 'string' || !WAVE7_TYPES.has(raw.type)) return null;
  if (hasForbiddenKeys(raw)) return fail('Invalid request payload.');
  return dispatchWave7Message(raw, raw.type);
}

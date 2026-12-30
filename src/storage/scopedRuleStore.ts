/**
 * Wave 6 storage module for user-configured custom Chameleon Hubs (`tmto:chameleonHubs`)
 * and 7-tuple scoped rules stored alongside 5-tuple host rules in `tmto:domainRules`.
 */

import { CUSTOM_HUBS_MAX, DOMAIN_RULES_MAX, SCHEMA_VERSION, STORAGE_KEYS } from '../config/constants';
import {
  formatScopedRuleLabel, getRuleIdentityKey, matchesScopedRule,
  normalizeCustomHubHost, parseAnyRuleTuple,
} from '../grouping/chameleonHubs';
import type { TaxonomyEnvelope } from '../models/types';
import type {
  AnyRuleTuple, ScopedRule, ScopedRuleKind, ScopedRuleTuple, Wave6ChameleonHubsEnvelope,
} from '../models/wave6Types';
import {
  mutateDomainRulesRaw, readDomainRulesRaw,
} from './domainRuleStore';
import { parseEnvelope } from './envelope';
import { getScopedCategoryKeys, resolveCategoryKeyAlias } from './taxonomyMigration';

const SCOPE_PRECEDENCE: Record<ScopedRuleKind, number> = { r: 4, h: 3, p: 2, t: 1 };
const INVALID_CUSTOM_HUB_MSG = 'Enter a valid domain host (e.g. gitlab.internal) without paths, ports, or wildcards.';
const CUSTOM_HUB_CAP_MSG = `Custom hub limit reached (${CUSTOM_HUBS_MAX}). Remove one before adding another.`;
const SCOPED_PIN_CAP_MSG = `All ${DOMAIN_RULES_MAX} rule slots are pinned. Remove a pinned rule first.`;
const RAW_SECRET_RE = /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{16,}|eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})*)(?![A-Za-z0-9])/i;
const RAW_EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const hasRawUnsafeSecret = (text: string): boolean => RAW_SECRET_RE.test(text) || RAW_EMAIL_RE.test(text);

const toEpochMin = (nowMs: number = Date.now()): number => Math.max(0, Math.floor(nowMs / 60_000));
const isScopedTuple = (t: AnyRuleTuple): t is ScopedRuleTuple => t.length === 7;
const defaultHubsEnvelope = (): Wave6ChameleonHubsEnvelope => ({ schemaVersion: SCHEMA_VERSION, hubs: [] });

function createHubsLockRunner() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await prev;
    try {
      return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
        ? await navigator.locks.request('tmto:chameleonHubs', fn)
        : await fn();
    } finally { release(); }
  };
}

const runHubsOp = createHubsLockRunner();

function sanitizeHubList(rawHubs: unknown): string[] {
  if (!Array.isArray(rawHubs)) return [];
  const clean: string[] = [];
  for (const item of rawHubs) {
    const host = typeof item === 'string' ? normalizeCustomHubHost(item) : null;
    if (host && !clean.includes(host)) clean.push(host);
    if (clean.length >= CUSTOM_HUBS_MAX) break;
  }
  return clean;
}

async function readHubsEnvelopeUnlocked(): Promise<Wave6ChameleonHubsEnvelope> {
  if (typeof chrome === 'undefined' || typeof chrome.storage?.local?.get !== 'function') return defaultHubsEnvelope();
  const stored = await chrome.storage.local.get(STORAGE_KEYS.local.chameleonHubs);
  const parsed = parseEnvelope<Wave6ChameleonHubsEnvelope>(stored[STORAGE_KEYS.local.chameleonHubs], defaultHubsEnvelope());
  parsed.hubs = sanitizeHubList(parsed.hubs);
  return parsed;
}

async function writeHubsEnvelopeUnlocked(base: Wave6ChameleonHubsEnvelope, hubs: string[]): Promise<Wave6ChameleonHubsEnvelope> {
  const next: Wave6ChameleonHubsEnvelope = { ...base, schemaVersion: SCHEMA_VERSION, hubs };
  await chrome.storage.local.set({ [STORAGE_KEYS.local.chameleonHubs]: next });
  return next;
}

/** Reads and validates the user-configured custom Chameleon Hub host list. */
export async function getCustomChameleonHubs(): Promise<string[]> {
  try {
    return (await readHubsEnvelopeUnlocked()).hubs;
  } catch { return []; }
}

/** Validates and adds a custom Chameleon Hub host (max 64), preserving unknown envelope fields. */
export async function addCustomChameleonHub(
  rawHost: string,
): Promise<{ ok: boolean; hubs: string[]; error?: string }> {
  const host = normalizeCustomHubHost(rawHost);
  return runHubsOp(async () => {
    const env = await readHubsEnvelopeUnlocked();
    if (!host) return { ok: false, hubs: env.hubs, error: INVALID_CUSTOM_HUB_MSG };
    if (env.hubs.includes(host)) return { ok: true, hubs: env.hubs };
    if (env.hubs.length >= CUSTOM_HUBS_MAX) return { ok: false, hubs: env.hubs, error: CUSTOM_HUB_CAP_MSG };
    const nextHubs = [...env.hubs, host];
    await writeHubsEnvelopeUnlocked(env, nextHubs);
    return { ok: true, hubs: nextHubs };
  });
}

/** Removes a custom Chameleon Hub host, preserving unknown envelope fields. */
export async function removeCustomChameleonHub(
  rawHost: string,
): Promise<{ ok: boolean; hubs: string[]; error?: string }> {
  const host = normalizeCustomHubHost(rawHost);
  return runHubsOp(async () => {
    const env = await readHubsEnvelopeUnlocked();
    if (!host) return { ok: false, hubs: env.hubs, error: INVALID_CUSTOM_HUB_MSG };
    const nextHubs = env.hubs.filter((h) => h !== host);
    if (nextHubs.length === env.hubs.length) return { ok: false, hubs: env.hubs, error: 'Custom hub host not found.' };
    await writeHubsEnvelopeUnlocked(env, nextHubs);
    return { ok: true, hubs: nextHubs };
  });
}

/** Hydrates a compact 7-element `ScopedRuleTuple` into a `ScopedRule` with its display label. */
export function tupleToScopedRule(tuple: ScopedRuleTuple): ScopedRule {
  return {
    hubHost: tuple[0],
    categoryKey: resolveCategoryKeyAlias(tuple[1]),
    hitCount: tuple[2],
    lastUsedEpochMin: tuple[3],
    pinned: tuple[4] === 1,
    scopeKind: tuple[5],
    scopeValue: tuple[6],
    displayLabel: formatScopedRuleLabel(tuple[0], tuple[5], tuple[6]),
  };
}

function scoreScopedRule(rule: ScopedRule, nowEpochMin: number): number {
  if (rule.pinned) return Number.POSITIVE_INFINITY;
  const ageDays = Math.max(0, (nowEpochMin - rule.lastUsedEpochMin) / 1440);
  return rule.hitCount + 2 / (1 + ageDays / 7);
}

function sortScopedRules(rules: ScopedRule[], nowEpochMin: number = toEpochMin()): ScopedRule[] {
  return [...rules].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && b.pinned) return b.lastUsedEpochMin - a.lastUsedEpochMin || a.displayLabel.localeCompare(b.displayLabel);
    const diff = scoreScopedRule(b, nowEpochMin) - scoreScopedRule(a, nowEpochMin);
    return Math.abs(diff) > 1e-9 ? diff : (b.lastUsedEpochMin - a.lastUsedEpochMin || a.displayLabel.localeCompare(b.displayLabel));
  });
}

function normalizeHubHostInput(rawHubHost: string): string {
  let clean = rawHubHost.trim().toLowerCase();
  if (clean.startsWith('www.') && clean.length > 4) clean = clean.slice(4);
  return clean;
}

function normalizeScopeValueInput(scopeKind: ScopedRuleKind, scopeValue: string): string {
  const trimmed = scopeValue.trim();
  return scopeKind === 'r' ? trimmed : trimmed.toLowerCase();
}

function buildValidatedScopedTuple(
  hubHost: string, categoryKey: string, hitCount: number, lastUsedEpochMin: number,
  pinnedFlag: 0 | 1, scopeKind: ScopedRuleKind, scopeValue: string,
): ScopedRuleTuple | null {
  if (hasRawUnsafeSecret(hubHost) || hasRawUnsafeSecret(scopeValue)) return null;
  const parsed = parseAnyRuleTuple([
    normalizeHubHostInput(hubHost), categoryKey, hitCount, lastUsedEpochMin,
    pinnedFlag, scopeKind, normalizeScopeValueInput(scopeKind, scopeValue),
  ]);
  return parsed && parsed.length === 7 ? parsed : null;
}

/** Lists hydrated 7-tuple scoped rules, optionally filtered to live-tab-enabled categories in `taxonomy`. */
export async function listScopedRules(taxonomy?: TaxonomyEnvelope): Promise<ScopedRule[]> {
  const tuples = await readDomainRulesRaw();
  const validKeys = taxonomy ? getScopedCategoryKeys(taxonomy, 'tabs') : null;
  const rules = tuples.filter(isScopedTuple).map(tupleToScopedRule).filter((r) => !validKeys || validKeys.has(r.categoryKey));
  return sortScopedRules(rules);
}

/**
 * Pins a scoped Chameleon Hub rule to a live-tab-enabled category in the shared `tmto:domainRules`
 * store and triggers best-effort cloud sync.
 */
export async function pinScopedRule(
  hubHost: string, scopeKind: ScopedRuleKind, scopeValue: string, categoryKey: string,
  taxonomy: TaxonomyEnvelope, nowMs: number = Date.now(),
): Promise<{ ok: boolean; rule?: ScopedRule; error?: string }> {
  const resolvedCategoryKey = resolveCategoryKeyAlias(categoryKey);
  if (!getScopedCategoryKeys(taxonomy, 'tabs').has(resolvedCategoryKey)) {
    return { ok: false, error: `Category "${categoryKey}" is not an enabled taxonomy category.` };
  }
  const nowEpochMin = toEpochMin(nowMs);
  const candidate = buildValidatedScopedTuple(hubHost, resolvedCategoryKey, 1, nowEpochMin, 1, scopeKind, scopeValue);
  if (!candidate) return { ok: false, error: 'Invalid scoped rule parameters.' };
  const targetKey = getRuleIdentityKey(candidate);

  return mutateDomainRulesRaw<{ ok: boolean; rule?: ScopedRule; error?: string }>((tuples) => {
    const existingIdx = tuples.findIndex((t) => getRuleIdentityKey(t) === targetKey);
    const existing = existingIdx >= 0 ? tuples[existingIdx] : undefined;
    if ((!existing || existing[4] === 0) && tuples.filter((t) => t[4] === 1).length >= DOMAIN_RULES_MAX) {
      return { result: { ok: false, error: SCOPED_PIN_CAP_MSG } };
    }
    const updated: ScopedRuleTuple = [
      candidate[0], resolvedCategoryKey, existing ? Math.max(1, existing[2]) : 1, nowEpochMin, 1, candidate[5], candidate[6],
    ];
    const nextList = [...tuples];
    if (existingIdx >= 0) nextList[existingIdx] = updated; else nextList.push(updated);
    return { next: nextList, sync: 'bestEffort', result: { ok: true, rule: tupleToScopedRule(updated) } };
  }, nowMs);
}

/** Removes a scoped rule (pinned or learned) by `(hubHost, scopeKind, scopeValue)`. */
export async function removeScopedRule(
  hubHost: string, scopeKind: ScopedRuleKind, scopeValue: string,
): Promise<boolean> {
  const cleanHub = normalizeHubHostInput(hubHost);
  const cleanVal = normalizeScopeValueInput(scopeKind, scopeValue);
  if (!cleanHub || !cleanVal) return false;
  const idVal = scopeKind === 'r' ? cleanVal : cleanVal.toLowerCase();
  const targetKey = `scoped::${cleanHub}::${scopeKind}::${idVal}`;
  return mutateDomainRulesRaw((tuples) => {
    const next = tuples.filter((t) => (
      t.length === 7 && t[5] === 'r'
        ? `scoped::${t[0].toLowerCase()}::r::${t[6]}` !== targetKey
        : getRuleIdentityKey(t) !== targetKey
    ));
    return next.length === tuples.length ? { result: false } : { next, sync: 'bestEffortNoMerge', result: true };
  });
}

/**
 * Records learned scoped rule hits (`+1` per entry). Never overwrites a pinned rule's
 * category; resets hitCount to 1 if an unpinned rule changes category.
 */
export async function recordScopedLearn(
  entries: ReadonlyArray<{ hubHost: string; scopeKind: ScopedRuleKind; scopeValue: string; categoryKey: string }>,
  taxonomy: TaxonomyEnvelope,
  nowMs: number = Date.now(),
): Promise<number> {
  if (entries.length === 0) return 0;
  const validKeys = getScopedCategoryKeys(taxonomy, 'tabs');
  return mutateDomainRulesRaw((tuples, nowEpochMin) => {
    const byKey = new Map<string, AnyRuleTuple>(tuples.map((t) => [getRuleIdentityKey(t), t]));
    let count = 0;
    for (const entry of entries) {
      const resolvedCategoryKey = resolveCategoryKeyAlias(entry.categoryKey);
      if (!validKeys.has(resolvedCategoryKey)) continue;
      const candidate = buildValidatedScopedTuple(
        entry.hubHost, resolvedCategoryKey, 1, nowEpochMin, 0, entry.scopeKind, entry.scopeValue,
      );
      if (!candidate) continue;
      const key = getRuleIdentityKey(candidate);
      const existing = byKey.get(key);
      const existingCat = existing ? resolveCategoryKeyAlias(existing[1]) : null;
      if (existing && existing[4] === 1 && existingCat !== resolvedCategoryKey) continue;
      const prevHits = !existing || (existing[4] === 0 && existingCat !== resolvedCategoryKey) ? 0 : existing[2];
      const nextTuple: ScopedRuleTuple = [
        candidate[0], existing?.[4] === 1 ? existingCat! : resolvedCategoryKey, prevHits + 1,
        nowEpochMin, existing?.[4] ?? 0, candidate[5], candidate[6],
      ];
      byKey.set(key, nextTuple);
      count += 1;
    }
    return count === 0 ? { result: 0 } : { next: Array.from(byKey.values()), sync: 'schedule', result: count };
  }, nowMs);
}

function compareScopedMatchPriority(a: ScopedRule, b: ScopedRule): number {
  const specDiff = SCOPE_PRECEDENCE[b.scopeKind] - SCOPE_PRECEDENCE[a.scopeKind];
  if (specDiff !== 0) return specDiff;
  const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
  if (pinDiff !== 0) return pinDiff;
  const lenDiff = b.scopeValue.length - a.scopeValue.length;
  if (lenDiff !== 0) return lenDiff;
  const hitDiff = b.hitCount - a.hitCount;
  if (hitDiff !== 0) return hitDiff;
  const timeDiff = b.lastUsedEpochMin - a.lastUsedEpochMin;
  return timeDiff !== 0 ? timeDiff : a.displayLabel.localeCompare(b.displayLabel);
}

/**
 * Synchronous in-memory scoped rule matcher. Matches only pinned or high-confidence
 * (`hitCount >= 2`) rules enabled for live tabs in `taxonomy`, selecting highest specificity
 * (`'r' > 'h' > 'p' > 't'`), then pinned, scope length, hitCount, and recency.
 */
export function matchScopedRuleSync(
  url: string, title: string, rules: readonly ScopedRule[], taxonomy?: TaxonomyEnvelope,
): ScopedRule | null {
  const validKeys = taxonomy ? getScopedCategoryKeys(taxonomy, 'tabs') : null;
  let best: ScopedRule | null = null;
  for (const rule of rules) {
    const resolvedCategoryKey = resolveCategoryKeyAlias(rule.categoryKey);
    if (validKeys && !validKeys.has(resolvedCategoryKey)) continue;
    if (!rule.pinned && rule.hitCount < 2) continue;
    if (!matchesScopedRule(url, title, rule)) continue;
    const normalizedRule = resolvedCategoryKey === rule.categoryKey ? rule : { ...rule, categoryKey: resolvedCategoryKey };
    if (!best || compareScopedMatchPriority(best, normalizedRule) > 0) best = normalizedRule;
  }
  return best;
}

/** Matches a tab URL and title against stored scoped rules enabled for live tabs in `taxonomy`. */
export async function matchScopedRule(
  url: string, title: string, taxonomy?: TaxonomyEnvelope,
): Promise<ScopedRule | null> {
  const rules = await listScopedRules(taxonomy);
  return matchScopedRuleSync(url, title, rules, taxonomy);
}

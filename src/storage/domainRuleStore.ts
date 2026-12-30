import {
  ALARM_NAMES, CUSTOM_HUBS_MAX, DOMAIN_RULES_MAX, DOMAIN_RULES_MAX_SHARDS, SCHEMA_VERSION,
  STORAGE_KEYS, SYNC_CHUNK_SAFE_BYTES, SYNC_DEBOUNCE_MINUTES, SYNC_ITEM_MAX_BYTES, SYNC_QUOTA_BYTES,
} from '../config/constants';
import {
  getRuleIdentityKey, isAuthSink, isChameleonHub, isNeutralLaunchpad,
  normalizeCustomHubHost, parseAnyRuleTuple,
} from '../grouping/chameleonHubs';
import type { TaxonomyEnvelope } from '../models/types';
import type {
  DomainRule, DomainRuleMatch, DomainRulePinResult, DomainRulesEnvelope, DomainRulesSummary, DomainRuleTuple,
} from '../models/wave3Types';
import type { AnyRuleTuple } from '../models/wave6Types';
import { isPlainObject, parseEnvelope } from './envelope';
import { utf8ByteLength } from './syncStore';
import { getScopedCategoryKeys, resolveCategoryKeyAlias } from './taxonomyMigration';

export { getScopedCategoryKeys } from './taxonomyMigration';

const DOMAIN_MAX_LEN = 120;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const RAW_FORBIDDEN_RE = /[\x00-\x1f\x7f\s@?#/:\\[\]]/;
const PIN_CAPPED_ERROR = 'All 350 domain rule slots are pinned. Remove a pinned rule first.';

type StoredRulesEnvelope = { schemaVersion: 1; updatedAt: string; rules: AnyRuleTuple[]; [key: string]: unknown };
export type RulesSyncMode = 'none' | 'schedule' | 'bestEffort' | 'bestEffortNoMerge';

function createLockedRunner(lockName: string) {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await prev;
    try {
      return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
        ? await navigator.locks.request(lockName, fn)
        : await fn();
    } finally { release(); }
  };
}

const runRulesOp = createLockedRunner('tmto:domainRules');
const runRulesSyncOp = createLockedRunner('tmto:domainRulesSync');

const toEpochMin = (nowMs: number = Date.now()): number => Math.max(0, Math.floor(nowMs / 60_000));
const hasSyncStorage = (): boolean =>
  typeof chrome !== 'undefined' && typeof chrome.storage?.sync?.get === 'function' && typeof chrome.storage?.sync?.set === 'function';
const chunkKeyValueSize = (key: string, value: unknown): number => utf8ByteLength(key) + utf8ByteLength(JSON.stringify(value) ?? '');
const isRulesSyncKey = (key: string): boolean => key === STORAGE_KEYS.sync.rulesMeta || key.startsWith(STORAGE_KEYS.sync.rulesChunkPrefix);
const defaultEnvelope = (nowMs: number = Date.now()): StoredRulesEnvelope => ({ schemaVersion: SCHEMA_VERSION, updatedAt: new Date(nowMs).toISOString(), rules: [] });
const isHostTuple = (t: AnyRuleTuple): t is DomainRuleTuple => t.length === 5;
const tupleToRule = (t: DomainRuleTuple): DomainRule => ({ domain: t[0], categoryKey: resolveCategoryKeyAlias(t[1]), hitCount: t[2], lastUsedEpochMin: t[3], pinned: t[4] === 1 });
const ruleToTuple = (r: DomainRule): DomainRuleTuple => [r.domain, r.categoryKey, r.hitCount, r.lastUsedEpochMin, r.pinned ? 1 : 0];

/** Returns the set of enabled canonical category keys in `taxonomy` for `scope` (default `'any'`). */
export function getEnabledCategoryKeys(
  taxonomy: TaxonomyEnvelope,
  scope: 'tabs' | 'bookmarks' | 'any' = 'any',
): Set<string> {
  return getScopedCategoryKeys(taxonomy, scope);
}

function finalizeHost(rawHost: string): string | null {
  let host = rawHost.toLowerCase().replace(/\.+$/, '');
  if (host.startsWith('www.')) host = host.slice(4);
  if (!host || host.length > DOMAIN_MAX_LEN || host.includes('[') || host.includes(']') || host.includes(':')) return null;
  if (host === 'localhost') return host;
  if (!host.includes('.')) return null;
  const labels = host.split('.');
  return labels.length >= 2 && labels.every((label) => LABEL_RE.test(label)) ? host : null;
}

/**
 * Normalizes a URL or raw hostname into a canonical rule domain key, stripping
 * scheme, credentials, ports, paths, query strings, fragments, `www.`, and trailing `.`.
 * Returns `null` for non-http(s) schemes, emails, invalid hosts, IPv6 brackets, or >120 chars.
 */
export function normalizeRuleDomain(rawUrlOrHost: string): string | null {
  if (typeof rawUrlOrHost !== 'string') return null;
  const trimmed = rawUrlOrHost.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed);
      const protocol = parsed.protocol.toLowerCase();
      return protocol === 'http:' || protocol === 'https:' ? finalizeHost(parsed.hostname) : null;
    } catch { return null; }
  }
  return RAW_FORBIDDEN_RE.test(trimmed) ? null : finalizeHost(trimmed);
}

const scoreTuple = (t: AnyRuleTuple, nowEpochMin: number = toEpochMin()): number => {
  if (t[4] === 1) return Number.POSITIVE_INFINITY;
  const ageDays = Math.max(0, (nowEpochMin - t[3]) / 1440);
  return t[2] + 2 / (1 + ageDays / 7);
};

/**
 * Computes the retention score for a domain rule. Pinned rules return `Infinity`
 * and never get evicted by unpinned learning; unpinned rules combine LFU and 7-day LRU decay.
 */
export function scoreDomainRule(rule: DomainRule, nowEpochMin: number = toEpochMin()): number {
  return scoreTuple(ruleToTuple(rule), nowEpochMin);
}

function sanitizeTuple(raw: unknown): AnyRuleTuple | null {
  const parsed = parseAnyRuleTuple(raw);
  if (!parsed) return null;
  if (parsed.length === 5) {
    const domain = normalizeRuleDomain(parsed[0]);
    if (!domain || parsed[1].trim().length === 0 || parsed[1].length > 64 || !Number.isInteger(parsed[3])) return null;
    return [domain, parsed[1], parsed[2], parsed[3], parsed[4]];
  }
  return parsed;
}

function sortTuplesByPriority(tuples: readonly AnyRuleTuple[], nowEpochMin: number = toEpochMin()): AnyRuleTuple[] {
  return [...tuples].sort((a, b) => {
    if (a[4] !== b[4]) return a[4] === 1 ? -1 : 1;
    if (a[4] === 1 && b[4] === 1) return b[3] - a[3] || getRuleIdentityKey(a).localeCompare(getRuleIdentityKey(b));
    const diff = scoreTuple(b, nowEpochMin) - scoreTuple(a, nowEpochMin);
    return Math.abs(diff) > 1e-9 ? diff : (b[3] - a[3] || getRuleIdentityKey(a).localeCompare(getRuleIdentityKey(b)));
  });
}

function evictToCap(tuples: AnyRuleTuple[], cap: number, nowEpochMin: number): { kept: AnyRuleTuple[]; evictedDomains: string[] } {
  if (tuples.length <= cap) return { kept: tuples, evictedDomains: [] };
  const pinned = tuples.filter((t) => t[4] === 1);
  const unpinned = sortTuplesByPriority(tuples.filter((t) => t[4] === 0), nowEpochMin);
  const keepUnpinned = Math.max(0, cap - pinned.length);
  const keptUnpinned = unpinned.slice(0, keepUnpinned);
  const evictedDomains = unpinned.slice(keepUnpinned).map((t) => t[0]);
  let keptPinned = pinned;
  if (keptPinned.length > cap) {
    keptPinned = [...pinned].sort((a, b) => b[3] - a[3] || getRuleIdentityKey(a).localeCompare(getRuleIdentityKey(b)));
    evictedDomains.push(...keptPinned.slice(cap).map((t) => t[0]));
    keptPinned = keptPinned.slice(0, cap);
  }
  return { kept: [...keptPinned, ...keptUnpinned], evictedDomains };
}

function resolveTupleConflict(local: AnyRuleTuple, remote: AnyRuleTuple): AnyRuleTuple {
  if (local[4] !== remote[4]) return local[4] === 1 ? local : remote;
  if (local[4] === 1) return remote[3] > local[3] ? remote : local;
  return remote[2] !== local[2] ? (remote[2] > local[2] ? remote : local) : (remote[3] > local[3] ? remote : local);
}

function insertValidatedTuple(byKey: Map<string, AnyRuleTuple>, raw: unknown): void {
  const tuple = sanitizeTuple(raw);
  if (!tuple) return;
  const key = getRuleIdentityKey(tuple);
  const prev = byKey.get(key);
  byKey.set(key, prev ? resolveTupleConflict(prev, tuple) : tuple);
}

function parseStoredEnvelope(raw: unknown): StoredRulesEnvelope {
  const parsed = parseEnvelope<StoredRulesEnvelope>(raw, defaultEnvelope());
  const byKey = new Map<string, AnyRuleTuple>();
  if (Array.isArray(parsed.rules)) for (const item of parsed.rules) insertValidatedTuple(byKey, item);
  parsed.rules = Array.from(byKey.values());
  if (typeof parsed.updatedAt !== 'string') parsed.updatedAt = new Date().toISOString();
  return parsed;
}

const readEnvelopeUnlocked = async (): Promise<StoredRulesEnvelope> =>
  parseStoredEnvelope((await chrome.storage.local.get(STORAGE_KEYS.local.domainRules))[STORAGE_KEYS.local.domainRules]);

async function writeEnvelopeUnlocked(base: StoredRulesEnvelope, rules: AnyRuleTuple[], nowMs: number = Date.now()): Promise<StoredRulesEnvelope> {
  const next: StoredRulesEnvelope = { ...base, schemaVersion: SCHEMA_VERSION, updatedAt: new Date(nowMs).toISOString(), rules };
  await chrome.storage.local.set({ [STORAGE_KEYS.local.domainRules]: next });
  return next;
}

const syncBestEffort = async (options?: { mergeRemote?: boolean }): Promise<void> => {
  try { await syncDomainRulesToCloud(options); } catch { /* offline/quota best-effort */ }
};

/** Fail-soft reader for user-configured custom Chameleon Hub hosts (`tmto:chameleonHubs`). */
export async function readCustomHubsSafe(): Promise<string[]> {
  try {
    if (typeof chrome === 'undefined' || typeof chrome.storage?.local?.get !== 'function') return [];
    const raw = (await chrome.storage.local.get(STORAGE_KEYS.local.chameleonHubs))[STORAGE_KEYS.local.chameleonHubs];
    if (!isPlainObject(raw) || !Array.isArray(raw.hubs)) return [];
    const hubs: string[] = [];
    for (const item of raw.hubs) {
      const host = typeof item === 'string' ? normalizeCustomHubHost(item) : null;
      if (host && !hubs.includes(host)) hubs.push(host);
      if (hubs.length >= CUSTOM_HUBS_MAX) break;
    }
    return hubs;
  } catch { return []; }
}

/** Reads all validated 5-tuple and 7-tuple rules from the local rules envelope. */
export async function readDomainRulesRaw(): Promise<AnyRuleTuple[]> {
  return (await readEnvelopeUnlocked()).rules;
}

/** Runs an atomic read-modify-write mutation under the shared `tmto:domainRules` lock and serial queue. */
export async function mutateDomainRulesRaw<T>(
  mutator: (tuples: AnyRuleTuple[], nowEpochMin: number) => { next?: AnyRuleTuple[]; sync?: RulesSyncMode; result: T },
  nowMs: number = Date.now(),
): Promise<T> {
  const outcome = await runRulesOp(async () => {
    const envelope = await readEnvelopeUnlocked();
    const res = mutator(envelope.rules, toEpochMin(nowMs));
    if (res.next) await writeEnvelopeUnlocked(envelope, evictToCap(res.next, DOMAIN_RULES_MAX, toEpochMin(nowMs)).kept, nowMs);
    return res;
  });
  if (outcome.next) {
    if (outcome.sync === 'schedule') await scheduleDomainRulesSync();
    else if (outcome.sync === 'bestEffort') await syncBestEffort();
    else if (outcome.sync === 'bestEffortNoMerge') await syncBestEffort({ mergeRemote: false });
  }
  return outcome.result;
}

/** Reads the local domain rules envelope (`tmto:domainRules`), preserving unknown fields. */
export async function getDomainRulesEnvelope(): Promise<DomainRulesEnvelope> {
  const envelope = await readEnvelopeUnlocked();
  return { ...envelope, rules: envelope.rules.filter(isHostTuple) };
}

/** Lists hydrated host domain rules, optionally filtered to enabled categories in `taxonomy` and `scope`. */
export async function listDomainRules(
  taxonomy?: TaxonomyEnvelope, scope: 'tabs' | 'bookmarks' | 'any' = 'any',
): Promise<DomainRule[]> {
  const envelope = await readEnvelopeUnlocked();
  const validKeys = taxonomy ? getScopedCategoryKeys(taxonomy, scope) : null;
  return sortTuplesByPriority(envelope.rules.filter(isHostTuple))
    .filter(isHostTuple).map(tupleToRule).filter((r) => !validKeys || validKeys.has(r.categoryKey));
}

/** Returns UI summary stats and sync shard byte usage across all stored host and scoped rules. */
export async function getDomainRulesSummary(taxonomy?: TaxonomyEnvelope): Promise<DomainRulesSummary> {
  const validKeys = taxonomy ? getScopedCategoryKeys(taxonomy, 'any') : null;
  const allTuples = (await readDomainRulesRaw()).filter((t) => !validKeys || validKeys.has(resolveCategoryKeyAlias(t[1])));
  const rules = sortTuplesByPriority(allTuples.filter(isHostTuple)).filter(isHostTuple).map(tupleToRule);
  const packed = packDomainRuleShards(allTuples);
  const pinnedCount = allTuples.filter((t) => t[4] === 1).length;
  return {
    totalCount: allTuples.length, pinnedCount, learnedCount: allTuples.length - pinnedCount,
    maxRules: DOMAIN_RULES_MAX, shardCount: packed.shards.length, totalSyncBytes: packed.totalBytes, rules,
  };
}

/**
 * Pins a domain ("Always Open Here") to an enabled category. Rejects new pins
 * when all 350 slots are already pinned, while allowing updates to existing pins.
 * Triggers best-effort cloud sync without throwing on offline or quota errors.
 */
export async function pinDomainRule(
  urlOrDomain: string, categoryKey: string, taxonomy: TaxonomyEnvelope, nowMs: number = Date.now(),
): Promise<DomainRulePinResult> {
  const domain = normalizeRuleDomain(urlOrDomain);
  if (!domain) throw new Error('Invalid URL or domain for domain rule.');
  const resolvedCategoryKey = resolveCategoryKeyAlias(categoryKey);
  if (!getScopedCategoryKeys(taxonomy, 'any').has(resolvedCategoryKey)) throw new Error(`Category "${categoryKey}" is not an enabled taxonomy category.`);
  const nowEpochMin = toEpochMin(nowMs);
  const outcome = await runRulesOp<DomainRulePinResult>(async () => {
    const envelope = await readEnvelopeUnlocked();
    const existingIdx = envelope.rules.findIndex((t) => t.length === 5 && t[0] === domain);
    const existing = existingIdx >= 0 ? envelope.rules[existingIdx] : undefined;
    if ((!existing || existing[4] === 0) && envelope.rules.filter((t) => t[4] === 1).length >= DOMAIN_RULES_MAX) {
      return { ok: false, capped: true, error: PIN_CAPPED_ERROR };
    }
    const updated: DomainRuleTuple = [domain, resolvedCategoryKey, existing ? Math.max(1, existing[2]) : 1, nowEpochMin, 1];
    const nextList = [...envelope.rules];
    if (existingIdx >= 0) nextList[existingIdx] = updated; else nextList.push(updated);
    const { kept, evictedDomains } = evictToCap(nextList, DOMAIN_RULES_MAX, nowEpochMin);
    await writeEnvelopeUnlocked(envelope, kept, nowMs);
    return { ok: true, rule: tupleToRule(updated), evictedDomain: evictedDomains[0] ?? null };
  });
  if (outcome.ok) await syncBestEffort();
  return outcome;
}

/** Removes a host domain rule (pinned or learned) by URL or domain. */
export async function removeDomainRule(domainOrUrl: string): Promise<boolean> {
  const domain = normalizeRuleDomain(domainOrUrl);
  if (!domain) return false;
  return mutateDomainRulesRaw((tuples) => {
    const next = tuples.filter((t) => !(t.length === 5 && t[0] === domain));
    return next.length === tuples.length ? { result: false } : { next, sync: 'bestEffortNoMerge', result: true };
  });
}

/** Removes all unpinned learned rules while retaining every pinned rule, syncing best-effort. */
export async function clearLearnedDomainRules(): Promise<number> {
  return mutateDomainRulesRaw((tuples) => {
    const pinnedOnly = tuples.filter((t) => t[4] === 1);
    const removed = tuples.length - pinnedOnly.length;
    return removed === 0 ? { result: 0 } : { next: pinnedOnly, sync: 'bestEffortNoMerge', result: removed };
  });
}

/**
 * Records learned host domain associations from `organize` (+1 hit) or manual `drag`
 * (`max(existing + 1, 2)` hits). Quarantines Chameleon Hubs, Neutral Launchpads, and Auth Sinks.
 */
export async function recordDomainLearn(
  entries: Array<{ urlOrDomain: string; categoryKey: string; source: 'organize' | 'drag' }>,
  taxonomy: TaxonomyEnvelope, nowMs: number = Date.now(), customHubs?: readonly string[],
): Promise<number> {
  if (entries.length === 0) return 0;
  const validKeys = getScopedCategoryKeys(taxonomy, 'tabs');
  const hubs = customHubs ?? await readCustomHubsSafe();
  return mutateDomainRulesRaw((tuples, nowEpochMin) => {
    const byKey = new Map<string, AnyRuleTuple>(tuples.map((t) => [getRuleIdentityKey(t), t]));
    let count = 0;
    for (const entry of entries) {
      const resolvedKey = resolveCategoryKeyAlias(entry.categoryKey);
      if (!validKeys.has(resolvedKey)) continue;
      if (isChameleonHub(entry.urlOrDomain, hubs) || isNeutralLaunchpad(entry.urlOrDomain) || isAuthSink(entry.urlOrDomain)) continue;
      const domain = normalizeRuleDomain(entry.urlOrDomain);
      if (!domain) continue;
      const key = `host::${domain}`;
      const existing = byKey.get(key);
      const existingCat = existing ? resolveCategoryKeyAlias(existing[1]) : null;
      if (existing && existing[4] === 1 && existingCat !== resolvedKey) continue;
      const prevHits = !existing || (existing[4] === 0 && existingCat !== resolvedKey) ? 0 : existing[2];
      const nextHits = entry.source === 'drag' ? Math.max(prevHits + 1, 2) : prevHits + 1;
      byKey.set(key, [domain, existing?.[4] === 1 ? existingCat! : resolvedKey, nextHits, nowEpochMin, existing?.[4] ?? 0]);
      count += 1;
    }
    return count === 0 ? { result: 0 } : { next: Array.from(byKey.values()), sync: 'schedule', result: count };
  }, nowMs);
}

/** Synchronous in-memory domain rule lookup with Chameleon Hub quarantine for unpinned bare host rules. */
export function matchDomainRuleSync(
  url: string, rules: readonly DomainRule[], validKeysOrTaxonomy?: ReadonlySet<string> | TaxonomyEnvelope,
  minHitsOrCustomHubs: number | readonly string[] = 2, customHubs?: readonly string[],
): DomainRuleMatch | null {
  const domain = normalizeRuleDomain(url);
  if (!domain) return null;
  const validKeys = !validKeysOrTaxonomy ? null : 'categories' in validKeysOrTaxonomy ? getScopedCategoryKeys(validKeysOrTaxonomy, 'tabs') : validKeysOrTaxonomy;
  const minHits = typeof minHitsOrCustomHubs === 'number' ? minHitsOrCustomHubs : 2;
  const hubs = Array.isArray(minHitsOrCustomHubs) ? minHitsOrCustomHubs : customHubs;
  const rawRule = rules.find((r) => r.domain === domain && (!validKeys || validKeys.has(resolveCategoryKeyAlias(r.categoryKey)) || validKeys.has(r.categoryKey)));
  if (!rawRule || (!rawRule.pinned && isChameleonHub(url, hubs))) return null;
  const resolvedKey = resolveCategoryKeyAlias(rawRule.categoryKey);
  const rule = resolvedKey === rawRule.categoryKey ? rawRule : { ...rawRule, categoryKey: resolvedKey };
  return { rule, confidence: rule.pinned ? 'pinned' : rule.hitCount >= minHits ? 'high' : 'learned' };
}

/** Matches a URL against stored domain rules enabled in `taxonomy`, honoring Chameleon Hub quarantine. */
export async function matchDomainRule(
  url: string, taxonomy: TaxonomyEnvelope, options?: { minConfidenceHits?: number },
): Promise<DomainRuleMatch | null> {
  const [rules, customHubs] = await Promise.all([listDomainRules(taxonomy, 'tabs'), readCustomHubsSafe()]);
  return matchDomainRuleSync(url, rules, getScopedCategoryKeys(taxonomy, 'tabs'), options?.minConfidenceHits ?? 2, customHubs);
}

/**
 * Partitions 5- and 7-tuple rules into at most `maxShards` (3) valid JSON array strings,
 * each strictly `<= maxBytes` (7600) UTF-8 bytes, dropping lowest-ranked unpinned rules on overflow.
 */
export function packDomainRuleShards(
  tuples: readonly AnyRuleTuple[], maxShards: number = DOMAIN_RULES_MAX_SHARDS, maxBytes: number = SYNC_CHUNK_SAFE_BYTES,
): { shards: string[]; packedTuples: AnyRuleTuple[]; totalBytes: number } {
  if (tuples.length === 0 || maxShards <= 0 || maxBytes < 2) return { shards: [], packedTuples: [], totalBytes: 0 };
  const prioritized = sortTuplesByPriority(tuples.map(sanitizeTuple).filter((t): t is AnyRuleTuple => t !== null));
  const shards: string[] = [];
  const packedTuples: AnyRuleTuple[] = [];
  let current: AnyRuleTuple[] = [];
  const flush = () => { if (current.length > 0 && shards.length < maxShards) { shards.push(JSON.stringify(current)); packedTuples.push(...current); } current = []; };
  for (const tuple of prioritized) {
    const candidate = [...current, tuple];
    if (utf8ByteLength(JSON.stringify(candidate)) > maxBytes) {
      if (current.length === 0) continue;
      flush();
      if (shards.length >= maxShards) break;
      current = [tuple];
    } else current = candidate;
  }
  flush();
  return { shards, packedTuples, totalBytes: shards.reduce((sum, s) => sum + utf8ByteLength(s), 0) };
}

/** Strictly validates metadata and chunk arrays/strings into clean 5- and 7-element rule tuples. */
export function unpackDomainRuleShards(meta: unknown, chunkValues: unknown[]): AnyRuleTuple[] {
  if (!isPlainObject(meta) || (meta.schemaVersion !== undefined && meta.schemaVersion !== SCHEMA_VERSION)) return [];
  let shardLimit = Math.min(DOMAIN_RULES_MAX_SHARDS, chunkValues.length);
  if (meta.shardCount !== undefined) {
    if (typeof meta.shardCount !== 'number' || !Number.isInteger(meta.shardCount) || meta.shardCount < 0) return [];
    shardLimit = Math.min(meta.shardCount, shardLimit);
  }
  const merged = new Map<string, AnyRuleTuple>();
  for (let i = 0; i < shardLimit; i += 1) {
    let parsed: unknown = chunkValues[i];
    if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { continue; } }
    if (Array.isArray(parsed)) for (const entry of parsed) insertValidatedTuple(merged, entry);
  }
  return Array.from(merged.values());
}

/**
 * Merges local and remote 5-/7-tuple rules by identity key: pinned wins over unpinned;
 * pinned ties prefer newer `lastUsedEpochMin`; unpinned ties prefer higher `hitCount` then newer `lastUsedEpochMin`.
 */
export function mergeDomainRuleTuples(
  local: readonly AnyRuleTuple[], remote: readonly AnyRuleTuple[], nowEpochMin: number = toEpochMin(),
): AnyRuleTuple[] {
  const byKey = new Map<string, AnyRuleTuple>();
  for (const raw of local) insertValidatedTuple(byKey, raw);
  for (const raw of remote) insertValidatedTuple(byKey, raw);
  return evictToCap(Array.from(byKey.values()), DOMAIN_RULES_MAX, nowEpochMin).kept;
}

function buildSyncPayload(tuples: readonly AnyRuleTuple[], updatedAt: string, maxShardBytes: number) {
  const packed = packDomainRuleShards(tuples, DOMAIN_RULES_MAX_SHARDS, maxShardBytes);
  const meta = { schemaVersion: SCHEMA_VERSION, updatedAt, shardCount: packed.shards.length, ruleCount: packed.packedTuples.length };
  const payload: Record<string, unknown> = { [STORAGE_KEYS.sync.rulesMeta]: meta };
  let payloadBytes = chunkKeyValueSize(STORAGE_KEYS.sync.rulesMeta, meta);
  packed.shards.forEach((shard, index) => {
    const key = `${STORAGE_KEYS.sync.rulesChunkPrefix}${index}`;
    payload[key] = shard;
    payloadBytes += chunkKeyValueSize(key, shard);
  });
  return { payload, payloadBytes, shardCount: packed.shards.length, totalBytes: packed.totalBytes, ruleCount: packed.packedTuples.length };
}

const extractRemoteTuples = (allSync: Record<string, unknown>): AnyRuleTuple[] =>
  unpackDomainRuleShards(allSync[STORAGE_KEYS.sync.rulesMeta], Array.from({ length: DOMAIN_RULES_MAX_SHARDS }, (_, i) => allSync[`${STORAGE_KEYS.sync.rulesChunkPrefix}${i}`]));

function tuplesEqual(a: readonly AnyRuleTuple[], b: readonly AnyRuleTuple[]): boolean {
  if (a.length !== b.length) return false;
  const byKey = new Map(a.map((t) => [getRuleIdentityKey(t), t]));
  return b.every((t) => {
    const prev = byKey.get(getRuleIdentityKey(t));
    if (!prev || prev.length !== t.length || prev[1] !== t[1] || prev[2] !== t[2] || prev[3] !== t[3] || prev[4] !== t[4]) return false;
    return t.length === 5 || (prev.length === 7 && prev[5] === t[5] && prev[6] === t[6]);
  });
}

const mergeRemoteIntoLocal = (remoteTuples: readonly AnyRuleTuple[]): Promise<StoredRulesEnvelope> =>
  runRulesOp(async () => {
    const envelope = await readEnvelopeUnlocked();
    if (remoteTuples.length === 0) return envelope;
    const merged = mergeDomainRuleTuples(envelope.rules, remoteTuples);
    return tuplesEqual(envelope.rules, merged) ? envelope : writeEnvelopeUnlocked(envelope, merged);
  });

/** Packs and writes 5-/7-tuple rules to `chrome.storage.sync` (`meta` + `c0..c2`), merging remote shards unless `mergeRemote: false`. */
export async function syncDomainRulesToCloud(options?: { mergeRemote?: boolean }): Promise<{ shardCount: number; totalBytes: number; ruleCount: number }> {
  return runRulesSyncOp(async () => {
    if (!hasSyncStorage()) return { shardCount: 0, totalBytes: 0, ruleCount: 0 };
    const allSync = await chrome.storage.sync.get(null);
    const envelope = await mergeRemoteIntoLocal(options?.mergeRemote === false ? [] : extractRemoteTuples(allSync));
    const otherKeys = Object.keys(allSync).filter((k) => !isRulesSyncKey(k));
    const otherUsed = otherKeys.length === 0 ? 0
      : typeof chrome.storage.sync.getBytesInUse === 'function' ? await chrome.storage.sync.getBytesInUse(otherKeys)
      : otherKeys.reduce((sum, k) => sum + chunkKeyValueSize(k, allSync[k]), 0);
    const remainingBudget = Math.max(0, SYNC_QUOTA_BYTES - otherUsed);

    let candidates = sortTuplesByPriority(envelope.rules);
    let maxShardBytes = SYNC_CHUNK_SAFE_BYTES;
    let built = buildSyncPayload(candidates, envelope.updatedAt, maxShardBytes);
    while (Object.entries(built.payload).some(([k, v]) => chunkKeyValueSize(k, v) > SYNC_ITEM_MAX_BYTES) && maxShardBytes > 4000) {
      maxShardBytes -= 400;
      built = buildSyncPayload(candidates, envelope.updatedAt, maxShardBytes);
    }
    while (built.payloadBytes > remainingBudget && candidates.length > 0) {
      candidates = candidates.slice(0, Math.max(0, candidates.length - Math.max(1, Math.floor(candidates.length / 8))));
      built = buildSyncPayload(candidates, envelope.updatedAt, maxShardBytes);
    }
    if (built.payloadBytes > remainingBudget) return { shardCount: 0, totalBytes: 0, ruleCount: 0 };

    const writtenSet = new Set(Object.keys(built.payload));
    const staleKeys = Object.keys(allSync).filter((k) => isRulesSyncKey(k) && !writtenSet.has(k));
    const staleBytes = staleKeys.reduce((sum, k) => sum + chunkKeyValueSize(k, allSync[k]), 0);
    if (otherUsed + built.payloadBytes + staleBytes > SYNC_QUOTA_BYTES && staleKeys.length > 0) {
      await chrome.storage.sync.remove(staleKeys);
      await chrome.storage.sync.set(built.payload);
    } else {
      await chrome.storage.sync.set(built.payload);
      if (staleKeys.length > 0) await chrome.storage.sync.remove(staleKeys);
    }
    return { shardCount: built.shardCount, totalBytes: built.totalBytes, ruleCount: built.ruleCount };
  });
}

/** Pulls synced rule shards, merges them with the local mirror, and returns hydrated host rules. */
export async function pullDomainRulesFromCloud(taxonomy?: TaxonomyEnvelope): Promise<DomainRule[]> {
  if (!hasSyncStorage()) return listDomainRules(taxonomy);
  await runRulesSyncOp(async () => {
    const remoteTuples = extractRemoteTuples(await chrome.storage.sync.get(null));
    if (remoteTuples.length > 0) await mergeRemoteIntoLocal(remoteTuples);
  });
  return listDomainRules(taxonomy);
}

/** Schedules a debounced MV3 alarm (`tmto:rulesSyncFlush`) when `chrome.alarms` is available. */
export async function scheduleDomainRulesSync(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.alarms?.create) return;
  await Promise.resolve(chrome.alarms.create(ALARM_NAMES.rulesSyncFlush, { delayInMinutes: SYNC_DEBOUNCE_MINUTES }));
}

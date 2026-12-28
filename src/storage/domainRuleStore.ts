import {
  ALARM_NAMES, DOMAIN_RULES_MAX, DOMAIN_RULES_MAX_SHARDS, SCHEMA_VERSION, STORAGE_KEYS,
  SYNC_CHUNK_SAFE_BYTES, SYNC_DEBOUNCE_MINUTES, SYNC_ITEM_MAX_BYTES, SYNC_QUOTA_BYTES,
} from '../config/constants';
import type { TaxonomyEnvelope } from '../models/types';
import type {
  DomainRule, DomainRuleMatch, DomainRulePinResult, DomainRulesEnvelope, DomainRulesSummary, DomainRuleTuple,
} from '../models/wave3Types';
import { isPlainObject, parseEnvelope } from './envelope';
import { utf8ByteLength } from './syncStore';

const DOMAIN_MAX_LEN = 120;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const RAW_FORBIDDEN_RE = /[\x00-\x1f\x7f\s@?#/:\\[\]]/;
const PIN_CAPPED_ERROR = 'All 350 domain rule slots are pinned. Remove a pinned rule first.';

function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await prev;
    try { return await fn(); } finally { release(); }
  };
}

const enqueueRulesOp = createSerialQueue();
const enqueueRulesSyncOp = createSerialQueue();

const runLocked = <T>(lockName: string, enqueue: typeof enqueueRulesOp, fn: () => Promise<T>): Promise<T> =>
  enqueue(async () =>
    typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
      ? navigator.locks.request(lockName, fn)
      : fn(),
  );

const runRulesOp = <T>(fn: () => Promise<T>): Promise<T> => runLocked('tmto:domainRules', enqueueRulesOp, fn);
const runRulesSyncOp = <T>(fn: () => Promise<T>): Promise<T> => runLocked('tmto:domainRulesSync', enqueueRulesSyncOp, fn);

const toEpochMin = (nowMs: number = Date.now()): number => Math.max(0, Math.floor(nowMs / 60_000));
const hasSyncStorage = (): boolean =>
  typeof chrome !== 'undefined' && typeof chrome.storage?.sync?.get === 'function' && typeof chrome.storage?.sync?.set === 'function';
const chunkKeyValueSize = (key: string, value: unknown): number => utf8ByteLength(key) + utf8ByteLength(JSON.stringify(value) ?? '');
const isRulesSyncKey = (key: string): boolean => key === STORAGE_KEYS.sync.rulesMeta || key.startsWith(STORAGE_KEYS.sync.rulesChunkPrefix);
const defaultEnvelope = (nowMs: number = Date.now()): DomainRulesEnvelope => ({ schemaVersion: SCHEMA_VERSION, updatedAt: new Date(nowMs).toISOString(), rules: [] });
const tupleToRule = (t: DomainRuleTuple): DomainRule => ({ domain: t[0], categoryKey: t[1], hitCount: t[2], lastUsedEpochMin: t[3], pinned: t[4] === 1 });
const ruleToTuple = (r: DomainRule): DomainRuleTuple => [r.domain, r.categoryKey, r.hitCount, r.lastUsedEpochMin, r.pinned ? 1 : 0];

function getEnabledCategoryKeys(taxonomy: TaxonomyEnvelope): Set<string> {
  const keys = new Set<string>();
  for (const cat of taxonomy.categories) if (cat.enabled && typeof cat.categoryKey === 'string' && cat.categoryKey.length > 0) keys.add(cat.categoryKey);
  return keys;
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

/**
 * Computes the retention score for a domain rule. Pinned rules return `Infinity`
 * and never get evicted by unpinned learning; unpinned rules combine LFU and 7-day LRU decay.
 */
export function scoreDomainRule(rule: DomainRule, nowEpochMin: number = toEpochMin()): number {
  if (rule.pinned) return Number.POSITIVE_INFINITY;
  const ageDays = Math.max(0, (nowEpochMin - rule.lastUsedEpochMin) / 1440);
  return rule.hitCount + 2 / (1 + ageDays / 7);
}

function sanitizeTuple(raw: unknown): DomainRuleTuple | null {
  if (!Array.isArray(raw) || raw.length !== 5) return null;
  const [rawDomain, rawCat, rawHits, rawEpoch, rawPinned] = raw;
  const domain = typeof rawDomain === 'string' ? normalizeRuleDomain(rawDomain) : null;
  if (!domain || typeof rawCat !== 'string' || rawCat.trim().length === 0 || rawCat.length > 64) return null;
  if (typeof rawHits !== 'number' || !Number.isInteger(rawHits) || rawHits < 0) return null;
  if (typeof rawEpoch !== 'number' || !Number.isInteger(rawEpoch) || rawEpoch < 0) return null;
  if (rawPinned !== 0 && rawPinned !== 1) return null;
  return [domain, rawCat, rawHits, rawEpoch, rawPinned];
}

function sortRulesByPriority(rules: DomainRule[], nowEpochMin: number = toEpochMin()): DomainRule[] {
  return [...rules].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && b.pinned) return b.lastUsedEpochMin - a.lastUsedEpochMin || a.domain.localeCompare(b.domain);
    const diff = scoreDomainRule(b, nowEpochMin) - scoreDomainRule(a, nowEpochMin);
    return Math.abs(diff) > 1e-9 ? diff : (b.lastUsedEpochMin - a.lastUsedEpochMin || a.domain.localeCompare(b.domain));
  });
}

function evictToCap(tuples: DomainRuleTuple[], cap: number, nowEpochMin: number): { kept: DomainRuleTuple[]; evictedDomains: string[] } {
  if (tuples.length <= cap) return { kept: tuples, evictedDomains: [] };
  const pinned = tuples.filter((t) => t[4] === 1);
  const unpinned = sortRulesByPriority(tuples.filter((t) => t[4] === 0).map(tupleToRule), nowEpochMin).map(ruleToTuple);
  const keepUnpinned = Math.max(0, cap - pinned.length);
  const keptUnpinned = unpinned.slice(0, keepUnpinned);
  const evictedDomains = unpinned.slice(keepUnpinned).map((t) => t[0]);
  let keptPinned = pinned;
  if (keptPinned.length > cap) {
    keptPinned = [...pinned].sort((a, b) => b[3] - a[3] || a[0].localeCompare(b[0]));
    evictedDomains.push(...keptPinned.slice(cap).map((t) => t[0]));
    keptPinned = keptPinned.slice(0, cap);
  }
  return { kept: [...keptPinned, ...keptUnpinned], evictedDomains };
}

function resolveTupleConflict(local: DomainRuleTuple, remote: DomainRuleTuple): DomainRuleTuple {
  if (local[4] !== remote[4]) return local[4] === 1 ? local : remote;
  if (local[4] === 1) return remote[3] > local[3] ? remote : local;
  if (remote[2] !== local[2]) return remote[2] > local[2] ? remote : local;
  return remote[3] > local[3] ? remote : local;
}

function insertValidatedTuple(byDomain: Map<string, DomainRuleTuple>, raw: unknown): void {
  const tuple = sanitizeTuple(raw);
  if (!tuple) return;
  const existing = byDomain.get(tuple[0]);
  byDomain.set(tuple[0], existing ? resolveTupleConflict(existing, tuple) : tuple);
}

function parseStoredEnvelope(raw: unknown): DomainRulesEnvelope {
  const parsed = parseEnvelope<DomainRulesEnvelope>(raw, defaultEnvelope());
  const byDomain = new Map<string, DomainRuleTuple>();
  if (Array.isArray(parsed.rules)) for (const item of parsed.rules) insertValidatedTuple(byDomain, item);
  parsed.rules = Array.from(byDomain.values());
  if (typeof parsed.updatedAt !== 'string') parsed.updatedAt = new Date().toISOString();
  return parsed;
}

async function readEnvelopeUnlocked(): Promise<DomainRulesEnvelope> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.local.domainRules);
  return parseStoredEnvelope(stored[STORAGE_KEYS.local.domainRules]);
}

async function writeEnvelopeUnlocked(base: DomainRulesEnvelope, rules: DomainRuleTuple[], nowMs: number = Date.now()): Promise<DomainRulesEnvelope> {
  const next: DomainRulesEnvelope = { ...base, schemaVersion: SCHEMA_VERSION, updatedAt: new Date(nowMs).toISOString(), rules };
  await chrome.storage.local.set({ [STORAGE_KEYS.local.domainRules]: next });
  return next;
}

async function syncBestEffort(options?: { mergeRemote?: boolean }): Promise<void> {
  try { await syncDomainRulesToCloud(options); } catch { /* offline/quota best-effort */ }
}

/** Reads the local domain rules envelope (`tmto:domainRules`), preserving unknown fields. */
export async function getDomainRulesEnvelope(): Promise<DomainRulesEnvelope> {
  return readEnvelopeUnlocked();
}

/** Lists hydrated domain rules, optionally filtered to enabled categories in `taxonomy`. */
export async function listDomainRules(taxonomy?: TaxonomyEnvelope): Promise<DomainRule[]> {
  const envelope = await readEnvelopeUnlocked();
  const validKeys = taxonomy ? getEnabledCategoryKeys(taxonomy) : null;
  return sortRulesByPriority(envelope.rules.map(tupleToRule).filter((r) => !validKeys || validKeys.has(r.categoryKey)));
}

/** Returns UI summary stats and sync shard byte usage for stored domain rules. */
export async function getDomainRulesSummary(taxonomy?: TaxonomyEnvelope): Promise<DomainRulesSummary> {
  const rules = await listDomainRules(taxonomy);
  const packed = packDomainRuleShards(rules.map(ruleToTuple));
  const pinnedCount = rules.filter((r) => r.pinned).length;
  return {
    totalCount: rules.length, pinnedCount, learnedCount: rules.length - pinnedCount,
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
  if (!getEnabledCategoryKeys(taxonomy).has(categoryKey)) throw new Error(`Category "${categoryKey}" is not an enabled taxonomy category.`);

  const nowEpochMin = toEpochMin(nowMs);
  const outcome = await runRulesOp<DomainRulePinResult>(async () => {
    const envelope = await readEnvelopeUnlocked();
    const existingIdx = envelope.rules.findIndex((t) => t[0] === domain);
    const existing = existingIdx >= 0 ? envelope.rules[existingIdx] : undefined;
    const pinnedCount = envelope.rules.filter((t) => t[4] === 1).length;
    if ((!existing || existing[4] === 0) && pinnedCount >= DOMAIN_RULES_MAX) {
      return { ok: false, capped: true, error: PIN_CAPPED_ERROR };
    }
    const updatedTuple: DomainRuleTuple = [domain, categoryKey, existing ? Math.max(1, existing[2]) : 1, nowEpochMin, 1];
    const nextList = [...envelope.rules];
    if (existingIdx >= 0) nextList[existingIdx] = updatedTuple;
    else nextList.push(updatedTuple);
    const { kept, evictedDomains } = evictToCap(nextList, DOMAIN_RULES_MAX, nowEpochMin);
    await writeEnvelopeUnlocked(envelope, kept, nowMs);
    return { ok: true, rule: tupleToRule(updatedTuple), evictedDomain: evictedDomains[0] ?? null };
  });

  if (outcome.ok) await syncBestEffort();
  return outcome;
}

/** Removes a domain rule (pinned or learned) by URL or domain. */
export async function removeDomainRule(domainOrUrl: string): Promise<boolean> {
  const domain = normalizeRuleDomain(domainOrUrl);
  if (!domain) return false;
  const removed = await runRulesOp(async () => {
    const envelope = await readEnvelopeUnlocked();
    const next = envelope.rules.filter((t) => t[0] !== domain);
    if (next.length === envelope.rules.length) return false;
    await writeEnvelopeUnlocked(envelope, next);
    return true;
  });
  if (removed) await syncBestEffort({ mergeRemote: false });
  return removed;
}

/** Removes all unpinned learned rules while retaining every pinned rule, syncing best-effort. */
export async function clearLearnedDomainRules(): Promise<number> {
  const removedCount = await runRulesOp(async () => {
    const envelope = await readEnvelopeUnlocked();
    const pinnedOnly = envelope.rules.filter((t) => t[4] === 1);
    const removed = envelope.rules.length - pinnedOnly.length;
    if (removed === 0) return 0;
    await writeEnvelopeUnlocked(envelope, pinnedOnly);
    return removed;
  });
  if (removedCount > 0) await syncBestEffort({ mergeRemote: false });
  return removedCount;
}

/**
 * Records learned domain associations from `organize` (+1 hit) or manual `drag`
 * (`max(existing + 1, 2)` hits for immediate high confidence). Never overwrites
 * a pinned rule's category; users must explicitly unpin or repin.
 */
export async function recordDomainLearn(
  entries: Array<{ urlOrDomain: string; categoryKey: string; source: 'organize' | 'drag' }>,
  taxonomy: TaxonomyEnvelope,
  nowMs: number = Date.now(),
): Promise<number> {
  if (entries.length === 0) return 0;
  const validKeys = getEnabledCategoryKeys(taxonomy);
  const nowEpochMin = toEpochMin(nowMs);

  const applied = await runRulesOp(async () => {
    const envelope = await readEnvelopeUnlocked();
    const byDomain = new Map<string, DomainRuleTuple>(envelope.rules.map((t) => [t[0], t]));
    let count = 0;
    for (const entry of entries) {
      if (!validKeys.has(entry.categoryKey)) continue;
      const domain = normalizeRuleDomain(entry.urlOrDomain);
      if (!domain) continue;
      const existing = byDomain.get(domain);
      if (existing && existing[4] === 1 && existing[1] !== entry.categoryKey) continue;
      const categoryFlipped = Boolean(existing && existing[4] === 0 && existing[1] !== entry.categoryKey);
      const prevHits = !existing || categoryFlipped ? 0 : existing[2];
      const nextHits = entry.source === 'drag' ? Math.max(prevHits + 1, 2) : prevHits + 1;
      byDomain.set(domain, [domain, existing?.[4] === 1 ? existing[1] : entry.categoryKey, nextHits, nowEpochMin, existing?.[4] ?? 0]);
      count += 1;
    }
    if (count === 0) return 0;
    const { kept } = evictToCap(Array.from(byDomain.values()), DOMAIN_RULES_MAX, nowEpochMin);
    await writeEnvelopeUnlocked(envelope, kept, nowMs);
    return count;
  });

  if (applied > 0) await scheduleDomainRulesSync();
  return applied;
}

/** Synchronous in-memory domain rule lookup for batch pipeline matching. */
export function matchDomainRuleSync(
  url: string, rules: readonly DomainRule[], validCategoryKeys: ReadonlySet<string>, minConfidenceHits: number = 2,
): DomainRuleMatch | null {
  const domain = normalizeRuleDomain(url);
  if (!domain) return null;
  const rule = rules.find((r) => r.domain === domain && validCategoryKeys.has(r.categoryKey));
  if (!rule) return null;
  const confidence: DomainRuleMatch['confidence'] = rule.pinned ? 'pinned' : rule.hitCount >= minConfidenceHits ? 'high' : 'learned';
  return { rule, confidence };
}

/** Matches a URL against stored domain rules enabled in `taxonomy`. */
export async function matchDomainRule(
  url: string, taxonomy: TaxonomyEnvelope, options?: { minConfidenceHits?: number },
): Promise<DomainRuleMatch | null> {
  const rules = await listDomainRules(taxonomy);
  return matchDomainRuleSync(url, rules, getEnabledCategoryKeys(taxonomy), options?.minConfidenceHits ?? 2);
}

/**
 * Partitions domain rule tuples into at most `maxShards` (3) valid JSON array strings,
 * each strictly `<= maxBytes` (7600) UTF-8 bytes, dropping lowest-ranked unpinned rules on overflow.
 */
export function packDomainRuleShards(
  tuples: DomainRuleTuple[], maxShards: number = DOMAIN_RULES_MAX_SHARDS, maxBytes: number = SYNC_CHUNK_SAFE_BYTES,
): { shards: string[]; packedTuples: DomainRuleTuple[]; totalBytes: number } {
  if (tuples.length === 0 || maxShards <= 0 || maxBytes < 2) return { shards: [], packedTuples: [], totalBytes: 0 };
  const prioritized = sortRulesByPriority(tuples.map(tupleToRule)).map(ruleToTuple);
  const shards: string[] = [];
  const packedTuples: DomainRuleTuple[] = [];
  let current: DomainRuleTuple[] = [];

  for (const tuple of prioritized) {
    const candidate = [...current, tuple];
    if (current.length > 0 && utf8ByteLength(JSON.stringify(candidate)) > maxBytes) {
      shards.push(JSON.stringify(current));
      packedTuples.push(...current);
      if (shards.length >= maxShards) { current = []; break; }
      current = [tuple];
    } else if (current.length === 0 && utf8ByteLength(JSON.stringify(candidate)) > maxBytes) {
      continue;
    } else {
      current = candidate;
    }
  }
  if (current.length > 0 && shards.length < maxShards) {
    shards.push(JSON.stringify(current));
    packedTuples.push(...current);
  }
  return { shards, packedTuples, totalBytes: shards.reduce((sum, s) => sum + utf8ByteLength(s), 0) };
}

/** Strictly validates metadata and chunk arrays/strings into clean `DomainRuleTuple[]`. */
export function unpackDomainRuleShards(meta: unknown, chunkValues: unknown[]): DomainRuleTuple[] {
  if (!isPlainObject(meta)) return [];
  if (meta.schemaVersion !== undefined && meta.schemaVersion !== SCHEMA_VERSION) return [];
  let shardLimit = Math.min(DOMAIN_RULES_MAX_SHARDS, chunkValues.length);
  if (meta.shardCount !== undefined) {
    if (typeof meta.shardCount !== 'number' || !Number.isInteger(meta.shardCount) || meta.shardCount < 0) return [];
    shardLimit = Math.min(meta.shardCount, shardLimit);
  }

  const merged = new Map<string, DomainRuleTuple>();
  for (let i = 0; i < shardLimit; i += 1) {
    const rawChunk = chunkValues[i];
    let parsed: unknown = rawChunk;
    if (typeof rawChunk === 'string') {
      try { parsed = JSON.parse(rawChunk); } catch { continue; }
    }
    if (Array.isArray(parsed)) for (const entry of parsed) insertValidatedTuple(merged, entry);
  }
  return Array.from(merged.values());
}

/**
 * Merges local and remote rule tuples: pinned wins over unpinned; both pinned prefers
 * newer `lastUsedEpochMin`; both unpinned prefers higher `hitCount` then newer `lastUsedEpochMin`.
 */
export function mergeDomainRuleTuples(
  local: DomainRuleTuple[], remote: DomainRuleTuple[], nowEpochMin: number = toEpochMin(),
): DomainRuleTuple[] {
  const byDomain = new Map<string, DomainRuleTuple>();
  for (const raw of local) insertValidatedTuple(byDomain, raw);
  for (const raw of remote) insertValidatedTuple(byDomain, raw);
  return evictToCap(Array.from(byDomain.values()), DOMAIN_RULES_MAX, nowEpochMin).kept;
}

function buildSyncPayload(tuples: DomainRuleTuple[], updatedAt: string, maxShardBytes: number) {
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

function extractRemoteTuples(allSync: Record<string, unknown>): DomainRuleTuple[] {
  const chunkValues = Array.from({ length: DOMAIN_RULES_MAX_SHARDS }, (_, i) => allSync[`${STORAGE_KEYS.sync.rulesChunkPrefix}${i}`]);
  return unpackDomainRuleShards(allSync[STORAGE_KEYS.sync.rulesMeta], chunkValues);
}

function tuplesEqual(a: DomainRuleTuple[], b: DomainRuleTuple[]): boolean {
  if (a.length !== b.length) return false;
  const byDomain = new Map(a.map((t) => [t[0], t]));
  for (const t of b) {
    const prev = byDomain.get(t[0]);
    if (!prev || prev[1] !== t[1] || prev[2] !== t[2] || prev[3] !== t[3] || prev[4] !== t[4]) return false;
  }
  return true;
}

async function mergeRemoteIntoLocal(remoteTuples: DomainRuleTuple[]): Promise<DomainRulesEnvelope> {
  return runRulesOp(async () => {
    const envelope = await readEnvelopeUnlocked();
    if (remoteTuples.length === 0) return envelope;
    const merged = mergeDomainRuleTuples(envelope.rules, remoteTuples);
    return tuplesEqual(envelope.rules, merged) ? envelope : writeEnvelopeUnlocked(envelope, merged);
  });
}

/** Packs and writes domain rules to `chrome.storage.sync` (`meta` + `c0..c2`), merging remote shards unless `mergeRemote: false`. */
export async function syncDomainRulesToCloud(
  options?: { mergeRemote?: boolean },
): Promise<{ shardCount: number; totalBytes: number; ruleCount: number }> {
  return runRulesSyncOp(async () => {
    if (!hasSyncStorage()) return { shardCount: 0, totalBytes: 0, ruleCount: 0 };
    const allSync = await chrome.storage.sync.get(null);
    const remoteTuples = options?.mergeRemote === false ? [] : extractRemoteTuples(allSync);
    const envelope = await mergeRemoteIntoLocal(remoteTuples);
    const otherKeys = Object.keys(allSync).filter((k) => !isRulesSyncKey(k));
    const otherUsed = otherKeys.length === 0
      ? 0
      : typeof chrome.storage.sync.getBytesInUse === 'function'
        ? await chrome.storage.sync.getBytesInUse(otherKeys)
        : otherKeys.reduce((sum, k) => sum + chunkKeyValueSize(k, allSync[k]), 0);
    const remainingBudget = Math.max(0, SYNC_QUOTA_BYTES - otherUsed);

    let candidates = sortRulesByPriority(envelope.rules.map(tupleToRule)).map(ruleToTuple);
    let maxShardBytes = SYNC_CHUNK_SAFE_BYTES;
    let built = buildSyncPayload(candidates, envelope.updatedAt, maxShardBytes);
    const exceedsItem = () => Object.entries(built.payload).some(([k, v]) => chunkKeyValueSize(k, v) > SYNC_ITEM_MAX_BYTES);
    while (exceedsItem() && maxShardBytes > 4000) {
      maxShardBytes -= 400;
      built = buildSyncPayload(candidates, envelope.updatedAt, maxShardBytes);
    }
    while (built.payloadBytes > remainingBudget && candidates.length > 0) {
      candidates = candidates.slice(0, Math.max(0, candidates.length - Math.max(1, Math.floor(candidates.length / 8))));
      built = buildSyncPayload(candidates, envelope.updatedAt, maxShardBytes);
    }
    if (built.payloadBytes > remainingBudget) return { shardCount: 0, totalBytes: 0, ruleCount: 0 };

    const writtenSet = new Set(Object.keys(built.payload));
    const staleSet = new Set<string>(Object.keys(allSync).filter((k) => isRulesSyncKey(k) && !writtenSet.has(k)));
    for (let i = built.shardCount; i < DOMAIN_RULES_MAX_SHARDS; i += 1) {
      const key = `${STORAGE_KEYS.sync.rulesChunkPrefix}${i}`;
      if (key in allSync) staleSet.add(key);
    }
    const staleKeys = Array.from(staleSet);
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

/** Pulls synced domain rule shards, merges them with the local mirror, and persists the result. */
export async function pullDomainRulesFromCloud(taxonomy?: TaxonomyEnvelope): Promise<DomainRule[]> {
  if (!hasSyncStorage()) return listDomainRules(taxonomy);
  await runRulesSyncOp(async () => {
    const allSync = await chrome.storage.sync.get(null);
    const remoteTuples = extractRemoteTuples(allSync);
    if (remoteTuples.length > 0) await mergeRemoteIntoLocal(remoteTuples);
  });
  return listDomainRules(taxonomy);
}

/** Schedules a debounced MV3 alarm (`tmto:rulesSyncFlush`) when `chrome.alarms` is available. */
export async function scheduleDomainRulesSync(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.alarms?.create) return;
  await Promise.resolve(chrome.alarms.create(ALARM_NAMES.rulesSyncFlush, { delayInMinutes: SYNC_DEBOUNCE_MINUTES }));
}

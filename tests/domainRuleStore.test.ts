import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALARM_NAMES,
  DOMAIN_RULES_MAX,
  DOMAIN_RULES_MAX_SHARDS,
  STORAGE_KEYS,
  SYNC_CHUNK_SAFE_BYTES,
  SYNC_DEBOUNCE_MINUTES,
  SYNC_QUOTA_BYTES,
  createDefaultTaxonomy,
} from '../src/config/constants';
import type { TaxonomyEnvelope } from '../src/models/types';
import type { DomainRule, DomainRuleTuple } from '../src/models/wave3Types';
import {
  clearLearnedDomainRules,
  getDomainRulesEnvelope,
  getDomainRulesSummary,
  listDomainRules,
  matchDomainRule,
  matchDomainRuleSync,
  mergeDomainRuleTuples,
  normalizeRuleDomain,
  packDomainRuleShards,
  pinDomainRule,
  pullDomainRulesFromCloud,
  recordDomainLearn,
  removeDomainRule,
  scheduleDomainRulesSync,
  scoreDomainRule,
  syncDomainRulesToCloud,
  unpackDomainRuleShards,
} from '../src/storage/domainRuleStore';
import { utf8ByteLength } from '../src/storage/syncStore';

let localStore: Record<string, unknown>;
let syncStore: Record<string, unknown>;
let alarmCreateSpy: ReturnType<typeof vi.fn>;
let syncGetMock: ReturnType<typeof vi.fn<(keys?: string | string[] | Record<string, unknown> | null) => Promise<Record<string, unknown>>>>;
let syncSetMock: ReturnType<typeof vi.fn>;
let syncRemoveMock: ReturnType<typeof vi.fn>;

function makeStorageArea(backing: () => Record<string, unknown>) {
  const get = vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
    const store = backing();
    if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {};
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) if (k in store) out[k] = store[k];
      return out;
    }
    if (keys && typeof keys === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, fallback] of Object.entries(keys)) out[k] = k in store ? store[k] : fallback;
      return out;
    }
    return { ...store };
  });
  const set = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(backing(), items);
  });
  const remove = vi.fn(async (keys: string | string[]) => {
    const store = backing();
    for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
  });
  return { get, set, remove };
}

function installChromeMock() {
  localStore = {};
  syncStore = {};
  alarmCreateSpy = vi.fn(async () => undefined);
  const local = makeStorageArea(() => localStore);
  const syncArea = makeStorageArea(() => syncStore);
  syncGetMock = syncArea.get;
  syncSetMock = syncArea.set;
  syncRemoveMock = syncArea.remove;
  const getBytesInUse = vi.fn(async (keys?: string | string[] | null) => {
    const list = keys === null || keys === undefined ? Object.keys(syncStore) : Array.isArray(keys) ? keys : [keys];
    return list.reduce((sum, key) => {
      if (!(key in syncStore)) return sum;
      return sum + utf8ByteLength(key) + utf8ByteLength(JSON.stringify(syncStore[key]) ?? '');
    }, 0);
  });
  vi.stubGlobal('chrome', {
    storage: { local, sync: { ...syncArea, getBytesInUse } },
    alarms: { create: alarmCreateSpy },
  });
}

function makeTaxonomy(disabledKeys: string[] = []): TaxonomyEnvelope {
  const tax = createDefaultTaxonomy('dev-test');
  tax.categories = tax.categories.map((c) =>
    disabledKeys.includes(c.categoryKey) ? { ...c, enabled: false } : c,
  );
  return tax;
}

describe('domainRuleStore', () => {
  beforeEach(() => installChromeMock());
  afterEach(() => vi.unstubAllGlobals());

  describe('normalizeRuleDomain', () => {
    it('normalizes valid http/https URLs and strips credentials, port, path, query, fragment, www., and trailing dot', () => {
      expect(normalizeRuleDomain('https://user:pass@www.GitHub.com:8443/org/repo?token=abc#sec')).toBe('github.com');
      expect(normalizeRuleDomain('http://docs.google.com/document/d/123')).toBe('docs.google.com');
      expect(normalizeRuleDomain('https://WWW.Router.LAN./status')).toBe('router.lan');
      expect(normalizeRuleDomain('http://localhost:3000/dashboard')).toBe('localhost');
      expect(normalizeRuleDomain('www.Example.COM.')).toBe('example.com');
      expect(normalizeRuleDomain('a.b')).toBe('a.b');
      expect(normalizeRuleDomain('localhost')).toBe('localhost');
    });

    it('rejects non-http(s) schemes, emails, paths/queries without scheme, IPv6 brackets, single labels, and >120 chars', () => {
      expect(normalizeRuleDomain('chrome://extensions')).toBeNull();
      expect(normalizeRuleDomain('file:///Users/me/tab.html')).toBeNull();
      expect(normalizeRuleDomain('about:blank')).toBeNull();
      expect(normalizeRuleDomain('javascript:alert(1)')).toBeNull();
      expect(normalizeRuleDomain('data:text/html,hi')).toBeNull();
      expect(normalizeRuleDomain('edge://settings')).toBeNull();
      expect(normalizeRuleDomain('user@example.com')).toBeNull();
      expect(normalizeRuleDomain('example.com/path')).toBeNull();
      expect(normalizeRuleDomain('example.com?q=1')).toBeNull();
      expect(normalizeRuleDomain('example.com#hash')).toBeNull();
      expect(normalizeRuleDomain('example.com:8080')).toBeNull();
      expect(normalizeRuleDomain('bad host.com')).toBeNull();
      expect(normalizeRuleDomain('bad\nhost.com')).toBeNull();
      expect(normalizeRuleDomain('[::1]')).toBeNull();
      expect(normalizeRuleDomain('http://[::1]:8080/')).toBeNull();
      expect(normalizeRuleDomain('a')).toBeNull();
      expect(normalizeRuleDomain('intranet')).toBeNull();
      expect(normalizeRuleDomain('')).toBeNull();

      const exactly120 = `${'a'.repeat(58)}.${'b'.repeat(57)}.com`;
      expect(exactly120.length).toBe(120);
      expect(normalizeRuleDomain(exactly120)).toBe(exactly120);
      expect(normalizeRuleDomain(`${'a'.repeat(58)}.${'b'.repeat(58)}.com`)).toBeNull();
    });
  });

  describe('two-tier eviction and 350-pinned cap', () => {
    it('computes LFU+LRU unpinned score and Infinity for pinned rules', () => {
      const nowEpoch = 30_000_000;
      const recent: DomainRule = { domain: 'a.com', categoryKey: 'research', hitCount: 3, lastUsedEpochMin: nowEpoch, pinned: false };
      const sevenDaysOld: DomainRule = { domain: 'b.com', categoryKey: 'research', hitCount: 3, lastUsedEpochMin: nowEpoch - 7 * 1440, pinned: false };
      const pinned: DomainRule = { domain: 'c.com', categoryKey: 'research', hitCount: 1, lastUsedEpochMin: 0, pinned: true };

      expect(scoreDomainRule(recent, nowEpoch)).toBeCloseTo(5, 5);
      expect(scoreDomainRule(sevenDaysOld, nowEpoch)).toBeCloseTo(4, 5);
      expect(scoreDomainRule(pinned, nowEpoch)).toBe(Number.POSITIVE_INFINITY);
    });

    it('evicts lowest-scoring unpinned rules at 350 while keeping pinned rules immune', async () => {
      const tax = makeTaxonomy();
      const baseMs = 1_750_000_000_000;
      const baseEpoch = Math.floor(baseMs / 60_000);
      const seeded: DomainRuleTuple[] = [
        ['pinned-old.com', 'finance', 1, 100, 1],
        ['weakest-unpinned.com', 'research', 1, baseEpoch - 30 * 1440, 0],
      ];
      for (let i = 0; i < DOMAIN_RULES_MAX - 2; i += 1) {
        seeded.push([`site-${i}.com`, 'productivity', 5, baseEpoch, 0]);
      }
      localStore[STORAGE_KEYS.local.domainRules] = {
        schemaVersion: 1,
        updatedAt: new Date(baseMs).toISOString(),
        rules: seeded,
      };

      const pinRes = await pinDomainRule('https://new-pin.org/home', 'research', tax, baseMs);
      expect(pinRes).toEqual({
        ok: true,
        rule: { domain: 'new-pin.org', categoryKey: 'research', hitCount: 1, lastUsedEpochMin: baseEpoch, pinned: true },
        evictedDomain: 'weakest-unpinned.com',
      });

      const rules = await listDomainRules(tax);
      expect(rules).toHaveLength(DOMAIN_RULES_MAX);
      expect(rules.some((r) => r.domain === 'pinned-old.com' && r.pinned)).toBe(true);
      expect(rules.some((r) => r.domain === 'weakest-unpinned.com')).toBe(false);
    });

    it('returns capped error when all 350 slots are pinned, but allows updating an already-pinned domain', async () => {
      const tax = makeTaxonomy();
      const nowMs = 1_750_000_000_000;
      const epoch = Math.floor(nowMs / 60_000);
      const allPinned: DomainRuleTuple[] = Array.from({ length: DOMAIN_RULES_MAX }, (_, i) => [
        `pin-${i}.com`, 'productivity', 1, epoch, 1,
      ]);
      localStore[STORAGE_KEYS.local.domainRules] = {
        schemaVersion: 1,
        updatedAt: new Date(nowMs).toISOString(),
        rules: allPinned,
      };

      const rejected = await pinDomainRule('brand-new.com', 'finance', tax, nowMs);
      expect(rejected).toEqual({
        ok: false,
        capped: true,
        error: 'All 350 domain rule slots are pinned. Remove a pinned rule first.',
      });

      const updated = await pinDomainRule('https://www.pin-0.com/app', 'finance', tax, nowMs + 60_000);
      expect(updated.ok).toBe(true);
      if (updated.ok) {
        expect(updated.rule.categoryKey).toBe('finance');
        expect(updated.evictedDomain).toBeNull();
      }
    });

    it('validates taxonomy categoryKey on pin and keeps pin resilient when sync throws', async () => {
      const tax = makeTaxonomy(['entertainment']);
      await expect(pinDomainRule('youtube.com', 'entertainment', tax)).rejects.toThrow(/enabled taxonomy category/);
      await expect(pinDomainRule('youtube.com', 'media', tax)).rejects.toThrow(/enabled taxonomy category/);
      await expect(pinDomainRule('not-valid', 'productivity', tax)).rejects.toThrow(/Invalid URL or domain/);

      syncSetMock.mockRejectedValueOnce(new Error('QUOTA_BYTES quota exceeded'));
      const res = await pinDomainRule('github.com', 'productivity', tax);
      expect(res.ok).toBe(true);
      const rules = await listDomainRules(tax);
      expect(rules.map((r) => r.domain)).toEqual(['github.com']);
    });
  });

  describe('learning, drag vs organize, matching, and clearing', () => {
    it('tracks hit counts for organize vs drag, respects pinned rules, and schedules sync alarm', async () => {
      const tax = makeTaxonomy(['travel']);
      const t0 = 1_750_000_000_000;
      await pinDomainRule('chase.com', 'finance', tax, t0);
      const applied = await recordDomainLearn(
        [
          { urlOrDomain: 'https://news.ycombinator.com/item?id=1', categoryKey: 'research', source: 'organize' },
          { urlOrDomain: 'https://www.bestbuy.com/site/123', categoryKey: 'shopping', source: 'drag' },
          { urlOrDomain: 'https://chase.com/accounts', categoryKey: 'shopping', source: 'drag' },
          { urlOrDomain: 'https://expedia.com', categoryKey: 'travel', source: 'organize' },
          { urlOrDomain: 'https://amazon.com/dp/B001', categoryKey: 'shopping', source: 'drag' },
        ],
        tax,
        t0 + 120_000,
      );
      expect(applied).toBe(2);
      expect(alarmCreateSpy).toHaveBeenCalledWith(ALARM_NAMES.rulesSyncFlush, { delayInMinutes: SYNC_DEBOUNCE_MINUTES });
      expect(await matchDomainRule('https://amazon.com/cart', tax)).toBeNull();

      const hnMatch = await matchDomainRule('https://news.ycombinator.com/newest', tax);
      expect(hnMatch?.confidence).toBe('learned');
      expect(hnMatch?.rule.hitCount).toBe(1);

      const bestbuyMatch = await matchDomainRule('https://bestbuy.com/cart', tax);
      expect(bestbuyMatch?.confidence).toBe('high');
      expect(bestbuyMatch?.rule.hitCount).toBe(2);

      const chaseMatch = await matchDomainRule('https://chase.com', tax);
      expect(chaseMatch?.confidence).toBe('pinned');
      expect(chaseMatch?.rule.categoryKey).toBe('finance');

      // Second organize bumps HN to high confidence; sync matcher works in-memory.
      await recordDomainLearn([{ urlOrDomain: 'news.ycombinator.com', categoryKey: 'research', source: 'organize' }], tax, t0 + 180_000);
      const rules = await listDomainRules(tax);
      const validKeys = new Set(tax.categories.filter((c) => c.enabled).map((c) => c.categoryKey));
      expect(matchDomainRuleSync('https://news.ycombinator.com', rules, validKeys)?.confidence).toBe('high');

      // clearLearnedDomainRules removes learned rules while keeping pinned rules.
      const cleared = await clearLearnedDomainRules();
      expect(cleared).toBe(2);
      expect((await listDomainRules(tax)).map((r) => r.domain)).toEqual(['chase.com']);
      expect(await removeDomainRule('https://chase.com')).toBe(true);
      expect(await removeDomainRule('https://chase.com')).toBe(false);
    });

    it('resets hitCount when an unpinned rule flips category (1 for organize, 2 for drag)', async () => {
      const tax = makeTaxonomy();
      localStore[STORAGE_KEYS.local.domainRules] = {
        schemaVersion: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        rules: [
          ['flip-org.com', 'research', 50, 100, 0],
          ['flip-drag.com', 'research', 50, 100, 0],
        ],
      };
      await recordDomainLearn([
        { urlOrDomain: 'flip-org.com', categoryKey: 'finance', source: 'organize' },
        { urlOrDomain: 'flip-drag.com', categoryKey: 'finance', source: 'drag' },
      ], tax);
      expect(await matchDomainRule('https://flip-org.com', tax)).toMatchObject({
        confidence: 'learned', rule: { categoryKey: 'finance', hitCount: 1 },
      });
      expect(await matchDomainRule('https://flip-drag.com', tax)).toMatchObject({
        confidence: 'high', rule: { categoryKey: 'finance', hitCount: 2 },
      });
    });
  });

  describe('sharding, packing/unpacking, sync pruning, and cross-device merge', () => {
    it('packs <= 3 shards strictly <= 7600 UTF-8 bytes and trims lowest-ranked unpinned rules on overflow', () => {
      const epoch = 29_000_000;
      const longTuples: DomainRuleTuple[] = [
        ['pinned-must-keep.org', 'finance', 1, 10, 1],
      ];
      for (let i = 0; i < DOMAIN_RULES_MAX - 1; i += 1) {
        const labelA = `s${String(i).padStart(3, '0')}-${'x'.repeat(48)}`;
        const labelB = 'y'.repeat(50);
        longTuples.push([`${labelA}.${labelB}.com`, 'productivity', i + 1, epoch + i, 0]);
      }

      const packed = packDomainRuleShards(longTuples);
      expect(packed.shards.length).toBeLessThanOrEqual(DOMAIN_RULES_MAX_SHARDS);
      expect(packed.totalBytes).toBeLessThan(23 * 1024);
      for (const shard of packed.shards) {
        expect(utf8ByteLength(shard)).toBeLessThanOrEqual(SYNC_CHUNK_SAFE_BYTES);
        expect(() => JSON.parse(shard)).not.toThrow();
      }
      expect(packed.packedTuples.length).toBeLessThan(DOMAIN_RULES_MAX);
      expect(packed.packedTuples.some((t) => t[0] === 'pinned-must-keep.org')).toBe(true);

      const unpacked = unpackDomainRuleShards(
        { schemaVersion: 1, shardCount: packed.shards.length },
        packed.shards,
      );
      expect(unpacked).toHaveLength(packed.packedTuples.length);
    });

    it('rejects malformed shards/tuples and stale chunks beyond meta.shardCount', () => {
      const valid = JSON.stringify([['github.com', 'productivity', 4, 100, 1]]);
      const badEntries = JSON.stringify([
        ['not-valid-email@x.com', 'productivity', 1, 100, 0],
        ['chrome://settings', 'productivity', 1, 100, 0],
        ['bad.com', '', 1, 100, 0],
        ['neg.com', 'finance', -1, 100, 0],
        ['flag.com', 'finance', 1, 100, 2],
        ['good.com', 'finance', 2, 200, 0],
      ]);
      const staleChunk = JSON.stringify([['stale.com', 'media', 9, 999, 0]]);

      const result = unpackDomainRuleShards(
        { schemaVersion: 1, shardCount: 2 },
        [valid, badEntries, staleChunk],
      );
      expect(result).toEqual([
        ['github.com', 'productivity', 4, 100, 1],
        ['good.com', 'finance', 2, 200, 0],
      ]);
      expect(unpackDomainRuleShards({ schemaVersion: 99, shardCount: 1 }, [valid])).toEqual([]);
      expect(unpackDomainRuleShards({ schemaVersion: 1, shardCount: 1 }, ['{not-json'])).toEqual([]);
    });

    it('syncDomainRulesToCloud writes meta + c0..cN and prunes stale shards when rule count drops', async () => {
      const tax = makeTaxonomy();
      const epoch = 29_000_000;
      const many: DomainRuleTuple[] = Array.from({ length: 240 }, (_, i) => [
        `l${String(i).padStart(3, '0')}-${'z'.repeat(40)}.${'w'.repeat(30)}.example.com`,
        'research',
        2,
        epoch,
        0,
      ]);
      localStore[STORAGE_KEYS.local.domainRules] = {
        schemaVersion: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        rules: many,
      };

      const firstSync = await syncDomainRulesToCloud();
      expect(firstSync.shardCount).toBe(3);
      expect(`${STORAGE_KEYS.sync.rulesChunkPrefix}2` in syncStore).toBe(true);
      expect(`${STORAGE_KEYS.sync.rulesChunkPrefix}3` in syncStore).toBe(false);

      // Shrink rules to 1 entry; stale c1 and c2 must be removed.
      await clearLearnedDomainRules();
      await pinDomainRule('only.com', 'productivity', tax);
      const summary = await getDomainRulesSummary(tax);
      expect(summary.totalCount).toBe(1);
      expect(summary.shardCount).toBe(1);
      expect(`${STORAGE_KEYS.sync.rulesChunkPrefix}0` in syncStore).toBe(true);
      expect(`${STORAGE_KEYS.sync.rulesChunkPrefix}1` in syncStore).toBe(false);
      expect(`${STORAGE_KEYS.sync.rulesChunkPrefix}2` in syncStore).toBe(false);
      expect(syncRemoveMock).toHaveBeenCalled();
    });

    it('syncDomainRulesToCloud respects remaining SYNC_QUOTA_BYTES gracefully', async () => {
      syncStore['tmto:sync:other'] = 'a'.repeat(SYNC_QUOTA_BYTES - 50);
      localStore[STORAGE_KEYS.local.domainRules] = {
        schemaVersion: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        rules: [['a.com', 'research', 2, 100, 0]],
      };
      const res = await syncDomainRulesToCloud();
      expect(res).toEqual({ shardCount: 0, totalBytes: 0, ruleCount: 0 });
    });

    it('merges local and remote rules deterministically and pulls from cloud', async () => {
      const local: DomainRuleTuple[] = [
        ['pinned-vs-unpinned.com', 'finance', 1, 100, 1],
        ['both-pinned.com', 'finance', 5, 100, 1],
        ['hits-win.com', 'research', 2, 500, 0],
        ['tie-time.com', 'research', 3, 100, 0],
      ];
      const remote: DomainRuleTuple[] = [
        ['pinned-vs-unpinned.com', 'shopping', 50, 999, 0],
        ['both-pinned.com', 'inbox', 1, 200, 1],
        ['hits-win.com', 'shopping', 5, 100, 0],
        ['tie-time.com', 'media', 3, 250, 0],
        ['remote-only.com', 'travel', 4, 300, 0],
      ];

      const merged = mergeDomainRuleTuples(local, remote, 1000);
      const byDomain = new Map(merged.map((t) => [t[0], t]));
      expect(byDomain.get('pinned-vs-unpinned.com')).toEqual(['pinned-vs-unpinned.com', 'finance', 1, 100, 1]);
      expect(byDomain.get('both-pinned.com')).toEqual(['both-pinned.com', 'inbox', 1, 200, 1]);
      expect(byDomain.get('hits-win.com')).toEqual(['hits-win.com', 'shopping', 5, 100, 0]);
      expect(byDomain.get('tie-time.com')).toEqual(['tie-time.com', 'media', 3, 250, 0]);
      expect(byDomain.get('remote-only.com')).toEqual(['remote-only.com', 'travel', 4, 300, 0]);

      // pullDomainRulesFromCloud merges remote sync shards into local store while preserving unknown fields.
      const tax = makeTaxonomy();
      localStore[STORAGE_KEYS.local.domainRules] = {
        schemaVersion: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        rules: [['local.com', 'productivity', 2, 100, 0]],
        futureFlag: 'keep-me',
        extraNested: { v: 42 },
      };
      const packed = packDomainRuleShards([['cloud.com', 'inbox', 3, 200, 1]]);
      syncStore[STORAGE_KEYS.sync.rulesMeta] = { schemaVersion: 1, shardCount: packed.shards.length };
      syncStore[`${STORAGE_KEYS.sync.rulesChunkPrefix}0`] = packed.shards[0];

      const pulled = await pullDomainRulesFromCloud(tax);
      expect(pulled.map((r) => r.domain)).toEqual(['cloud.com', 'local.com']);

      const env = await getDomainRulesEnvelope();
      expect(env.futureFlag).toBe('keep-me');
      expect(env.extraNested).toEqual({ v: 42 });
    });

    it('preserves unknown envelope fields across pin, learn, remove, and clear', async () => {
      const tax = makeTaxonomy();
      localStore[STORAGE_KEYS.local.domainRules] = {
        schemaVersion: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        rules: [],
        unknownTop: { keep: true },
        unknownTag: 'v9',
      };
      await pinDomainRule('docs.google.com', 'productivity', tax);
      expect(await recordDomainLearn([{ urlOrDomain: 'reddit.com', categoryKey: 'social', source: 'drag' }], tax)).toBe(0);
      await recordDomainLearn([{ urlOrDomain: 'nytimes.com', categoryKey: 'research', source: 'drag' }], tax);
      await clearLearnedDomainRules();
      await removeDomainRule('docs.google.com');

      const env = await getDomainRulesEnvelope();
      expect(env.unknownTop).toEqual({ keep: true });
      expect(env.unknownTag).toBe('v9');
    });

    it('scheduleDomainRulesSync is a no-op when chrome.alarms is unavailable', async () => {
      vi.stubGlobal('chrome', { storage: { local: makeStorageArea(() => localStore) } });
      await expect(scheduleDomainRulesSync()).resolves.toBeUndefined();
    });

    it('syncDomainRulesToCloud merges remote rules by default and honors { mergeRemote: false } on deletion', async () => {
      const tax = makeTaxonomy();
      const packed = packDomainRuleShards([['remote-device.com', 'finance', 4, 200, 1]]);
      syncStore[STORAGE_KEYS.sync.rulesMeta] = { schemaVersion: 1, shardCount: packed.shards.length };
      syncStore[`${STORAGE_KEYS.sync.rulesChunkPrefix}0`] = packed.shards[0];
      localStore[STORAGE_KEYS.local.domainRules] = {
        schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z', rules: [['local-device.com', 'research', 2, 100, 0]],
      };
      expect((await syncDomainRulesToCloud()).ruleCount).toBe(2);
      expect((await listDomainRules(tax)).map((r) => r.domain).sort()).toEqual(['local-device.com', 'remote-device.com']);
      expect(await removeDomainRule('remote-device.com')).toBe(true);
      syncStore[`${STORAGE_KEYS.sync.rulesChunkPrefix}0`] = packDomainRuleShards([['stale.com', 'media', 3, 300, 0]]).shards[0];
      expect((await syncDomainRulesToCloud({ mergeRemote: false })).ruleCount).toBe(1);
      expect((await pullDomainRulesFromCloud(tax)).map((r) => r.domain)).toEqual(['local-device.com']);
    });

    it('serializes concurrent syncDomainRulesToCloud calls without clobbering meta.shardCount', async () => {
      const many: DomainRuleTuple[] = Array.from({ length: 240 }, (_, i) => [
        `c${String(i).padStart(3, '0')}-${'z'.repeat(40)}.${'w'.repeat(30)}.example.com`, 'research', 2, 29_000_000, 0,
      ]);
      localStore[STORAGE_KEYS.local.domainRules] = { schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z', rules: many };
      const origGet = syncGetMock.getMockImplementation()!;
      let active = 0;
      let maxActive = 0;
      syncGetMock.mockImplementation(async (keys) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        try { return await origGet(keys); } finally { active -= 1; }
      });
      const first = syncDomainRulesToCloud();
      await new Promise((r) => setTimeout(r, 1));
      localStore[STORAGE_KEYS.local.domainRules] = {
        schemaVersion: 1, updatedAt: '2026-01-01T00:01:00.000Z', rules: [['only.com', 'productivity', 1, 29_000_001, 1]],
      };
      await Promise.all([first, syncDomainRulesToCloud({ mergeRemote: false })]);
      expect(maxActive).toBe(1);
      expect((syncStore[STORAGE_KEYS.sync.rulesMeta] as { shardCount: number }).shardCount).toBe(1);
      expect(`${STORAGE_KEYS.sync.rulesChunkPrefix}1` in syncStore).toBe(false);
    });
  });
});

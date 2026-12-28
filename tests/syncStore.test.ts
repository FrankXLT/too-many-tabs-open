import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALARM_NAMES,
  SCHEMA_VERSION,
  STORAGE_KEYS,
  SYNC_CHUNK_SAFE_BYTES,
  SYNC_DEBOUNCE_MINUTES,
  SYNC_DEVICE_MAX_TABS,
  SYNC_ITEM_MAX_BYTES,
  SYNC_QUOTA_BYTES,
  SYNC_TITLE_MAX_LEN,
  SYNC_URL_MAX_LEN,
  createDefaultTaxonomy,
} from '../src/config/constants';
import type { TaxonomyEnvelope, VirtualTreeState } from '../src/models/types';
import {
  buildDeviceSyncTabs,
  flushDeviceSnapshot,
  pullTaxonomyFromCloud,
  readAllDeviceSnapshots,
  sanitizeTitleForSync,
  sanitizeUrlForSync,
  scheduleDeviceSync,
  shardArrayByBytes,
  syncTaxonomyToCloud,
  updateDeviceLabel,
  utf8ByteLength,
} from '../src/storage/syncStore';

let localStore: Record<string, unknown>;
let syncStore: Record<string, unknown>;
let alarmCreateSpy: ReturnType<typeof vi.fn>;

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

function makeTree(
  windowId: number,
  entries: Array<{ tabId: number; categoryKey: string; subgroupId?: string; subgroupTitle?: string }>,
): VirtualTreeState {
  const subgroups: VirtualTreeState['windows'][string]['subgroups'] = {};
  const assignments: VirtualTreeState['windows'][string]['assignments'] = {};
  for (const e of entries) {
    if (e.subgroupId && e.subgroupTitle) {
      subgroups[e.subgroupId] = {
        subgroupId: e.subgroupId,
        parentCategoryKey: e.categoryKey,
        title: e.subgroupTitle,
        collapsed: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        origin: 'local',
      };
    }
    assignments[String(e.tabId)] = {
      tabId: e.tabId,
      windowId,
      categoryKey: e.categoryKey,
      subgroupId: e.subgroupId ?? null,
      assignedBy: 'rule',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    detachedTabIds: [],
    windows: { [String(windowId)]: { windowId, subgroups, collapsedCategories: [], assignments, updatedAt: '2026-01-01T00:00:00.000Z' } },
  };
}

const makeTab = (id: number, windowId: number, url: string, title = 'Tab'): chrome.tabs.Tab =>
  ({ id, windowId, url, title, index: id, highlighted: false, active: false, pinned: false, incognito: false, selected: false, discarded: false, autoDiscardable: true, groupId: -1 }) as chrome.tabs.Tab;

describe('syncStore', () => {
  beforeEach(() => installChromeMock());
  afterEach(() => vi.unstubAllGlobals());

  it('utf8ByteLength counts ASCII, CJK, and emoji multi-byte sequences accurately', () => {
    expect(utf8ByteLength('')).toBe(0);
    expect(utf8ByteLength('abc-123')).toBe(7);
    expect(utf8ByteLength('你好')).toBe(6);
    expect(utf8ByteLength('🚀')).toBe(4);
    expect(utf8ByteLength('hi你好🚀')).toBe(2 + 6 + 4);
  });

  it('sanitizeUrlForSync strips credentials, sensitive params, secrets, and enforces length cap', () => {
    expect(sanitizeUrlForSync('https://github.com/org/repo')).toBe('https://github.com/org/repo');

    const sensitiveUrl =
      'https://user:pass@app.example.com/u/alice@corp.com/AIzaSyDummyKey1234567890abcd/eyJabc123.def456.ghi789' +
      '?access_token=a&token=b&code=c&api_key=d&key=e&sig=f&session=g&auth=h&password=i&secret=j' +
      '&email=bob@corp.com&id_token=k&refresh_token=l&state=m&nonce=n&client_secret=o' +
      '&q=AIzaSyDummyKey1234567890abcd&jwt=eyJabc123.def456.ghi789&mail=z@y.org&keep=1' +
      '#section-carol@corp.com-eyJabc123.def456.ghi789';
    const cleaned = sanitizeUrlForSync(sensitiveUrl);
    expect(cleaned).not.toMatch(/user|pass|alice@corp\.com|bob@corp\.com|carol@corp\.com|z@y\.org|AIza|eyJ/);
    for (const p of [
      'access_token=', 'token=', 'code=', 'api_key=', 'key=', 'sig=', 'session=', 'auth=',
      'password=', 'secret=', 'email=', 'id_token=', 'refresh_token=', 'state=', 'nonce=', 'client_secret=',
    ]) {
      expect(cleaned).not.toContain(p);
    }
    expect(cleaned).toContain('keep=1');
    expect(cleaned).toContain('https://app.example.com/');

    expect(sanitizeUrlForSync('https://app.example.com/cb#access_token=secret&state=123')).toBe('https://app.example.com/cb');
    const longUrl = `https://example.com/${'a'.repeat(SYNC_URL_MAX_LEN + 50)}?keep=1#frag`;
    expect(sanitizeUrlForSync(longUrl).length).toBeLessThanOrEqual(SYNC_URL_MAX_LEN);
  });

  it('sanitizeTitleForSync scrubs emails, Google API keys, JWTs, and truncates cleanly', () => {
    const raw = '  Mail alice@example.com key AIzaSyDummyKey1234567890abcd jwt eyJabc123.def456.ghi789   docs  ';
    const scrubbed = sanitizeTitleForSync(raw);
    expect(scrubbed).not.toMatch(/alice@example\.com|AIza|eyJ/);
    expect(scrubbed).toBe('Mail redacted key redacted jwt redacted docs');

    const longTitle = `${'word '.repeat(30)}tail`;
    const truncated = sanitizeTitleForSync(longTitle);
    expect(truncated.length).toBeLessThanOrEqual(SYNC_TITLE_MAX_LEN);
    expect(truncated.endsWith(' ')).toBe(false);
  });

  it('buildDeviceSyncTabs filters assigned groupable tabs, deduplicates sanitized URLs, and caps at SYNC_DEVICE_MAX_TABS', () => {
    const entries: Array<{ tabId: number; categoryKey: string; subgroupId?: string; subgroupTitle?: string }> = [];
    const liveTabs: chrome.tabs.Tab[] = [
      makeTab(1, 10, 'chrome://settings', 'Settings'),
      makeTab(2, 10, 'https://unassigned.example.com', 'Unassigned'),
      makeTab(3, 10, 'https://github.com/org/repo?token=one', 'Repo A'),
      makeTab(4, 10, 'https://github.com/org/repo?token=two', 'Repo Dup'),
    ];
    entries.push({ tabId: 1, categoryKey: 'productivity' });
    entries.push({ tabId: 3, categoryKey: 'productivity', subgroupId: 'sg-1', subgroupTitle: 'Core alice@example.com' });
    entries.push({ tabId: 4, categoryKey: 'productivity' });
    for (let i = 10; i < 10 + SYNC_DEVICE_MAX_TABS + 10; i += 1) {
      liveTabs.push(makeTab(i, 10, `https://site-${i}.example.com/page`, `Title ${i}`));
      entries.push({ tabId: i, categoryKey: 'research' });
    }

    const result = buildDeviceSyncTabs(liveTabs, makeTree(10, entries));
    expect(result).toHaveLength(SYNC_DEVICE_MAX_TABS);
    expect(result[0]).toEqual({
      u: 'https://github.com/org/repo',
      t: 'Repo A',
      c: 'productivity',
      s: 'Core redacted',
    });
    expect(result[1]?.s).toBeNull();
  });

  it('shardArrayByBytes & flushDeviceSnapshot isolate device keys, enforce chunk/total quotas, and prune stale chunks', async () => {
    const items = Array.from({ length: 45 }, (_, i) => ({
      u: `https://docs.example.com/items/${i}/${'x'.repeat(220)}`,
      t: `Item ${i} ${'t'.repeat(40)}`,
      c: 'research',
      s: null,
    }));
    const chunks = shardArrayByBytes('tmto:sync:dev:dev-desktop:c', items, SYNC_CHUNK_SAFE_BYTES);
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((chunk, idx) => {
      const key = `tmto:sync:dev:dev-desktop:c${idx}`;
      const size = utf8ByteLength(key) + utf8ByteLength(JSON.stringify(chunk));
      expect(size).toBeLessThanOrEqual(SYNC_CHUNK_SAFE_BYTES);
      expect(size).toBeLessThan(SYNC_ITEM_MAX_BYTES);
    });

    const desktopTabs = items.map((item, idx) => makeTab(idx + 1, 1, item.u, item.t));
    const desktopTree = makeTree(1, items.map((_, idx) => ({ tabId: idx + 1, categoryKey: 'research' })));
    localStore[STORAGE_KEYS.local.device] = { deviceId: 'dev-desktop', deviceLabel: 'Desktop', windowProfile: null };
    const first = await flushDeviceSnapshot(desktopTabs, desktopTree);
    expect(first.chunks).toBeGreaterThan(1);

    for (const [k, v] of Object.entries(syncStore)) {
      expect(k.startsWith('tmto:sync:dev:dev-desktop:')).toBe(true);
      expect(utf8ByteLength(k) + utf8ByteLength(JSON.stringify(v))).toBeLessThanOrEqual(SYNC_CHUNK_SAFE_BYTES);
    }

    localStore[STORAGE_KEYS.local.device] = { deviceId: 'dev-laptop', deviceLabel: 'Laptop', windowProfile: null };
    await flushDeviceSnapshot([makeTab(99, 2, 'https://news.ycombinator.com', 'HN')], makeTree(2, [{ tabId: 99, categoryKey: 'research' }]));
    expect(syncStore['tmto:sync:dev:dev-desktop:meta']).toBeDefined();
    expect(syncStore['tmto:sync:dev:dev-laptop:meta']).toBeDefined();

    // Shrink desktop from multi-chunk to 1 chunk and verify orphaned higher-index chunks are removed
    localStore[STORAGE_KEYS.local.device] = { deviceId: 'dev-desktop', deviceLabel: 'Desktop', windowProfile: null };
    const shrunk = await flushDeviceSnapshot([makeTab(1, 1, 'https://only.example.com', 'Only')], makeTree(1, [{ tabId: 1, categoryKey: 'research' }]));
    expect(shrunk.chunks).toBe(1);
    expect(syncStore['tmto:sync:dev:dev-desktop:c0']).toBeDefined();
    expect(syncStore['tmto:sync:dev:dev-desktop:c1']).toBeUndefined();

    // Tight remaining quota trims tabs so total sync bytes stay <= SYNC_QUOTA_BYTES
    syncStore['other:heavy'] = 'a'.repeat(SYNC_QUOTA_BYTES - 1_200);
    const tight = await flushDeviceSnapshot(desktopTabs, desktopTree);
    expect(tight.tabCount).toBeLessThan(desktopTabs.length);
    const totalUsed = Object.entries(syncStore).reduce((s, [k, v]) => s + utf8ByteLength(k) + utf8ByteLength(JSON.stringify(v)), 0);
    expect(totalUsed).toBeLessThanOrEqual(SYNC_QUOTA_BYTES);
  });

  it('syncTaxonomyToCloud & pullTaxonomyFromCloud strip forbidden keys, shard large taxonomies, and merge monotonically', async () => {
    localStore[STORAGE_KEYS.local.device] = { deviceId: 'dev-a', deviceLabel: 'A', windowProfile: null };
    const dirtyTax = {
      ...createDefaultTaxonomy('dev-a'),
      geminiApiKey: 'AIzaSecret',
      geminiModel: 'gemini-4-helium',
      modelCache: { models: [] },
      tabId: 1,
      windowId: 2,
      groupId: 3,
      bookmarkFolderId: 'bf-1',
    } as unknown as TaxonomyEnvelope;
    dirtyTax.categories[0] = { ...dirtyTax.categories[0]!, tabId: 9, groupId: 4, bookmarkFolderId: 'x', futureCatField: 'keep' };

    await syncTaxonomyToCloud(dirtyTax);
    const serialized = JSON.stringify(syncStore);
    for (const forbidden of ['geminiApiKey', 'geminiModel', 'modelCache', 'tabId', 'windowId', 'groupId', 'bookmarkFolderId']) {
      expect(serialized).not.toContain(forbidden);
    }

    // Large taxonomy shards across tmto:sync:taxonomy:meta + :c0..
    const largeTax = createDefaultTaxonomy('dev-a');
    largeTax.revision = 10;
    largeTax.updatedAt = '2026-06-01T00:00:00.000Z';
    largeTax.futureTopField = 'from-remote';
    largeTax.categories.push(
      ...Array.from({ length: 35 }, (_, i) => ({
        ...largeTax.categories[0]!,
        categoryKey: `custom-${i}`,
        label: `Custom ${i}`,
        description: `Desc ${'d'.repeat(220)}`,
      })),
    );
    const sharded = await syncTaxonomyToCloud(largeTax);
    expect(sharded.chunks).toBeGreaterThan(1);
    expect(syncStore[STORAGE_KEYS.sync.taxonomy]).toBeUndefined();
    expect(syncStore[STORAGE_KEYS.sync.taxonomyMeta]).toBeDefined();
    expect(syncStore[`${STORAGE_KEYS.sync.taxonomyChunkPrefix}0`]).toBeDefined();

    // Seed older local taxonomy with an unknown field, pull newer remote, assert unknown fields & monotonic revision
    const localTax = createDefaultTaxonomy('dev-a');
    localTax.revision = 2;
    localTax.updatedAt = '2026-01-01T00:00:00.000Z';
    localTax.localUnknown = 'preserve-local';
    localStore[STORAGE_KEYS.local.taxonomy] = localTax;

    const pulled = await pullTaxonomyFromCloud();
    expect(pulled).not.toBeNull();
    expect(pulled?.revision).toBeGreaterThanOrEqual(10);
    expect(pulled?.futureTopField).toBe('from-remote');
    expect(pulled?.localUnknown).toBe('preserve-local');

    // Stale remote revision does not overwrite newer local revision
    (syncStore[STORAGE_KEYS.sync.taxonomyMeta] as Record<string, unknown>).chunkCount = 1;
    syncStore[`${STORAGE_KEYS.sync.taxonomyChunkPrefix}0`] = JSON.stringify({ ...createDefaultTaxonomy('dev-b'), revision: 1, updatedAt: '2025-01-01T00:00:00.000Z' });
    expect(await pullTaxonomyFromCloud()).toBeNull();
  });

  it('readAllDeviceSnapshots reassembles multi-chunk devices, excludes local device, and skips corrupt chunks', async () => {
    syncStore['tmto:sync:dev:dev-local:meta'] = { schemaVersion: 1, deviceId: 'dev-local', deviceLabel: 'Local', updatedAt: '2026-05-01T00:00:00.000Z', chunkCount: 1 };
    syncStore['tmto:sync:dev:dev-local:c0'] = [{ u: 'https://local.example.com', t: 'L', c: 'research', s: null }];

    syncStore['tmto:sync:dev:dev-remote:meta'] = { schemaVersion: 1, deviceId: 'dev-remote', deviceLabel: 'Work', updatedAt: '2026-05-02T00:00:00.000Z', chunkCount: 3 };
    syncStore['tmto:sync:dev:dev-remote:c0'] = [{ u: 'https://a.example.com?token=secret', t: 'A', c: 'research', s: null }];
    syncStore['tmto:sync:dev:dev-remote:c1'] = 'corrupt-non-array';
    syncStore['tmto:sync:dev:dev-remote:c2'] = [{ bad: true }, { u: 'https://b.example.com', t: 'B', c: 'media', s: 'Music' }];

    syncStore['tmto:sync:dev:dev-broken-meta:meta'] = 'not-an-object';
    syncStore['tmto:sync:dev:dev-broken-meta:c0'] = [{ u: 'https://c.example.com', t: 'C', c: 'media', s: null }];

    const snapshots = await readAllDeviceSnapshots('dev-local');
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.deviceId).toBe('dev-remote');
    expect(snapshots[0]?.tabs).toEqual([
      { u: 'https://a.example.com/', t: 'A', c: 'research', s: null },
      { u: 'https://b.example.com/', t: 'B', c: 'media', s: 'Music' },
    ]);
  });

  it('updateDeviceLabel trims to 1-32 chars and defaults empty labels to Chrome Desktop', async () => {
    const trimmed = await updateDeviceLabel('   My Very Long Chromebook Label Beyond Limit   ');
    expect(trimmed.deviceLabel.length).toBeLessThanOrEqual(32);
    expect(trimmed.deviceLabel).toBe('My Very Long Chromebook Label Be');

    const defaulted = await updateDeviceLabel('   ');
    expect(defaulted.deviceLabel).toBe('Chrome Desktop');
  });

  it('scheduleDeviceSync creates the debounced syncFlush alarm', async () => {
    await scheduleDeviceSync();
    expect(alarmCreateSpy).toHaveBeenCalledTimes(1);
    expect(alarmCreateSpy).toHaveBeenCalledWith(ALARM_NAMES.syncFlush, { delayInMinutes: SYNC_DEBOUNCE_MINUTES });
  });
});

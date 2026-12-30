import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultTaxonomy,
  DOMAIN_RULES_MAX,
  DOMAIN_RULES_MAX_SHARDS,
  SCHEMA_VERSION,
  STORAGE_KEYS,
  SYNC_CHUNK_SAFE_BYTES,
} from '../src/config/constants';
import {
  extractScopedCandidates,
  matchesScopedRule,
  parseAnyRuleTuple,
} from '../src/grouping/chameleonHubs';
import { handleWave6Message } from '../src/grouping/wave6MessageHandler';
import type { TaxonomyEnvelope } from '../src/models/types';
import type { AnyRuleTuple, ScopedRule, ScopedRuleTuple } from '../src/models/wave6Types';
import {
  deriveGraduationSignature,
  getPendingGraduation,
  isLearnFromDragsEnabled,
  recordManualDragCorrection,
  resolveGraduationAction,
  setLearnFromDrags,
} from '../src/storage/correctionTracker';
import {
  listDomainRules,
  matchDomainRule,
  matchDomainRuleSync,
  mergeDomainRuleTuples,
  packDomainRuleShards,
  pinDomainRule,
  pullDomainRulesFromCloud,
  readDomainRulesRaw,
  recordDomainLearn,
  scoreDomainRule,
  syncDomainRulesToCloud,
  unpackDomainRuleShards,
} from '../src/storage/domainRuleStore';
import {
  addCustomChameleonHub,
  getCustomChameleonHubs,
  listScopedRules,
  matchScopedRule,
  matchScopedRuleSync,
  pinScopedRule,
  recordScopedLearn,
  removeCustomChameleonHub,
} from '../src/storage/scopedRuleStore';
import { utf8ByteLength } from '../src/storage/syncStore';

let localStore: Record<string, unknown>;
let sessionStore: Record<string, unknown>;
let syncStore: Record<string, unknown>;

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

function installChromeMock(): void {
  localStore = {};
  sessionStore = {};
  syncStore = {};
  const syncArea = makeStorageArea(() => syncStore);
  const getBytesInUse = vi.fn(async (keys?: string | string[] | null) => {
    const list = keys == null ? Object.keys(syncStore) : Array.isArray(keys) ? keys : [keys];
    return list.reduce((sum, key) => {
      if (!(key in syncStore)) return sum;
      return sum + utf8ByteLength(key) + utf8ByteLength(JSON.stringify(syncStore[key]) ?? '');
    }, 0);
  });
  vi.stubGlobal('chrome', {
    storage: {
      local: makeStorageArea(() => localStore),
      session: makeStorageArea(() => sessionStore),
      sync: { ...syncArea, getBytesInUse },
    },
    alarms: { create: vi.fn(async () => undefined) },
  });
}

describe('Wave 6 Scoped Rules, Sync Shards, Drag Graduation & Message Handler', () => {
  let taxonomy: TaxonomyEnvelope;

  beforeEach(() => {
    installChromeMock();
    taxonomy = createDefaultTaxonomy('dev-wave6');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('quarantines Chameleon Hubs in recordDomainLearn and unpinned matchDomainRuleSync while honoring explicit pins', async () => {
    await addCustomChameleonHub('obsidian.local');
    const hubUrls = [
      'https://drive.google.com/drive/folders/abc1234567',
      'https://github.com/org/repo',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.reddit.com/r/typescript',
      'http://localhost:3000/dashboard',
      'https://obsidian.local/vault/notes',
    ];
    const learned = await recordDomainLearn(
      hubUrls.map((urlOrDomain) => ({ urlOrDomain, categoryKey: 'productivity', source: 'organize' as const })),
      taxonomy,
    );
    expect(learned).toBe(0);
    expect(await listDomainRules(taxonomy)).toHaveLength(0);

    const fakeUnpinned = ['drive.google.com', 'github.com', 'youtube.com', 'reddit.com', 'localhost', 'obsidian.local'].map(
      (domain) => ({ domain, categoryKey: 'productivity', hitCount: 9, lastUsedEpochMin: 100, pinned: false }),
    );
    for (const url of hubUrls) {
      expect(matchDomainRuleSync(url, fakeUnpinned, taxonomy, 2, ['obsidian.local'])).toBeNull();
    }

    await pinDomainRule('drive.google.com', 'productivity', taxonomy);
    await pinDomainRule('mail.google.com', 'inbox', taxonomy);
    expect((await matchDomainRule('https://drive.google.com/drive/my-drive', taxonomy))?.confidence).toBe('pinned');
    expect((await matchDomainRule('https://mail.google.com/mail/u/0/#inbox', taxonomy))?.rule.categoryKey).toBe('inbox');
  });

  it('matches scoped rules with specificity r > h > p > t, scrubs notification prefixes, and gates hitCount >= 2', async () => {
    const titleCands = extractScopedCandidates(
      'https://drive.google.com/drive/folders/paper12345',
      '(3) Paperless Invoices - Google Drive',
    );
    expect(titleCands.some((c) => c.scopeKind === 't' && c.scopeValue === 'paperless')).toBe(true);
    expect(titleCands.some((c) => c.scopeKind === 'r' && c.scopeValue === 'paper12345')).toBe(true);

    const rules: ScopedRule[] = [
      { hubHost: 'drive.google.com', categoryKey: 'research', scopeKind: 't', scopeValue: 'paperless', hitCount: 5, lastUsedEpochMin: 10, pinned: true, displayLabel: 'Drive · "paperless"' },
      { hubHost: 'drive.google.com', categoryKey: 'finance', scopeKind: 'r', scopeValue: 'paper12345', hitCount: 1, lastUsedEpochMin: 10, pinned: true, displayLabel: 'Drive · paper12345' },
      { hubHost: 'github.com', categoryKey: 'productivity', scopeKind: 'p', scopeValue: 'owner/repo', hitCount: 1, lastUsedEpochMin: 10, pinned: true, displayLabel: 'github · owner/repo' },
      { hubHost: 'reddit.com', categoryKey: 'research', scopeKind: 'p', scopeValue: 'r/ts', hitCount: 1, lastUsedEpochMin: 10, pinned: true, displayLabel: 'reddit · r/ts' },
      { hubHost: 'localhost:3000', categoryKey: 'productivity', scopeKind: 'h', scopeValue: 'localhost:3000', hitCount: 1, lastUsedEpochMin: 10, pinned: true, displayLabel: 'localhost:3000' },
      { hubHost: 'paperless.lan:8000', categoryKey: 'finance', scopeKind: 'h', scopeValue: 'paperless.lan:8000', hitCount: 1, lastUsedEpochMin: 10, pinned: true, displayLabel: 'paperless.lan:8000' },
    ];

    // 'r' beats 't' on same Drive tab
    expect(matchScopedRuleSync('https://drive.google.com/drive/folders/paper12345', '(3) Paperless - Google Drive', rules, taxonomy)?.categoryKey).toBe('finance');
    // 't' matches scrubbed notification title when 'r' doesn't match
    expect(matchesScopedRule('https://drive.google.com/drive/folders/other99999', '(3) Paperless - Google Drive', rules[0]!)).toBe(true);
    expect(matchScopedRuleSync('https://github.com/owner/repo/pulls', 'PR #1', rules, taxonomy)?.categoryKey).toBe('productivity');
    expect(matchScopedRuleSync('https://old.reddit.com/r/ts/comments/1', 'TypeScript', rules, taxonomy)?.categoryKey).toBe('research');
    expect(matchScopedRuleSync('http://localhost:3000/app', 'Dev', rules, taxonomy)?.categoryKey).toBe('productivity');
    expect(matchScopedRuleSync('http://paperless.lan:8000/docs', 'Paperless', rules, taxonomy)?.categoryKey).toBe('finance');

    // 'h' beats 't' on same host:port
    const lanRules: ScopedRule[] = [
      { hubHost: 'paperless.lan:8000', categoryKey: 'research', scopeKind: 't', scopeValue: 'archive', hitCount: 3, lastUsedEpochMin: 20, pinned: true, displayLabel: 'paperless · "archive"' },
      rules[5]!,
    ];
    expect(matchScopedRuleSync('http://paperless.lan:8000/docs', 'Archive', lanRules, taxonomy)?.scopeKind).toBe('h');

    // Unpinned learned scoped rule: hitCount === 1 does NOT match; hitCount === 2 matches; pinned beats unpinned
    await recordScopedLearn([{ hubHost: 'github.com', scopeKind: 'p', scopeValue: 'acme/app', categoryKey: 'productivity' }], taxonomy);
    expect(await matchScopedRule('https://github.com/acme/app', 'App', taxonomy)).toBeNull();
    await recordScopedLearn([{ hubHost: 'github.com', scopeKind: 'p', scopeValue: 'acme/app', categoryKey: 'productivity' }], taxonomy);
    expect((await matchScopedRule('https://github.com/acme/app', 'App', taxonomy))?.hitCount).toBe(2);
    await pinScopedRule('github.com', 'p', 'acme/app', 'research', taxonomy);
    expect((await matchScopedRule('https://github.com/acme/app', 'App', taxonomy))?.pinned).toBe(true);
  });

  it('packs/unpacks mixed 5-tuple + 7-tuple 3-shard sync payloads, rejects secrets, and preserves pinned rules on eviction', async () => {
    // Reject secrets, emails, AIza..., eyJ... in parseAnyRuleTuple and shard unpacking
    expect(parseAnyRuleTuple(['user@example.com', 'inbox', 1, 100, 1])).toBeNull();
    expect(parseAnyRuleTuple(['drive.google.com', 'AIzaSyD1234567890abcdef123456', 1, 100, 1])).toBeNull();
    expect(parseAnyRuleTuple(['drive.google.com', 'productivity', 1, 100, 1, 'r', 'AIzaSyD1234567890abcdef123456'])).toBeNull();
    expect(parseAnyRuleTuple(['drive.google.com', 'productivity', 1, 100, 1, 't', 'eyJhbGciOiJIUzI1NiJ9.abc'])).toBeNull();
    expect(parseAnyRuleTuple(['drive.google.com', 'productivity', 1, 100, 1, 't', 'alice@corp.com'])).toBeNull();
    expect(unpackDomainRuleShards({ schemaVersion: SCHEMA_VERSION, shardCount: 1 }, [[['AIzaSyD1234567890abcdef123456', 'productivity', 1, 100, 1]]])).toEqual([]);

    const v050HostTuple: AnyRuleTuple = ['arxiv.org', 'research', 4, 1_000, 1];
    const scopedTuple: ScopedRuleTuple = ['drive.google.com', 'finance', 2, 1_000, 1, 't', 'paperless'];
    const bulkUnpinned: AnyRuleTuple[] = Array.from({ length: 180 }, (_, i) => [
      `host${i}.example.org`,
      'research',
      3,
      900 + i,
      0,
    ]);
    const packed = packDomainRuleShards([v050HostTuple, scopedTuple, ...bulkUnpinned]);
    expect(packed.shards.length).toBeGreaterThanOrEqual(1);
    expect(packed.shards.length).toBeLessThanOrEqual(DOMAIN_RULES_MAX_SHARDS);
    for (const s of packed.shards) expect(utf8ByteLength(s)).toBeLessThanOrEqual(SYNC_CHUNK_SAFE_BYTES);

    const unpacked = unpackDomainRuleShards({ schemaVersion: SCHEMA_VERSION, shardCount: packed.shards.length }, packed.shards);
    expect(unpacked).toContainEqual(v050HostTuple);
    expect(unpacked).toContainEqual(scopedTuple);

    // Full cloud sync round-trip preserving both 5-tuple and 7-tuple
    await pinDomainRule('arxiv.org', 'research', taxonomy);
    await pinScopedRule('drive.google.com', 't', 'paperless', 'finance', taxonomy);
    await syncDomainRulesToCloud({ mergeRemote: false });
    localStore[STORAGE_KEYS.local.domainRules] = { schemaVersion: 1, revision: 1, updatedAt: new Date().toISOString(), rules: [] };
    await pullDomainRulesFromCloud(taxonomy);
    expect((await listDomainRules(taxonomy)).some((r) => r.domain === 'arxiv.org')).toBe(true);
    expect((await listScopedRules(taxonomy)).some((r) => r.scopeValue === 'paperless')).toBe(true);

    // LFU+LRU eviction preserves pinned rules infinitely past DOMAIN_RULES_MAX (350)
    const oldPinnedHost: AnyRuleTuple = ['pinned-old.org', 'finance', 1, 1, 1];
    const oldPinnedScoped: ScopedRuleTuple = ['drive.google.com', 'finance', 1, 1, 1, 't', 'taxes'];
    const floodUnpinned: AnyRuleTuple[] = Array.from({ length: 360 }, (_, i) => [
      `flood-${i}.example.net`,
      'research',
      50,
      50_000 + i,
      0,
    ]);
    const merged = mergeDomainRuleTuples([oldPinnedHost, oldPinnedScoped], floodUnpinned, 60_000);
    expect(merged).toHaveLength(DOMAIN_RULES_MAX);
    expect(merged).toContainEqual(oldPinnedHost);
    expect(merged).toContainEqual(oldPinnedScoped);
    expect(scoreDomainRule({ domain: 'pinned-old.org', categoryKey: 'finance', hitCount: 1, lastUsedEpochMin: 1, pinned: true }, 60_000)).toBe(Number.POSITIVE_INFINITY);
  });

  it('graduates 3 drags for non-hub vs Chameleon Hub without poisoning bare hub hosts', async () => {
    expect(await isLearnFromDragsEnabled()).toBe(true);

    // Same-category drag does not record
    const sameCat = await recordManualDragCorrection({
      tabUrl: 'https://example.org/a', tabTitle: 'Example', fromCategoryKey: 'finance', toCategoryKey: 'finance', taxonomy,
    });
    expect(sameCat).toEqual({ pendingGraduation: null, recorded: false });

    // Bare generic Drive homepage returns null signature
    expect(deriveGraduationSignature('https://drive.google.com/drive/my-drive', 'Google Drive', null, 'productivity', taxonomy)).toBeNull();
    expect(await recordManualDragCorrection({
      tabUrl: 'https://drive.google.com/drive/my-drive', tabTitle: 'Google Drive', fromCategoryKey: null, toCategoryKey: 'productivity', taxonomy,
    })).toEqual({ pendingGraduation: null, recorded: false });

    // 3 drags on non-hub -> Save rule: example.org -> Research -> save_host pins 5-tuple; dismiss resets count
    for (let i = 0; i < 2; i++) {
      const r = await recordManualDragCorrection({
        tabUrl: 'https://example.org/guide', tabTitle: 'Example Guide', fromCategoryKey: 'productivity', toCategoryKey: 'research', taxonomy,
      });
      expect(r.pendingGraduation).toBeNull();
    }
    const thirdNonHub = await recordManualDragCorrection({
      tabUrl: 'https://example.org/guide', tabTitle: 'Example Guide', fromCategoryKey: 'productivity', toCategoryKey: 'research', taxonomy,
    });
    expect(thirdNonHub.pendingGraduation?.displayPattern).toBe('example.org');
    const savedHost = await resolveGraduationAction(thirdNonHub.pendingGraduation!.signatureKey, 'save_host', taxonomy);
    expect(savedHost.ok).toBe(true);
    expect((await matchDomainRule('https://example.org/other', taxonomy))?.confidence).toBe('pinned');

    // Dismiss resets count on another non-hub
    for (let i = 0; i < 3; i++) {
      await recordManualDragCorrection({
        tabUrl: 'https://dismiss.example.org/a', tabTitle: 'Dismiss Test', fromCategoryKey: null, toCategoryKey: 'travel', taxonomy,
      });
    }
    const pendingDismiss = await getPendingGraduation(taxonomy);
    expect(pendingDismiss?.host).toBe('dismiss.example.org');
    expect((await resolveGraduationAction(pendingDismiss!.signatureKey, 'dismiss', taxonomy)).ok).toBe(true);
    expect(await getPendingGraduation(taxonomy)).toBeNull();

    // 3 drags on Chameleon Hub -> Save rule: Drive · "paperless" -> save_scoped pins 7-tuple without bare host poisoning
    for (let i = 0; i < 3; i++) {
      await recordManualDragCorrection({
        tabUrl: 'https://drive.google.com/drive/folders/p12345678', tabTitle: 'Paperless - Google Drive', fromCategoryKey: 'research', toCategoryKey: 'finance', taxonomy,
      });
    }
    const hubPending = await getPendingGraduation(taxonomy);
    expect(hubPending?.displayPattern).toBe('Drive · "paperless"');
    const saveScoped = await resolveGraduationAction(hubPending!.signatureKey, 'save_scoped', taxonomy);
    expect(saveScoped.ok).toBe(true);
    expect((await matchScopedRule('https://drive.google.com/drive/folders/other99', 'Paperless - Google Drive', taxonomy))?.categoryKey).toBe('finance');
    expect(await matchDomainRule('https://drive.google.com/drive/folders/other99', taxonomy)).toBeNull();

    // Explicit save_host on a hub explicitly pins bare host (All Drive / All YouTube)
    for (let i = 0; i < 3; i++) {
      await recordManualDragCorrection({
        tabUrl: 'https://www.youtube.com/watch?v=abc1234567', tabTitle: 'Cooking Show - YouTube', fromCategoryKey: null, toCategoryKey: 'media', taxonomy,
      });
    }
    const ytPending = await getPendingGraduation(taxonomy);
    expect((await resolveGraduationAction(ytPending!.signatureKey, 'save_host', taxonomy)).ok).toBe(true);
    expect((await matchDomainRule('https://www.youtube.com/watch?v=different1', taxonomy))?.confidence).toBe('pinned');

    // Disabling learnFromDrags stops recording
    await setLearnFromDrags(false);
    expect(await isLearnFromDragsEnabled()).toBe(false);
    const disabledRes = await recordManualDragCorrection({
      tabUrl: 'https://stopped.example.org/', tabTitle: 'Stopped', fromCategoryKey: null, toCategoryKey: 'research', taxonomy,
    });
    expect(disabledRes).toEqual({ pendingGraduation: null, recorded: false });
  });

  it('supports Custom Chameleon Hub CRUD and validates/scrubs all 8 wave6MessageHandler message types', async () => {
    expect((await addCustomChameleonHub('https://wiki.internal/path')).ok).toBe(false);
    expect((await addCustomChameleonHub('*.wiki.internal')).ok).toBe(false);
    expect((await addCustomChameleonHub('wiki.internal')).ok).toBe(true);
    expect(await getCustomChameleonHubs()).toEqual(['wiki.internal']);
    expect((await removeCustomChameleonHub('wiki.internal')).ok).toBe(true);
    expect(await getCustomChameleonHubs()).toEqual([]);

    const deps = { getTaxonomy: async () => taxonomy, logStep: vi.fn(async () => undefined) };
    expect(handleWave6Message({ type: 'tmto:other' }, deps)).toBeNull();

    // All 8 tmto:* message types
    expect((await handleWave6Message({ type: 'tmto:addCustomChameleonHub', hubHost: 'notes.lan' }, deps))?.ok).toBe(true);
    expect((await handleWave6Message({ type: 'tmto:pinScopedRule', hubHost: 'drive.google.com', scopeKind: 't', scopeValue: 'paperless', categoryKey: 'finance' }, deps))?.ok).toBe(true);
    expect((await handleWave6Message({ type: 'tmto:setLearnFromDrags', enabled: true }, deps))?.ok).toBe(true);
    for (let i = 0; i < 3; i++) {
      await recordManualDragCorrection({
        tabUrl: 'https://msg.example.org/x', tabTitle: 'Msg Test', fromCategoryKey: null, toCategoryKey: 'research', taxonomy,
      });
    }
    const stateRes = await handleWave6Message({ type: 'tmto:getWave6State' }, deps);
    if (!stateRes || !stateRes.ok) throw new Error('Expected ok state response');
    const sigKey = (stateRes.data as { pendingGraduation?: { signatureKey: string } }).pendingGraduation!.signatureKey;
    expect((await handleWave6Message({ type: 'tmto:resolveGraduation', signatureKey: sigKey, action: 'save_host' }, deps))?.ok).toBe(true);
    expect((await handleWave6Message({ type: 'tmto:clearPendingCorrections' }, deps))?.ok).toBe(true);
    expect((await handleWave6Message({ type: 'tmto:removeScopedRule', hubHost: 'drive.google.com', scopeKind: 't', scopeValue: 'paperless' }, deps))?.ok).toBe(true);
    expect((await handleWave6Message({ type: 'tmto:removeCustomChameleonHub', hubHost: 'notes.lan' }, deps))?.ok).toBe(true);

    // Malformed scopeKind / action / enabled / host
    const badPin: Record<string, unknown> = { type: 'tmto:pinScopedRule', hubHost: 'drive.google.com', scopeKind: 'z', scopeValue: 'paperless', categoryKey: 'finance' };
    const badAction: Record<string, unknown> = { type: 'tmto:resolveGraduation', signatureKey: 'k', action: 'nuke' };
    const badBool: Record<string, unknown> = { type: 'tmto:setLearnFromDrags', enabled: 'yes' };
    expect((await handleWave6Message(badPin, deps))?.ok).toBe(false);
    expect((await handleWave6Message(badAction, deps))?.ok).toBe(false);
    expect((await handleWave6Message(badBool, deps))?.ok).toBe(false);
    expect((await handleWave6Message({ type: 'tmto:addCustomChameleonHub', hubHost: 'bad host' }, deps))?.ok).toBe(false);

    // Secret scrubbing in error responses
    localStore[STORAGE_KEYS.local.secrets] = { geminiApiKey: 'AIzaSySecretUnitTestKey99999999' };
    const secretDeps = {
      getTaxonomy: async () => {
        throw new Error('Failed for alice@corp.com with AIzaSySecretUnitTestKey99999999');
      },
      logStep: vi.fn(async () => undefined),
    };
    const errRes = await handleWave6Message({ type: 'tmto:getWave6State' }, secretDeps);
    if (!errRes || errRes.ok) throw new Error('Expected error response');
    expect(errRes.error).not.toContain('AIzaSySecretUnitTestKey99999999');
    expect(errRes.error).not.toContain('alice@corp.com');
    expect(await readDomainRulesRaw()).toBeDefined();
  });
});

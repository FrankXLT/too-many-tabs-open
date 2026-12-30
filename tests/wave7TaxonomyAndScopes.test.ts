import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type ReorgCandidateBookmark, validateAndMaterializeFolders } from '../src/ai/bookmarkReorgSchema';
import { createDefaultTaxonomy } from '../src/config/constants';
import { buildLocalReorgFolders } from '../src/grouping/bookmarkReorgPlanner';
import { buildCrossSourceMatches } from '../src/grouping/crossSourceMatcher';
import { BUILTIN_FALLBACK_RULES, matchTabToCategory } from '../src/grouping/domainMatcher';
import { classifyTabsWithPrecedence } from '../src/grouping/precedenceResolver';
import {
  type CategoryEntry,
  DEFAULT_REORG_SCOPE,
  type DomainRule,
  type EligibleTabInfo,
  type TaxonomyEnvelope,
  type VirtualTreeState,
} from '../src/models/types';
import { matchDomainRuleSync } from '../src/storage/domainRuleStore';
import type { ActiveTetherSummary } from '../src/storage/provenanceTracker';
import {
  applyCategoryScopePatch,
  getScopedCategoryKeys,
  migrateTaxonomyForWave7,
  resolveCategoryKeyAlias,
} from '../src/storage/taxonomyMigration';
import { extractUrlSignals } from '../src/utils/urlUtils';

const ROOT_DIR = path.resolve(__dirname, '..');
const EMPTY_TREE: VirtualTreeState = { schemaVersion: 1, windows: {}, detachedTabIds: [] };

function makeCategory(overrides: Partial<CategoryEntry> & Record<string, unknown> = {}): CategoryEntry {
  return {
    categoryKey: 'custom',
    label: 'Custom',
    enabled: true,
    description: 'Custom category.',
    excludeHints: [],
    color: 'blue',
    bookmarkFolderPath: 'Other Bookmarks/TMTO Saved Tabs/Custom',
    matchDomains: [],
    keywords: [],
    lastActiveAt: null,
    ...overrides,
  };
}

function makeEligibleTab(tabId: number, url: string, title: string): EligibleTabInfo {
  const sig = extractUrlSignals(url);
  return {
    tabId, windowId: 1, index: tabId - 1, url, title, groupId: -1,
    currentGroupTitle: null, currentGroupColor: null, currentGroupKey: null, isManualGroup: false,
    subdomainHost: sig.subdomainHost, pathStem: sig.pathStem, registrableDomain: sig.registrableDomain,
    signal: {
      i: tabId - 1, title, subdomainHost: sig.subdomainHost, pathStem: sig.pathStem,
      currentGroup: null, parentOpenerGroup: null, stripIndex: tabId - 1,
      leftNeighborGroup: null, leftNeighborDomain: null, rightNeighborGroup: null, rightNeighborDomain: null, isBaseline: false,
    },
  };
}

function makeCandidate(bookmarkId: string, url: string, title: string, folderPath: string[] = []): ReorgCandidateBookmark {
  return { bookmarkId, title, url, sourceRoot: 'other', folderPath, inNamedFolder: folderPath.length > 0 };
}

function emptyTetherSummary(): ActiveTetherSummary {
  return {
    tetherGroupByTabId: new Map(), parentSearchQueryByTabId: new Map(), coDwellPeerTabIdByTabId: new Map(),
    entityTokensByTabId: new Map(), dragLockByTabId: new Map(), tabRecordByTabId: new Map(),
  };
}

function extractStringLiterals(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const out: string[] = [];
  for (const m of stripped.matchAll(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g)) {
    out.push(m[0].slice(1, -1));
  }
  return out;
}

describe('Wave 7 Media -> Entertainment migration & rule aliasing', () => {
  it('uses entertainment in createDefaultTaxonomy and backfills Wave 7 surface scopes', () => {
    const fresh = createDefaultTaxonomy('dev-fresh');
    expect(fresh.categories.map((c) => c.categoryKey)).toContain('entertainment');
    expect(fresh.categories.map((c) => c.categoryKey)).not.toContain('media');
    expect(fresh.categories.find((c) => c.categoryKey === 'entertainment')?.label).toBe('Entertainment');

    const migrated = migrateTaxonomyForWave7(fresh);
    expect(migrated.changed).toBe(true);
    for (const cat of migrated.taxonomy.categories) {
      expect(cat.appliesToTabs).toBe(true);
      expect(cat.appliesToBookmarks).toBe(cat.categoryKey !== 'inbox');
    }
  });

  it('migrates uncustomized legacy media category to Entertainment while preserving metadata', () => {
    const base = createDefaultTaxonomy('dev-legacy');
    const legacyMedia = makeCategory({
      categoryKey: 'media', label: 'Media', description: 'Streaming video, music, podcasts, gaming, and sports.',
      color: 'pink', matchDomains: ['vimeo.com'], keywords: ['cinema'], customFlag: 'keep-me',
    });
    const taxonomy: TaxonomyEnvelope = {
      ...base,
      categories: base.categories.map((c) => (c.categoryKey === 'entertainment' ? legacyMedia : c)),
    };

    const { taxonomy: next, changed } = migrateTaxonomyForWave7(taxonomy);
    expect(changed).toBe(true);
    const migrated = next.categories.find((c) => c.categoryKey === 'entertainment');
    expect(migrated).toMatchObject({
      categoryKey: 'entertainment', label: 'Entertainment', color: 'pink',
      matchDomains: ['vimeo.com'], keywords: ['cinema'], customFlag: 'keep-me',
      appliesToTabs: true, appliesToBookmarks: true,
    });
  });

  it('migrates customized media key to entertainment while preserving custom label and fields', () => {
    const base = createDefaultTaxonomy('dev-custom');
    const customMedia = makeCategory({
      categoryKey: 'media', label: 'Streams', description: 'My custom streaming portals.',
      color: 'purple', matchDomains: ['twitch.tv'], keywords: ['vod'], customMeta: { priority: 2 },
    });
    const taxonomy: TaxonomyEnvelope = {
      ...base,
      categories: base.categories.map((c) => (c.categoryKey === 'entertainment' ? customMedia : c)),
    };

    const { taxonomy: next, changed } = migrateTaxonomyForWave7(taxonomy);
    expect(changed).toBe(true);
    expect(next.categories.find((c) => c.categoryKey === 'entertainment')).toMatchObject({
      categoryKey: 'entertainment', label: 'Streams', description: 'My custom streaming portals.',
      color: 'purple', matchDomains: ['twitch.tv'], keywords: ['vod'], customMeta: { priority: 2 },
    });
  });

  it('merges duplicate media and entertainment entries cleanly with unioned arrays and unknown fields', () => {
    const base = createDefaultTaxonomy('dev-dup');
    const legacyMedia = makeCategory({
      categoryKey: 'media', label: 'Media', matchDomains: ['vimeo.com', 'youtube.com'],
      keywords: ['stream', 'trailer'], legacyOnlyField: 'preserved-from-media',
    });
    const canonicalEnt = makeCategory({
      categoryKey: 'entertainment', label: 'Entertainment', matchDomains: ['youtube.com', 'netflix.com'],
      keywords: ['trailer', 'podcast'], canonicalField: 42,
    });
    const taxonomy: TaxonomyEnvelope = {
      ...base,
      categories: [...base.categories.filter((c) => c.categoryKey !== 'entertainment'), legacyMedia, canonicalEnt],
    };

    const { taxonomy: next, changed } = migrateTaxonomyForWave7(taxonomy);
    expect(changed).toBe(true);
    const matches = next.categories.filter((c) => c.categoryKey === 'entertainment');
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      matchDomains: ['youtube.com', 'netflix.com', 'vimeo.com'],
      keywords: ['trailer', 'podcast', 'stream'],
      legacyOnlyField: 'preserved-from-media',
      canonicalField: 42,
    });
  });

  it('resolves legacy media key aliases across domain rules, cross-source sync, and builtin fallbacks', () => {
    expect(resolveCategoryKeyAlias('media')).toBe('entertainment');
    expect(resolveCategoryKeyAlias(' MEDIA ')).toBe('entertainment');

    const taxonomy = createDefaultTaxonomy('dev-alias');
    const legacyRule: DomainRule = {
      domain: 'letterboxd.com', categoryKey: 'media', hitCount: 3, lastUsedEpochMin: 100, pinned: true,
    };
    const ruleMatch = matchDomainRuleSync('https://letterboxd.com/films/', [legacyRule], taxonomy);
    expect(ruleMatch?.rule.categoryKey).toBe('entertainment');
    expect(ruleMatch?.confidence).toBe('pinned');

    const cross = buildCrossSourceMatches({
      currentWindowId: 1, allLocalTabs: [], tree: EMPTY_TREE, categories: taxonomy.categories,
      remoteSnapshots: [{
        schemaVersion: 1, deviceId: 'dev-remote', deviceLabel: 'Laptop', updatedAt: '2026-01-01T00:00:00.000Z',
        tabs: [{ u: 'https://netflix.com/watch/123', t: 'Movie Night', c: 'media', s: null }],
      }],
      savedBundlesByCategory: {}, localDeviceId: 'dev-local',
    });
    expect(cross.entertainment?.otherDeviceTabs).toHaveLength(1);
    expect(cross.entertainment?.otherDeviceTabs[0]?.categoryKey).toBe('entertainment');

    expect(BUILTIN_FALLBACK_RULES[resolveCategoryKeyAlias('media')]?.domains).toContain('youtube.com');
    const legacyCat = makeCategory({ categoryKey: 'media', label: 'Media' });
    const tabMatch = matchTabToCategory(
      { title: 'Video', subdomainHost: 'youtube.com', pathStem: '/watch', registrableDomain: 'youtube.com' },
      [legacyCat],
    );
    expect(tabMatch).toMatchObject({ source: 'builtin-domain', categoryKey: 'media' });
  });
});

describe('Wave 7 Category Scopes (Tabs vs Bookmarks vs Both)', () => {
  it('applyCategoryScopePatch syncs enabled flag with surface toggles and preserves extra fields', () => {
    const base = makeCategory({ categoryKey: 'inbox', label: 'Inbox', extraProp: 'ok' });

    const bothOff = applyCategoryScopePatch(base, false, false);
    expect(bothOff).toMatchObject({ enabled: false, appliesToTabs: false, appliesToBookmarks: false, extraProp: 'ok' });

    expect(applyCategoryScopePatch(bothOff, true, false)).toMatchObject({
      enabled: true, appliesToTabs: true, appliesToBookmarks: false,
    });
    expect(applyCategoryScopePatch(bothOff, false, true)).toMatchObject({
      enabled: true, appliesToTabs: false, appliesToBookmarks: true,
    });
    expect(applyCategoryScopePatch(bothOff, true, true)).toMatchObject({
      enabled: true, appliesToTabs: true, appliesToBookmarks: true,
    });
  });

  it('getScopedCategoryKeys filters tabs, bookmarks, and any accurately', () => {
    const taxonomy: TaxonomyEnvelope = {
      ...createDefaultTaxonomy('dev-scope'),
      categories: [
        makeCategory({ categoryKey: 'inbox', label: 'Inbox', enabled: true, appliesToTabs: true, appliesToBookmarks: false }),
        makeCategory({ categoryKey: 'archives', label: 'Archives', enabled: true, appliesToTabs: false, appliesToBookmarks: true }),
        makeCategory({ categoryKey: 'research', label: 'Research', enabled: true, appliesToTabs: true, appliesToBookmarks: true }),
        makeCategory({ categoryKey: 'off', label: 'Off', enabled: false, appliesToTabs: false, appliesToBookmarks: false }),
      ],
    };

    expect(Array.from(getScopedCategoryKeys(taxonomy, 'tabs')).sort()).toEqual(['inbox', 'research']);
    expect(Array.from(getScopedCategoryKeys(taxonomy, 'bookmarks')).sort()).toEqual(['archives', 'research']);
    expect(Array.from(getScopedCategoryKeys(taxonomy, 'any')).sort()).toEqual(['archives', 'inbox', 'research']);
  });

  it('bookmark reorg excludes Inbox for unfiled rescue items while including Bookmarks-only Archives', () => {
    const categories: CategoryEntry[] = [
      ...createDefaultTaxonomy('dev-bm').categories,
      makeCategory({
        categoryKey: 'archives', label: 'Archives', appliesToTabs: false,
        appliesToBookmarks: true, matchDomains: ['archive.org'],
      }),
    ];
    const keepers = [
      makeCandidate('b1', 'https://mail.google.com/mail/u/0/#inbox', 'Team Email'),
      makeCandidate('b2', 'https://archive.org/details/manual', 'Reference Archive'),
    ];

    const localFolders = buildLocalReorgFolders(keepers, 'category', DEFAULT_REORG_SCOPE, categories, []);
    expect(localFolders.map((f) => f.title)).not.toContain('Inbox');
    expect(localFolders.map((f) => f.title)).toContain('Archives');
    expect(localFolders.map((f) => f.title)).toContain('Other');

    const keepersById = new Map(keepers.map((k) => [k.bookmarkId, k]));
    keepersById.set('b3', makeCandidate('b3', 'https://example.org/unfiled', 'Loose Item'));

    const materialized = validateAndMaterializeFolders(
      { folders: [{ title: 'Inbox', categoryKey: 'inbox', bookmarkIds: ['b1'] }, { title: 'Archives', categoryKey: 'archives', bookmarkIds: ['b2'] }] },
      keepersById, categories, 'category', DEFAULT_REORG_SCOPE, new Set(),
    );

    expect(materialized.map((f) => f.title)).not.toContain('Inbox');
    expect(materialized.find((f) => f.title === 'Archives')?.categoryKey).toBe('archives');
    const otherIds = materialized.find((f) => f.title === 'Other')?.children
      .filter((c) => c.kind === 'bookmark').map((b) => b.bookmarkId) ?? [];
    expect(otherIds.sort()).toEqual(['b1', 'b3']);
  });

  it('live tabs precedence and cross-source matches exclude Bookmarks-only categories while keeping Inbox active', () => {
    const base = createDefaultTaxonomy('dev-live');
    const taxonomy: TaxonomyEnvelope = {
      ...base,
      categories: [
        ...base.categories,
        makeCategory({
          categoryKey: 'archives', label: 'Archives', appliesToTabs: false,
          appliesToBookmarks: true, matchDomains: ['archive.org'],
        }),
      ],
    };

    const hostRules: DomainRule[] = [
      { domain: 'mail.google.com', categoryKey: 'inbox', hitCount: 5, lastUsedEpochMin: 100, pinned: true },
      { domain: 'archive.org', categoryKey: 'archives', hitCount: 5, lastUsedEpochMin: 100, pinned: true },
    ];
    const classified = classifyTabsWithPrecedence(
      [makeEligibleTab(1, 'https://mail.google.com/mail/u/0/', 'Gmail'), makeEligibleTab(2, 'https://archive.org/details/book', 'Internet Archive')],
      hostRules, [], taxonomy, emptyTetherSummary(),
    );
    expect(classified.pinnedByTabId.get(1)?.categoryKey).toBe('inbox');
    expect(classified.pinnedByTabId.has(2)).toBe(false);
    expect(classified.unpinnedTabs.map((t) => t.tabId)).toEqual([2]);

    const cross = buildCrossSourceMatches({
      currentWindowId: 10,
      allLocalTabs: [
        { id: 101, windowId: 20, title: 'Work Mail', url: 'https://mail.google.com/mail/u/0/' },
        { id: 102, windowId: 20, title: 'Old Archive', url: 'https://archive.org/details/book' },
      ],
      tree: EMPTY_TREE,
      categories: taxonomy.categories,
      remoteSnapshots: [{
        schemaVersion: 1, deviceId: 'dev-phone', deviceLabel: 'Phone', updatedAt: '2026-01-01T00:00:00.000Z',
        tabs: [
          { u: 'https://mail.google.com/mail/u/1/', t: 'Synced Inbox', c: 'inbox', s: null },
          { u: 'https://archive.org/details/old', t: 'Synced Archive', c: 'archives', s: null },
        ],
      }],
      savedBundlesByCategory: {},
      localDeviceId: 'dev-live',
    });

    expect(cross.inbox?.otherWindowTabs).toHaveLength(1);
    expect(cross.inbox?.otherDeviceTabs).toHaveLength(1);
    expect(cross.inbox?.totalCount).toBe(2);
    expect(cross.archives?.otherWindowTabs).toHaveLength(0);
    expect(cross.archives?.otherDeviceTabs).toHaveLength(0);
    expect(cross.archives?.totalCount).toBe(0);
  });
});

describe('Wave 7 Multi-Topic Sites terminology guard', () => {
  it('contains zero user-facing Chameleon Hub literals in UI and handler strings', () => {
    const targetFiles = [
      'entrypoints/sidepanel/scopedRulesUi.ts',
      'entrypoints/sidepanel/domainRulesView.ts',
      'src/grouping/wave6MessageHandler.ts',
      'entrypoints/sidepanel/onboardingTunerView.ts',
      'entrypoints/sidepanel/categoryCardView.ts',
      'src/ai/onboardingAiConsolidator.ts',
    ];

    for (const relPath of targetFiles) {
      const content = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
      const offenders = extractStringLiterals(content).filter((s) => /chameleon\s+hubs?/i.test(s));
      expect(offenders, `Found user-facing Chameleon Hub string in ${relPath}`).toEqual([]);
    }

    expect(fs.readFileSync(path.join(ROOT_DIR, targetFiles[0]!), 'utf8')).toContain('Custom Multi-Topic Sites');
    expect(fs.readFileSync(path.join(ROOT_DIR, targetFiles[1]!), 'utf8')).toContain('Custom Multi-Topic Sites');
  });
});

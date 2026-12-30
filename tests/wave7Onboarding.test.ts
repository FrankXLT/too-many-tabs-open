import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BOOKMARK_BACKUPS_ROOT_NAME,
  BOOKMARK_SAVED_ROOT_NAME,
  createDefaultTaxonomy,
  STORAGE_KEYS,
  WAVE7_HIERARCHY,
} from '../src/config/constants';
import {
  consolidateOnboardingFoldersWithAi,
  ONBOARDING_AI_TIMEOUT_MS,
} from '../src/ai/onboardingAiConsolidator';
import {
  analyzeBrowserForOnboarding,
  extractUnmatchedFolderCandidates,
  mergeOnboardingSelectionIntoTaxonomy,
  type OnboardingBrowserApi,
  runOnboardingBrowserScan,
  scanHistoryDomainsWithTempPermission,
} from '../src/grouping/onboardingAnalyzer';
import { handleWave7Message } from '../src/grouping/wave7MessageHandler';
import type { CategoryEntry, TabGroupColor, TaxonomyEnvelope } from '../src/models/types';
import type { CategorySplitSuggestion, OnboardingProposedCategory } from '../src/models/wave7Types';

const bmLink = (id: string, url: string, title = 'Link'): chrome.bookmarks.BookmarkTreeNode => ({ id, title, url, syncing: false });
const bmFolder = (id: string, title: string, children: chrome.bookmarks.BookmarkTreeNode[]): chrome.bookmarks.BookmarkTreeNode => ({ id, title, children, syncing: false });
const makeLinks = (prefix: string, host: string, count: number): chrome.bookmarks.BookmarkTreeNode[] =>
  Array.from({ length: count }, (_, i) => bmLink(`${prefix}-${i}`, `https://${host}/item/${i}`, `${prefix} ${i}`));
const makeTab = (id: number, url: string, groupId = -1): chrome.tabs.Tab =>
  ({ id, index: id, windowId: 1, highlighted: false, active: false, pinned: false, incognito: false, url, groupId }) as chrome.tabs.Tab;
const makeTabs = (startId: number, host: string, count: number, groupId = -1): chrome.tabs.Tab[] =>
  Array.from({ length: count }, (_, i) => makeTab(startId + i, `https://${host}/tab/${i}`, groupId));
const makeGroup = (id: number, title: string, color: TabGroupColor): chrome.tabGroups.TabGroup =>
  ({ id, windowId: 1, collapsed: false, title, color }) as chrome.tabGroups.TabGroup;

const makeExtraCat = (key: string, label: string, color: TabGroupColor, appliesToTabs = true): CategoryEntry => ({
  categoryKey: key, label, enabled: true, description: `${label} items`, excludeHints: [], color,
  bookmarkFolderPath: `Other Bookmarks/${BOOKMARK_SAVED_ROOT_NAME}/${label}`,
  matchDomains: [], keywords: [], lastActiveAt: null, appliesToTabs, appliesToBookmarks: true,
});

const makeProposal = (overrides: Partial<OnboardingProposedCategory> & Pick<OnboardingProposedCategory, 'key' | 'label' | 'color'>): OnboardingProposedCategory => ({
  appliesToTabs: true, appliesToBookmarks: true, reason: 'Proposed', source: 'bookmarks', itemCount: 4, sampleDomains: [],
  ...overrides,
});

const makeSplit = (overrides: Partial<CategorySplitSuggestion> = {}): CategorySplitSuggestion => ({
  id: 'split::tabs::research::ai-papers', surface: 'onboarding', parentCategoryKey: 'research',
  parentCategoryLabel: 'Research', subcategoryLabel: 'AI Papers', proposedCategoryKey: 'ai-papers',
  proposedColor: 'blue', itemCount: 6, parentTotalCount: 16, shareOfTotal: 1, shareOfParent: 0.375,
  observedSessions: 2, corroboratedByBookmarkFolder: true, matchingDomains: ['arxiv.org'],
  appliesToTabs: true, appliesToBookmarks: true, reason: 'Split promotion', ...overrides,
});

describe('Zero-permission onboarding browser scan', () => {
  it('skips root/TMTO folders, rolls Dev Tools into Productivity, adopts <5 tab group colors, and proposes 5-tab group + 8+ folder', () => {
    const taxonomy = createDefaultTaxonomy('dev-1');
    const bookmarkTree = [
      bmFolder('0', '', [
        bmFolder('1', 'Bookmarks bar', [
          bmFolder('10', 'Dev Tools', [
            bmLink('101', 'https://vite.dev/guide'), bmLink('102', 'https://vitest.dev/api'),
            bmLink('103', 'https://typescriptlang.org/docs'), bmLink('104', 'https://eslint.org/docs'),
          ]),
          bmFolder('11', 'Woodworking', makeLinks('ww', 'woodcraft.example.com', 8)),
        ]),
        bmFolder('2', 'Other bookmarks', [
          bmFolder('20', BOOKMARK_SAVED_ROOT_NAME, [bmLink('201', 'https://saved-ignored.example.com/a'), bmLink('202', 'https://saved-ignored.example.com/b')]),
          bmFolder('21', BOOKMARK_BACKUPS_ROOT_NAME, [bmLink('211', 'https://backup-ignored.example.com/a'), bmLink('212', 'https://backup-ignored.example.com/b')]),
        ]),
        bmFolder('3', 'Mobile bookmarks', []),
      ]),
    ];
    const openTabs = [
      ...makeTabs(1, 'linear.app', 5, 11),
      makeTab(6, 'https://docs.python.org/3/', 12),
      makeTab(7, 'https://example.org/untitled', 13),
    ];
    const tabGroups = [makeGroup(11, 'Sprint Board', 'purple'), makeGroup(12, 'Research', 'orange'), makeGroup(13, '   ', 'grey')];

    const res = analyzeBrowserForOnboarding({ taxonomy, bookmarkTree, openTabs, tabGroups });

    expect(res.summary.bookmarkFolderCount).toBe(2);
    expect(res.summary.bookmarkCount).toBe(12);
    expect(res.summary.tabGroupCount).toBe(2);
    expect(res.proposedCategories.map((c) => c.label)).not.toContain('Bookmarks bar');
    expect(res.proposedCategories.map((c) => c.label)).not.toContain(BOOKMARK_SAVED_ROOT_NAME);
    expect(res.proposedCategories.map((c) => c.label)).not.toContain(BOOKMARK_BACKUPS_ROOT_NAME);
    expect(res.proposedCategories.some((c) => c.source === 'tabGroups' && c.label === 'Sprint Board' && c.color === 'purple')).toBe(true);
    expect(res.proposedCategories.some((c) => c.adoptionOfExistingKey === 'research' && c.color === 'orange')).toBe(true);
    expect(res.proposedCategories.some((c) => c.label === 'Dev Tools')).toBe(false);
    expect(res.consolidatedFolders).toEqual([
      { folderTitle: 'Dev Tools', targetCategoryKey: 'productivity', targetCategoryLabel: 'Productivity', itemCount: 4 },
    ]);
    expect(res.proposedCategories.some((c) => c.label === 'Woodworking' && c.appliesToTabs && c.appliesToBookmarks)).toBe(true);
    expect(res.proposedRules.some((r) => r.domain.includes('ignored.example.com'))).toBe(false);

    const smallGroupRes = analyzeBrowserForOnboarding({
      taxonomy,
      openTabs: makeTabs(1, 'linear.app', 4, 11),
      tabGroups: [makeGroup(11, 'Sprint Board', 'purple')],
    });
    expect(smallGroupRes.proposedCategories.some((c) => c.label === 'Sprint Board')).toBe(false);
  });

  it('hard-blocks Archives, rolls Manuals/Taxes into Research/Finance, and keeps durable 8+ folders bookmarks-only', () => {
    const taxonomy = createDefaultTaxonomy('dev-2');
    const bookmarkTree = [
      bmFolder('1', 'Other bookmarks', [
        bmFolder('10', 'Archives', makeLinks('arc', 'archive.example.com', 9)),
        bmFolder('11', 'Manuals', makeLinks('man', 'manuals.example.com', 4)),
        bmFolder('12', 'Taxes', makeLinks('tax', 'taxes.example.com', 4)),
        bmFolder('13', 'Warranty', makeLinks('war', 'warranty.example.com', 8)),
      ]),
    ];

    const res = analyzeBrowserForOnboarding({ taxonomy, bookmarkTree });
    expect(res.proposedCategories.map((c) => c.label)).not.toContain('Archives');
    expect(res.consolidatedFolders?.map((f) => f.folderTitle)).not.toContain('Archives');
    expect(res.consolidatedFolders).toEqual(
      expect.arrayContaining([
        { folderTitle: 'Manuals', targetCategoryKey: 'research', targetCategoryLabel: 'Research', itemCount: 4 },
        { folderTitle: 'Taxes', targetCategoryKey: 'finance', targetCategoryLabel: 'Finance', itemCount: 4 },
      ]),
    );
    const warranty = res.proposedCategories.find((c) => c.label === 'Warranty');
    expect(warranty).toMatchObject({ appliesToTabs: false, appliesToBookmarks: true, selected: false });
  });

  it('flags multi-topic hubs with isMultiTopic and zero "Chameleon Hub" copy', () => {
    const taxonomy = createDefaultTaxonomy('dev-3');
    const openTabs = [
      makeTab(1, 'https://github.com/org/repo-a'), makeTab(2, 'https://github.com/org/repo-b'),
      makeTab(3, 'https://www.youtube.com/watch?v=1'), makeTab(4, 'https://www.youtube.com/watch?v=2'),
      makeTab(5, 'https://old.reddit.com/r/typescript'), makeTab(6, 'https://www.reddit.com/r/vitest'),
      makeTab(7, 'https://stackoverflow.com/questions/1'), makeTab(8, 'https://stackoverflow.com/questions/2'),
    ];

    const res = analyzeBrowserForOnboarding({ taxonomy, openTabs });
    for (const domain of ['github.com', 'youtube.com', 'reddit.com']) {
      const rule = res.proposedRules.find((r) => r.domain === domain);
      expect(rule?.isMultiTopic).toBe(true);
      expect(rule?.confidence).toBeLessThanOrEqual(0.5);
      expect(rule?.reason).not.toMatch(/chameleon hub/i);
    }
    expect(res.proposedRules.find((r) => r.domain === 'stackoverflow.com')?.isMultiTopic).toBeUndefined();
  });

  it('respects the 12-category Live Tabs cap for excess proposed categories', () => {
    const taxonomy = createDefaultTaxonomy('dev-4');
    taxonomy.categories.push(
      makeExtraCat('ops', 'Ops', 'grey', true),
      makeExtraCat('health', 'Health', 'green', true),
      makeExtraCat('design', 'Design', 'pink', true),
    );
    const openTabs = [...makeTabs(1, 'grafana.example.com', 6, 21), ...makeTabs(10, 'k8s.example.com', 5, 22)];
    const tabGroups = [makeGroup(21, 'Monitoring', 'cyan'), makeGroup(22, 'Clusters', 'blue')];
    const bookmarkTree = [
      bmFolder('1', 'Other bookmarks', [
        bmFolder('30', 'Home Lab', makeLinks('hl', 'homelab.example.com', 8)),
      ]),
    ];

    const res = analyzeBrowserForOnboarding({ taxonomy, openTabs, tabGroups, bookmarkTree });
    const liveNew = res.proposedCategories.filter((c) => !c.adoptionOfExistingKey && c.appliesToTabs);
    const bmOnlyNew = res.proposedCategories.filter((c) => !c.adoptionOfExistingKey && !c.appliesToTabs);
    expect(WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP).toBe(12);
    expect(liveNew.map((c) => c.label)).toEqual(['Home Lab']);
    expect(bmOnlyNew.map((c) => c.label)).toEqual(['Monitoring', 'Clusters']);
    expect(bmOnlyNew.every((c) => c.appliesToBookmarks)).toBe(true);
  });

  it('does not call history permission or search when includeHistory is omitted or false', async () => {
    const taxonomy = createDefaultTaxonomy('dev-5');
    const makeApi = (): OnboardingBrowserApi => ({
      getBookmarkTree: vi.fn(async () => []),
      queryTabs: vi.fn(async () => [makeTab(1, 'https://developer.mozilla.org/en-US/docs/Web'), makeTab(2, 'https://developer.mozilla.org/en-US/docs/API')]),
      queryTabGroups: vi.fn(async () => []),
      requestHistoryPermission: vi.fn(async () => true),
      removeHistoryPermission: vi.fn(async () => true),
      searchHistory: vi.fn(async () => [{ url: 'https://news.example.com/1', visitCount: 10 }]),
    });

    for (const opts of [{ api: makeApi() }, { includeHistory: false, api: makeApi() }]) {
      const res = await runOnboardingBrowserScan(taxonomy, opts);
      expect(opts.api.requestHistoryPermission).not.toHaveBeenCalled();
      expect(opts.api.removeHistoryPermission).not.toHaveBeenCalled();
      expect(opts.api.searchHistory).not.toHaveBeenCalled();
      expect(res.summary.historyScanned).toBe(false);
      expect(res.summary.historyRevoked).toBe(false);
    }
  });

  it('surfaces qualifying Category Split suggestions via evaluateCategorySplits (30+ bookmarks / 10+ slice)', () => {
    const taxonomy = createDefaultTaxonomy('dev-6');
    const smallTree = [
      bmFolder('1', 'Other bookmarks', [
        bmFolder('2', 'Research', [
          bmFolder('3', 'AI Papers', Array.from({ length: 6 }, (_, i) => bmLink(`s-${i}`, `https://arxiv.org/abs/2501.00${i}`))),
          ...Array.from({ length: 10 }, (_, i) => bmLink(`sd-${i}`, `https://wikipedia.org/wiki/Small_${i}`)),
        ]),
      ]),
    ];
    expect(analyzeBrowserForOnboarding({ taxonomy, bookmarkTree: smallTree }).splitSuggestions).toHaveLength(0);

    const aiLinks = Array.from({ length: 12 }, (_, i) => bmLink(`ai-${i}`, `https://arxiv.org/abs/2501.000${i}`));
    const directLinks = Array.from({ length: 20 }, (_, i) => bmLink(`dir-${i}`, `https://wikipedia.org/wiki/Topic_${i}`));
    const bookmarkTree = [
      bmFolder('1', 'Other bookmarks', [bmFolder('2', 'Research', [bmFolder('3', 'AI Papers', aiLinks), ...directLinks])]),
    ];

    const res = analyzeBrowserForOnboarding({ taxonomy, bookmarkTree });
    const split = res.splitSuggestions.find((s) => s.parentCategoryKey === 'research' && s.subcategoryLabel === 'AI Papers');
    expect(split).toBeDefined();
    expect(split?.proposedCategoryKey).toBe('ai-papers');
    expect(split?.itemCount).toBe(12);
    expect(split?.parentTotalCount).toBe(32);
    expect(split?.corroboratedByBookmarkFolder).toBe(true);
    expect(split?.matchingDomains).toEqual(['arxiv.org']);
  });
});

describe('Opt-in temporary 30-day History scan', () => {
  it('requests permission before search, aggregates registrable domains only, and strips URLs/paths/tokens', async () => {
    const events: string[] = [];
    const api: OnboardingBrowserApi = {
      requestHistoryPermission: vi.fn(async () => { events.push('request'); return true; }),
      searchHistory: vi.fn(async () => {
        events.push('search');
        return [
          { url: 'https://docs.example.com/private/plan?token=ghp_secret123456', visitCount: 4 },
          { url: 'https://app.example.com/dashboard?user=alice@test.com', visitCount: 3 },
          { url: 'http://localhost:3000/local-only', visitCount: 50 },
          { url: 'https://docs.python.org/3/library/os.html', visitCount: 2 },
        ];
      }),
      removeHistoryPermission: vi.fn(async () => { events.push('remove'); return true; }),
    };

    const before = Date.now();
    const res = await scanHistoryDomainsWithTempPermission(api);
    expect(events).toEqual(['request', 'search', 'remove']);
    expect(res).toEqual({
      granted: true,
      revoked: true,
      counts: [{ domain: 'example.com', visitCount: 7 }, { domain: 'python.org', visitCount: 2 }],
    });
    expect(api.removeHistoryPermission).toHaveBeenCalledTimes(1);

    const searchArg = vi.mocked(api.searchHistory!).mock.calls[0]?.[0];
    expect(searchArg?.text).toBe('');
    expect(searchArg?.maxResults).toBe(5000);
    expect(before - (searchArg?.startTime ?? 0)).toBeGreaterThanOrEqual(30 * 86_400_000 - 1000);
    expect(before - (searchArg?.startTime ?? 0)).toBeLessThanOrEqual(30 * 86_400_000 + 5000);

    for (const entry of res.counts) {
      expect(Object.keys(entry).sort()).toEqual(['domain', 'visitCount']);
      expect(entry.domain).not.toMatch(/private|dashboard|token|ghp_|alice|localhost|\?|\/|:/);
    }
  });

  it('always calls removeHistoryPermission in finally on normal completion and when searchHistory throws', async () => {
    const okApi: OnboardingBrowserApi = {
      requestHistoryPermission: vi.fn(async () => true),
      searchHistory: vi.fn(async () => [{ url: 'https://vite.dev/guide', visitCount: 5 }]),
      removeHistoryPermission: vi.fn(async () => true),
    };
    const okRes = await scanHistoryDomainsWithTempPermission(okApi);
    expect(okRes.granted).toBe(true);
    expect(okRes.revoked).toBe(true);
    expect(okApi.removeHistoryPermission).toHaveBeenCalledTimes(1);

    const errApi: OnboardingBrowserApi = {
      requestHistoryPermission: vi.fn(async () => true),
      searchHistory: vi.fn(async () => { throw new Error('history IPC failure'); }),
      removeHistoryPermission: vi.fn(async () => true),
    };
    const errRes = await scanHistoryDomainsWithTempPermission(errApi);
    expect(errRes).toEqual({ counts: [], granted: true, revoked: true, error: 'history IPC failure' });
    expect(errApi.removeHistoryPermission).toHaveBeenCalledTimes(1);
  });

  it('skips searchHistory when permission denied and supports includeHistory: true in runOnboardingBrowserScan', async () => {
    const deniedApi: OnboardingBrowserApi = {
      requestHistoryPermission: vi.fn(async () => false),
      searchHistory: vi.fn(async () => []),
      removeHistoryPermission: vi.fn(async () => true),
      getBookmarkTree: async () => [], queryTabs: async () => [], queryTabGroups: async () => [],
    };
    expect(await scanHistoryDomainsWithTempPermission(deniedApi)).toEqual({ counts: [], granted: false, revoked: false });
    expect(deniedApi.searchHistory).not.toHaveBeenCalled();
    expect(deniedApi.removeHistoryPermission).not.toHaveBeenCalled();

    const deniedScan = await runOnboardingBrowserScan(createDefaultTaxonomy('dev-denied'), { includeHistory: true, api: deniedApi });
    expect(deniedScan.summary.historyScanned).toBe(false);
    expect(deniedScan.warnings.some((w) => /not granted/i.test(w))).toBe(true);

    const grantedApi: OnboardingBrowserApi = {
      requestHistoryPermission: vi.fn(async () => true),
      searchHistory: vi.fn(async () => [{ url: 'https://docs.astro.build/en/getting-started/', visitCount: 6 }]),
      removeHistoryPermission: vi.fn(async () => true),
      getBookmarkTree: async () => [], queryTabs: async () => [], queryTabGroups: async () => [],
    };
    const grantedScan = await runOnboardingBrowserScan(createDefaultTaxonomy('dev-granted'), { includeHistory: true, api: grantedApi });
    expect(grantedScan.summary.historyScanned).toBe(true);
    expect(grantedScan.summary.historyRevoked).toBe(true);
    expect(grantedScan.summary.historyDomainCount).toBe(1);
    expect(grantedScan.proposedRules.some((r) => r.domain === 'astro.build' && r.source === 'history')).toBe(true);
    expect(grantedApi.removeHistoryPermission).toHaveBeenCalledTimes(1);
  });
});

describe('mergeOnboardingSelectionIntoTaxonomy', () => {
  it('adds categories within live cap, adopts existing colors, promotes splits, and preserves unknown fields', () => {
    const base = createDefaultTaxonomy('dev-merge') as TaxonomyEnvelope & { customRootFlag?: string };
    base.customRootFlag = 'keep-me';
    base.categories[0] = { ...base.categories[0]!, customCatTag: 'keep-cat-meta' };
    base.categories.push(
      makeExtraCat('ops', 'Ops', 'grey', true),
      makeExtraCat('health', 'Health', 'green', true),
      makeExtraCat('design', 'Design', 'pink', true),
      makeExtraCat('archives', 'Archives', 'yellow', false),
    );

    const merged = mergeOnboardingSelectionIntoTaxonomy(base, {
      categories: [
        makeProposal({ key: 'research', label: 'Research', color: 'orange', source: 'tabGroups', sampleDomains: ['arxiv.org'], adoptionOfExistingKey: 'research' }),
        makeProposal({ key: 'sprint-board', label: 'Sprint Board', color: 'purple', source: 'tabGroups', sampleDomains: ['linear.app'] }),
        makeProposal({ key: 'homelab', label: 'Home Lab', color: 'cyan', sampleDomains: ['proxmox.example.com'] }),
      ],
      promoteSplits: [makeSplit()],
      rules: [
        { domain: 'arxiv.org', categoryKey: 'ai-papers', categoryLabel: 'AI Papers', confidence: 0.85, reason: 'Dup', source: 'bookmarks' },
        { domain: 'huggingface.co', categoryKey: 'ai-papers', categoryLabel: 'AI Papers', confidence: 0.85, reason: 'New', source: 'bookmarks' },
      ],
    });

    expect(merged.applied).toEqual({ categoriesAdded: 2, splitsPromoted: 1, rulesAdded: 1 });
    expect(merged.taxonomy.revision).toBe(base.revision + 1);
    expect((merged.taxonomy as TaxonomyEnvelope & { customRootFlag?: string }).customRootFlag).toBe('keep-me');
    expect(merged.taxonomy.categories[0]?.customCatTag).toBe('keep-cat-meta');
    expect(merged.taxonomy.categories.find((c) => c.categoryKey === 'research')?.color).toBe('orange');
    expect(merged.taxonomy.categories.find((c) => c.categoryKey === 'sprint-board')?.appliesToTabs).toBe(true);
    expect(merged.taxonomy.categories.find((c) => c.categoryKey === 'homelab')?.appliesToTabs).toBe(false);
    expect(merged.taxonomy.categories.find((c) => c.categoryKey === 'ai-papers')?.appliesToTabs).toBe(false);
    expect(merged.taxonomy.categories.find((c) => c.categoryKey === 'ai-papers')?.matchDomains).toEqual(['arxiv.org', 'huggingface.co']);
  });

  it('caps total taxonomy categories at MAX_TAXONOMY_CATEGORIES (24)', () => {
    const base = createDefaultTaxonomy('dev-cap');
    while (base.categories.length < WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES) {
      const idx = base.categories.length + 1;
      base.categories.push(makeExtraCat(`extra-${idx}`, `Extra ${idx}`, 'grey', false));
    }

    const merged = mergeOnboardingSelectionIntoTaxonomy(base, {
      categories: [makeProposal({ key: 'overflow-cat', label: 'Overflow Cat', color: 'blue', appliesToTabs: false, sampleDomains: ['overflow.example.com'] })],
      promoteSplits: [],
      rules: [],
    });

    expect(merged.taxonomy.categories).toHaveLength(24);
    expect(merged.applied.categoriesAdded).toBe(0);
  });
});

describe('Wave 7C 19-folder desktop regression & subgroup exclusion', () => {
  const build19FolderTree = (billsLabel: string, fitnessNode: chrome.bookmarks.BookmarkTreeNode) => [
    bmFolder('0', '', [
      bmFolder('1', 'Other bookmarks', [
        bmFolder('f1', billsLabel, [...makeLinks('all', 'allstate.com', 2), ...makeLinks('chs', 'chase.com', 40)]),
        bmFolder('f2', 'Banking / Credit Cards / Loans', makeLinks('boa', 'bankofamerica.com', 10)),
        bmFolder('f3', 'Bills', makeLinks('bil', 'utility.example.com', 8)),
        bmFolder('f4', 'Investments', makeLinks('inv', 'fidelity.com', 7)),
        bmFolder('f5', 'Crypto', makeLinks('cry', 'coinbase.com', 4)),
        bmFolder('f6', 'Old', makeLinks('old', 'stale-old.example.com', 9)),
        bmFolder('f7', 'Elite Dangerous', makeLinks('ed', 'inara.cz', 6)),
        bmFolder('f8', 'Projects', makeLinks('prj', 'linear.app', 5)),
        fitnessNode,
        bmFolder('f10', 'Home & Network', makeLinks('hn', 'unifi.ui.com', 10)),
        bmFolder('f11', 'Woodworking', makeLinks('ww', 'woodcraft.example.com', 8)),
        bmFolder('f12', '3D Printing', makeLinks('p3d', 'printables.com', 8)),
        bmFolder('f13', 'Firearms', makeLinks('fa', 'brownells.com', 6)),
        bmFolder('f14', 'Paintball', makeLinks('pb', 'ansgear.com', 5)),
        bmFolder('f15', 'Recipes', makeLinks('rec', 'seriouseats.com', 4)),
        bmFolder('f16', 'Receipts', makeLinks('rcp', 'receipts.example.com', 4)),
        bmFolder('f17', 'Trips', makeLinks('trp', 'booking.com', 4)),
        bmFolder('f18', 'Deals', makeLinks('dls', 'slickdeals.net', 4)),
        bmFolder('f19', 'Misc', makeLinks('msc', 'misc.example.com', 3)),
      ]),
    ]),
  ];

  it('consolidates 19 folders (~159 bookmarks), excludes Mobile tab group, and handles slash/nested variants', () => {
    const taxonomy = createDefaultTaxonomy('dev-19');
    const openTabs = [
      ...makeTabs(1, 'ar15parts.example.com', 3, 77),
      ...makeTabs(4, 'allstate.com', 2),
      ...makeTabs(6, 'github.com', 4),
      ...makeTabs(10, 'youtube.com', 4),
      ...makeTabs(14, 'strava.com', 3),
      ...makeTabs(17, 'unifi.ui.com', 3),
    ];
    const tabGroups = [makeGroup(77, 'AR-15 Parts & Chassis', 'red')];
    const historyCounts = [{ domain: 'allstate.com', visitCount: 14 }, { domain: 'strava.com', visitCount: 9 }];

    const flatFitness = bmFolder('f9', 'Fitness & Health', makeLinks('fit', 'strava.com', 12));
    const res = analyzeBrowserForOnboarding({
      taxonomy,
      bookmarkTree: build19FolderTree('Bills and Banking', flatFitness),
      openTabs,
      tabGroups,
      historyCounts,
      trackedMobileGroupIds: new Set([77]),
    });

    expect(res.summary).toMatchObject({ bookmarkFolderCount: 19, bookmarkCount: 159, openTabCount: 19 });
    expect(res.proposedCategories.some((c) => c.label === 'AR-15 Parts & Chassis')).toBe(false);
    expect(res.proposedRules.find((r) => r.domain === 'ar15parts.example.com')?.categoryLabel).not.toBe('AR-15 Parts & Chassis');
    for (const fTitle of ['Bills and Banking', 'Banking / Credit Cards / Loans', 'Bills', 'Investments', 'Crypto']) {
      expect(res.consolidatedFolders?.some((cf) => cf.folderTitle === fTitle && cf.targetCategoryKey === 'finance')).toBe(true);
      expect(res.proposedCategories.some((c) => c.label === fTitle)).toBe(false);
    }
    expect(res.proposedRules.find((r) => r.domain === 'allstate.com')?.categoryKey).toBe('finance');
    expect(res.proposedCategories.some((c) => c.label === 'Old')).toBe(false);
    expect(res.consolidatedFolders?.some((cf) => cf.folderTitle === 'Old')).toBe(false);
    expect(res.consolidatedFolders).toEqual(expect.arrayContaining([
      { folderTitle: 'Elite Dangerous', targetCategoryKey: 'entertainment', targetCategoryLabel: 'Entertainment', itemCount: 6 },
      { folderTitle: 'Projects', targetCategoryKey: 'productivity', targetCategoryLabel: 'Productivity', itemCount: 5 },
    ]));
    expect(res.proposedCategories.find((c) => c.label === 'Fitness & Health')).toMatchObject({ appliesToTabs: true, selected: true });
    const newCats = res.proposedCategories.filter((c) => !c.adoptionOfExistingKey);
    expect(newCats.length).toBeLessThanOrEqual(4);
    for (const low of newCats.filter((c) => c.itemCount < 10 || !c.appliesToTabs)) expect(low.selected).toBe(false);
    expect(res.consolidatedSummaryNote).toMatch(/Finance/);
    expect(res.consolidatedSummaryNote).toMatch(/Entertainment/);
    expect(res.consolidatedSummaryNote).toMatch(/Productivity/);

    const slashRes = analyzeBrowserForOnboarding({
      taxonomy,
      bookmarkTree: build19FolderTree('Bills / Banking', flatFitness),
    });
    expect(slashRes.consolidatedFolders?.some((cf) => cf.folderTitle === 'Bills / Banking' && cf.targetCategoryKey === 'finance')).toBe(true);

    const nestedFitness = bmFolder('f9', 'Fitness & Health', [
      ...makeLinks('fitd', 'strava.com', 4),
      bmFolder('f9a', 'Workouts', makeLinks('fitw', 'strava.com', 8)),
    ]);
    const nestedRes = analyzeBrowserForOnboarding({
      taxonomy,
      bookmarkTree: build19FolderTree('Bills and Banking', nestedFitness),
    });
    expect(nestedRes.proposedCategories.find((c) => c.label === 'Fitness & Health')).toMatchObject({
      appliesToTabs: true,
      selected: true,
      itemCount: 12,
    });
  });

  it('excludes a 6-tab group matching existingSubgroupLabels', () => {
    const res = analyzeBrowserForOnboarding({
      taxonomy: createDefaultTaxonomy('dev-sg'),
      openTabs: makeTabs(1, 'linear.app', 6, 33),
      tabGroups: [makeGroup(33, 'Sprint Board', 'purple')],
      existingSubgroupLabels: new Set(['sprint board']),
    });
    expect(res.proposedCategories.some((c) => c.label === 'Sprint Board')).toBe(false);
    expect(res.proposedRules.find((r) => r.domain === 'linear.app')?.categoryLabel).not.toBe('Sprint Board');
  });
});

describe('Gemini 4 Helium AI consolidation & wave7MessageHandler parity', () => {
  const origChrome = (globalThis as { chrome?: unknown }).chrome;
  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as { chrome?: unknown }).chrome = origChrome;
  });

  it('uses gemini-4-helium, MINIMAL thinking, <=4500ms timeout, metadata-only prompt, and applies all 3 decision types', async () => {
    expect(ONBOARDING_AI_TIMEOUT_MS).toBeLessThanOrEqual(4500);
    const taxonomy = createDefaultTaxonomy('dev-ai');
    const bookmarkTree = [
      bmFolder('1', 'Other bookmarks', [
        bmFolder('fa', 'Firearms', [bmLink('1', 'https://brownells.com/secret/path?token=abc', 'Private Page Title'), ...makeLinks('fa', 'brownells.com', 5)]),
        bmFolder('fb', 'Paintball', makeLinks('pb', 'ansgear.com', 5)),
        bmFolder('fc', 'Vendor Docs', makeLinks('vd', 'stripe.com', 9)),
        bmFolder('fd', 'Temp Dump', makeLinks('td', 'stale.example.com', 9)),
      ]),
    ];
    const unmatched = extractUnmatchedFolderCandidates({ taxonomy, bookmarkTree });
    let seenUrl = '';
    let seenBody: Record<string, unknown> = {};
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                decisions: [
                  { action: 'merge_into_broad_category', folderIds: ['f0', 'f1'], mergedLabel: 'Outdoors & Hobbies' },
                  { action: 'map_to_existing', folderIds: ['f2'], targetCategoryKey: 'research' },
                  { action: 'ignore_junk', folderIds: ['f3'] },
                ],
              }),
            }],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const aiRes = await consolidateOnboardingFoldersWithAi({
      apiKey: 'AIzaSyFakeKey0000000000000000000',
      existingCategories: taxonomy.categories.map((c) => ({ categoryKey: c.categoryKey, label: c.label })),
      unmatchedFolders: unmatched,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(aiRes.usedAi).toBe(true);
    expect(seenUrl).toContain('/models/gemini-4-helium:generateContent');
    expect((seenBody.generationConfig as { thinkingConfig?: { thinkingLevel?: string } })?.thinkingConfig?.thinkingLevel).toBe('MINIMAL');
    const promptDump = JSON.stringify(seenBody.contents ?? '');
    expect(promptDump).not.toMatch(/https?:\/\/|\/secret\/path|token=|Private Page Title|\d{4}-\d{2}-\d{2}T/);

    const scan = analyzeBrowserForOnboarding({
      taxonomy,
      bookmarkTree,
      aiConsolidationDecisions: aiRes.decisions,
      aiConsolidated: aiRes.usedAi,
    });
    expect(scan.summary.aiConsolidated).toBe(true);
    expect(scan.proposedCategories.find((c) => c.label === 'Outdoors & Hobbies')).toMatchObject({ itemCount: 11, appliesToTabs: true, selected: true });
    expect(scan.consolidatedFolders?.some((cf) => cf.folderTitle === 'Vendor Docs' && cf.targetCategoryKey === 'research')).toBe(true);
    expect(scan.proposedCategories.some((c) => c.label === 'Temp Dump')).toBe(false);
    expect(scan.proposedRules.some((r) => r.domain === 'stale.example.com')).toBe(false);
  });

  it('fails soft without leaking secrets on timeout, HTTP 429, and malformed JSON', async () => {
    const secret = 'AIzaSyTestLeakSecretKey1234567890';
    const baseInput = {
      apiKey: secret,
      existingCategories: [{ categoryKey: 'research', label: 'Research' }],
      unmatchedFolders: [{ id: 'f0', title: 'Firearms', itemCount: 6, topDomains: ['brownells.com'] }],
    };

    const timeoutFetch = vi.fn((_u: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
    }));
    const tRes = await consolidateOnboardingFoldersWithAi({ ...baseInput, timeoutMs: 20, fetchImpl: timeoutFetch as unknown as typeof fetch });
    expect(tRes).toEqual({ decisions: [], usedAi: false, fallbackReason: 'timeout' });

    const r429Fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: `Quota exceeded for ${secret}` } }), { status: 429 }));
    const qRes = await consolidateOnboardingFoldersWithAi({ ...baseInput, fetchImpl: r429Fetch as unknown as typeof fetch });
    expect(qRes).toEqual({ decisions: [], usedAi: false, fallbackReason: 'error' });
    expect(JSON.stringify(qRes)).not.toContain(secret);

    const badJsonFetch = vi.fn(async () => new Response('{malformed-json', { status: 200 }));
    const jRes = await consolidateOnboardingFoldersWithAi({ ...baseInput, fetchImpl: badJsonFetch as unknown as typeof fetch });
    expect(jRes).toEqual({ decisions: [], usedAi: false, fallbackReason: 'invalid_json' });
  });

  it('calls AI strictly once in tmto:runOnboardingScan and preserves selected in tmto:applyOnboarding', async () => {
    const store = new Map<string, unknown>([
      [STORAGE_KEYS.local.secrets, { geminiApiKey: 'AIzaSyHandlerKey1234567890123456', geminiModel: 'gemini-4-helium' }],
      [STORAGE_KEYS.local.taxonomy, createDefaultTaxonomy('dev-msg')],
    ]);
    const mkArea = () => ({
      get: vi.fn(async (k?: string) => (k && store.has(k) ? { [k]: structuredClone(store.get(k)) } : {})),
      set: vi.fn(async (obj: Record<string, unknown>) => { for (const [k, v] of Object.entries(obj)) store.set(k, structuredClone(v)); }),
    });
    const bmTree = [bmFolder('1', 'Other bookmarks', [bmFolder('10', 'Fitness & Health', makeLinks('f', 'strava.com', 12)), bmFolder('11', 'Woodworking', makeLinks('w', 'woodcraft.example.com', 8))])];
    (globalThis as { chrome?: unknown }).chrome = {
      storage: { local: mkArea(), session: mkArea() },
      bookmarks: { getTree: vi.fn(async () => bmTree) },
      tabs: { query: vi.fn(async () => []) },
      tabGroups: { query: vi.fn(async () => []) },
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ decisions: [] }) }] } }],
    }), { status: 200 }));

    const scanRes = await handleWave7Message({ type: 'tmto:runOnboardingScan' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(scanRes?.ok).toBe(true);
    expect(scanRes?.scanResult?.proposedCategories.find((c) => c.label === 'Fitness & Health')?.selected).toBe(true);
    expect(scanRes?.scanResult?.proposedCategories.find((c) => c.label === 'Woodworking')?.selected).toBe(false);

    const applyRes = await handleWave7Message({
      type: 'tmto:applyOnboarding',
      selection: { categories: [makeProposal({ key: 'woodworking', label: 'Woodworking', color: 'cyan', selected: false })], rules: [], promoteSplits: [] },
    });
    expect(applyRes?.ok).toBe(true);
    expect(applyRes?.applied?.categoriesAdded).toBe(1);
  });
});


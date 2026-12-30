import { describe, expect, it, vi } from 'vitest';
import {
  BOOKMARK_BACKUPS_ROOT_NAME,
  BOOKMARK_SAVED_ROOT_NAME,
  createDefaultTaxonomy,
  WAVE7_HIERARCHY,
} from '../src/config/constants';
import {
  analyzeBrowserForOnboarding,
  mergeOnboardingSelectionIntoTaxonomy,
  type OnboardingBrowserApi,
  runOnboardingBrowserScan,
  scanHistoryDomainsWithTempPermission,
} from '../src/grouping/onboardingAnalyzer';
import type { CategoryEntry, TabGroupColor, TaxonomyEnvelope } from '../src/models/types';
import type { CategorySplitSuggestion, OnboardingProposedCategory } from '../src/models/wave7Types';

const bmLink = (id: string, url: string, title = 'Link'): chrome.bookmarks.BookmarkTreeNode => ({ id, title, url, syncing: false });
const bmFolder = (id: string, title: string, children: chrome.bookmarks.BookmarkTreeNode[]): chrome.bookmarks.BookmarkTreeNode => ({ id, title, children, syncing: false });
const makeTab = (id: number, url: string, groupId = -1): chrome.tabs.Tab =>
  ({ id, index: id, windowId: 1, highlighted: false, active: false, pinned: false, incognito: false, url, groupId }) as chrome.tabs.Tab;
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
  it('skips root and TMTO folders while adopting Tab Groups and color changes', () => {
    const taxonomy = createDefaultTaxonomy('dev-1');
    const bookmarkTree = [
      bmFolder('0', '', [
        bmFolder('1', 'Bookmarks bar', [
          bmFolder('10', 'Dev Tools', [
            bmLink('101', 'https://vite.dev/guide'), bmLink('102', 'https://vitest.dev/api'),
            bmLink('103', 'https://typescriptlang.org/docs'), bmLink('104', 'https://eslint.org/docs'),
          ]),
        ]),
        bmFolder('2', 'Other bookmarks', [
          bmFolder('20', BOOKMARK_SAVED_ROOT_NAME, [bmLink('201', 'https://saved-ignored.example.com/a'), bmLink('202', 'https://saved-ignored.example.com/b')]),
          bmFolder('21', BOOKMARK_BACKUPS_ROOT_NAME, [bmLink('211', 'https://backup-ignored.example.com/a'), bmLink('212', 'https://backup-ignored.example.com/b')]),
        ]),
        bmFolder('3', 'Mobile bookmarks', []),
      ]),
    ];
    const openTabs = [makeTab(1, 'https://linear.app/issue/1', 11), makeTab(2, 'https://docs.python.org/3/', 12), makeTab(3, 'https://example.org/untitled', 13)];
    const tabGroups = [makeGroup(11, 'Sprint Board', 'purple'), makeGroup(12, 'Research', 'orange'), makeGroup(13, '   ', 'grey')];

    const res = analyzeBrowserForOnboarding({ taxonomy, bookmarkTree, openTabs, tabGroups });

    expect(res.summary.bookmarkFolderCount).toBe(1);
    expect(res.summary.bookmarkCount).toBe(4);
    expect(res.summary.tabGroupCount).toBe(2);
    expect(res.proposedCategories.map((c) => c.label)).not.toContain('Bookmarks bar');
    expect(res.proposedCategories.map((c) => c.label)).not.toContain(BOOKMARK_SAVED_ROOT_NAME);
    expect(res.proposedCategories.map((c) => c.label)).not.toContain(BOOKMARK_BACKUPS_ROOT_NAME);
    expect(res.proposedCategories.some((c) => c.source === 'tabGroups' && c.label === 'Sprint Board' && c.color === 'purple')).toBe(true);
    expect(res.proposedCategories.some((c) => c.adoptionOfExistingKey === 'research' && c.color === 'orange')).toBe(true);
    expect(res.proposedCategories.some((c) => c.label === 'Dev Tools' && c.appliesToTabs && c.appliesToBookmarks)).toBe(true);
    expect(res.proposedRules.some((r) => r.domain.includes('ignored.example.com'))).toBe(false);
  });

  it('proposes durable reference folders as bookmarks-only', () => {
    const taxonomy = createDefaultTaxonomy('dev-2');
    const bookmarkTree = [
      bmFolder('1', 'Other bookmarks', [
        bmFolder('10', 'Archives', [bmLink('101', 'https://archive.example.com/1'), bmLink('102', 'https://archive.example.com/2')]),
        bmFolder('11', 'Manuals', [bmLink('111', 'https://manuals.example.com/1'), bmLink('112', 'https://manuals.example.com/2')]),
        bmFolder('12', 'Taxes', [bmLink('121', 'https://taxes.example.com/1'), bmLink('122', 'https://taxes.example.com/2')]),
      ]),
    ];

    const res = analyzeBrowserForOnboarding({ taxonomy, bookmarkTree });
    for (const label of ['Archives', 'Manuals', 'Taxes']) {
      const cat = res.proposedCategories.find((c) => c.label === label);
      expect(cat).toBeDefined();
      expect(cat?.appliesToTabs).toBe(false);
      expect(cat?.appliesToBookmarks).toBe(true);
    }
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
    const openTabs = [makeTab(1, 'https://grafana.example.com', 21), makeTab(2, 'https://k8s.example.com', 22)];
    const tabGroups = [makeGroup(21, 'Monitoring', 'cyan'), makeGroup(22, 'Clusters', 'blue')];
    const bookmarkTree = [
      bmFolder('1', 'Other bookmarks', [
        bmFolder('30', 'Home Lab', [
          bmLink('301', 'https://homelab.example.com/1'), bmLink('302', 'https://homelab.example.com/2'),
          bmLink('303', 'https://homelab.example.com/3'), bmLink('304', 'https://homelab.example.com/4'),
        ]),
      ]),
    ];

    const res = analyzeBrowserForOnboarding({ taxonomy, openTabs, tabGroups, bookmarkTree });
    const liveNew = res.proposedCategories.filter((c) => !c.adoptionOfExistingKey && c.appliesToTabs);
    const bmOnlyNew = res.proposedCategories.filter((c) => !c.adoptionOfExistingKey && !c.appliesToTabs);
    expect(WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP).toBe(12);
    expect(liveNew.map((c) => c.label)).toEqual(['Monitoring']);
    expect(bmOnlyNew.map((c) => c.label)).toEqual(['Clusters', 'Home Lab']);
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

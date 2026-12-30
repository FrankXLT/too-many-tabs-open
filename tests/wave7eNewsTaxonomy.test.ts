import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CATEGORIES,
  SCHEMA_VERSION,
  STORAGE_KEYS,
  TAB_GROUP_COLORS,
  WAVE7_HIERARCHY,
  createDefaultTaxonomy,
} from '../src/config/constants';
import { handleBackgroundMessage } from '../src/grouping/backgroundRunner';
import { matchTabToCategory } from '../src/grouping/domainMatcher';
import { classifyToolbarRootLeaf, flipToolbarRootRetention } from '../src/grouping/toolbarRootRetention';
import { handleWave5Message } from '../src/grouping/wave5MessageHandler';
import type { CategoryEntry, TaxonomyEnvelope, VirtualTreeState } from '../src/models/types';
import type { ReorgProposal } from '../src/models/wave5Types';
import { getTaxonomy, saveTaxonomy } from '../src/storage/localStore';
import {
  WAVE7E_NEWS_CATEGORY_KEY,
  WAVE7E_RESEARCH_EXCLUDES,
  getDefaultCategoryScopes,
  isBookmarkCategoryEnabled,
  isTabCategoryEnabled,
  migrateTaxonomyForWave7,
} from '../src/storage/taxonomyMigration';
import { getVirtualTree, replaceVirtualTree } from '../src/storage/virtualTreeStore';
import { extractUrlSignals } from '../src/utils/urlUtils';

const LEGACY_RESEARCH_DESC =
  'News, long-form articles, wikis, tutorials, reference guides, recipes, and how-to lookups.';

function makeCategory(overrides: Partial<CategoryEntry> = {}): CategoryEntry {
  return {
    categoryKey: 'custom',
    label: 'Custom',
    enabled: true,
    description: 'Custom category.',
    excludeHints: [],
    color: 'blue',
    bookmarkFolderPath: 'Other Bookmarks/TMTO Saved/Custom',
    matchDomains: [],
    keywords: [],
    lastActiveAt: null,
    ...overrides,
  };
}

function makeLegacy8Taxonomy(
  overrideCategories?: CategoryEntry[],
  extra?: Partial<TaxonomyEnvelope>,
): TaxonomyEnvelope {
  const categories =
    overrideCategories ??
    DEFAULT_CATEGORIES.filter((cat) => cat.categoryKey !== WAVE7E_NEWS_CATEGORY_KEY).map((cat) => {
      if (cat.categoryKey === 'research') {
        return {
          ...cat,
          description: LEGACY_RESEARCH_DESC,
          excludeHints: [],
          matchDomains: [...cat.matchDomains],
          keywords: [...cat.keywords],
        };
      }
      return {
        ...cat,
        excludeHints: [...cat.excludeHints],
        matchDomains: [...cat.matchDomains],
        keywords: [...cat.keywords],
      };
    });

  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
    originDeviceId: 'dev-legacy',
    protectedTabs: { ignorePinned: true, ignoreAudible: true, protectedDomains: [] },
    categories,
    ...extra,
  };
}

function routeUrl(url: string, title = 'Sample Page'): string | null {
  const sig = extractUrlSignals(url);
  const enabledCats = DEFAULT_CATEGORIES.filter((c) => c.enabled);
  return (
    matchTabToCategory(
      {
        title,
        subdomainHost: sig.subdomainHost,
        pathStem: sig.pathStem,
        registrableDomain: sig.registrableDomain,
      },
      enabledCats,
    )?.categoryKey ?? null
  );
}

describe('Wave 7E 9-category News taxonomy & defaults', () => {
  it('defines 9 enabled default categories covering all 9 unique TabGroupColor values', () => {
    expect(DEFAULT_CATEGORIES).toHaveLength(9);
    expect(DEFAULT_CATEGORIES.every((cat) => cat.enabled)).toBe(true);

    const colors = DEFAULT_CATEGORIES.map((cat) => cat.color);
    expect(new Set(colors).size).toBe(9);
    expect(new Set(colors)).toEqual(new Set(TAB_GROUP_COLORS));

    const fresh = createDefaultTaxonomy('dev-fresh');
    expect(fresh.wave7eNewsSeeded).toBe(true);
    expect(fresh.categories).toHaveLength(9);
  });

  it('configures news with grey color, both surface scopes, and exact description/excludeHints', () => {
    const news = DEFAULT_CATEGORIES.find((cat) => cat.categoryKey === WAVE7E_NEWS_CATEGORY_KEY);
    expect(news).toBeDefined();
    expect(news?.label).toBe('News');
    expect(news?.color).toBe('grey');
    expect(news?.enabled).toBe(true);
    expect(getDefaultCategoryScopes('news')).toEqual({ appliesToTabs: true, appliesToBookmarks: true });
    expect(isTabCategoryEnabled(news!)).toBe(true);
    expect(isBookmarkCategoryEnabled(news!)).toBe(true);
    expect(news?.description).toBe(
      'Breaking, national, local, and world news, tech and industry news digests, weather forecasts and radar, live traffic or transit alerts, and daily sports scores.',
    );
    expect(news?.excludeHints).toEqual([
      'deep technical documentation',
      'how-to tutorials',
      'reference manuals',
      'two-way discussion forums',
    ]);

    const research = DEFAULT_CATEGORIES.find((cat) => cat.categoryKey === 'research');
    expect(research?.excludeHints).toEqual([
      'breaking news',
      'daily news headlines',
      'weather forecasts',
      'live traffic alerts',
    ]);
  });
});

describe('Wave 7E domain matcher routing for News, Research, Social, and Finance', () => {
  it.each([
    ['https://www.foxnews.com/politics/latest-briefing', 'Fox News Latest'],
    ['https://thebaynet.com/articles/local-update', 'The BayNet Local News'],
    ['https://slashdot.org/story/26/01/01/sample', 'Slashdot Tech Digest'],
    ['https://weather.com/weather/today', 'Today Weather Forecast'],
    ['https://www.wunderground.com/weather/us/md/annapolis', 'Wunderground Radar'],
    ['https://www.accuweather.com/en/us/baltimore/21201/weather-forecast/348707', 'AccuWeather Forecast'],
    ['https://www.reuters.com/world/markets-summary', 'Reuters World'],
    ['https://www.bbc.com/news', 'BBC News Home'],
    ['https://www.theverge.com/2026/1/1/tech-roundup', 'The Verge'],
    ['https://arstechnica.com/information-technology/2026/01/sample', 'Ars Technica'],
    ['https://chart.maryland.gov/TrafficCameras/index.php', 'MDOT SHA Traffic Cameras'],
  ])('routes %s -> news', (url, title) => {
    expect(routeUrl(url, title)).toBe('news');
  });

  it.each([
    ['https://cooking.nytimes.com/recipes/1015819-chocolate-chip-cookies', 'NYT Cooking Recipe'],
    ['https://developer.nytimes.com/apis', 'NYT Developer API Portal'],
    ['https://docs.nytimes.com/guide/reference', 'NYT Reference Documentation'],
    ['https://example.com/specs/sensor-lm358', 'Sensor LM358 Technical Datasheet & Reference Manual'],
    ['https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API', 'Fetch API Documentation'],
  ])('routes %s -> research (not news)', (url, title) => {
    expect(routeUrl(url, title)).toBe('research');
  });

  it('routes Hacker News to social instead of news', () => {
    expect(routeUrl('https://news.ycombinator.com/item?id=123', 'Show HN: Local Tab Grouper | Hacker News')).toBe(
      'social',
    );
  });

  it('routes DMV, IRS, and banking .gov portals to finance instead of news', () => {
    expect(routeUrl('https://www.irs.gov/payments', 'IRS Direct Pay')).toBe('finance');
    expect(routeUrl('https://www.dmv.ca.gov/portal/driver-licenses-identification-cards/', 'DMV License Renewal')).toBe(
      'finance',
    );
    expect(routeUrl('https://www.treasurydirect.gov/savings-bonds/', 'TreasuryDirect Savings Portal')).toBe('finance');
  });
});

describe('Wave 7E non-destructive migrateTaxonomyForWave7', () => {
  it('seeds News on a legacy 8-category profile, updates Research, and sets wave7eNewsSeeded', () => {
    const legacy = makeLegacy8Taxonomy();
    const { taxonomy, changed } = migrateTaxonomyForWave7(legacy);

    expect(changed).toBe(true);
    expect(taxonomy.wave7eNewsSeeded).toBe(true);
    expect(taxonomy.categories).toHaveLength(9);

    const news = taxonomy.categories.find((c) => c.categoryKey === 'news');
    expect(news).toBeDefined();
    expect(news?.color).toBe('grey');
    expect(news?.appliesToTabs).toBe(true);
    expect(news?.appliesToBookmarks).toBe(true);

    const research = taxonomy.categories.find((c) => c.categoryKey === 'research');
    expect(research?.description).toBe(
      'Long-form articles, wikis, tutorials, reference guides, recipes, and how-to lookups.',
    );
    for (const hint of WAVE7E_RESEARCH_EXCLUDES) {
      expect(research?.excludeHints).toContain(hint);
    }
  });

  it('sets sortOrder on seeded News when existing categories carry sortOrder', () => {
    const base = makeLegacy8Taxonomy();
    const orderedCats = base.categories.map((cat, idx) => ({ ...cat, sortOrder: idx }));
    const { taxonomy, changed } = migrateTaxonomyForWave7(makeLegacy8Taxonomy(orderedCats));

    expect(changed).toBe(true);
    const news = taxonomy.categories.find((c) => c.categoryKey === 'news');
    expect(news?.sortOrder).toBe(8);
  });

  it('is idempotent on reload after migration without duplicating News', () => {
    const first = migrateTaxonomyForWave7(makeLegacy8Taxonomy());
    const second = migrateTaxonomyForWave7(first.taxonomy);

    expect(second.changed).toBe(false);
    expect(second.taxonomy.categories).toHaveLength(9);
    expect(second.taxonomy.categories.filter((c) => c.categoryKey === 'news')).toHaveLength(1);
  });

  it('does not re-seed News when the user deleted News after migration', () => {
    const migrated = migrateTaxonomyForWave7(makeLegacy8Taxonomy()).taxonomy;
    const withoutNews: TaxonomyEnvelope = {
      ...migrated,
      categories: migrated.categories.filter((c) => c.categoryKey !== 'news'),
    };
    expect(withoutNews.wave7eNewsSeeded).toBe(true);
    expect(withoutNews.categories).toHaveLength(8);

    const reloaded = migrateTaxonomyForWave7(withoutNews);
    expect(reloaded.changed).toBe(false);
    expect(reloaded.taxonomy.categories).toHaveLength(8);
    expect(reloaded.taxonomy.categories.some((c) => c.categoryKey === 'news')).toBe(false);
  });

  it('respects the 12 Live-Tabs category cap while still stamping wave7eNewsSeeded', () => {
    const base8 = makeLegacy8Taxonomy().categories;
    const tabEnabledBase = base8.filter((c) => c.categoryKey !== 'inbox').length; // 7 tab categories (+ inbox = 8)
    expect(tabEnabledBase).toBe(7);

    const extras = Array.from({ length: WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP - 8 }, (_, idx) =>
      makeCategory({
        categoryKey: `extra_${idx + 1}`,
        label: `Extra ${idx + 1}`,
        appliesToTabs: true,
        appliesToBookmarks: true,
      }),
    );
    const capped = makeLegacy8Taxonomy([...base8, ...extras]);
    expect(capped.categories).toHaveLength(12);

    const { taxonomy, changed } = migrateTaxonomyForWave7(capped);
    expect(changed).toBe(true);
    expect(taxonomy.wave7eNewsSeeded).toBe(true);
    expect(taxonomy.categories).toHaveLength(12);
    expect(taxonomy.categories.some((c) => c.categoryKey === 'news')).toBe(false);
  });

  it('does not clobber customized Research description or excludeHints during migration', () => {
    const customCategories = makeLegacy8Taxonomy().categories.map((cat) =>
      cat.categoryKey === 'research'
        ? {
            ...cat,
            description: 'Custom academic journals and whitepapers.',
            excludeHints: ['custom stuff'],
          }
        : cat,
    );
    const { taxonomy, changed } = migrateTaxonomyForWave7(makeLegacy8Taxonomy(customCategories));

    expect(changed).toBe(true);
    expect(taxonomy.wave7eNewsSeeded).toBe(true);
    expect(taxonomy.categories.some((c) => c.categoryKey === 'news')).toBe(true);

    const research = taxonomy.categories.find((c) => c.categoryKey === 'research');
    expect(research?.description).toBe('Custom academic journals and whitepapers.');
    expect(research?.excludeHints).toEqual(['custom stuff']);
  });

  it('avoids sortOrder collision when existing 8 categories use 1-based sortOrder [1..8]', () => {
    const orderedCats = makeLegacy8Taxonomy().categories.map((cat, idx) => ({ ...cat, sortOrder: idx + 1 }));
    const { taxonomy, changed } = migrateTaxonomyForWave7(makeLegacy8Taxonomy(orderedCats));
    expect(changed).toBe(true);
    const news = taxonomy.categories.find((c) => c.categoryKey === 'news');
    expect(news?.sortOrder).toBe(9);
  });
});

function createMemArea() {
  const store = new Map<string, unknown>();
  return {
    store,
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      const out: Record<string, unknown> = {};
      if (keys == null) { for (const [k, v] of store.entries()) out[k] = structuredClone(v); return out; }
      for (const k of typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys)) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
        else if (!Array.isArray(keys) && typeof keys === 'object') out[k] = structuredClone(keys[k]);
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => { for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v)); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const k of typeof keys === 'string' ? [keys] : keys) store.delete(k); }),
  };
}

function installChromeMock(initialTabs: chrome.tabs.Tab[] = []) {
  const tabsMap = new Map(initialTabs.map((t) => [t.id!, structuredClone(t)]));
  const [local, session, sync] = [createMemArea(), createMemArea(), createMemArea()];
  const tabs = {
    query: vi.fn(async () => Array.from(tabsMap.values()).sort((a, b) => a.index - b.index).map((t) => structuredClone(t))),
    get: vi.fn(async (id: number) => { const t = tabsMap.get(id); if (!t) throw new Error(`Missing tab ${id}`); return structuredClone(t); }),
    move: vi.fn(async (tabIds: number | number[], props: chrome.tabs.MoveProperties) => {
      const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
      const moved = ids.map((id) => tabsMap.get(id)).filter((t): t is chrome.tabs.Tab => Boolean(t));
      const rest = Array.from(tabsMap.values()).filter((t) => !ids.includes(t.id!)).sort((a, b) => a.index - b.index);
      rest.splice(props.index < 0 ? rest.length : Math.min(props.index, rest.length), 0, ...moved);
      rest.forEach((t, i) => { t.index = i; });
      return moved.map((t) => structuredClone(t));
    }),
  };
  vi.stubGlobal('chrome', {
    storage: { local, session, sync }, tabs,
    windows: { get: vi.fn(async () => ({ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })) },
    bookmarks: { getTree: vi.fn(async () => [{ id: '0', title: '', syncing: false, children: [] }]) },
    alarms: { create: vi.fn(async () => undefined) },
    runtime: { id: 'test-ext', getURL: (p: string) => `chrome-extension://test-ext/${p}` },
  });
  return { local, session, sync };
}

function makeReorgProposal(overrides: Partial<ReorgProposal> = {}): ReorgProposal {
  return {
    proposalId: 'prop-1', mode: 'category', guidance: '', engine: 'local', modelId: 'local', tweaked: false,
    scope: { drainLoose: true, mergeDuplicates: true, purposeSubfolders: false, renameExisting: false, includeBookmarksBar: true, includeMobile: false },
    stats: { movedCount: 0, createdFolders: 0, dedupedCount: 0, promotedCount: 0, renamedFolders: 0, retainedCount: 0 },
    rootFolders: [], retainedToolbarItems: [], removedDuplicateIds: [], excludedCount: 0, elapsedMs: 1, createdAt: '2026-12-30T00:00:00.000Z',
    ...overrides,
  };
}

describe('Wave 7E-Fix P1 regressions', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('migrates pre-7E stored taxonomy in getTaxonomy(), persists wave7eNewsSeeded, and does not re-seed after News deletion', async () => {
    const { local } = installChromeMock();
    const legacy = makeLegacy8Taxonomy();
    delete legacy.wave7eNewsSeeded;
    local.store.set(STORAGE_KEYS.local.taxonomy, legacy);

    const upgraded = await getTaxonomy();
    expect(upgraded.wave7eNewsSeeded).toBe(true);
    expect(upgraded.categories.find((c) => c.categoryKey === 'news')?.color).toBe('grey');
    const upgradedResearch = upgraded.categories.find((c) => c.categoryKey === 'research');
    expect(upgradedResearch?.description).toBe('Long-form articles, wikis, tutorials, reference guides, recipes, and how-to lookups.');
    for (const hint of WAVE7E_RESEARCH_EXCLUDES) expect(upgradedResearch?.excludeHints).toContain(hint);
    expect((local.store.get(STORAGE_KEYS.local.taxonomy) as TaxonomyEnvelope).wave7eNewsSeeded).toBe(true);

    await saveTaxonomy({ ...upgraded, categories: upgraded.categories.filter((c) => c.categoryKey !== 'news') });
    const reloaded = await getTaxonomy();
    expect(reloaded.wave7eNewsSeeded).toBe(true);
    expect(reloaded.categories).toHaveLength(8);
    expect(reloaded.categories.some((c) => c.categoryKey === 'news')).toBe(false);
  });

  it('does not learn or sync domain rules when moving a protected tab via tmto:moveTab', async () => {
    const mkTab = (id: number, index: number, url: string, title: string, pinned = false): chrome.tabs.Tab => ({
      id, windowId: 1, index, url, title, pinned, audible: false, highlighted: false, active: false,
      incognito: false, selected: false, discarded: false, autoDiscardable: true, frozen: false, groupId: -1, lastAccessed: Date.now(),
    });
    const { local, session, sync } = installChromeMock([
      mkTab(201, 0, 'http://ha-dev.lan/', 'Home Assistant Dev'),
      mkTab(202, 1, 'https://pinned.example.com/', 'Pinned App', true),
    ]);
    const taxonomy = createDefaultTaxonomy('dev-prot');
    taxonomy.protectedTabs.protectedDomains = ['ha-dev.lan'];
    local.store.set(STORAGE_KEYS.local.taxonomy, taxonomy);

    const now = '2026-12-30T00:00:00.000Z';
    const seedTree: VirtualTreeState = { schemaVersion: 1, detachedTabIds: [], windows: { '1': { windowId: 1, subgroups: {}, collapsedCategories: [], updatedAt: now, assignments: {} } } };
    await replaceVirtualTree(seedTree);

    for (const categoryKey of ['news', null, 'news', null, 'news'] as const) {
      const res = await handleBackgroundMessage({ type: 'tmto:moveTab', windowId: 1, tabId: 201, categoryKey, subgroupId: null });
      expect(res.ok).toBe(true);
      expect((res as { data: { pendingGraduation?: unknown } }).data.pendingGraduation).toBeUndefined();
    }
    const pinnedRes = await handleBackgroundMessage({ type: 'tmto:moveTab', windowId: 1, tabId: 202, categoryKey: 'news', subgroupId: null });
    expect(pinnedRes.ok).toBe(true);
    expect((pinnedRes as { data: { pendingGraduation?: unknown } }).data.pendingGraduation).toBeUndefined();

    const tree = await getVirtualTree();
    expect(tree.windows['1']?.assignments['201']?.categoryKey).toBe('news');
    expect(tree.windows['1']?.assignments['202']?.categoryKey).toBe('news');
    const provRaw = session.store.get(STORAGE_KEYS.session.dwellProvenance) as { tabs?: Record<string, { sessionDragLock?: { categoryKey: string } | null }> };
    expect(provRaw?.tabs?.['201']?.sessionDragLock?.categoryKey).toBe('news');
    expect(provRaw?.tabs?.['202']?.sessionDragLock?.categoryKey).toBe('news');

    const storedRules = local.store.get(STORAGE_KEYS.local.domainRules) as { rules?: Array<{ domain?: string }> } | undefined;
    expect(storedRules?.rules?.some((r) => r.domain === 'ha-dev.lan' || r.domain === 'pinned.example.com') ?? false).toBe(false);
    expect(sync.set).not.toHaveBeenCalled();
  });

  it('enforces toolbarRootRetention boundary, token-boundary sha check, omitted isAfterLastFolder, and originToolbarRoot guard', () => {
    const mediumTitle = 'Sharing Ideas With My Team: Part 1 Now';
    expect(mediumTitle).toHaveLength(38);
    expect(classifyToolbarRootLeaf({ url: 'https://medium.com/sharing-ideas-with-my-team/part-1', title: mediumTitle, rootIndex: 3, isAfterLastFolder: false, hasFollowingFolder: false }).decision).toBe('file_into_category');
    expect(classifyToolbarRootLeaf({ url: 'https://chart.maryland.gov/cameras/route-50', title: 'MDOT SHA', rootIndex: 12, hasFollowingFolder: true }).decision).toBe('retain_at_root');
    expect(classifyToolbarRootLeaf({ url: 'https://app.example.com/', title: 'My App', rootIndex: 12, lastFolderIndex: 2 }).decision).toBe('file_into_category');

    const proposal = makeReorgProposal({
      rootFolders: [{
        kind: 'folder', title: 'Research', categoryKey: 'research', toolbarState: 'none', action: 'keep',
        children: [{ kind: 'bookmark', bookmarkId: 'other-id', title: 'Other Leaf', url: 'https://example.org/docs', categoryKey: 'research', toolbarPromoted: false, sourceRoot: 'other', action: 'keep' }],
      }],
    });
    const flipped = flipToolbarRootRetention(proposal, 'other-id', true);
    expect(flipped.retainedToolbarItems).toEqual([]);
    expect(flipped.rootFolders[0]?.children).toHaveLength(1);
  });

  it('rejects non-empty retainedToolbarItems when includeBookmarksBar is false and contradictory toolbar position flags in wave5MessageHandler', async () => {
    const retainedItem = {
      bookmarkId: 'bm-1', title: 'MDOT SHA', url: 'https://chart.maryland.gov/cameras/route-50', sourceRoot: 'bookmarks-bar' as const,
      rootIndex: 1, predictedCategoryKey: 'news', predictedFolderPath: ['News'], reason: 'Before folders',
    };
    const disabledBar = makeReorgProposal({
      scope: { drainLoose: true, mergeDuplicates: true, purposeSubfolders: false, renameExisting: false, includeBookmarksBar: false, includeMobile: false },
      retainedToolbarItems: [retainedItem],
    });
    expect(await handleWave5Message({ type: 'tmto:acceptBookmarkReorg', proposal: disabledBar })).toEqual({ ok: false, error: 'Invalid acceptBookmarkReorg parameters.' });

    const badRetained = makeReorgProposal({ retainedToolbarItems: [{ ...retainedItem, hasFollowingFolder: true, isAfterLastFolder: true }] });
    expect(await handleWave5Message({ type: 'tmto:acceptBookmarkReorg', proposal: badRetained })).toEqual({ ok: false, error: 'Invalid acceptBookmarkReorg parameters.' });

    const badFolderNode = makeReorgProposal({
      rootFolders: [{
        kind: 'folder', title: 'News', categoryKey: 'news', toolbarState: 'partial', action: 'keep',
        children: [{
          kind: 'bookmark', bookmarkId: 'bm-2', title: 'MDOT', url: 'https://chart.maryland.gov/', categoryKey: 'news',
          toolbarPromoted: true, sourceRoot: 'bookmarks-bar', action: 'move', originToolbarRoot: true, rootIndex: 2, hasFollowingFolder: true, isAfterLastFolder: true,
        }],
      }],
    });
    expect(await handleWave5Message({ type: 'tmto:acceptBookmarkReorg', proposal: badFolderNode })).toEqual({ ok: false, error: 'Invalid acceptBookmarkReorg parameters.' });
  });
});



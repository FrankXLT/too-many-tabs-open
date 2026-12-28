import { describe, expect, it } from 'vitest';
import { createDefaultTaxonomy } from '../src/config/constants';
import {
  buildCrossSourceMatches,
  filterCrossSourceMatches,
  getUnopenedRollupCategories,
  matchesSearchQuery,
} from '../src/grouping/crossSourceMatcher';
import type {
  CrossSourceCategoryMatches,
  DeviceSyncSnapshot,
  SavedBookmarkBundle,
  VirtualTreeState,
} from '../src/models/types';

const makeCategories = () => createDefaultTaxonomy('dev-local').categories;
const emptyTree = (): VirtualTreeState => ({ schemaVersion: 1, windows: {}, detachedTabIds: [] });

function makeBundle(
  folderId: string,
  categoryKey: string,
  title: string,
  items: SavedBookmarkBundle['items'],
): SavedBookmarkBundle {
  return { folderId, categoryKey, categoryLabel: categoryKey, title, createdAt: 1_700_000_000_000, items };
}

describe('buildCrossSourceMatches', () => {
  it('matches other windows via virtual tree or domainMatcher and labels in sorted windowId order', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const tree: VirtualTreeState = {
      schemaVersion: 1,
      detachedTabIds: [],
      windows: {
        '30': {
          windowId: 30,
          collapsedCategories: [],
          updatedAt: ts,
          subgroups: {
            'sg-1': { subgroupId: 'sg-1', parentCategoryKey: 'research', title: 'Architecture Notes', collapsed: false, createdAt: ts, origin: 'ai' },
          },
          assignments: {
            '201': { tabId: 201, windowId: 30, categoryKey: 'research', subgroupId: 'sg-1', assignedBy: 'ai', updatedAt: ts },
          },
        },
      },
    };

    const matches = buildCrossSourceMatches({
      currentWindowId: 10,
      allLocalTabs: [
        { id: 101, windowId: 10, title: 'Current Tab', url: 'https://docs.google.com/document/d/curr' },
        { id: 201, windowId: 30, title: 'Custom Wiki', url: 'https://internal.example.org/arch' },
        { id: 301, windowId: 20, title: 'Q4 Roadmap', url: 'https://docs.google.com/document/d/q4' },
        { id: 302, windowId: 20, title: 'Settings', url: 'chrome://settings' },
      ],
      tree,
      categories: makeCategories(),
      remoteSnapshots: [],
      savedBundlesByCategory: {},
    });

    expect(matches.research?.otherWindowTabs).toEqual([{
      tabId: 201, windowId: 30, windowLabel: 'Window 2', title: 'Custom Wiki',
      url: 'https://internal.example.org/arch', favIconUrl: undefined, categoryKey: 'research', subgroupTitle: 'Architecture Notes',
    }]);
    expect(matches.productivity?.otherWindowTabs).toEqual([{
      tabId: 301, windowId: 20, windowLabel: 'Window 1', title: 'Q4 Roadmap',
      url: 'https://docs.google.com/document/d/q4', favIconUrl: undefined, categoryKey: 'productivity', subgroupTitle: null,
    }]);

    const allUrls = Object.values(matches).flatMap((m) => m.otherWindowTabs.map((t) => t.url));
    expect(allUrls).not.toContain('https://docs.google.com/document/d/curr');
    expect(allUrls).not.toContain('chrome://settings');
  });

  it('excludes localDeviceId snapshot, maps remote Laptop tabs cleanly, and skips non-groupable URLs', () => {
    const remoteSnapshots: DeviceSyncSnapshot[] = [
      {
        schemaVersion: 1,
        deviceId: 'dev-local',
        deviceLabel: 'Desktop',
        updatedAt: '2026-01-01T00:00:00.000Z',
        tabs: [{ u: 'https://mail.google.com/mail/u/0', t: 'Local Mail', c: 'inbox', s: null }],
      },
      {
        schemaVersion: 1,
        deviceId: 'dev-laptop',
        deviceLabel: 'Laptop',
        updatedAt: '2026-01-01T00:00:00.000Z',
        tabs: [
          { u: 'https://mail.google.com/mail/u/0', t: 'Team Inbox', c: 'inbox', s: 'Work Mail' },
          { u: 'https://maps.google.com/maps', t: 'Portland Trip', c: '', s: null },
          { u: 'chrome://extensions', t: 'Extensions', c: 'productivity', s: null },
        ],
      },
    ];

    const matches = buildCrossSourceMatches({
      currentWindowId: 1,
      allLocalTabs: [],
      tree: emptyTree(),
      categories: makeCategories(),
      remoteSnapshots,
      savedBundlesByCategory: {},
      localDeviceId: 'dev-local',
    });

    expect(matches.inbox?.otherDeviceTabs).toEqual([
      {
        deviceId: 'dev-laptop',
        deviceLabel: 'Laptop',
        title: 'Team Inbox',
        url: 'https://mail.google.com/mail/u/0',
        categoryKey: 'inbox',
        subgroupTitle: 'Work Mail',
      },
    ]);
    expect(matches.travel?.otherDeviceTabs).toHaveLength(1);
    expect(matches.travel?.otherDeviceTabs[0]?.deviceLabel).toBe('Laptop');
    expect(matches.productivity?.otherDeviceTabs).toEqual([]);
  });

  it('attaches non-empty savedBundlesByCategory and computes accurate totalCount', () => {
    const matches = buildCrossSourceMatches({
      currentWindowId: 1,
      allLocalTabs: [{ id: 11, windowId: 2, title: 'Sprint Doc', url: 'https://docs.google.com/document/d/1' }],
      tree: emptyTree(),
      categories: makeCategories(),
      remoteSnapshots: [
        {
          schemaVersion: 1,
          deviceId: 'dev-laptop',
          deviceLabel: 'Laptop',
          updatedAt: '2026-01-01T00:00:00.000Z',
          tabs: [{ u: 'https://docs.google.com/document/d/2', t: 'Design Spec', c: 'productivity', s: null }],
        },
      ],
      savedBundlesByCategory: {
        productivity: [
          makeBundle('b-empty', 'productivity', 'Empty Bundle', []),
          makeBundle('b-keep', 'productivity', 'Saved Docs', [
            { bookmarkId: 'bm-1', title: 'RFC 1', url: 'https://docs.google.com/document/d/r1' },
            { bookmarkId: 'bm-2', title: 'RFC 2', url: 'https://docs.google.com/document/d/r2' },
          ]),
        ],
      },
    });

    expect(matches.productivity?.savedBundles.map((b) => b.folderId)).toEqual(['b-keep']);
    expect(matches.productivity?.totalCount).toBe(4);
  });
});

describe('matchesSearchQuery', () => {
  it('returns true for empty queries and supports case-insensitive multi-word AND matching', () => {
    expect(matchesSearchQuery('', [])).toBe(true);
    expect(matchesSearchQuery('   ', ['Roadmap'])).toBe(true);
    expect(matchesSearchQuery('Q4 laptop', ['Q4 Roadmap', 'Laptop', 'docs.google.com'])).toBe(true);
    expect(matchesSearchQuery('q4 missing', ['Q4 Roadmap', 'Laptop'])).toBe(false);
    expect(matchesSearchQuery('q4', [null, undefined, ''])).toBe(false);
  });
});

describe('filterCrossSourceMatches', () => {
  it('filters tabs and bundles, drops emptied bundles, and recalculates totalCount', () => {
    const input: CrossSourceCategoryMatches = {
      categoryKey: 'productivity',
      otherWindowTabs: [
        { tabId: 1, windowId: 2, windowLabel: 'Window 1', title: 'Alpha Roadmap', url: 'https://docs.google.com/alpha', categoryKey: 'productivity', subgroupTitle: 'Planning' },
        { tabId: 2, windowId: 2, windowLabel: 'Window 1', title: 'Budget Sheet', url: 'https://docs.google.com/budget', categoryKey: 'productivity', subgroupTitle: null },
      ],
      otherDeviceTabs: [
        { deviceId: 'dev-2', deviceLabel: 'Laptop', title: 'Alpha Notes', url: 'https://notes.example.com/alpha', categoryKey: 'productivity', subgroupTitle: null },
      ],
      savedBundles: [
        makeBundle('b-1', 'productivity', 'Q4 Archive', [
          { bookmarkId: '1', title: 'Alpha Spec', url: 'https://docs.google.com/spec' },
          { bookmarkId: '2', title: 'Retro', url: 'https://docs.google.com/retro' },
        ]),
        makeBundle('b-2', 'productivity', 'Misc', [
          { bookmarkId: '3', title: 'Other Link', url: 'https://example.com/other' },
        ]),
      ],
      totalCount: 6,
    };

    const filtered = filterCrossSourceMatches(input, 'alpha productivity', 'Productivity');

    expect(filtered.otherWindowTabs.map((t) => t.tabId)).toEqual([1]);
    expect(filtered.otherDeviceTabs).toHaveLength(1);
    expect(filtered.savedBundles).toHaveLength(1);
    expect(filtered.savedBundles[0]?.folderId).toBe('b-1');
    expect(filtered.savedBundles[0]?.items.map((i) => i.bookmarkId)).toEqual(['1']);
    expect(filtered.totalCount).toBe(3);
  });
});

describe('getUnopenedRollupCategories', () => {
  it('returns only categories with zero open tabs here and totalCount > 0', () => {
    const categories = makeCategories();
    const matches = buildCrossSourceMatches({
      currentWindowId: 1,
      allLocalTabs: [
        { id: 10, windowId: 2, title: 'Docs', url: 'https://docs.google.com/document/d/1' },
        { id: 11, windowId: 2, title: 'Mail', url: 'https://mail.google.com/mail/u/0' },
      ],
      tree: emptyTree(),
      categories,
      remoteSnapshots: [],
      savedBundlesByCategory: {},
    });

    const rollup = getUnopenedRollupCategories(categories, { productivity: 2, inbox: 0, research: 0 }, matches);
    expect(rollup.map((c) => c.categoryKey)).toEqual(['inbox']);
  });
});

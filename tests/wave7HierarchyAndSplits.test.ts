import { describe, expect, it } from 'vitest';
import { type ReorgCandidateBookmark, validateAndMaterializeFolders } from '../src/ai/bookmarkReorgSchema';
import { validateCombinedPlan } from '../src/ai/combinedIntentSchema';
import { extractContiguousTetherPairs } from '../src/ai/intentHintBuilder';
import { createDefaultTaxonomy } from '../src/config/constants';
import { buildLocalReorgFolders } from '../src/grouping/bookmarkReorgPlanner';
import {
  type EvaluateSplitsInput,
  evaluateCategorySplits,
  isStage1OverflowOnly,
  makePersistenceKey,
} from '../src/grouping/categorySplitAdvisor';
import {
  clampMaxDepth,
  clampMinSubgroupItems,
  inferSubgroupLens,
  isJunkSubgroupLabel,
  orderDirectTabsWithTetherPairs,
  partitionClustersByMinFloor,
} from '../src/grouping/hierarchyPolicy';
import { buildLocalSplitPlan } from '../src/grouping/virtualTreeOps';
import {
  type BookmarkReorgScopeOptions,
  DEFAULT_REORG_SCOPE,
  type EligibleTabInfo,
  type ReorgProposalFolder,
  type Wave6ProvenanceHint,
} from '../src/models/types';

function makeTab(tabId: number, url: string, title = `Tab ${tabId}`): EligibleTabInfo {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const parts = host.split('.');
  const registrableDomain = parts.length >= 2 ? parts.slice(-2).join('.') : host;
  const pathStem = parsed.pathname || '/';
  return {
    tabId,
    windowId: 1,
    index: tabId,
    url,
    title,
    groupId: -1,
    currentGroupTitle: null,
    currentGroupColor: null,
    currentGroupKey: null,
    isManualGroup: false,
    subdomainHost: host,
    pathStem,
    registrableDomain,
    signal: {
      i: tabId, title, subdomainHost: host, pathStem, currentGroup: null,
      parentOpenerGroup: null, stripIndex: tabId, leftNeighborGroup: null,
      leftNeighborDomain: null, rightNeighborGroup: null, rightNeighborDomain: null, isBaseline: false,
    },
  };
}

const makeBm = (id: string, title: string, url: string, folderPath: string[] = []): ReorgCandidateBookmark => ({
  bookmarkId: id, title, url, sourceRoot: 'other', folderPath, inNamedFolder: folderPath.length > 0,
});

function collectFolderTitles(folders: readonly ReorgProposalFolder[]): string[] {
  const titles: string[] = [];
  for (const folder of folders) {
    titles.push(folder.title);
    for (const child of folder.children) {
      if (child.kind === 'folder') titles.push(...collectFolderTitles([child]));
    }
  }
  return titles;
}

function makeSplitBaseInput(overrides: Partial<EvaluateSplitsInput> = {}): EvaluateSplitsInput {
  return {
    surface: 'tabs',
    totalEligibleItems: 30,
    categories: [{
      categoryKey: 'productivity',
      categoryLabel: 'Productivity',
      itemCount: 18,
      slices: [{
        label: 'Paperless',
        lens: 'subcategory',
        itemCount: 6,
        domains: ['paperless.local'],
        tabIds: [1, 2, 3, 4, 5, 6],
      }],
    }],
    activeTabsCategoryCount: 8,
    totalTaxonomyCategoryCount: 8,
    existingColors: ['blue', 'cyan', 'pink', 'orange', 'green', 'purple', 'red', 'yellow'],
    existingKeys: new Set(['productivity', 'inbox', 'social', 'shopping', 'finance', 'research', 'entertainment', 'travel']),
    persistenceBySliceKey: {
      [makePersistenceKey('productivity', 'Paperless')]: {
        sessionIds: ['s1', 's2'], dayKeys: ['2026-12-28', '2026-12-29'], lastCount: 6, lastSeenAt: 1_700_000_000_000,
      },
    },
    ...overrides,
  };
}

describe('Wave 7 hierarchy policy, >= 3 floor, adaptive lens, and depth enforcement', () => {
  it('hard-floors clampMinSubgroupItems at 3 and caps at 8', () => {
    expect(clampMinSubgroupItems(undefined)).toBe(3);
    expect(clampMinSubgroupItems(Number.NaN)).toBe(3);
    expect(clampMinSubgroupItems(0)).toBe(3);
    expect(clampMinSubgroupItems(1)).toBe(3);
    expect(clampMinSubgroupItems(2)).toBe(3);
    expect(clampMinSubgroupItems(3)).toBe(3);
    expect(clampMinSubgroupItems(5)).toBe(5);
    expect(clampMinSubgroupItems(12)).toBe(8);
  });

  it('caps clampMaxDepth at 1|2 for tabs and 1|2|3 for bookmarks', () => {
    expect(clampMaxDepth(undefined, 'tabs')).toBe(2);
    expect(clampMaxDepth(0, 'tabs')).toBe(1);
    expect(clampMaxDepth(1, 'tabs')).toBe(1);
    expect(clampMaxDepth(2, 'tabs')).toBe(2);
    expect(clampMaxDepth(3, 'tabs')).toBe(2);

    expect(clampMaxDepth(undefined, 'bookmarks')).toBe(2);
    expect(clampMaxDepth(1, 'bookmarks')).toBe(1);
    expect(clampMaxDepth(2, 'bookmarks')).toBe(2);
    expect(clampMaxDepth(3, 'bookmarks')).toBe(3);
    expect(clampMaxDepth(5, 'bookmarks')).toBe(3);
  });

  it('rejects generic and compound junk labels in isJunkSubgroupLabel', () => {
    for (const junk of ['Misc', 'Other', 'General', 'Various', 'Assorted', 'Unsorted', 'Misc tabs']) {
      expect(isJunkSubgroupLabel(junk)).toBe(true);
    }
    expect(isJunkSubgroupLabel('Paperless')).toBe(false);
    expect(isJunkSubgroupLabel('Server Admin')).toBe(false);
  });

  it('never returns intent on bookmarks and distinguishes purpose/subcategory/intent on tabs', () => {
    expect(inferSubgroupLens({ surface: 'bookmarks', label: 'API Docs', domains: ['example.com'] })).toBe('purpose');
    expect(inferSubgroupLens({
      surface: 'bookmarks', label: 'Cart & Checkout', domains: ['shop.example.com'],
      hasActiveTether: true, hasSessionEpoch: true,
    })).toBe('subcategory');
    expect(inferSubgroupLens({ surface: 'bookmarks', label: 'Paperless', domains: ['paperless.local'] })).toBe('subcategory');

    expect(inferSubgroupLens({ surface: 'tabs', label: 'Billing Dashboard', domains: ['aws.amazon.com'] })).toBe('purpose');
    expect(inferSubgroupLens({ surface: 'tabs', label: 'Paperless', domains: ['paperless.local'] })).toBe('subcategory');
    expect(inferSubgroupLens({ surface: 'tabs', label: 'Compare Routers', domains: ['rtings.com'] })).toBe('intent');
    expect(inferSubgroupLens({
      surface: 'tabs', label: 'Paperless', domains: ['paperless.local'], hasActiveTether: true,
    })).toBe('intent');
  });

  it('keeps 2-tab tethered pairs out of subgroup headers and contiguous in direct tabs while 3-tab clusters form subgroups', () => {
    const partitioned = partitionClustersByMinFloor([
      { id: 'c1', label: 'Paperless', items: [10, 20], isTether: true },
      { id: 'c2', label: 'Homelab', items: [30, 31, 32], isTether: true },
      { id: 'c3', label: 'Misc', items: [40, 41, 42] },
    ], 3);
    expect(partitioned.subgroups.map((g) => g.label)).toEqual(['Homelab']);
    expect(partitioned.contiguousPairs).toEqual([[10, 20]]);
    expect(partitioned.stragglers).toEqual([40, 41, 42]);

    const hints = new Map<number, Wave6ProvenanceHint>([
      [10, { tetherGroupId: 't-paperless', parentSearchQuery: 'paperless ocr' }],
      [20, { tetherGroupId: 't-paperless', parentSearchQuery: 'paperless ocr' }],
      [30, { tetherGroupId: 't-homelab', parentSearchQuery: 'proxmox cluster' }],
      [31, { tetherGroupId: 't-homelab', parentSearchQuery: 'proxmox cluster' }],
      [32, { tetherGroupId: 't-homelab', parentSearchQuery: 'proxmox cluster' }],
    ]);
    const tetherPairs = extractContiguousTetherPairs(hints, [10, 15, 20, 30, 31, 32], 3);
    expect(tetherPairs).toEqual([[10, 20]]);

    const orderedDirect = orderDirectTabsWithTetherPairs([{ id: 10 }, { id: 15 }, { id: 99 }, { id: 20 }], tetherPairs);
    expect(orderedDirect.map((t) => t.id)).toEqual([10, 20, 15, 99]);

    const prodCat = createDefaultTaxonomy('dev-1').categories.find((c) => c.categoryKey === 'productivity')!;
    const tabs = [
      makeTab(10, 'https://docs.paperless-ngx.com/1', 'Paperless Setup'),
      makeTab(20, 'https://docs.paperless-ngx.com/2', 'Paperless OCR'),
      makeTab(30, 'https://proxmox.com/1', 'Proxmox Node 1'),
      makeTab(31, 'https://proxmox.com/2', 'Proxmox Node 2'),
      makeTab(32, 'https://proxmox.com/3', 'Proxmox Node 3'),
    ];
    const splitPlan = buildLocalSplitPlan(prodCat, tabs, hints, [], 3);
    const nonBase = splitPlan.groups.filter((g) => !g.isStandingBase);
    expect(nonBase).toHaveLength(1);
    expect(nonBase[0]!.tabIndices).toEqual([2, 3, 4]);
    expect(splitPlan.groups.find((g) => g.isStandingBase)?.tabIndices).toEqual([0, 1]);
  });

  it('enforces maxDepth: 1 flattening and minSubgroupItems: 3 + junk rejection in validateCombinedPlan', () => {
    const taxonomy = createDefaultTaxonomy('dev-1');
    const tabs = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => makeTab(id, `https://example${id}.com/page`));
    const raw = {
      groups: [{
        target: 'productivity',
        tabs: [],
        intents: [
          { label: 'Paperless Pair', tabs: [1, 2] },
          { label: 'Misc', tabs: [3, 4, 5] },
          { label: 'Docs Sprint', tabs: [6, 7, 8] },
        ],
      }],
    };

    const depth1 = validateCombinedPlan(raw, tabs, taxonomy, undefined, { maxDepth: 1, minSubgroupItems: 3 });
    expect(depth1.groups).toHaveLength(1);
    expect(depth1.groups[0]!.intents).toEqual([]);
    expect(depth1.groups[0]!.tabs.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    const depth2 = validateCombinedPlan(raw, tabs, taxonomy, undefined, { maxDepth: 2, minSubgroupItems: 3 });
    expect(depth2.groups[0]!.intents).toEqual([{ label: 'Docs Sprint', tabs: [6, 7, 8] }]);
    expect(depth2.groups[0]!.tabs.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(depth2.droppedNotes.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces Depth 1 flat, Depth 2 min-3, and Depth 3 nested folders without Misc in buildLocalReorgFolders', () => {
    const taxonomy = createDefaultTaxonomy('dev-1');
    const scope: BookmarkReorgScopeOptions = { ...DEFAULT_REORG_SCOPE, purposeSubfolders: true };
    const keepers: ReorgCandidateBookmark[] = [
      makeBm('b1', 'GitHub API Docs', 'https://github.com/org/docs-1'),
      makeBm('b2', 'GitHub SDK Documentation', 'https://github.com/org/docs-2'),
      makeBm('b3', 'GitHub CLI Docs', 'https://github.com/org/docs-3'),
      makeBm('b4', 'GitHub Billing Settings', 'https://github.com/org/billing-1'),
      makeBm('b5', 'GitHub Billing Portal', 'https://github.com/org/billing-2'),
      makeBm('b6', 'GitHub Issues Board', 'https://github.com/org/issues'),
      makeBm('b7', 'Notion Workspace A', 'https://notion.so/a'),
      makeBm('b8', 'Notion Workspace B', 'https://notion.so/b'),
    ];

    const d1 = buildLocalReorgFolders(keepers, 'category_purpose', scope, taxonomy.categories, [], { maxDepth: 1, minSubgroupItems: 3 });
    expect(d1.find((f) => f.categoryKey === 'productivity')!.children.every((c) => c.kind === 'bookmark')).toBe(true);

    const d2 = buildLocalReorgFolders(keepers, 'category_purpose', scope, taxonomy.categories, [], { maxDepth: 2, minSubgroupItems: 3 });
    const d2Prod = d2.find((f) => f.categoryKey === 'productivity')!;
    const d2Subs = d2Prod.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder');
    expect(d2Subs.map((s) => s.title)).toEqual(['Github']);
    expect(d2Subs[0]!.children.every((c) => c.kind === 'bookmark')).toBe(true);
    expect(d2Prod.children.filter((c) => c.kind === 'bookmark').map((b) => b.bookmarkId).sort()).toEqual(['b7', 'b8']);
    expect(collectFolderTitles(d2)).not.toContain('Misc');

    const d3 = buildLocalReorgFolders(keepers, 'category_purpose', scope, taxonomy.categories, [], { maxDepth: 3, minSubgroupItems: 3 });
    const d3Prod = d3.find((f) => f.categoryKey === 'productivity')!;
    const gh = d3Prod.children.find((c): c is ReorgProposalFolder => c.kind === 'folder' && c.title === 'Github')!;
    const l3 = gh.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder');
    expect(l3.map((f) => f.title)).toEqual(['Docs']);
    expect(l3[0]!.children).toHaveLength(3);
    expect(gh.children.filter((c) => c.kind === 'bookmark').map((b) => b.bookmarkId).sort()).toEqual(['b4', 'b5', 'b6']);
    expect(collectFolderTitles(d3)).not.toContain('Misc');
  });

  it('validates Depth 1, Depth 2, and Depth 3 hierarchies in validateAndMaterializeFolders without Misc', () => {
    const taxonomy = createDefaultTaxonomy('dev-1');
    const scope: BookmarkReorgScopeOptions = { ...DEFAULT_REORG_SCOPE, purposeSubfolders: true };
    const keepers = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => makeBm(`k${n}`, `Bookmark ${n}`, `https://github.com/r/${n}`));
    const byId = new Map(keepers.map((k) => [k.bookmarkId, k]));
    const rawAi = {
      folders: [{
        title: 'Productivity',
        categoryKey: 'productivity',
        bookmarkIds: ['k9'],
        subfolders: [
          {
            title: 'GitHub',
            bookmarkIds: ['k6'],
            subfolders: [
              { title: 'Docs', bookmarkIds: ['k1', 'k2', 'k3'] },
              { title: 'Misc', bookmarkIds: ['k4', 'k5'] },
            ],
          },
          { title: 'Small Pair', bookmarkIds: ['k7', 'k8'] },
        ],
      }],
    };

    const flat = validateAndMaterializeFolders(rawAi, byId, taxonomy.categories, 'category_purpose', scope, new Set(), { maxDepth: 1, minSubgroupItems: 3 });
    expect(flat[0]!.children.every((c) => c.kind === 'bookmark')).toBe(true);
    expect(flat[0]!.children).toHaveLength(9);

    const depth3 = validateAndMaterializeFolders(rawAi, byId, taxonomy.categories, 'category_purpose', scope, new Set(), { maxDepth: 3, minSubgroupItems: 3 });
    const prod = depth3.find((f) => f.title === 'Productivity')!;
    const github = prod.children.find((c): c is ReorgProposalFolder => c.kind === 'folder' && c.title === 'GitHub')!;
    expect(github.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder').map((f) => f.title)).toEqual(['Docs']);
    expect(github.children.filter((c) => c.kind === 'bookmark').map((b) => b.bookmarkId).sort()).toEqual(['k4', 'k5', 'k6']);
    expect(prod.children.filter((c) => c.kind === 'bookmark').map((b) => b.bookmarkId).sort()).toEqual(['k7', 'k8', 'k9']);
    expect(collectFolderTitles(depth3)).not.toContain('Misc');
  });
});

describe('Wave 7 three-part category split guardrail', () => {
  it('produces 0 split suggestions during Stage 1 overflow below Stage 2 ceiling', () => {
    expect(isStage1OverflowOnly('tabs', 9, 14, 20)).toBe(true);
    expect(isStage1OverflowOnly('bookmarks', 12, 24, 30)).toBe(true);

    expect(evaluateCategorySplits(makeSplitBaseInput({
      totalEligibleItems: 14,
      categories: [{
        categoryKey: 'productivity', categoryLabel: 'Productivity', itemCount: 14,
        slices: [{ label: 'Paperless', lens: 'subcategory', itemCount: 6, domains: ['paperless.local'] }],
      }],
    }))).toEqual([]);

    expect(evaluateCategorySplits(makeSplitBaseInput({
      surface: 'bookmarks', totalEligibleItems: 24,
      categories: [{
        categoryKey: 'productivity', categoryLabel: 'Productivity', itemCount: 24,
        slices: [{ label: 'Paperless', lens: 'subcategory', itemCount: 12, domains: ['paperless.local'] }],
      }],
    }))).toEqual([]);
  });

  it('fails Condition 1 when category volume or share of total is below threshold', () => {
    expect(evaluateCategorySplits(makeSplitBaseInput({
      totalEligibleItems: 20,
      categories: [{
        categoryKey: 'productivity', categoryLabel: 'Productivity', itemCount: 14,
        slices: [{ label: 'Paperless', lens: 'subcategory', itemCount: 6, domains: ['paperless.local'] }],
      }],
    }))).toEqual([]);

    expect(evaluateCategorySplits(makeSplitBaseInput({
      totalEligibleItems: 50,
      categories: [{
        categoryKey: 'productivity', categoryLabel: 'Productivity', itemCount: 15,
        slices: [{ label: 'Paperless', lens: 'subcategory', itemCount: 6, domains: ['paperless.local'] }],
      }],
    }))).toEqual([]);

    expect(evaluateCategorySplits(makeSplitBaseInput({
      surface: 'bookmarks', totalEligibleItems: 100,
      categories: [{
        categoryKey: 'productivity', categoryLabel: 'Productivity', itemCount: 30,
        slices: [{ label: 'Paperless', lens: 'subcategory', itemCount: 12, domains: ['paperless.local'] }],
      }],
    }))).toEqual([]);
  });

  it('fails Condition 2 when slice is too small, under 25% share, or transient errand', () => {
    expect(evaluateCategorySplits(makeSplitBaseInput({
      categories: [{
        categoryKey: 'productivity', categoryLabel: 'Productivity', itemCount: 15,
        slices: [{ label: 'Paperless', lens: 'subcategory', itemCount: 4, domains: ['paperless.local'] }],
      }],
    }))).toEqual([]);

    expect(evaluateCategorySplits(makeSplitBaseInput({
      totalEligibleItems: 40,
      categories: [{
        categoryKey: 'productivity', categoryLabel: 'Productivity', itemCount: 24,
        slices: [{ label: 'Paperless', lens: 'subcategory', itemCount: 5, domains: ['paperless.local'] }],
      }],
    }))).toEqual([]);

    expect(evaluateCategorySplits(makeSplitBaseInput({
      surface: 'bookmarks', totalEligibleItems: 60,
      categories: [{
        categoryKey: 'productivity', categoryLabel: 'Productivity', itemCount: 30,
        slices: [{ label: 'Paperless', lens: 'subcategory', itemCount: 9, domains: ['paperless.local'] }],
      }],
    }))).toEqual([]);

    expect(evaluateCategorySplits(makeSplitBaseInput({
      categories: [{
        categoryKey: 'shopping', categoryLabel: 'Shopping', itemCount: 18,
        slices: [
          { label: 'Cart & Checkout', lens: 'intent', itemCount: 6, domains: ['amazon.com'] },
          { label: 'Compare', lens: 'subcategory', itemCount: 6, domains: ['rtings.com'] },
        ],
      }],
      persistenceBySliceKey: {
        [makePersistenceKey('shopping', 'Cart & Checkout')]: { sessionIds: ['s1', 's2'], dayKeys: ['d1', 'd2'], lastCount: 6, lastSeenAt: 1 },
        [makePersistenceKey('shopping', 'Compare')]: { sessionIds: ['s1', 's2'], dayKeys: ['d1', 'd2'], lastCount: 6, lastSeenAt: 1 },
      },
    }))).toEqual([]);
  });

  it('fails Condition 3 on uncorroborated single-session anti-binge and passes with >= 2 sessions, >= 2 days, or bookmark folder', () => {
    const key = makePersistenceKey('productivity', 'Paperless');
    expect(evaluateCategorySplits(makeSplitBaseInput({
      persistenceBySliceKey: { [key]: { sessionIds: ['s1'], dayKeys: ['2026-12-29'], lastCount: 6, lastSeenAt: 1 } },
      bookmarkFolderNames: new Set(['Unrelated Folder']),
    }))).toEqual([]);

    const twoSessions = evaluateCategorySplits(makeSplitBaseInput({
      persistenceBySliceKey: { [key]: { sessionIds: ['s1', 's2'], dayKeys: ['2026-12-29'], lastCount: 6, lastSeenAt: 1 } },
    }));
    expect(twoSessions).toHaveLength(1);
    expect(twoSessions[0]!.proposedCategoryKey).toBe('paperless');

    const twoDays = evaluateCategorySplits(makeSplitBaseInput({
      persistenceBySliceKey: { [key]: { sessionIds: ['s1'], dayKeys: ['2026-12-28', '2026-12-29'], lastCount: 6, lastSeenAt: 1 } },
    }));
    expect(twoDays).toHaveLength(1);
    expect(twoDays[0]!.observedSessions).toBe(2);

    const corroborated = evaluateCategorySplits(makeSplitBaseInput({
      persistenceBySliceKey: { [key]: { sessionIds: ['s1'], dayKeys: ['2026-12-29'], lastCount: 6, lastSeenAt: 1 } },
      bookmarkFolderNames: new Set(['Paperless']),
    }));
    expect(corroborated).toHaveLength(1);
    expect(corroborated[0]!.corroboratedByBookmarkFolder).toBe(true);
  });

  it('blocks Live Tabs split at 12-category cap while Bookmarks surface still emits Bookmarks-only split', () => {
    expect(evaluateCategorySplits(makeSplitBaseInput({
      surface: 'tabs', activeTabsCategoryCount: 12, totalTaxonomyCategoryCount: 12,
    }))).toEqual([]);

    const bmResult = evaluateCategorySplits(makeSplitBaseInput({
      surface: 'bookmarks', totalEligibleItems: 60, activeTabsCategoryCount: 12, totalTaxonomyCategoryCount: 12,
      categories: [{
        categoryKey: 'productivity', categoryLabel: 'Productivity', itemCount: 30,
        slices: [{
          label: 'Paperless', lens: 'subcategory', itemCount: 12, domains: ['paperless.local'], bookmarkIds: ['bm1', 'bm2'],
        }],
      }],
    }));
    expect(bmResult).toHaveLength(1);
    expect(bmResult[0]!.appliesToTabs).toBe(false);
    expect(bmResult[0]!.appliesToBookmarks).toBe(true);
    expect(bmResult[0]!.reason).toContain('bookmarks-only');
  });

  it('excludes dismissed split IDs cleanly', () => {
    const initial = evaluateCategorySplits(makeSplitBaseInput());
    expect(initial).toHaveLength(1);
    const dismissed = evaluateCategorySplits(makeSplitBaseInput({ dismissedSplitIds: new Set([initial[0]!.id]) }));
    expect(dismissed).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  consumeBookmarkItems,
  ensureSavedCategoryFolder,
  findOtherBookmarksRootId,
  getBundleByFolderId,
  listSavedBundles,
  parseSavedBundleMeta,
  removeBookmarkFolders,
  restoreBundleItemsToFolder,
  saveCategoryWithSubgroups,
  saveTabsAsBundle,
} from '../src/bookmarks/bookmarkStore';
import { BOOKMARK_SAVED_ROOT_NAME, GROUP_TITLE_MAX_LEN } from '../src/config/constants';
import type { CategoryEntry, VirtualSubgroup } from '../src/models/types';

type BookmarkNode = chrome.bookmarks.BookmarkTreeNode;

function createBookmarksMock() {
  const nodes = new Map<string, BookmarkNode>();
  let nextId = 100;
  let clock = 1_700_000_000_000;
  let failUrlCreate = false;

  const indexTree = (node: BookmarkNode) => {
    nodes.set(node.id, node);
    for (const child of node.children ?? []) {
      child.parentId = node.id;
      indexTree(child);
    }
  };
  const resetTree = (topLevel: BookmarkNode[]) => {
    nodes.clear();
    indexTree({ id: '0', title: '', children: topLevel, syncing: false });
  };
  const clone = (node: BookmarkNode): BookmarkNode => ({
    ...node,
    children: node.children ? node.children.map(clone) : undefined,
  });
  const detach = (node: BookmarkNode) => {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent?.children) parent.children = parent.children.filter((c) => c.id !== node.id);
  };
  const deleteSubtree = (node: BookmarkNode) => {
    for (const child of [...(node.children ?? [])]) deleteSubtree(child);
    nodes.delete(node.id);
  };

  resetTree([
    { id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', children: [], syncing: false },
    { id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other', children: [], syncing: false },
  ]);

  const api = {
    getTree: vi.fn(async () => {
      const root = nodes.get('0');
      return root ? [clone(root)] : [];
    }),
    getChildren: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      return (node.children ?? []).map(clone);
    }),
    get: vi.fn(async (idOrIds: string | string[]) => {
      const ids = Array.isArray(idOrIds) ? idOrIds : [idOrIds];
      return ids.map((id) => {
        const node = nodes.get(id);
        if (!node) throw new Error(`Missing node ${id}`);
        return clone(node);
      });
    }),
    create: vi.fn(async (details: chrome.bookmarks.CreateDetails) => {
      if (failUrlCreate && details.url) throw new Error('Simulated bookmark write failure');
      const parentId = details.parentId ?? '2';
      const parent = nodes.get(parentId);
      if (!parent || parent.url !== undefined) throw new Error(`Invalid parent ${parentId}`);
      const created: BookmarkNode = {
        id: String(++nextId),
        parentId,
        title: details.title ?? '',
        url: details.url,
        dateAdded: ++clock,
        syncing: false,
        ...(details.url === undefined ? { children: [] } : {}),
      };
      (parent.children ??= []).push(created);
      nodes.set(created.id, created);
      return clone(created);
    }),
    remove: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      detach(node);
      nodes.delete(id);
    }),
    removeTree: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing folder ${id}`);
      detach(node);
      deleteSubtree(node);
    }),
  } as unknown as typeof chrome.bookmarks;

  return {
    api,
    resetTree,
    setFailUrlCreate: (flag: boolean) => {
      failUrlCreate = flag;
    },
  };
}

const folder = (id: string, title: string, folderType?: BookmarkNode['folderType']): BookmarkNode => ({
  id,
  parentId: '0',
  title,
  folderType,
  children: [],
  syncing: false,
});

const makeCategory = (categoryKey: string, label: string): CategoryEntry => ({
  categoryKey,
  label,
  enabled: true,
  description: '',
  excludeHints: [],
  color: 'blue',
  bookmarkFolderPath: `${BOOKMARK_SAVED_ROOT_NAME}/${label}`,
  matchDomains: [],
  keywords: [],
  lastActiveAt: null,
});

const makeSubgroup = (parentCategoryKey: string, title: string): VirtualSubgroup => ({
  subgroupId: `sg-${title.toLowerCase()}`,
  parentCategoryKey,
  title,
  collapsed: false,
  createdAt: '2026-12-27T00:00:00.000Z',
  origin: 'ai',
});

describe('bookmarkStore', () => {
  let mockEnv: ReturnType<typeof createBookmarksMock>;

  beforeEach(() => {
    mockEnv = createBookmarksMock();
    vi.stubGlobal('chrome', { bookmarks: mockEnv.api });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('findOtherBookmarksRootId resolves folderType="other", title case-insensitively, id="2", and children[1]', async () => {
    mockEnv.resetTree([folder('2', 'Other Bookmarks'), folder('99', 'Custom', 'other')]);
    expect(await findOtherBookmarksRootId()).toBe('99');

    mockEnv.resetTree([folder('1', 'Bookmarks Bar'), folder('42', '  other bookmarks '), folder('2', 'Mobile')]);
    expect(await findOtherBookmarksRootId()).toBe('42');

    mockEnv.resetTree([folder('10', 'Bar'), folder('11', 'Second'), folder('2', 'FallbackTwo')]);
    expect(await findOtherBookmarksRootId()).toBe('2');

    mockEnv.resetTree([folder('10', 'Bar'), folder('11', 'Second')]);
    expect(await findOtherBookmarksRootId()).toBe('11');
  });

  it('ensureSavedCategoryFolder lazily creates Other Bookmarks / TMTO Saved / <CategoryLabel> and reuses case-insensitively', async () => {
    const firstId = await ensureSavedCategoryFolder('Work & Docs');
    const reusedId = await ensureSavedCategoryFolder('  work & docs ');
    expect(reusedId).toBe(firstId);

    const otherChildren = await mockEnv.api.getChildren('2');
    expect(otherChildren.map((n) => n.title)).toEqual([BOOKMARK_SAVED_ROOT_NAME]);
    const savedRootId = otherChildren[0]?.id ?? '';
    const savedChildren = await mockEnv.api.getChildren(savedRootId);
    expect(savedChildren.map((n) => n.title)).toEqual(['Work & Docs']);
  });

  it('saveTabsAsBundle filters non-groupable URLs, preserves query URLs, deduplicates titles, and cleans up empty folders', async () => {
    const queryUrl = 'https://example.com/search?q=vitest+chrome&page=2#results';
    const first = await saveTabsAsBundle({
      categoryLabel: 'Research',
      bundleTitle: 'Sprint',
      tabs: [
        { title: 'Settings', url: 'chrome://settings' },
        { title: 'Search Results', url: queryUrl },
      ],
    });
    const second = await saveTabsAsBundle({
      categoryLabel: 'Research',
      bundleTitle: 'Sprint',
      tabs: [{ title: 'Second Tab', url: 'https://vitest.dev/guide/?mode=fast' }],
    });
    const third = await saveTabsAsBundle({
      categoryLabel: 'Research',
      bundleTitle: 'Sprint',
      tabs: [{ title: 'Third Tab', url: 'https://developer.chrome.com/docs/' }],
    });

    expect(first).toMatchObject({ savedCount: 1, title: 'Sprint' });
    expect(second.title).toBe('Sprint (2)');
    expect(third.title).toBe('Sprint (3)');
    expect((await mockEnv.api.getChildren(first.folderId)).map((n) => n.url)).toEqual([queryUrl]);

    const empty = await saveTabsAsBundle({
      categoryLabel: 'Empty',
      bundleTitle: 'Internal',
      tabs: [{ title: 'Flags', url: 'chrome://flags' }],
    });
    expect(empty).toEqual({ folderId: '', title: 'Internal', savedCount: 0, savedUrls: [], failedTabs: [] });
    expect((await mockEnv.api.getChildren('2')).map((n) => n.title)).toEqual([BOOKMARK_SAVED_ROOT_NAME]);

    mockEnv.setFailUrlCreate(true);
    const failedWrites = await saveTabsAsBundle({
      categoryLabel: 'Empty',
      bundleTitle: 'WriteFail',
      tabs: [{ title: 'Valid', url: 'https://example.com' }],
    });
    expect(failedWrites).toEqual({
      folderId: '',
      title: 'WriteFail',
      savedCount: 0,
      savedUrls: [],
      failedTabs: [{ title: 'Valid', url: 'https://example.com' }],
    });
    const emptyCatId = await ensureSavedCategoryFolder('Empty');
    expect(await mockEnv.api.getChildren(emptyCatId)).toHaveLength(0);
  });

  it('saveCategoryWithSubgroups creates <CategoryLabel> (YYYY-MM-DD) and non-empty subgroup folders', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T15:30:00'));

    const res = await saveCategoryWithSubgroups({
      categoryLabel: 'Shopping',
      directTabs: [{ title: 'Store', url: 'https://shop.example.com/cart?id=9' }],
      subgroups: [
        { subgroup: makeSubgroup('shopping', 'Keyboards'), tabs: [{ title: 'Mech', url: 'https://kb.example.com' }] },
        { subgroup: makeSubgroup('shopping', 'Empty Subgroup'), tabs: [] },
      ],
    });

    expect(res.savedCount).toBe(2);
    const titles = await Promise.all(res.folderIds.map(async (id) => (await mockEnv.api.get(id))[0]?.title));
    expect(titles).toEqual(['Shopping (2026-12-27)', 'Keyboards']);
  });

  it('listSavedBundles matches folder titles to categoryKey, skips empty subfolders, and returns items[]', async () => {
    await saveTabsAsBundle({
      categoryLabel: 'work',
      bundleTitle: 'PR Reviews',
      tabs: [
        { title: 'PR #1', url: 'https://github.com/org/repo/pull/1' },
        { title: 'PR #2', url: 'https://github.com/org/repo/pull/2' },
      ],
    });
    const catFolderId = await ensureSavedCategoryFolder('Work');
    await mockEnv.api.create({ parentId: catFolderId, title: 'Empty Subfolder' });

    const listed = await listSavedBundles([makeCategory('work', 'Work')]);
    expect(Object.keys(listed)).toEqual(['work']);
    expect(listed.work).toHaveLength(1);
    expect(listed.work?.[0]).toMatchObject({ categoryKey: 'work', categoryLabel: 'Work', title: 'PR Reviews' });
    expect(listed.work?.[0]?.items.map((i) => i.title)).toEqual(['PR #1', 'PR #2']);
  });

  it('consumeBookmarkItems keeps folder when items remain, then removes empty folder when all consumed', async () => {
    const bundle = await saveTabsAsBundle({
      categoryLabel: 'Reading',
      bundleTitle: 'Articles',
      tabs: [
        { title: 'One', url: 'https://example.com/1' },
        { title: 'Two', url: 'https://example.com/2' },
      ],
    });
    const [firstItem, secondItem] = await mockEnv.api.getChildren(bundle.folderId);
    expect(firstItem && secondItem).toBeTruthy();

    expect(await consumeBookmarkItems(bundle.folderId, [firstItem!.id])).toBe(false);
    expect((await mockEnv.api.getChildren(bundle.folderId)).map((n) => n.id)).toEqual([secondItem!.id]);

    expect(await consumeBookmarkItems(bundle.folderId, [secondItem!.id])).toBe(true);
    await expect(mockEnv.api.get(bundle.folderId)).rejects.toThrow();
  });

  it('removeBookmarkFolders deletes folders and ignores errors when already deleted', async () => {
    const bundle = await saveTabsAsBundle({
      categoryLabel: 'Reading',
      bundleTitle: 'ToUndo',
      tabs: [{ title: 'One', url: 'https://example.com/1' }],
    });

    await expect(removeBookmarkFolders([bundle.folderId, 'missing-id', bundle.folderId])).resolves.toBeUndefined();
    await expect(mockEnv.api.get(bundle.folderId)).rejects.toThrow();
  });

  it('restoreBundleItemsToFolder reports failedTabs on partial failure in an existing folder', async () => {
    const bundle = await saveTabsAsBundle({
      categoryLabel: 'Reading',
      bundleTitle: 'Articles',
      tabs: [{ title: 'Existing', url: 'https://example.com/existing' }],
    });
    vi.mocked(mockEnv.api.create).mockRejectedValueOnce(new Error('Simulated write failure'));

    const res = await restoreBundleItemsToFolder({
      folderId: bundle.folderId,
      categoryLabel: 'Reading',
      bundleTitle: 'Articles',
      tabs: [
        { title: 'Existing', url: 'https://example.com/existing' },
        { title: 'Fail', url: 'https://example.com/fail' },
        { title: 'Ok', url: 'https://example.com/ok' },
      ],
    });
    expect(res).toEqual({
      folderId: bundle.folderId,
      restoredCount: 1,
      failedTabs: [{ title: 'Fail', url: 'https://example.com/fail' }],
    });
  });

  it('parseSavedBundleMeta handles exact, dated, sequenced, normalized, and truncated direct labels while rejecting invalid/subgroups', () => {
    expect(parseSavedBundleMeta('Work & Docs', 'Work & Docs')).toEqual({ isDirectCategory: true, savedDate: null, sequence: null });
    expect(parseSavedBundleMeta('Work & Docs (2026-12-29)', 'Work & Docs')).toEqual({ isDirectCategory: true, savedDate: '2026-12-29', sequence: null });
    expect(parseSavedBundleMeta('Work & Docs (2026-12-29 #2)', 'Work & Docs')).toEqual({ isDirectCategory: true, savedDate: '2026-12-29', sequence: 2 });
    expect(parseSavedBundleMeta('Work & Docs (2026-12-29 3)', 'Work & Docs')).toEqual({ isDirectCategory: true, savedDate: '2026-12-29', sequence: 3 });
    expect(parseSavedBundleMeta('Work & Docs (2026-12-29) (2)', 'Work & Docs')).toEqual({ isDirectCategory: true, savedDate: '2026-12-29', sequence: 2 });
    expect(parseSavedBundleMeta('Work & Docs (2026-12-29 #2) (3)', 'Work & Docs')).toEqual({ isDirectCategory: true, savedDate: '2026-12-29', sequence: 3 });
    expect(parseSavedBundleMeta('  WORK  &   docs  ( 2026-12-29  # 2 ) ', ' work & docs ')).toEqual({
      isDirectCategory: true,
      savedDate: '2026-12-29',
      sequence: 2,
    });

    const longCat = 'Very Long Category Label Exceeding Limit';
    const datedHead = longCat.slice(0, GROUP_TITLE_MAX_LEN - ' (2026-12-29)'.length).trimEnd();
    const seqHead = longCat.slice(0, GROUP_TITLE_MAX_LEN - ' (2026-12-29 #2)'.length).trimEnd();
    expect(`${datedHead} (2026-12-29)`.length).toBeLessThanOrEqual(GROUP_TITLE_MAX_LEN);
    expect(parseSavedBundleMeta(`${datedHead} (2026-12-29)`, longCat)).toEqual({ isDirectCategory: true, savedDate: '2026-12-29', sequence: null });
    expect(parseSavedBundleMeta(`${datedHead} (2026-12-29) (2)`, longCat)).toEqual({ isDirectCategory: true, savedDate: '2026-12-29', sequence: 2 });
    expect(parseSavedBundleMeta(`${seqHead} (2026-12-29 #2)`, longCat)).toEqual({ isDirectCategory: true, savedDate: '2026-12-29', sequence: 2 });

    const nonDirect = { isDirectCategory: false, savedDate: null, sequence: null };
    for (const bad of ['Work (2026-00-15)', 'Work (2026-13-15)', 'Work (2026-12-00)', 'Work (2026-12-32)', 'Work (2026-12-29 #0)']) {
      expect(parseSavedBundleMeta(bad, 'Work')).toEqual(nonDirect);
    }
    expect(parseSavedBundleMeta('Paperless & Google Drive', 'Productivity')).toEqual(nonDirect);
    expect(parseSavedBundleMeta('Productivity Notes (2026-12-29)', 'Productivity')).toEqual(nonDirect);
    expect(parseSavedBundleMeta('Keyboards', 'Shopping')).toEqual(nonDirect);
  });

  it('listSavedBundles populates isDirectCategory and savedDate cleanly vs real Intent Subgroups', async () => {
    const prod = makeCategory('productivity', 'Productivity');
    const shop = makeCategory('shopping', 'Shopping');
    await saveTabsAsBundle({ categoryLabel: 'Productivity', bundleTitle: 'Productivity (2026-12-28)', tabs: [{ title: 'A', url: 'https://a.example' }] });
    await saveTabsAsBundle({ categoryLabel: 'Productivity', bundleTitle: 'Productivity (2026-12-29 #2)', tabs: [{ title: 'B', url: 'https://b.example' }] });
    await saveTabsAsBundle({ categoryLabel: 'Productivity', bundleTitle: 'Productivity', tabs: [{ title: 'C', url: 'https://c.example' }] });
    await saveTabsAsBundle({ categoryLabel: 'Productivity', bundleTitle: 'Paperless & Google Drive', tabs: [{ title: 'D', url: 'https://d.example' }] });
    await saveTabsAsBundle({ categoryLabel: 'Productivity', bundleTitle: 'Productivity Notes (2026-12-29)', tabs: [{ title: 'E', url: 'https://e.example' }] });
    await saveTabsAsBundle({ categoryLabel: 'Shopping', bundleTitle: 'Keyboards', tabs: [{ title: 'F', url: 'https://f.example' }] });

    const listed = await listSavedBundles([prod, shop]);
    const byTitle = new Map((listed.productivity ?? []).map((b) => [b.title, b]));
    expect(byTitle.get('Productivity (2026-12-28)')).toMatchObject({ isDirectCategory: true, savedDate: '2026-12-28' });
    expect(byTitle.get('Productivity (2026-12-29 #2)')).toMatchObject({ isDirectCategory: true, savedDate: '2026-12-29' });
    expect(byTitle.get('Productivity')).toMatchObject({ isDirectCategory: true });
    expect(byTitle.get('Productivity')?.savedDate).toBeUndefined();
    expect(byTitle.get('Paperless & Google Drive')).toMatchObject({ isDirectCategory: false });
    expect(byTitle.get('Paperless & Google Drive')?.savedDate).toBeUndefined();
    expect(byTitle.get('Productivity Notes (2026-12-29)')).toMatchObject({ isDirectCategory: false });
    expect(byTitle.get('Productivity Notes (2026-12-29)')?.savedDate).toBeUndefined();
    expect(listed.shopping?.[0]).toMatchObject({ title: 'Keyboards', isDirectCategory: false });
    expect(listed.shopping?.[0]?.savedDate).toBeUndefined();
  });

  it('getBundleByFolderId populates categoryFolderTitle under TMTO Saved/<Category>/<Bundle> and omits it for TMTO Saved or root parents', async () => {
    const nested = await saveTabsAsBundle({
      categoryLabel: 'Work',
      bundleTitle: 'Sprint',
      tabs: [{ title: 'Docs', url: 'https://docs.example.com' }],
    });
    const nestedInfo = await getBundleByFolderId(nested.folderId);
    expect(nestedInfo).toMatchObject({ title: 'Sprint', categoryFolderTitle: 'Work' });
    expect(nestedInfo?.items.map((i) => i.title)).toEqual(['Docs']);

    const savedRoot = (await mockEnv.api.getChildren('2')).find((n) => n.title === BOOKMARK_SAVED_ROOT_NAME)!;
    const directUnderSaved = await mockEnv.api.create({ parentId: savedRoot.id, title: 'Direct Under Saved' });
    await mockEnv.api.create({ parentId: directUnderSaved.id, title: 'Item', url: 'https://direct.example.com' });
    const directInfo = await getBundleByFolderId(directUnderSaved.id);
    expect(directInfo).toEqual({
      title: 'Direct Under Saved',
      items: [{ bookmarkId: expect.any(String), title: 'Item', url: 'https://direct.example.com' }],
    });
    expect('categoryFolderTitle' in directInfo!).toBe(false);

    mockEnv.resetTree([
      folder('1', 'Bookmarks Bar', 'bookmarks-bar'),
      {
        id: '2',
        parentId: '0',
        title: 'Other Bookmarks',
        folderType: 'other',
        syncing: false,
        children: [
          {
            id: '20',
            parentId: '2',
            title: BOOKMARK_SAVED_ROOT_NAME,
            syncing: false,
            children: [
              {
                id: '21',
                parentId: '20',
                title: 'Root Flagged Parent',
                folderType: 'other',
                syncing: false,
                children: [
                  {
                    id: '22',
                    parentId: '21',
                    title: 'Bundle Under Root Node',
                    syncing: false,
                    children: [{ id: '23', parentId: '22', title: 'Leaf', url: 'https://leaf.example.com', syncing: false }],
                  },
                ],
              },
            ],
          },
          { id: '30', parentId: '2', title: 'Outside Root Child', syncing: false, children: [] },
        ],
      },
    ]);

    const underRootFlagged = await getBundleByFolderId('22');
    expect(underRootFlagged).toEqual({
      title: 'Bundle Under Root Node',
      items: [{ bookmarkId: '23', title: 'Leaf', url: 'https://leaf.example.com' }],
    });
    expect('categoryFolderTitle' in underRootFlagged!).toBe(false);
    expect(await getBundleByFolderId('30')).toBeNull();
  });
});

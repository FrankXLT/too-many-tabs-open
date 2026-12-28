import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  filterBookmarkRoots,
  getBookmarkFolderItems,
  getSingleBookmarkItem,
  listChromeBookmarkRootsExcludingSaved,
} from '../src/bookmarks/bookmarkTree';
import { BOOKMARK_SAVED_ROOT_NAME } from '../src/config/constants';

type BookmarkNode = chrome.bookmarks.BookmarkTreeNode;

function createBookmarksMock(initialTopLevel: BookmarkNode[] = []) {
  const nodes = new Map<string, BookmarkNode>();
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

  resetTree(initialTopLevel);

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
  } as unknown as typeof chrome.bookmarks;

  return { api, resetTree };
}

const folder = (
  id: string,
  title: string,
  children: BookmarkNode[] = [],
  folderType?: BookmarkNode['folderType'],
): BookmarkNode => ({
  id,
  parentId: '0',
  title,
  folderType,
  children,
  syncing: false,
});

const leaf = (id: string, title: string, url: string): BookmarkNode => ({
  id,
  parentId: '0',
  title,
  url,
  syncing: false,
});

describe('bookmarkTree', () => {
  let mockEnv: ReturnType<typeof createBookmarksMock>;

  beforeEach(() => {
    mockEnv = createBookmarksMock();
    vi.stubGlobal('chrome', { bookmarks: mockEnv.api });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves roots by folderType first, then case-insensitive title, then canonical IDs', async () => {
    mockEnv.resetTree([
      folder('1', 'Wrong Bar', [leaf('b1', 'CanonicalBar', 'https://bar.example.com')]),
      folder('2', 'Wrong Other', [leaf('b2', 'CanonicalOther', 'https://other.example.com')]),
      folder('3', 'Wrong Mobile', [leaf('b3', 'CanonicalMobile', 'https://mobile.example.com')]),
      folder('10', 'Bookmarks Bar', [leaf('b4', 'TitleBar', 'https://titlebar.example.com')]),
      folder('11', '  other bookmarks ', [leaf('b5', 'TitleOther', 'https://titleother.example.com')]),
      folder('12', 'Mobile Bookmarks', [leaf('b6', 'TitleMobile', 'https://titlemobile.example.com')]),
      folder('20', 'Custom Bar', [leaf('b7', 'TypeBar', 'https://typebar.example.com')], 'bookmarks-bar'),
      folder('21', 'Custom Mobile', [leaf('b8', 'TypeMobile', 'https://typemobile.example.com')], 'mobile'),
      folder('22', 'Custom Other', [leaf('b9', 'TypeOther', 'https://typeother.example.com')], 'other'),
    ]);

    const viaFolderType = await listChromeBookmarkRootsExcludingSaved();
    expect(viaFolderType.map((r) => [r.kind, r.id])).toEqual([
      ['bookmarks-bar', '20'],
      ['mobile', '21'],
      ['other', '22'],
    ]);

    mockEnv.resetTree([
      folder('1', 'LegacyOne', [leaf('c1', 'Legacy1', 'https://one.example.com')]),
      folder('2', 'LegacyTwo', [leaf('c2', 'Legacy2', 'https://two.example.com')]),
      folder('3', 'LegacyThree', [leaf('c3', 'Legacy3', 'https://three.example.com')]),
      folder('40', '  bookmarks bar  ', [leaf('c4', 'Title1', 'https://t1.example.com')]),
      folder('41', 'MOBILE BOOKMARKS', [leaf('c5', 'Title2', 'https://t2.example.com')]),
      folder('42', 'Other Bookmarks', [leaf('c6', 'Title3', 'https://t3.example.com')]),
    ]);

    const viaTitle = await listChromeBookmarkRootsExcludingSaved();
    expect(viaTitle.map((r) => [r.kind, r.id])).toEqual([
      ['bookmarks-bar', '40'],
      ['mobile', '41'],
      ['other', '42'],
    ]);

    mockEnv.resetTree([
      folder('1', 'Unlabeled 1', [leaf('d1', 'Id1', 'https://id1.example.com')]),
      folder('3', 'Unlabeled 3', [leaf('d3', 'Id3', 'https://id3.example.com')]),
      folder('2', 'Unlabeled 2', [leaf('d2', 'Id2', 'https://id2.example.com')]),
    ]);

    const viaCanonicalId = await listChromeBookmarkRootsExcludingSaved();
    expect(viaCanonicalId.map((r) => [r.kind, r.id])).toEqual([
      ['bookmarks-bar', '1'],
      ['mobile', '3'],
      ['other', '2'],
    ]);
  });

  it('omits absent or empty Mobile Bookmarks and renders it when synced http(s) bookmarks exist', async () => {
    mockEnv.resetTree([
      folder('1', 'Bookmarks Bar', [leaf('b1', 'Home', 'https://example.com')], 'bookmarks-bar'),
      folder('2', 'Other Bookmarks', [], 'other'),
    ]);
    expect((await listChromeBookmarkRootsExcludingSaved()).map((r) => r.kind)).toEqual(['bookmarks-bar', 'other']);

    mockEnv.resetTree([
      folder('1', 'Bookmarks Bar', [], 'bookmarks-bar'),
      folder('3', 'Mobile Bookmarks', [
        folder('m-sub', 'Empty Sub', [leaf('m-js', 'Bad', 'javascript:alert(1)')]),
      ], 'mobile'),
      folder('2', 'Other Bookmarks', [], 'other'),
    ]);
    expect((await listChromeBookmarkRootsExcludingSaved()).map((r) => r.kind)).toEqual(['bookmarks-bar', 'other']);

    mockEnv.resetTree([
      folder('1', 'Bookmarks Bar', [], 'bookmarks-bar'),
      folder('3', 'Mobile Bookmarks', [
        leaf('m-ok', 'Synced', 'https://m.example.com/news'),
      ], 'mobile'),
      folder('2', 'Other Bookmarks', [], 'other'),
    ]);
    const roots = await listChromeBookmarkRootsExcludingSaved();
    expect(roots.map((r) => r.kind)).toEqual(['bookmarks-bar', 'mobile', 'other']);
    expect(roots[1]?.totalBookmarkCount).toBe(1);
  });

  it('excludes TMTO Saved strictly under Other Bookmarks while preserving TMTO Saved under Bookmarks Bar and Mobile Bookmarks', async () => {
    mockEnv.resetTree([
      folder('1', 'Bookmarks Bar', [
        folder('bar-saved', BOOKMARK_SAVED_ROOT_NAME, [leaf('b1', 'Bar Link', 'https://bar.example.com')]),
      ], 'bookmarks-bar'),
      folder('3', 'Mobile Bookmarks', [
        folder('mob-saved', BOOKMARK_SAVED_ROOT_NAME, [leaf('m1', 'Mob Link', 'https://mob.example.com')]),
      ], 'mobile'),
      folder('2', 'Other Bookmarks', [
        folder('other-saved', BOOKMARK_SAVED_ROOT_NAME, [
          folder('cat-1', 'Work', [leaf('s1', 'Hidden Saved', 'https://saved.example.com')]),
        ]),
        folder('other-user', 'Personal', [leaf('o1', 'Kept Other', 'https://personal.example.com')]),
      ], 'other'),
    ]);

    const roots = await listChromeBookmarkRootsExcludingSaved();
    const byKind = new Map(roots.map((r) => [r.kind, r]));

    expect(byKind.get('bookmarks-bar')?.children.map((c) => c.title)).toEqual([BOOKMARK_SAVED_ROOT_NAME]);
    expect(byKind.get('bookmarks-bar')?.totalBookmarkCount).toBe(1);
    expect(byKind.get('mobile')?.children.map((c) => c.title)).toEqual([BOOKMARK_SAVED_ROOT_NAME]);
    expect(byKind.get('mobile')?.totalBookmarkCount).toBe(1);
    expect(byKind.get('other')?.children.map((c) => c.title)).toEqual(['Personal']);
    expect(byKind.get('other')?.totalBookmarkCount).toBe(1);
  });

  it('filters non-http(s) bookmarks from directBookmarkCount and totalBookmarkCount', async () => {
    mockEnv.resetTree([
      folder('1', 'Bookmarks Bar', [
        folder('sub', 'Mixed', [
          leaf('x1', 'JS', 'javascript:void(0)'),
          leaf('x2', 'Chrome', 'chrome://settings'),
          leaf('x3', 'Data', 'data:text/html,hi'),
          leaf('x4', 'File', 'file:///etc/hosts'),
          leaf('ok1', 'Valid One', 'https://valid.example.com'),
          folder('nested', 'Nested', [
            leaf('x5', 'Nested Bad', 'chrome://flags'),
            leaf('ok2', 'Valid Two', 'http://localhost:3000/app'),
          ]),
        ]),
      ], 'bookmarks-bar'),
      folder('2', 'Other Bookmarks', [], 'other'),
    ]);

    const roots = await listChromeBookmarkRootsExcludingSaved();
    const bar = roots[0]!;
    expect(bar.totalBookmarkCount).toBe(2);
    const mixed = bar.children[0]!;
    expect(mixed.kind).toBe('folder');
    if (mixed.kind === 'folder') {
      expect(mixed.directBookmarkCount).toBe(1);
      expect(mixed.totalBookmarkCount).toBe(2);
      expect(mixed.children.map((c) => c.id)).toEqual(['ok1', 'nested']);
    }
  });

  it('getBookmarkFolderItems returns direct http(s) children only and counts skipped non-http(s) items', async () => {
    mockEnv.resetTree([
      folder('1', 'Bookmarks Bar', [
        folder('target', 'Reading List', [
          leaf('i1', 'Article', 'https://news.example.com/1'),
          leaf('i2', '', 'http://docs.example.com/guide'),
          leaf('s1', 'Bookmarklet', 'javascript:alert(1)'),
          leaf('s2', 'Settings', 'chrome://settings'),
          leaf('s3', 'Inline', 'data:text/plain,hello'),
          leaf('s4', 'Local', 'file:///tmp/a.txt'),
          folder('child-dir', 'Subfolder', [
            leaf('nested-1', 'Nested Only', 'https://nested.example.com'),
          ]),
        ]),
      ], 'bookmarks-bar'),
    ]);

    const res = await getBookmarkFolderItems('target');
    expect(res.folderTitle).toBe('Reading List');
    expect(res.skippedCount).toBe(4);
    expect(res.items).toEqual([
      { id: 'i1', title: 'Article', url: 'https://news.example.com/1' },
      { id: 'i2', title: 'http://docs.example.com/guide', url: 'http://docs.example.com/guide' },
    ]);

    expect(await getBookmarkFolderItems('i1')).toEqual({ folderTitle: '', items: [], skippedCount: 0 });
    expect(await getBookmarkFolderItems('missing')).toEqual({ folderTitle: '', items: [], skippedCount: 0 });
  });

  it('getSingleBookmarkItem returns null for folders and non-http(s) URLs, and returns valid items', async () => {
    mockEnv.resetTree([
      folder('1', 'Bookmarks Bar', [
        folder('f1', 'Folder', []),
        leaf('b-js', 'JS', 'javascript:alert(1)'),
        leaf('b-chrome', 'Chrome', 'chrome://extensions'),
        leaf('b-data', 'Data', 'data:text/html,ok'),
        leaf('b-file', 'File', 'file:///home/user/index.html'),
        leaf('b-ok', 'Vitest Docs', 'https://vitest.dev/api/'),
        leaf('b-empty-title', '', 'https://example.org/path'),
      ], 'bookmarks-bar'),
    ]);

    expect(await getSingleBookmarkItem('f1')).toBeNull();
    expect(await getSingleBookmarkItem('b-js')).toBeNull();
    expect(await getSingleBookmarkItem('b-chrome')).toBeNull();
    expect(await getSingleBookmarkItem('b-data')).toBeNull();
    expect(await getSingleBookmarkItem('b-file')).toBeNull();
    expect(await getSingleBookmarkItem('missing')).toBeNull();

    expect(await getSingleBookmarkItem('b-ok')).toEqual({
      id: 'b-ok',
      title: 'Vitest Docs',
      url: 'https://vitest.dev/api/',
    });
    expect(await getSingleBookmarkItem('b-empty-title')).toEqual({
      id: 'b-empty-title',
      title: 'https://example.org/path',
      url: 'https://example.org/path',
    });
  });

  it('filterBookmarkRoots filters by folder title, bookmark title, and hostname/URL, keeping full subtrees and dropping empty branches', async () => {
    mockEnv.resetTree([
      folder('1', 'Bookmarks Bar', [
        folder('dev', 'Engineering', [
          leaf('e1', 'TypeScript Handbook', 'https://typescriptlang.org/docs'),
          folder('dev-sub', 'Testing', [
            leaf('e2', 'Runner', 'https://vitest.dev/guide'),
          ]),
        ]),
        folder('cook', 'Recipes', [
          leaf('c1', 'Pasta', 'https://food.example.org/pasta'),
          leaf('c2', 'Vitest Cake', 'https://bakery.example.net/cake'),
        ]),
      ], 'bookmarks-bar'),
      folder('2', 'Other Bookmarks', [
        folder('misc', 'Random', [leaf('r1', 'News', 'https://dailynews.example.com')]),
      ], 'other'),
    ]);

    const roots = await listChromeBookmarkRootsExcludingSaved();
    expect(filterBookmarkRoots(roots, '   ')).toHaveLength(2);

    const byFolder = filterBookmarkRoots(roots, 'engineering');
    expect(byFolder).toHaveLength(1);
    expect(byFolder[0]?.totalBookmarkCount).toBe(2);
    const eng = byFolder[0]?.children[0];
    expect(eng?.kind).toBe('folder');
    if (eng?.kind === 'folder') {
      expect(eng.children.map((c) => c.id)).toEqual(['e1', 'dev-sub']);
    }

    const byTitleAndHost = filterBookmarkRoots(roots, 'vitest');
    expect(byTitleAndHost).toHaveLength(1);
    expect(byTitleAndHost[0]?.totalBookmarkCount).toBe(2);
    expect(byTitleAndHost[0]?.children.map((c) => c.id)).toEqual(['dev', 'cook']);
    const devBranch = byTitleAndHost[0]?.children[0];
    if (devBranch?.kind === 'folder') {
      expect(devBranch.directBookmarkCount).toBe(0);
      expect(devBranch.totalBookmarkCount).toBe(1);
    }

    const byHostname = filterBookmarkRoots(roots, 'food.example.org');
    expect(byHostname).toHaveLength(1);
    expect(byHostname[0]?.totalBookmarkCount).toBe(1);
    expect(byHostname[0]?.children.map((c) => c.id)).toEqual(['cook']);

    expect(filterBookmarkRoots(roots, 'nonexistent-query')).toEqual([]);
  });
});

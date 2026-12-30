import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  openBookmarkBundleAndClear,
  openBookmarkBundleKeep,
  openBookmarkFolderAsSubgroup,
  openBookmarkFolderAutoSort,
  openExternalLinkToTree,
  openSingleBookmarkToTree,
} from '../src/grouping/bookmarkOps';
import * as organizePipelineMod from '../src/grouping/organizePipeline';
import { undoOpenedTabsSnapshot } from '../src/grouping/undoOpenTabs';
import { undoLastAction } from '../src/grouping/undoReopen';
import { saveTabsAsBundle } from '../src/bookmarks/bookmarkStore';
import { pinDomainRule, recordDomainLearn } from '../src/storage/domainRuleStore';
import { getTaxonomy, peekUndoStack, popUndoSnapshot, pushUndoSnapshot } from '../src/storage/localStore';
import { getVirtualTree, replaceVirtualTree } from '../src/storage/virtualTreeStore';
import type { VirtualTreeState } from '../src/models/types';

vi.mock('../src/grouping/organizePipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/grouping/organizePipeline')>();
  return { ...actual, organizeWithPipeline: vi.fn(actual.organizeWithPipeline) };
});

type BookmarkNode = chrome.bookmarks.BookmarkTreeNode;

function createMemoryArea() {
  const store = new Map<string, unknown>();
  return {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (keys == null) return Object.fromEntries(Array.from(store.entries()).map(([k, v]) => [k, structuredClone(v)]));
      const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys);
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
        else if (keys && typeof keys === 'object' && !Array.isArray(keys) && k in keys) out[k] = keys[k];
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    }),
    getBytesInUse: vi.fn(async () => JSON.stringify(Object.fromEntries(store)).length),
  };
}

function makeTab(id: number, url: string, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id, index: 0, pinned: false, highlighted: false, windowId: 1, active: false, incognito: false,
    selected: false, discarded: false, autoDiscardable: true, groupId: -1, url, title: `Tab ${id}`,
    ...overrides,
  } as chrome.tabs.Tab;
}

function createBookmarksApi() {
  const nodes = new Map<string, BookmarkNode>();
  let nextId = 200;
  const indexTree = (node: BookmarkNode) => {
    nodes.set(node.id, node);
    for (const child of node.children ?? []) { child.parentId = node.id; indexTree(child); }
  };
  const clone = (node: BookmarkNode): BookmarkNode => ({
    ...node, children: node.children ? node.children.map(clone) : undefined,
  });
  const detach = (node: BookmarkNode) => {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent?.children) parent.children = parent.children.filter((c) => c.id !== node.id);
  };
  const deleteSubtree = (node: BookmarkNode) => {
    for (const child of [...(node.children ?? [])]) deleteSubtree(child);
    nodes.delete(node.id);
  };

  indexTree({
    id: '0', title: '', syncing: false,
    children: [
      { id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', children: [], syncing: false },
      { id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other', children: [], syncing: false },
    ],
  });

  return {
    getTree: vi.fn(async () => [clone(nodes.get('0')!)]),
    getChildren: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      return (node.children ?? []).map(clone);
    }),
    get: vi.fn(async (idOrIds: string | string[]) => (Array.isArray(idOrIds) ? idOrIds : [idOrIds]).map((id) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      return clone(node);
    })),
    create: vi.fn(async (details: chrome.bookmarks.CreateDetails) => {
      const parentId = details.parentId ?? '2';
      const parent = nodes.get(parentId);
      if (!parent || parent.url !== undefined) throw new Error(`Invalid parent ${parentId}`);
      const created: BookmarkNode = {
        id: String(++nextId), parentId, title: details.title ?? '', url: details.url,
        dateAdded: Date.now(), syncing: false, ...(details.url === undefined ? { children: [] } : {}),
      };
      (parent.children ??= []).push(created);
      nodes.set(created.id, created);
      return clone(created);
    }),
    remove: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      detach(node); nodes.delete(id);
    }),
    removeTree: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing folder ${id}`);
      detach(node); deleteSubtree(node);
    }),
  } as unknown as typeof chrome.bookmarks;
}

function setupChrome(initialTabs: chrome.tabs.Tab[] = []) {
  const tabsMap = new Map<number, chrome.tabs.Tab>(initialTabs.map((t) => [t.id!, structuredClone(t)]));
  let nextTabId = 900;
  let rejectCreateUrl: string | null = null;
  const [local, session, sync] = [createMemoryArea(), createMemoryArea(), createMemoryArea()];
  const reindex = () => {
    Array.from(tabsMap.values()).sort((a, b) => a.index - b.index).forEach((t, i) => { t.index = i; });
  };
  const bookmarks = createBookmarksApi();
  const tabs = {
    get: vi.fn(async (id: number) => {
      const hit = tabsMap.get(id);
      if (!hit) throw new Error(`Missing tab ${id}`);
      return structuredClone(hit);
    }),
    query: vi.fn(async (info: chrome.tabs.QueryInfo = {}) =>
      Array.from(tabsMap.values())
        .filter((t) => info.windowId === undefined || t.windowId === info.windowId)
        .sort((a, b) => a.index - b.index)
        .map((t) => structuredClone(t))),
    create: vi.fn(async (props: chrome.tabs.CreateProperties) => {
      if (rejectCreateUrl && props.url === rejectCreateUrl) throw new Error('Simulated tab create error');
      const created = makeTab(nextTabId++, props.url ?? 'chrome://newtab/', {
        windowId: props.windowId ?? 1, index: props.index ?? tabsMap.size,
        active: Boolean(props.active), pinned: Boolean(props.pinned),
      });
      tabsMap.set(created.id!, created);
      reindex();
      return structuredClone(created);
    }),
    move: vi.fn(async (ids: number | number[], props: chrome.tabs.MoveProperties) => {
      const list = Array.isArray(ids) ? ids : [ids];
      return list.map((id) => {
        const t = tabsMap.get(id);
        if (t) { t.index = props.index; if (props.windowId !== undefined) t.windowId = props.windowId; }
        return t ? structuredClone(t) : undefined;
      }).filter(Boolean);
    }),
    remove: vi.fn(async (ids: number | number[]) => {
      for (const id of Array.isArray(ids) ? ids : [ids]) tabsMap.delete(id);
      reindex();
    }),
  };

  vi.stubGlobal('chrome', {
    runtime: { id: 'tmto-test', getURL: (p: string) => `chrome-extension://tmto-test/${p}` },
    storage: { local, session, sync },
    alarms: { create: vi.fn(async () => undefined) },
    windows: {
      get: vi.fn(async (id: number) => ({ id, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })),
      getLastFocused: vi.fn(async () => ({ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })),
      getAll: vi.fn(async () => [{ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' }]),
    },
    tabs,
    bookmarks,
  });

  return {
    tabsMap,
    tabs,
    bookmarks,
    setRejectCreateUrl: (url: string | null) => { rejectCreateUrl = url; },
  };
}

function makeCollapsedTree(collapsedCategories: string[]): VirtualTreeState {
  return {
    schemaVersion: 1,
    detachedTabIds: [],
    windows: {
      '1': {
        windowId: 1,
        collapsedCategories,
        subgroups: {},
        assignments: {},
        updatedAt: '2026-12-28T00:00:00.000Z',
      },
    },
  };
}

describe('bookmarkOps', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('openBookmarkBundleKeep opens tabs inactive, wakes collapsed Category, keeps folder, and undoLastAction restores tree', async () => {
    const env = setupChrome([makeTab(10, 'https://existing.example.com', { index: 0 })]);
    await replaceVirtualTree(makeCollapsedTree(['research']));
    const bundle = await saveTabsAsBundle({
      categoryLabel: 'Research',
      bundleTitle: 'Papers',
      tabs: [
        { title: 'Paper 1', url: 'https://arxiv.org/abs/1' },
        { title: 'Paper 2', url: 'https://arxiv.org/abs/2' },
      ],
    });

    const res = await openBookmarkBundleKeep({ folderId: bundle.folderId, windowId: 1, categoryKey: 'research' });
    expect(res.openedTabIds).toHaveLength(2);
    expect(env.tabs.create).toHaveBeenCalledWith(expect.objectContaining({ active: false }));

    const afterOpenTree = await getVirtualTree();
    expect(afterOpenTree.windows['1']?.collapsedCategories).not.toContain('research');
    expect((await env.bookmarks.getChildren(bundle.folderId))).toHaveLength(2);

    const stack = await peekUndoStack();
    expect(stack).toHaveLength(1);
    expect(stack[0]?.kind).toBe('wave4-open-bookmarks');
    expect(stack[0]?.openedTabIds).toEqual(res.openedTabIds);

    const undone = await undoLastAction();
    expect(undone.closedTabs).toBe(2);
    expect(Array.from(env.tabsMap.keys())).toEqual([10]);
    expect((await getVirtualTree()).windows['1']?.collapsedCategories).toEqual(['research']);
  });

  it('openBookmarkBundleAndClear captures backup before clearing, removes folder, and undoLastAction restores without (2) duplicates', async () => {
    const env = setupChrome();
    const fullBundle = await saveTabsAsBundle({
      categoryLabel: 'Shopping',
      bundleTitle: 'Wishlist',
      tabs: [
        { title: 'Item A', url: 'https://shop.example.com/a' },
        { title: 'Item B', url: 'https://shop.example.com/b' },
      ],
    });

    const fullRes = await openBookmarkBundleAndClear({ folderId: fullBundle.folderId, windowId: 1, categoryKey: 'shopping' });
    expect(fullRes.openedTabIds).toHaveLength(2);
    await expect(env.bookmarks.get(fullBundle.folderId)).rejects.toThrow();

    const fullSnap = (await peekUndoStack()).at(-1);
    expect(fullSnap?.restoredBundleBackup).toMatchObject({
      folderId: fullBundle.folderId,
      categoryKey: 'shopping',
      bundleTitle: 'Wishlist',
    });

    await undoLastAction();
    expect(env.tabsMap.size).toBe(0);
    const otherChildren = await env.bookmarks.getChildren('2');
    const savedRoot = otherChildren.find((n) => n.title === 'TMTO Saved')!;
    const shoppingDir = (await env.bookmarks.getChildren(savedRoot.id)).find((n) => n.title === 'Shopping')!;
    const restoredFolders = await env.bookmarks.getChildren(shoppingDir.id);
    expect(restoredFolders.map((f) => f.title)).toEqual(['Wishlist']);
    expect((await env.bookmarks.getChildren(restoredFolders[0]!.id)).map((i) => i.url)).toEqual([
      'https://shop.example.com/a',
      'https://shop.example.com/b',
    ]);

    // Partial clear: second tab fails to open -> first bookmark consumed, second stays in folder -> undo restores into same folder with no (2) duplicate
    const partialBundle = await saveTabsAsBundle({
      categoryLabel: 'Shopping',
      bundleTitle: 'PartialCart',
      tabs: [
        { title: 'Keep1', url: 'https://cart.example.com/1' },
        { title: 'Fail2', url: 'https://cart.example.com/2' },
      ],
    });
    env.setRejectCreateUrl('https://cart.example.com/2');
    const partialRes = await openBookmarkBundleAndClear({ folderId: partialBundle.folderId, windowId: 1, categoryKey: 'shopping' });
    expect(partialRes.openedTabIds).toHaveLength(1);
    expect((await env.bookmarks.getChildren(partialBundle.folderId)).map((n) => n.url)).toEqual(['https://cart.example.com/2']);

    env.setRejectCreateUrl(null);
    await undoLastAction();
    expect(env.tabsMap.size).toBe(0);
    const afterPartialUndoFolders = await env.bookmarks.getChildren(shoppingDir.id);
    expect(afterPartialUndoFolders.map((f) => f.title)).toEqual(['Wishlist', 'PartialCart']);
    const partialUrls = (await env.bookmarks.getChildren(partialBundle.folderId)).map((n) => n.url).sort();
    expect(partialUrls).toEqual(['https://cart.example.com/1', 'https://cart.example.com/2']);
  });

  it('openSingleBookmarkToTree routes pinned domain rule (waking Category) and leaves unmatched or non-pinned rules in Loose Tabs', async () => {
    const env = setupChrome();
    const taxonomy = await getTaxonomy();
    await pinDomainRule('docs.pinned.dev', 'productivity', taxonomy);
    await recordDomainLearn([{ urlOrDomain: 'blog.learned.dev', categoryKey: 'research', source: 'organize' }], taxonomy);
    await replaceVirtualTree(makeCollapsedTree(['productivity']));

    const barChildren = await env.bookmarks.create({ parentId: '1', title: 'Quick' });
    const pinnedBm = await env.bookmarks.create({ parentId: barChildren.id, title: 'Pinned', url: 'https://docs.pinned.dev/api' });
    const learnedBm = await env.bookmarks.create({ parentId: barChildren.id, title: 'Learned', url: 'https://blog.learned.dev/post' });
    const unmatchedBm = await env.bookmarks.create({ parentId: barChildren.id, title: 'Other', url: 'https://unmatched.example.org' });

    const rPinned = await openSingleBookmarkToTree({ bookmarkId: pinnedBm.id, windowId: 1 });
    expect(rPinned.categoryKey).toBe('productivity');
    expect(env.tabs.create).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://docs.pinned.dev/api', active: true }));
    const tree1 = await getVirtualTree();
    expect(tree1.windows['1']?.collapsedCategories).not.toContain('productivity');
    expect(tree1.windows['1']?.assignments[String(rPinned.openedTabIds[0])]?.assignedBy).toBe('rule');

    const rLearned = await openSingleBookmarkToTree({ bookmarkId: learnedBm.id, windowId: 1 });
    const rUnmatched = await openSingleBookmarkToTree({ bookmarkId: unmatchedBm.id, windowId: 1 });
    expect(rLearned.categoryKey).toBeNull();
    expect(rUnmatched.categoryKey).toBeNull();
    const tree2 = await getVirtualTree();
    expect(tree2.detachedTabIds).toEqual(expect.arrayContaining([rLearned.openedTabIds[0], rUnmatched.openedTabIds[0]]));
  });

  it('openBookmarkFolderAsSubgroup supports best-match Category vote and explicit targetCategoryKey, waking Category with single Undo snapshot', async () => {
    const env = setupChrome();
    const taxonomy = await getTaxonomy();
    await pinDomainRule('bank.example.com', 'finance', taxonomy);
    await replaceVirtualTree(makeCollapsedTree(['finance', 'entertainment']));

    const voteFolder = await env.bookmarks.create({ parentId: '1', title: 'Taxes' });
    await env.bookmarks.create({ parentId: voteFolder.id, title: 'Bank 1', url: 'https://bank.example.com/1' });
    await env.bookmarks.create({ parentId: voteFolder.id, title: 'Bank 2', url: 'https://bank.example.com/2' });
    await env.bookmarks.create({ parentId: voteFolder.id, title: 'Random', url: 'https://unknown.example.net' });

    const voteRes = await openBookmarkFolderAsSubgroup({ folderId: voteFolder.id, windowId: 1 });
    expect(voteRes.categoryKey).toBe('finance');
    expect(voteRes.subgroupTitle).toBe('Taxes');
    expect((await getVirtualTree()).windows['1']?.collapsedCategories).not.toContain('finance');

    const explicitRes = await openBookmarkFolderAsSubgroup({
      folderId: voteFolder.id,
      windowId: 1,
      targetCategoryKey: 'media',
    });
    expect(explicitRes.categoryKey).toBe('entertainment');
    expect((await getVirtualTree()).windows['1']?.collapsedCategories).not.toContain('entertainment');

    const stack = await peekUndoStack();
    expect(stack).toHaveLength(2);
    expect(stack.every((s) => s.kind === 'wave4-open-bookmarks')).toBe(true);
  });

  it('openBookmarkFolderAutoSort calls organizeWithPipeline with scoped tabIds and skipUndoPush=true and pushes one atomic Undo snapshot', async () => {
    const env = setupChrome([makeTab(5, 'https://untouched.example.com', { index: 0 })]);
    const taxonomy = await getTaxonomy();
    await pinDomainRule('docs.vitest.dev', 'productivity', taxonomy);

    const folderNode = await env.bookmarks.create({ parentId: '1', title: 'AutoFolder' });
    await env.bookmarks.create({ parentId: folderNode.id, title: 'Guide', url: 'https://docs.vitest.dev/guide' });
    await env.bookmarks.create({ parentId: folderNode.id, title: 'Bad', url: 'javascript:alert(1)' });

    const spy = vi.mocked(organizePipelineMod.organizeWithPipeline);
    const res = await openBookmarkFolderAutoSort({ folderId: folderNode.id, windowId: 1 });

    expect(res.openedTabIds).toHaveLength(1);
    expect(res.skippedCount).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      tabIds: res.openedTabIds,
      skipUndoPush: true,
      activeWindowId: 1,
    }));

    const stack = await peekUndoStack();
    expect(stack).toHaveLength(1);
    expect(stack[0]?.kind).toBe('wave4-open-bookmarks');
    expect(stack[0]?.openedTabIds).toEqual(res.openedTabIds);
  });

  it('openExternalLinkToTree rejects non-http(s) URLs and routes explicit target vs pinned rule vs Loose Tabs', async () => {
    setupChrome();
    const taxonomy = await getTaxonomy();
    await pinDomainRule('shop.pinned.com', 'shopping', taxonomy);
    const treeWithSub = makeCollapsedTree([]);
    treeWithSub.windows['1']!.subgroups['sg-1'] = {
      subgroupId: 'sg-1', parentCategoryKey: 'research', title: 'Reading',
      collapsed: false, createdAt: '2026-12-28T00:00:00.000Z', origin: 'user',
    };
    await replaceVirtualTree(treeWithSub);

    await expect(openExternalLinkToTree({ url: 'javascript:alert(1)', windowId: 1 })).rejects.toThrow();
    await expect(openExternalLinkToTree({ url: 'data:text/html,hi', windowId: 1 })).rejects.toThrow();
    await expect(openExternalLinkToTree({ url: 'file:///etc/passwd', windowId: 1 })).rejects.toThrow();

    const explicitCat = await openExternalLinkToTree({
      url: 'https://shop.pinned.com/item',
      windowId: 1,
      categoryKey: 'travel',
    });
    expect(explicitCat).toMatchObject({ categoryKey: 'travel', matchedRule: false });

    const explicitSub = await openExternalLinkToTree({
      url: 'https://shop.pinned.com/sub',
      windowId: 1,
      subgroupId: 'sg-1',
    });
    expect(explicitSub).toMatchObject({ categoryKey: 'research', subgroupId: 'sg-1', matchedRule: false });

    const ruled = await openExternalLinkToTree({ url: 'https://shop.pinned.com/cart', windowId: 1 });
    expect(ruled).toMatchObject({ categoryKey: 'shopping', matchedRule: true });

    const loose = await openExternalLinkToTree({ url: 'https://unmatched.example.com', windowId: 1 });
    expect(loose).toMatchObject({ categoryKey: null, subgroupId: null, matchedRule: false });
    expect((await getVirtualTree()).detachedTabIds).toContain(loose.tabId);
  });

  it('localStore peekUndoStack and popUndoSnapshot preserve wave4-open-bookmarks with openedTabIds and restoredBundleBackup', async () => {
    setupChrome();
    const backup = {
      folderId: 'f-99',
      categoryKey: 'research',
      categoryLabel: 'Research',
      bundleTitle: 'Saved Links',
      tabs: [{ title: 'One', url: 'https://one.example.com' }],
    };
    await pushUndoSnapshot({
      kind: 'wave4-open-bookmarks',
      label: 'Open & Clear Saved Links',
      createdAt: '2026-12-28T00:00:00.000Z',
      tabs: [],
      previousProvenance: {},
      openedTabIds: [101, 102],
      restoredBundleBackup: backup,
    });

    const peeked = await peekUndoStack();
    expect(peeked).toHaveLength(1);
    expect(peeked[0]).toMatchObject({
      kind: 'wave4-open-bookmarks',
      openedTabIds: [101, 102],
      restoredBundleBackup: backup,
    });

    const popped = await popUndoSnapshot();
    expect(popped).toMatchObject({
      kind: 'wave4-open-bookmarks',
      openedTabIds: [101, 102],
      restoredBundleBackup: backup,
    });
    expect(await peekUndoStack()).toHaveLength(0);
  });

  it('undoOpenedTabsSnapshot skips tabs that became pinned or audible after opening', async () => {
    const env = setupChrome([
      makeTab(201, 'https://normal.example.com', { index: 0 }),
      makeTab(202, 'https://pinned.example.com', { index: 1, pinned: true }),
      makeTab(203, 'https://audible.example.com', { index: 2, audible: true }),
    ]);

    const res = await undoOpenedTabsSnapshot({
      kind: 'wave4-open-bookmarks',
      label: 'Open Folder',
      createdAt: '2026-12-28T00:00:00.000Z',
      tabs: [],
      previousProvenance: {},
      openedTabIds: [201, 202, 203],
    });

    expect(res.closedTabs).toBe(1);
    expect(Array.from(env.tabsMap.keys())).toEqual([202, 203]);
  });
});

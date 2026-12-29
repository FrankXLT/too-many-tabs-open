import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindExternalLinkDropZone } from '../entrypoints/sidepanel/externalDrop';
import { createViewRouter, type ViewRouterCallbacks } from '../entrypoints/sidepanel/viewRouter';
import * as bookmarkStoreMod from '../src/bookmarks/bookmarkStore';
import { BOOKMARK_FOLDER_OPEN_MAX } from '../src/config/constants';
import { openBookmarkBundleAndClear, openBookmarkFolderAutoSort } from '../src/grouping/bookmarkOps';
import * as organizePipelineMod from '../src/grouping/organizePipeline';
import { undoOpenedTabsSnapshot } from '../src/grouping/undoOpenTabs';
import { handleWave4Message } from '../src/grouping/wave4MessageHandler';
import type { UndoSnapshot, VirtualTreeState } from '../src/models/types';
import { getActivityLog } from '../src/storage/activityLog';
import * as localStoreMod from '../src/storage/localStore';
import { getVirtualTree, mutateVirtualTree, replaceVirtualTree } from '../src/storage/virtualTreeStore';

vi.mock('../src/grouping/organizePipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/grouping/organizePipeline')>();
  return { ...actual, organizeWithPipeline: vi.fn(actual.organizeWithPipeline) };
});

vi.mock('../src/bookmarks/bookmarkStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/bookmarks/bookmarkStore')>();
  return { ...actual, consumeBookmarkItems: vi.fn(actual.consumeBookmarkItems) };
});

vi.mock('../src/storage/localStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/storage/localStore')>();
  return { ...actual, replaceProvenance: vi.fn(actual.replaceProvenance) };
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
    selected: false, discarded: false, autoDiscardable: true, groupId: -1, url, title: `Tab ${id}`, ...overrides,
  } as chrome.tabs.Tab;
}

function createBookmarksMock() {
  const nodes = new Map<string, BookmarkNode>();
  let nextId = 200;
  let failBookmarkUrl: string | null = null;
  const clone = (n: BookmarkNode): BookmarkNode => ({ ...n, children: n.children?.map(clone) });
  const index = (n: BookmarkNode) => {
    nodes.set(n.id, n);
    for (const c of n.children ?? []) { c.parentId = n.id; index(c); }
  };
  const detach = (n: BookmarkNode) => {
    const p = n.parentId ? nodes.get(n.parentId) : undefined;
    if (p?.children) p.children = p.children.filter((c) => c.id !== n.id);
  };
  const delSub = (n: BookmarkNode) => { for (const c of [...(n.children ?? [])]) delSub(c); nodes.delete(n.id); };
  index({
    id: '0', title: '', syncing: false,
    children: [
      { id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', children: [], syncing: false },
      { id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other', children: [], syncing: false },
    ],
  });
  const api = {
    getTree: vi.fn(async () => [clone(nodes.get('0')!)]),
    getChildren: vi.fn(async (id: string) => { const n = nodes.get(id); if (!n) throw new Error(`Missing ${id}`); return (n.children ?? []).map(clone); }),
    get: vi.fn(async (ids: string | string[]) => (Array.isArray(ids) ? ids : [ids]).map((id) => { const n = nodes.get(id); if (!n) throw new Error(`Missing ${id}`); return clone(n); })),
    create: vi.fn(async (d: chrome.bookmarks.CreateDetails) => {
      if (failBookmarkUrl && d.url === failBookmarkUrl) throw new Error('Simulated bookmark create failure');
      const parentId = d.parentId ?? '2';
      const parent = nodes.get(parentId);
      if (!parent || parent.url !== undefined) throw new Error(`Invalid parent ${parentId}`);
      const node: BookmarkNode = { id: String(++nextId), parentId, title: d.title ?? '', url: d.url, dateAdded: Date.now(), syncing: false, ...(d.url === undefined ? { children: [] } : {}) };
      (parent.children ??= []).push(node);
      nodes.set(node.id, node);
      return clone(node);
    }),
    remove: vi.fn(async (id: string) => { const n = nodes.get(id); if (n) { detach(n); nodes.delete(id); } }),
    removeTree: vi.fn(async (id: string) => { const n = nodes.get(id); if (n) { detach(n); delSub(n); } }),
  } as unknown as typeof chrome.bookmarks;
  return { api, setFailBookmarkUrl: (url: string | null) => { failBookmarkUrl = url; } };
}

function setupChrome(initialTabs: chrome.tabs.Tab[] = []) {
  const tabsMap = new Map<number, chrome.tabs.Tab>(initialTabs.map((t) => [t.id!, structuredClone(t)]));
  let nextTabId = 900;
  let failTabUrl: string | null = null;
  const reindex = () => Array.from(tabsMap.values()).sort((a, b) => a.index - b.index).forEach((t, i) => { t.index = i; });
  const bm = createBookmarksMock();
  const tabs = {
    get: vi.fn(async (id: number) => { const t = tabsMap.get(id); if (!t) throw new Error(`Missing tab ${id}`); return structuredClone(t); }),
    query: vi.fn(async (info: chrome.tabs.QueryInfo = {}) => Array.from(tabsMap.values()).filter((t) => info.windowId === undefined || t.windowId === info.windowId).sort((a, b) => a.index - b.index).map((t) => structuredClone(t))),
    create: vi.fn(async (props: chrome.tabs.CreateProperties) => {
      if (failTabUrl && props.url === failTabUrl) throw new Error('Simulated tab create failure');
      const created = makeTab(nextTabId++, props.url ?? 'chrome://newtab/', { windowId: props.windowId ?? 1, index: tabsMap.size, active: Boolean(props.active), pinned: Boolean(props.pinned) });
      tabsMap.set(created.id!, created);
      reindex();
      return structuredClone(created);
    }),
    move: vi.fn(async (ids: number | number[], props: chrome.tabs.MoveProperties) => (Array.isArray(ids) ? ids : [ids]).map((id) => {
      const t = tabsMap.get(id);
      if (t) { t.index = props.index; if (props.windowId !== undefined) t.windowId = props.windowId; }
      return t ? structuredClone(t) : undefined;
    }).filter(Boolean)),
    remove: vi.fn(async (ids: number | number[]) => { for (const id of Array.isArray(ids) ? ids : [ids]) tabsMap.delete(id); reindex(); }),
  };
  vi.stubGlobal('chrome', {
    runtime: { id: 'tmto-test', getURL: (p: string) => `chrome-extension://tmto-test/${p}` },
    storage: { local: createMemoryArea(), session: createMemoryArea(), sync: createMemoryArea() },
    alarms: { create: vi.fn(async () => undefined) },
    windows: {
      get: vi.fn(async (id: number) => ({ id, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })),
      getLastFocused: vi.fn(async () => ({ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })),
      getAll: vi.fn(async () => [{ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' }]),
    },
    tabs,
    bookmarks: bm.api,
  });
  return { tabsMap, tabs, bookmarks: bm.api, setFailTabUrl: (u: string | null) => { failTabUrl = u; }, setFailBookmarkUrl: bm.setFailBookmarkUrl };
}

function emptyTree(overrides: Partial<VirtualTreeState['windows']['1']> = {}): VirtualTreeState {
  return { schemaVersion: 1, detachedTabIds: [], windows: { '1': { windowId: 1, collapsedCategories: [], subgroups: {}, assignments: {}, updatedAt: '2026-12-29T00:00:00.000Z', ...overrides } } };
}

describe('v0.4.0 Phase 1 P0/P1 hardening regressions', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('1. partial bookmark restore failure queues bookmarks-only retry and retry preserves concurrent tree/provenance', async () => {
    const env = setupChrome([makeTab(10, 'https://keep.example.com', { index: 0 }), makeTab(11, 'https://open.example.com', { index: 1 })]);
    const saved = await bookmarkStoreMod.saveTabsAsBundle({ categoryLabel: 'Research', bundleTitle: 'RetryBundle', tabs: [{ title: 'A', url: 'https://a.example.com/' }] });
    const prevTree = emptyTree({ assignments: { '10': { tabId: 10, windowId: 1, categoryKey: 'research', subgroupId: null, assignedBy: 'user', updatedAt: '2026-12-29T00:00:00.000Z' } } });
    await replaceVirtualTree(prevTree);
    await localStoreMod.pushUndoSnapshot({
      kind: 'wave4-open-bookmarks', label: 'Open & Clear RetryBundle', createdAt: '2026-12-29T00:00:00.000Z',
      tabs: [{ windowId: 1, tabId: 10, index: 0, groupId: -1, title: null, color: null, collapsed: false }],
      previousProvenance: { '10': { assignedBy: 'user', assignedGroupKey: 'research', updatedAt: '2026-12-29T00:00:00.000Z' } },
      previousVirtualTree: prevTree,
      openedTabIds: [11],
      restoredBundleBackup: {
        folderId: saved.folderId, categoryKey: 'research', categoryLabel: 'Research', bundleTitle: 'RetryBundle',
        tabs: [{ title: 'B', url: 'https://b.example.com/' }, { title: 'Fail', url: 'https://fail.example.com/' }],
      },
    });
    env.setFailBookmarkUrl('https://fail.example.com/');
    const firstSnap = (await localStoreMod.peekUndoStack())[0]!;
    const firstRes = await undoOpenedTabsSnapshot(firstSnap);
    expect(firstRes.notice).toContain('Could not restore 1 saved bookmark(s)');
    const [retrySnap] = await localStoreMod.peekUndoStack();
    expect(retrySnap).toBeDefined();
    expect(retrySnap!.openedTabIds).toEqual([]);
    expect(retrySnap!.previousVirtualTree).toBeUndefined();
    expect(retrySnap!.tabs).toEqual([]);
    expect(retrySnap!.restoredBundleBackup?.tabs).toEqual([{ title: 'Fail', url: 'https://fail.example.com/' }]);

    await mutateVirtualTree((tree) => { tree.windows['1']!.assignments['10']!.categoryKey = 'shopping'; });
    await localStoreMod.replaceProvenance({ '10': { assignedBy: 'rule', assignedGroupKey: 'shopping', updatedAt: '2026-12-29T01:00:00.000Z' } });
    env.setFailBookmarkUrl(null);
    vi.mocked(env.bookmarks.create).mockClear();
    const retryRes = await undoOpenedTabsSnapshot(retrySnap!);
    expect(retryRes.notice).toBeUndefined();
    expect(await localStoreMod.peekUndoStack()).toHaveLength(0);
    const folderItems = await env.bookmarks.getChildren(saved.folderId);
    expect(folderItems.map((n) => n.url)).toEqual(['https://a.example.com/', 'https://b.example.com/', 'https://fail.example.com/']);
    expect(env.bookmarks.create).toHaveBeenCalledTimes(1);
    expect((await getVirtualTree()).windows['1']?.assignments['10']?.categoryKey).toBe('shopping');
    expect((await localStoreMod.getProvenance())['10']?.assignedGroupKey).toBe('shopping');
  });

  it('2. undoOpenedTabsSnapshot preserves assignments + subgroups of kept protected/pinned/audible tabs and live mobileGroups', async () => {
    const env = setupChrome([
      makeTab(10, 'https://base.example.com', { index: 0 }),
      makeTab(21, 'https://pinned.example.com', { index: 1, pinned: true }),
      makeTab(22, 'https://audible.example.com', { index: 2, audible: true }),
      makeTab(23, 'https://normal.example.com', { index: 3 }),
    ]);
    const prevTree = emptyTree({ assignments: { '10': { tabId: 10, windowId: 1, categoryKey: 'research', subgroupId: null, assignedBy: 'user', updatedAt: '2026-12-29T00:00:00.000Z' } } });
    await replaceVirtualTree(emptyTree({
      subgroups: { 'sub-1': { subgroupId: 'sub-1', parentCategoryKey: 'dev', title: 'KeptSub', collapsed: false, createdAt: '2026-12-29T00:05:00.000Z', origin: 'bookmark' } },
      assignments: {
        '10': { tabId: 10, windowId: 1, categoryKey: 'research', subgroupId: null, assignedBy: 'user', updatedAt: '2026-12-29T00:00:00.000Z' },
        '21': { tabId: 21, windowId: 1, categoryKey: 'dev', subgroupId: 'sub-1', assignedBy: 'bookmark', updatedAt: '2026-12-29T00:05:00.000Z' },
        '22': { tabId: 22, windowId: 1, categoryKey: 'dev', subgroupId: null, assignedBy: 'bookmark', updatedAt: '2026-12-29T00:05:00.000Z' },
        '23': { tabId: 23, windowId: 1, categoryKey: 'dev', subgroupId: 'sub-1', assignedBy: 'bookmark', updatedAt: '2026-12-29T00:05:00.000Z' },
      },
      mobileGroups: { 'cat:dev': 77 },
    }));
    const snap: UndoSnapshot = { kind: 'wave4-open-bookmarks', label: 'Open Kept', createdAt: '2026-12-29T00:05:00.000Z', tabs: [], previousProvenance: {}, previousVirtualTree: prevTree, openedTabIds: [21, 22, 23] };
    await localStoreMod.pushUndoSnapshot(snap);
    const res = await undoOpenedTabsSnapshot(snap);
    expect(res.closedTabs).toBe(1);
    expect(env.tabsMap.has(21)).toBe(true);
    expect(env.tabsMap.has(22)).toBe(true);
    expect(env.tabsMap.has(23)).toBe(false);
    const win = (await getVirtualTree()).windows['1']!;
    expect(win.assignments['21']?.subgroupId).toBe('sub-1');
    expect(win.assignments['22']?.categoryKey).toBe('dev');
    expect(win.assignments['23']).toBeUndefined();
    expect(win.subgroups['sub-1']?.title).toBe('KeptSub');
    expect(win.mobileGroups?.['cat:dev']).toBe(77);
  });

  it('3. undoOpenedTabsSnapshot skips replaceProvenance when previousVirtualTree is undefined', async () => {
    setupChrome([makeTab(10, 'https://base.example.com', { index: 0 }), makeTab(11, 'https://temp.example.com', { index: 1 })]);
    await localStoreMod.replaceProvenance({ '10': { assignedBy: 'user', assignedGroupKey: 'research', updatedAt: '2026-12-29T00:00:00.000Z' } });
    vi.mocked(localStoreMod.replaceProvenance).mockClear();
    const snap: UndoSnapshot = { kind: 'wave4-open-bookmarks', label: 'Fallback Undo', createdAt: '2026-12-29T00:00:00.000Z', tabs: [], previousProvenance: {}, openedTabIds: [11] };
    await localStoreMod.pushUndoSnapshot(snap);
    await undoOpenedTabsSnapshot(snap);
    expect(localStoreMod.replaceProvenance).not.toHaveBeenCalled();
    expect((await localStoreMod.getProvenance())['10']?.assignedGroupKey).toBe('research');
  });

  it('4. openBookmarkBundleAndClear captures only opened items in backup and rolls back Undo on consumeBookmarkItems throw', async () => {
    const env = setupChrome([makeTab(1, 'https://base.example.com', { index: 0 })]);
    const items = Array.from({ length: BOOKMARK_FOLDER_OPEN_MAX + 2 }, (_, i) => ({ title: `Item ${i + 1}`, url: `https://item-${i + 1}.example.com/` }));
    const saved = await bookmarkStoreMod.saveTabsAsBundle({ categoryLabel: 'Research', bundleTitle: 'CapBundle', tabs: items });
    env.setFailTabUrl('https://item-2.example.com/');

    const res = await openBookmarkBundleAndClear({ folderId: saved.folderId, windowId: 1, categoryKey: 'research' });
    expect(res.capped).toBe(true);
    expect(res.openedTabIds).toHaveLength(BOOKMARK_FOLDER_OPEN_MAX - 1);
    const [snap] = await localStoreMod.peekUndoStack();
    const backupUrls = snap?.restoredBundleBackup?.tabs.map((t) => t.url) ?? [];
    expect(backupUrls).toHaveLength(BOOKMARK_FOLDER_OPEN_MAX - 1);
    expect(backupUrls).not.toContain('https://item-2.example.com/');
    expect(backupUrls).not.toContain(`https://item-${BOOKMARK_FOLDER_OPEN_MAX + 1}.example.com/`);
    expect(backupUrls).not.toContain(`https://item-${BOOKMARK_FOLDER_OPEN_MAX + 2}.example.com/`);

    await localStoreMod.popUndoSnapshot();
    env.setFailTabUrl(null);
    const saved2 = await bookmarkStoreMod.saveTabsAsBundle({ categoryLabel: 'Research', bundleTitle: 'RollbackBundle', tabs: [{ title: 'X', url: 'https://x.example.com/' }] });
    vi.mocked(bookmarkStoreMod.consumeBookmarkItems).mockRejectedValueOnce(new Error('consume boom'));
    await expect(openBookmarkBundleAndClear({ folderId: saved2.folderId, windowId: 1, categoryKey: 'research' })).rejects.toThrow('consume boom');
    expect(await localStoreMod.peekUndoStack()).toHaveLength(0);
  });

  it('5. openBookmarkFolderAutoSort enforces lock during tab create and pushes fallback Undo without previousVirtualTree on pipeline throw', async () => {
    const env = setupChrome([makeTab(1, 'https://base.example.com', { index: 0 })]);
    const folder = await env.bookmarks.create({ parentId: '2', title: 'AutoFolder' });
    await env.bookmarks.create({ parentId: folder.id, title: 'Docs', url: 'https://docs.example.com/' });

    const token = await localStoreMod.acquireMutationLock();
    expect(token).toBeTruthy();
    await expect(openBookmarkFolderAutoSort({ folderId: folder.id, windowId: 1 })).rejects.toThrow('already in progress');
    expect(env.tabs.create).not.toHaveBeenCalled();
    await localStoreMod.releaseMutationLock(token!);

    vi.mocked(organizePipelineMod.organizeWithPipeline).mockRejectedValueOnce(new Error('pipeline failed'));
    await expect(openBookmarkFolderAutoSort({ folderId: folder.id, windowId: 1 })).rejects.toThrow('pipeline failed');
    const [fallbackSnap] = await localStoreMod.peekUndoStack();
    expect(fallbackSnap).toBeDefined();
    expect(fallbackSnap!.openedTabIds).toHaveLength(1);
    expect(fallbackSnap!.previousVirtualTree).toBeUndefined();
    expect('previousVirtualTree' in fallbackSnap!).toBe(false);
  });

  it('6. handleWave4Message logs warning tone (not success) when Auto-Sort returns a fallback or lock message', async () => {
    const env = setupChrome([makeTab(1, 'https://base.example.com', { index: 0 })]);
    const folder = await env.bookmarks.create({ parentId: '2', title: 'WarnFolder' });
    await env.bookmarks.create({ parentId: folder.id, title: 'Docs', url: 'https://docs.example.com/' });
    vi.mocked(organizePipelineMod.organizeWithPipeline).mockResolvedValueOnce({
      groupedCount: 0, engine: 'local', modelId: 'local', categoryCount: 0, fallbackReason: 'Another tab operation is already in progress.',
    } as never);

    const res = await handleWave4Message({ type: 'tmto:openBookmarkFolderAutoSort', folderId: folder.id, windowId: 1 });
    expect(res).toMatchObject({ ok: true });
    const log = await getActivityLog();
    expect(log[0]?.tone).toBe('warning');
    expect(log[0]?.tone).not.toBe('success');
  });

  it('7. bindExternalLinkDropZone calls preventDefault and stopPropagation on rejected non-http(s) text/uri-list drop', () => {
    const listeners = new Map<string, (e: unknown) => void>();
    const zone = {
      classList: { add: vi.fn(), remove: vi.fn() }, contains: () => false,
      addEventListener: (t: string, fn: (e: unknown) => void) => listeners.set(t, fn),
      removeEventListener: (t: string) => listeners.delete(t),
    } as unknown as HTMLElement;
    const onDrop = vi.fn();
    const unbind = bindExternalLinkDropZone(zone, { categoryKey: 'research' }, onDrop);
    const event = {
      preventDefault: vi.fn(), stopPropagation: vi.fn(),
      dataTransfer: { types: ['text/uri-list'], getData: (t: string) => (t === 'text/uri-list' ? 'javascript:alert(1)' : '') },
    };
    listeners.get('drop')?.(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onDrop).not.toHaveBeenCalled();
    unbind();
  });

  it('8. viewRouter hides searchOverlay in settings, closes settings on Escape without onCloseSearch, and restores searchOverlay when open or non-empty', () => {
    const mkBtn = () => ({ focused: 0, attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, focus() { this.focused += 1; } });
    const el = {
      shell: { dataset: {} as Record<string, string> }, btnBookmarks: mkBtn(), btnBookmarksBack: { hidden: true },
      btnSettings: mkBtn(), viewTree: { hidden: false }, viewBookmarks: { hidden: true }, viewSettings: { hidden: true },
      searchOverlay: { hidden: false }, searchInput: { placeholder: '', value: '' }, btnSearchToggle: mkBtn(),
    };
    const cb: ViewRouterCallbacks = {
      onViewChange: vi.fn(), onCloseSearch: vi.fn(() => { el.searchOverlay.hidden = true; }),
      hasOpenBookmarkPicker: () => false, closeBookmarkPicker: vi.fn(), hasOpenOrganizeMenu: () => false, closeOrganizeMenu: vi.fn(),
    };
    const router = createViewRouter(el as never, cb);
    router.openSettings();
    expect(el.searchOverlay.hidden).toBe(true);
    expect(el.btnSearchToggle.attrs['aria-expanded']).toBe('false');

    const esc = { key: 'Escape', target: null, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    expect(router.handleEscape(esc as unknown as KeyboardEvent)).toBe(true);
    expect(cb.onCloseSearch).not.toHaveBeenCalled();
    expect(router.getMode()).toBe('tabs');
    expect(el.searchOverlay.hidden).toBe(false);

    el.searchOverlay.hidden = true;
    router.setSearchQuery('docs');
    router.openSettings();
    expect(el.searchOverlay.hidden).toBe(true);
    router.closeSettings();
    expect(el.searchOverlay.hidden).toBe(false);

    el.searchOverlay.hidden = true;
    router.setSearchQuery('');
    router.openSettings();
    router.closeSettings();
    expect(el.searchOverlay.hidden).toBe(true);
  });
});

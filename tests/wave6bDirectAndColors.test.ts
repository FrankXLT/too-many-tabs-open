import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveTabsAsBundle } from '../src/bookmarks/bookmarkStore';
import { BOOKMARK_FOLDER_COLORS_MAX, STORAGE_KEYS, SYNC_CHUNK_SAFE_BYTES } from '../src/config/constants';
import { openBookmarkBundleAndClear, openBookmarkBundleKeep } from '../src/grouping/bookmarkOps';
import { undoLastAction } from '../src/grouping/undoReopen';
import { restoreAndClearBookmarkBundle } from '../src/grouping/virtualTreeOps';
import { handleWave5Message } from '../src/grouping/wave5MessageHandler';
import type { TabGroupColor } from '../src/models/types';
import type { BookmarkFolderColorsEnvelope } from '../src/models/wave5Types';
import {
  getBookmarkFolderColors, pullFolderColorsFromCloud, setBookmarkFolderColor, syncFolderColorsToCloud,
} from '../src/storage/folderColorStore';
import { getVirtualTree } from '../src/storage/virtualTreeStore';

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
  };
}

const makeTab = (id: number, url: string, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab => ({
  id, index: 0, pinned: false, highlighted: false, windowId: 1, active: false, incognito: false,
  selected: false, discarded: false, autoDiscardable: true, groupId: -1, url, title: `Tab ${id}`, ...overrides,
}) as chrome.tabs.Tab;

function createBookmarksApi() {
  const nodes = new Map<string, BookmarkNode>();
  let nextId = 200;
  const clone = (n: BookmarkNode): BookmarkNode => ({ ...n, children: n.children ? n.children.map(clone) : undefined });
  const detach = (n: BookmarkNode) => {
    const p = n.parentId ? nodes.get(n.parentId) : undefined;
    if (p?.children) p.children = p.children.filter((c) => c.id !== n.id);
  };
  const deleteSubtree = (n: BookmarkNode) => {
    for (const c of [...(n.children ?? [])]) deleteSubtree(c);
    nodes.delete(n.id);
  };
  const indexTree = (n: BookmarkNode) => {
    nodes.set(n.id, n);
    for (const c of n.children ?? []) { c.parentId = n.id; indexTree(c); }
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
      const n = nodes.get(id);
      if (!n) throw new Error(`Missing node ${id}`);
      detach(n); nodes.delete(id);
    }),
    removeTree: vi.fn(async (id: string) => {
      const n = nodes.get(id);
      if (!n) throw new Error(`Missing folder ${id}`);
      detach(n); deleteSubtree(n);
    }),
  } as unknown as typeof chrome.bookmarks;
}

function setupChrome(options: { initialTabs?: chrome.tabs.Tab[]; withSync?: boolean } = {}) {
  const tabsMap = new Map<number, chrome.tabs.Tab>((options.initialTabs ?? []).map((t) => [t.id!, structuredClone(t)]));
  let nextTabId = 900;
  const [local, session] = [createMemoryArea(), createMemoryArea()];
  const sync = options.withSync === false ? undefined : createMemoryArea();
  const reindex = () => { Array.from(tabsMap.values()).sort((a, b) => a.index - b.index).forEach((t, i) => { t.index = i; }); };
  const bookmarks = createBookmarksApi();
  const tabs = {
    get: vi.fn(async (id: number) => {
      const hit = tabsMap.get(id);
      if (!hit) throw new Error(`Missing tab ${id}`);
      return structuredClone(hit);
    }),
    query: vi.fn(async (info: chrome.tabs.QueryInfo = {}) => Array.from(tabsMap.values())
      .filter((t) => info.windowId === undefined || t.windowId === info.windowId)
      .sort((a, b) => a.index - b.index).map((t) => structuredClone(t))),
    create: vi.fn(async (props: chrome.tabs.CreateProperties) => {
      const created = makeTab(nextTabId++, props.url ?? 'chrome://newtab/', {
        windowId: props.windowId ?? 1, index: props.index ?? tabsMap.size,
        active: Boolean(props.active), pinned: Boolean(props.pinned),
      });
      tabsMap.set(created.id!, created);
      reindex();
      return structuredClone(created);
    }),
    move: vi.fn(async (ids: number | number[], props: chrome.tabs.MoveProperties) =>
      (Array.isArray(ids) ? ids : [ids]).map((id) => {
        const t = tabsMap.get(id);
        if (t) { t.index = props.index; if (props.windowId !== undefined) t.windowId = props.windowId; }
        return t ? structuredClone(t) : undefined;
      }).filter(Boolean)),
    remove: vi.fn(async (ids: number | number[]) => {
      for (const id of Array.isArray(ids) ? ids : [ids]) tabsMap.delete(id);
      reindex();
    }),
  };
  const win = { id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' };
  vi.stubGlobal('chrome', {
    runtime: { id: 'tmto-test', getURL: (p: string) => `chrome-extension://tmto-test/${p}` },
    storage: sync ? { local, session, sync } : { local, session },
    alarms: { create: vi.fn(async () => undefined) },
    windows: { get: vi.fn(async (id: number) => ({ ...win, id })), getLastFocused: vi.fn(async () => win), getAll: vi.fn(async () => [win]) },
    tabs, bookmarks,
  });
  return { tabsMap, tabs, bookmarks, local, session, sync };
}

const makeColorsEnvelope = (
  colors: Record<string, TabGroupColor>,
  overrides: Partial<BookmarkFolderColorsEnvelope> = {},
): BookmarkFolderColorsEnvelope => ({
  schemaVersion: 1, revision: 1, updatedAt: '2026-12-29T00:00:00.000Z', originDeviceId: 'dev-remote', colors, ...overrides,
});

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('Wave 6B direct-Category bundle restoration', () => {
  it.each([
    'Productivity (2026-12-29)',
    'Productivity (2026-12-29 #2)',
    'Productivity (2026-12-29) (2)',
    'Productivity',
  ])('openBookmarkBundleKeep on %s restores directly to parent Category root without subgroups and supports Undo', async (bundleTitle) => {
    const env = setupChrome({ initialTabs: [makeTab(10, 'https://existing.example.com', { index: 0 })] });
    const bundle = await saveTabsAsBundle({
      categoryLabel: 'Productivity', bundleTitle,
      tabs: [{ title: 'Doc 1', url: 'https://docs.example.com/1' }, { title: 'Doc 2', url: 'https://docs.example.com/2' }],
    });
    const res = await openBookmarkBundleKeep({ folderId: bundle.folderId, windowId: 1, categoryKey: 'productivity' });
    expect(res.openedTabIds).toHaveLength(2);
    expect(res.subgroupTitle).toBeNull();

    const win = (await getVirtualTree()).windows['1']!;
    expect(Object.keys(win.subgroups)).toHaveLength(0);
    for (const tabId of res.openedTabIds) {
      expect(win.assignments[String(tabId)]).toMatchObject({ categoryKey: 'productivity', subgroupId: null });
    }
    expect(await env.bookmarks.getChildren(bundle.folderId)).toHaveLength(2);

    const undone = await undoLastAction();
    expect(undone.closedTabs).toBe(2);
    expect(Array.from(env.tabsMap.keys())).toEqual([10]);
  });

  it('openBookmarkBundleAndClear on direct-Category bundle restores to subgroupId null, handles full/partial clear, and restores exact folder on Undo', async () => {
    const env = setupChrome();
    const fullBundle = await saveTabsAsBundle({
      categoryLabel: 'Productivity', bundleTitle: 'Productivity (2026-12-29)',
      tabs: [{ title: 'Note A', url: 'https://notes.example.com/a' }, { title: 'Note B', url: 'https://notes.example.com/b' }],
    });
    const fullRes = await openBookmarkBundleAndClear({ folderId: fullBundle.folderId, windowId: 1, categoryKey: 'productivity' });
    expect(fullRes.openedTabIds).toHaveLength(2);
    expect(fullRes.subgroupTitle).toBeNull();
    expect(Object.keys((await getVirtualTree()).windows['1']?.subgroups ?? {})).toHaveLength(0);
    await expect(env.bookmarks.get(fullBundle.folderId)).rejects.toThrow();

    await undoLastAction();
    expect(env.tabsMap.size).toBe(0);
    const savedRoot = (await env.bookmarks.getChildren('2')).find((n) => n.title === 'TMTO Saved')!;
    const prodDir = (await env.bookmarks.getChildren(savedRoot.id)).find((n) => n.title === 'Productivity')!;
    const restoredFolders = await env.bookmarks.getChildren(prodDir.id);
    expect(restoredFolders.map((f) => f.title)).toEqual(['Productivity (2026-12-29)']);
    expect((await env.bookmarks.getChildren(restoredFolders[0]!.id)).map((i) => i.url)).toEqual([
      'https://notes.example.com/a', 'https://notes.example.com/b',
    ]);

    const partialBundle = await saveTabsAsBundle({
      categoryLabel: 'Productivity', bundleTitle: 'Productivity (2026-12-29 #2)',
      tabs: [{ title: 'Keep Me', url: 'https://work.example.com/1' }, { title: 'Remain', url: 'https://work.example.com/2' }],
    });
    const children = await env.bookmarks.getChildren(partialBundle.folderId);
    const partialRes = await openBookmarkBundleAndClear({
      folderId: partialBundle.folderId, windowId: 1, categoryKey: 'productivity', selectedBookmarkIds: [children[0]!.id],
    });
    expect(partialRes.openedTabIds).toHaveLength(1);
    expect(partialRes.subgroupTitle).toBeNull();
    expect(Object.keys((await getVirtualTree()).windows['1']?.subgroups ?? {})).toHaveLength(0);
    expect((await env.bookmarks.getChildren(partialBundle.folderId)).map((i) => i.url)).toEqual(['https://work.example.com/2']);

    await undoLastAction();
    expect(env.tabsMap.size).toBe(0);
    expect((await env.bookmarks.getChildren(prodDir.id)).map((f) => f.title)).toEqual([
      'Productivity (2026-12-29)', 'Productivity (2026-12-29 #2)',
    ]);
    expect((await env.bookmarks.getChildren(partialBundle.folderId)).map((i) => i.url).sort()).toEqual([
      'https://work.example.com/1', 'https://work.example.com/2',
    ]);
  });

  it('restores named Intent Subgroup cleanly without date and strips legacy date from dated Intent Subgroup', async () => {
    setupChrome();
    const namedBundle = await saveTabsAsBundle({
      categoryLabel: 'Productivity', bundleTitle: 'Paperless & Google Drive',
      tabs: [{ title: 'Drive', url: 'https://drive.google.com/drive/my-drive' }, { title: 'Paperless', url: 'https://paperless.example.com/docs' }],
    });
    const namedRes = await openBookmarkBundleKeep({ folderId: namedBundle.folderId, windowId: 1, categoryKey: 'productivity' });
    expect(namedRes.subgroupTitle).toBe('Paperless & Google Drive');
    expect(Object.values((await getVirtualTree()).windows['1']?.subgroups ?? {}).map((s) => s.title)).toEqual(['Paperless & Google Drive']);

    const legacyBundle = await saveTabsAsBundle({
      categoryLabel: 'Shopping', bundleTitle: '12V Solar Kits (2026-12-28)',
      tabs: [{ title: 'Panel 1', url: 'https://solar.example.com/kit-a' }, { title: 'Panel 2', url: 'https://solar.example.com/kit-b' }],
    });
    const legacyRes = await restoreAndClearBookmarkBundle(legacyBundle.folderId, 1, 'shopping');
    expect(legacyRes).toEqual({ openedCount: 2, createdSubgroupTitle: '12V Solar Kits', clearedFolder: true });
    const shoppingSubs = Object.values((await getVirtualTree()).windows['1']?.subgroups ?? {}).filter((s) => s.parentCategoryKey === 'shopping');
    expect(shoppingSubs.map((s) => s.title)).toEqual(['12V Solar Kits']);
  });
});

describe('folderColorStore', () => {
  it('sets chromatic colors, bumps revision, mirrors to sync, truly deletes via null/grey, and treats absent delete as no-op', async () => {
    const env = setupChrome();
    expect(await setBookmarkFolderColor('tmto-saved/productivity', 'blue')).toEqual({ 'tmto-saved/productivity': 'blue' });
    const storedLocal1 = (await env.local.get(STORAGE_KEYS.local.bookmarkFolderColors))[STORAGE_KEYS.local.bookmarkFolderColors] as BookmarkFolderColorsEnvelope;
    const storedSync1 = (await env.sync!.get(STORAGE_KEYS.sync.bookmarkFolderColors))[STORAGE_KEYS.sync.bookmarkFolderColors] as BookmarkFolderColorsEnvelope;
    expect(storedLocal1.revision).toBe(1);
    expect(storedSync1.revision).toBe(1);
    expect(storedSync1.colors).toEqual({ 'tmto-saved/productivity': 'blue' });

    await setBookmarkFolderColor('tmto-saved/shopping', 'orange');
    const afterNull = await setBookmarkFolderColor('tmto-saved/productivity', null);
    expect(afterNull).toEqual({ 'tmto-saved/shopping': 'orange' });
    expect(Object.prototype.hasOwnProperty.call(afterNull, 'tmto-saved/productivity')).toBe(false);
    expect(await getBookmarkFolderColors()).toEqual({ 'tmto-saved/shopping': 'orange' });

    expect(await setBookmarkFolderColor('tmto-saved/shopping', 'grey')).toEqual({});
    expect(await getBookmarkFolderColors()).toEqual({});

    const revBefore = ((await env.local.get(STORAGE_KEYS.local.bookmarkFolderColors))[STORAGE_KEYS.local.bookmarkFolderColors] as BookmarkFolderColorsEnvelope).revision;
    env.local.set.mockClear();
    env.sync!.set.mockClear();
    expect(await setBookmarkFolderColor('tmto-saved/missing', null)).toEqual({});
    expect(await setBookmarkFolderColor('tmto-saved/missing', 'grey')).toEqual({});
    expect(env.local.set).not.toHaveBeenCalled();
    expect(env.sync!.set).not.toHaveBeenCalled();
    expect(((await env.local.get(STORAGE_KEYS.local.bookmarkFolderColors))[STORAGE_KEYS.local.bookmarkFolderColors] as BookmarkFolderColorsEnvelope).revision).toBe(revBefore);
  });

  it('preserves unknown top-level envelope fields across updates', async () => {
    const env = setupChrome();
    await env.local.set({
      [STORAGE_KEYS.local.bookmarkFolderColors]: makeColorsEnvelope(
        { 'tmto-saved/a': 'cyan' },
        { revision: 4, originDeviceId: 'dev-1', customMeta: { tag: 'preserve' }, futureFlag: 42 },
      ),
    });
    await setBookmarkFolderColor('tmto-saved/b', 'green');
    const localEnv = (await env.local.get(STORAGE_KEYS.local.bookmarkFolderColors))[STORAGE_KEYS.local.bookmarkFolderColors] as Record<string, unknown>;
    const syncEnv = (await env.sync!.get(STORAGE_KEYS.sync.bookmarkFolderColors))[STORAGE_KEYS.sync.bookmarkFolderColors] as Record<string, unknown>;
    expect(localEnv.revision).toBe(5);
    expect(localEnv.customMeta).toEqual({ tag: 'preserve' });
    expect(localEnv.futureFlag).toBe(42);
    expect(syncEnv.customMeta).toEqual({ tag: 'preserve' });
    expect(syncEnv.futureFlag).toBe(42);
  });

  it('validates keys/colors and enforces the 128-key cap cleanly', async () => {
    const env = setupChrome();
    const badKeys = [
      '', 'has space', 'has\ttab', 'ctrl\u0001char', 'k'.repeat(257), '__proto__', 'a/constructor/b',
      'prototype', '%5F%5Fproto%5F%5F', 'a/%63onstructor/b', '%70rototype', 'bookmarkFolderId', 'root/bookmark%46olderId',
    ];
    for (const key of badKeys) await expect(setBookmarkFolderColor(key, 'blue')).rejects.toThrow();
    await expect(setBookmarkFolderColor('tmto-saved/ok', 'magenta' as TabGroupColor)).rejects.toThrow();
    await expect(setBookmarkFolderColor('tmto-saved/ok', '' as TabGroupColor)).rejects.toThrow();
    await expect(setBookmarkFolderColor('tmto-saved/ok', 123 as unknown as TabGroupColor)).rejects.toThrow();

    const maxed: Record<string, TabGroupColor> = {};
    for (let i = 0; i < BOOKMARK_FOLDER_COLORS_MAX; i += 1) maxed[`tmto-saved/k${i}`] = 'blue';
    await env.local.set({ [STORAGE_KEYS.local.bookmarkFolderColors]: makeColorsEnvelope(maxed) });
    await expect(setBookmarkFolderColor('tmto-saved/k128', 'red')).rejects.toThrow(/128/);
    expect((await setBookmarkFolderColor('tmto-saved/k0', 'pink'))['tmto-saved/k0']).toBe('pink');
  });

  it('syncFolderColorsToCloud scrubs secret-like keys and handles oversized payloads or missing sync API', async () => {
    const env = setupChrome();
    await env.local.set({
      [STORAGE_KEYS.local.bookmarkFolderColors]: makeColorsEnvelope({
        'tmto-saved/work': 'blue',
        'alice@example.com': 'red',
        'AIzaSyDaB1234567890': 'green',
        'ya29.secret_oauth_token': 'yellow',
        'ghp_token123456': 'pink',
        'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig': 'purple',
      }),
    });
    expect(await syncFolderColorsToCloud()).toEqual({ synced: true });
    const synced = (await env.sync!.get(STORAGE_KEYS.sync.bookmarkFolderColors))[STORAGE_KEYS.sync.bookmarkFolderColors] as BookmarkFolderColorsEnvelope;
    expect(synced.colors).toEqual({ 'tmto-saved/work': 'blue' });
    expect(Object.keys(await getBookmarkFolderColors())).toHaveLength(6);

    const huge: Record<string, TabGroupColor> = {};
    for (let i = 0; i < 60; i += 1) huge[`tmto-saved/folder_${i}_${'x'.repeat(160)}`] = 'cyan';
    await env.local.set({ [STORAGE_KEYS.local.bookmarkFolderColors]: makeColorsEnvelope(huge) });
    const overRes = await syncFolderColorsToCloud();
    expect(overRes.synced).toBe(false);
    expect(overRes.reason).toContain(String(SYNC_CHUNK_SAFE_BYTES));

    setupChrome({ withSync: false });
    const missingSyncRes = await syncFolderColorsToCloud();
    expect(missingSyncRes.synced).toBe(false);
    expect(missingSyncRes.reason).toMatch(/unavailable/i);
  });

  it('pullFolderColorsFromCloud enforces monotonic merge and sanitizes remote keys/colors', async () => {
    const env = setupChrome();
    await env.local.set({
      [STORAGE_KEYS.local.bookmarkFolderColors]: makeColorsEnvelope(
        { 'tmto-saved/local': 'blue' },
        { revision: 5, updatedAt: '2026-12-29T10:00:00.000Z', originDeviceId: 'dev-local' },
      ),
    });

    await env.sync!.set({ [STORAGE_KEYS.sync.bookmarkFolderColors]: makeColorsEnvelope({ 'tmto-saved/stale': 'red' }, { revision: 4, updatedAt: '2026-12-29T12:00:00.000Z' }) });
    expect(await pullFolderColorsFromCloud()).toEqual({ updated: false, colors: { 'tmto-saved/local': 'blue' } });

    await env.sync!.set({ [STORAGE_KEYS.sync.bookmarkFolderColors]: makeColorsEnvelope({ 'tmto-saved/older-ts': 'red' }, { revision: 5, updatedAt: '2026-12-29T09:00:00.000Z' }) });
    expect(await pullFolderColorsFromCloud()).toEqual({ updated: false, colors: { 'tmto-saved/local': 'blue' } });

    const eqRemote = makeColorsEnvelope(
      { 'tmto-saved/eq': 'green', 'bad key': 'red', 'tmto-saved/g': 'grey' as TabGroupColor },
      { revision: 5, updatedAt: '2026-12-29T11:00:00.000Z' },
    );
    Object.defineProperty(eqRemote.colors, '__proto__', { value: 'red', enumerable: true });
    await env.sync!.set({ [STORAGE_KEYS.sync.bookmarkFolderColors]: eqRemote });
    expect(await pullFolderColorsFromCloud()).toEqual({ updated: true, colors: { 'tmto-saved/eq': 'green' } });

    await env.sync!.set({
      [STORAGE_KEYS.sync.bookmarkFolderColors]: makeColorsEnvelope(
        { 'tmto-saved/newer': 'purple', bookmarkFolderId: 'red', 'tmto-saved/badcolor': 'neon' as TabGroupColor },
        { revision: 6, updatedAt: '2026-12-28T00:00:00.000Z' },
      ),
    });
    expect(await pullFolderColorsFromCloud()).toEqual({ updated: true, colors: { 'tmto-saved/newer': 'purple' } });
  });
});

describe('handleWave5Message tmto:setBookmarkFolderColor', () => {
  it('handles valid set/delete and rejects empty pathKey or invalid color', async () => {
    setupChrome();
    expect(await handleWave5Message({ type: 'tmto:setBookmarkFolderColor', pathKey: 'tmto-saved/research', color: 'purple' }))
      .toEqual({ ok: true, data: { 'tmto-saved/research': 'purple' } });
    expect(await handleWave5Message({ type: 'tmto:setBookmarkFolderColor', pathKey: 'tmto-saved/research', color: null }))
      .toEqual({ ok: true, data: {} });
    expect(await handleWave5Message({ type: 'tmto:setBookmarkFolderColor', pathKey: '', color: 'blue' }))
      .toEqual({ ok: false, error: 'Invalid setBookmarkFolderColor parameters.' });
    expect(await handleWave5Message({ type: 'tmto:setBookmarkFolderColor', pathKey: 'tmto-saved/research', color: 42 }))
      .toEqual({ ok: false, error: 'Invalid setBookmarkFolderColor parameters.' });
    expect(await handleWave5Message({ type: 'tmto:setBookmarkFolderColor', pathKey: 'tmto-saved/research', color: 'magenta' }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/Invalid bookmark folder color/) });
  });
});

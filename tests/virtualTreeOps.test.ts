import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS, UNDO_STACK_MAX } from '../src/config/constants';
import {
  buildLocalSplitPlan, dissolveSubgroupUp, moveTabToTarget, openLooseTab, openTabsFromOtherDevice,
  organizeVirtualWindows, pullTabsFromOtherWindow, renameSubgroup, restoreAndClearBookmarkBundle,
  restoreBookmarkItemToTree, splitCategoryIntoIntents, ungroupNativeStrip,
} from '../src/grouping/virtualTreeOps';
import { closeVirtualGroup, saveAndCloseVirtualGroup, undoLastAction } from '../src/grouping/undoReopen';
import { peekUndoStack, pushUndoSnapshot, saveSecrets } from '../src/storage/localStore';
import { getVirtualTree, replaceVirtualTree } from '../src/storage/virtualTreeStore';
import type { VirtualTreeState } from '../src/models/types';

function createMemoryArea() {
  const store = new Map<string, unknown>();
  return {
    store,
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      const out: Record<string, unknown> = {};
      if (keys == null) {
        for (const [k, v] of store.entries()) out[k] = structuredClone(v);
        return out;
      }
      const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      for (const k of list) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
        else if (!Array.isArray(keys) && typeof keys === 'object') out[k] = structuredClone(keys[k]);
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of typeof keys === 'string' ? [keys] : keys) store.delete(k);
    }),
  };
}

function makeTab(id: number, url: string, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id, windowId: 1, index: id - 1, url, title: `Tab ${id}`, pinned: false, audible: false,
    highlighted: false, active: false, incognito: false, selected: false, discarded: false,
    autoDiscardable: true, frozen: false, groupId: -1, lastAccessed: Date.now(), ...overrides,
  };
}

function createTabsMock(tabsMap: Map<number, chrome.tabs.Tab>, windowsMap: Map<number, chrome.windows.Window>) {
  let nextTabId = 500;
  const reindex = (winId: number) => {
    Array.from(tabsMap.values()).filter((t) => t.windowId === winId).sort((a, b) => a.index - b.index)
      .forEach((t, i) => { t.index = i; });
  };
  return {
    query: vi.fn(async (info: chrome.tabs.QueryInfo) => {
      const focused = Array.from(windowsMap.values()).find((w) => w.focused)?.id ?? 1;
      return Array.from(tabsMap.values())
        .filter((t) => (typeof info.windowId === 'number' ? t.windowId === info.windowId : info.currentWindow ? t.windowId === focused : true))
        .sort((a, b) => a.windowId - b.windowId || a.index - b.index)
        .map((t) => structuredClone(t));
    }),
    get: vi.fn(async (id: number) => {
      const t = tabsMap.get(id);
      if (!t) throw new Error(`Missing tab ${id}`);
      return structuredClone(t);
    }),
    create: vi.fn(async (props: chrome.tabs.CreateProperties) => {
      const winId = props.windowId ?? Array.from(windowsMap.values()).find((w) => w.focused)?.id ?? 1;
      const list = Array.from(tabsMap.values()).filter((t) => t.windowId === winId).sort((a, b) => a.index - b.index);
      const idx = typeof props.index === 'number' ? Math.max(0, Math.min(props.index, list.length)) : list.length;
      list.forEach((t) => { if (t.index >= idx) t.index += 1; });
      const created = makeTab(nextTabId++, props.url ?? 'chrome://newtab/', {
        windowId: winId, index: idx, active: Boolean(props.active), pinned: Boolean(props.pinned),
      });
      tabsMap.set(created.id!, created);
      reindex(winId);
      return structuredClone(created);
    }),
    move: vi.fn(async (tabIds: number | number[], props: chrome.tabs.MoveProperties) => {
      const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
      const moved = ids.map((id) => tabsMap.get(id)).filter((t): t is chrome.tabs.Tab => Boolean(t));
      if (!moved.length) return [];
      const targetWinId = props.windowId ?? moved[0]!.windowId;
      const oldWins = new Set(moved.map((t) => t.windowId));
      const idSet = new Set(ids);
      const rest = Array.from(tabsMap.values()).filter((t) => t.windowId === targetWinId && !idSet.has(t.id!)).sort((a, b) => a.index - b.index);
      const at = props.index < 0 ? rest.length : Math.min(props.index, rest.length);
      moved.forEach((t) => { t.windowId = targetWinId; });
      rest.splice(at, 0, ...moved);
      rest.forEach((t, i) => { t.index = i; });
      for (const w of oldWins) if (w !== targetWinId) reindex(w);
      return moved.map((t) => structuredClone(t));
    }),
    remove: vi.fn(async (tabIds: number | number[]) => {
      const touched = new Set<number>();
      for (const id of (Array.isArray(tabIds) ? tabIds : [tabIds])) {
        const t = tabsMap.get(id);
        if (t) { touched.add(t.windowId); tabsMap.delete(id); }
      }
      for (const w of touched) reindex(w);
    }),
    group: vi.fn(async () => 999),
    ungroup: vi.fn(async (tabIds: number | number[]) => {
      for (const id of (Array.isArray(tabIds) ? tabIds : [tabIds])) {
        const t = tabsMap.get(id);
        if (t) t.groupId = -1;
      }
    }),
  };
}

type BmNode = chrome.bookmarks.BookmarkTreeNode & { childrenIds: string[] };

function createBookmarksMock() {
  let nextBmId = 100;
  const bmNodes = new Map<string, BmNode>([
    ['0', { id: '0', title: '', syncing: false, childrenIds: ['1', '2'] }],
    ['1', { id: '1', parentId: '0', title: 'Bookmarks Bar', syncing: false, folderType: 'bookmarks-bar', childrenIds: [] }],
    ['2', { id: '2', parentId: '0', title: 'Other Bookmarks', syncing: false, folderType: 'other', childrenIds: [] }],
  ]);
  const strip = ({ childrenIds: _c, ...rest }: BmNode) => structuredClone(rest);
  const buildBmTree = (id: string): chrome.bookmarks.BookmarkTreeNode => {
    const n = bmNodes.get(id)!;
    return n.url === undefined ? { ...strip(n), children: n.childrenIds.map(buildBmTree) } : strip(n);
  };
  const deleteBm = (id: string) => {
    const node = bmNodes.get(id);
    if (!node) return;
    for (const cid of [...node.childrenIds]) deleteBm(cid);
    if (node.parentId) bmNodes.get(node.parentId)!.childrenIds = bmNodes.get(node.parentId)!.childrenIds.filter((c) => c !== id);
    bmNodes.delete(id);
  };
  const bookmarks = {
    getTree: vi.fn(async () => [buildBmTree('0')]),
    get: vi.fn(async (id: string) => {
      const n = bmNodes.get(id);
      if (!n) throw new Error(`Bookmark ${id} missing`);
      return [strip(n)];
    }),
    getChildren: vi.fn(async (id: string) => {
      const n = bmNodes.get(id);
      if (!n) throw new Error(`Bookmark ${id} missing`);
      return n.childrenIds.map((cid) => strip(bmNodes.get(cid)!));
    }),
    create: vi.fn(async (opts: chrome.bookmarks.CreateDetails) => {
      const parentId = opts.parentId ?? '2';
      const parent = bmNodes.get(parentId);
      if (!parent) throw new Error(`Parent ${parentId} missing`);
      const id = `bm-${nextBmId++}`;
      const node: BmNode = {
        id, parentId, title: opts.title ?? '', syncing: false, dateAdded: Date.now(), childrenIds: [],
        ...(opts.url !== undefined ? { url: opts.url } : {}),
      };
      bmNodes.set(id, node);
      parent.childrenIds.push(id);
      return strip(node);
    }),
    remove: vi.fn(async (id: string) => { deleteBm(id); }),
    removeTree: vi.fn(async (id: string) => { deleteBm(id); }),
  };
  return { bmNodes, bookmarks };
}

function createChromeMock(initialTabs: chrome.tabs.Tab[] = [], windowIds: number[] = [1]) {
  const tabsMap = new Map<number, chrome.tabs.Tab>(initialTabs.map((t) => [t.id!, structuredClone(t)]));
  const windowsMap = new Map<number, chrome.windows.Window>(
    windowIds.map((id, i) => [id, { id, focused: i === 0, incognito: false, alwaysOnTop: false, type: 'normal' }]),
  );
  const [local, session, sync] = [createMemoryArea(), createMemoryArea(), createMemoryArea()];
  const tabs = createTabsMock(tabsMap, windowsMap);
  const { bmNodes, bookmarks } = createBookmarksMock();
  const windows = {
    get: vi.fn(async (id: number) => {
      const w = windowsMap.get(id);
      if (!w) throw new Error(`Window ${id} closed`);
      return structuredClone(w);
    }),
    getLastFocused: vi.fn(async () => {
      const w = Array.from(windowsMap.values()).find((win) => win.focused) ?? Array.from(windowsMap.values())[0];
      if (!w) throw new Error('No windows');
      return structuredClone(w);
    }),
    getAll: vi.fn(async () => Array.from(windowsMap.values()).map((w) => structuredClone(w))),
  };
  const alarms = { create: vi.fn(async () => undefined) };
  const chromeObj = { tabs, windows, bookmarks, alarms, storage: { local, session, sync } };
  vi.stubGlobal('chrome', chromeObj);
  return { chromeObj, tabsMap, windowsMap, bmNodes, local, session, sync, alarms };
}

function makeSeedTree(winId: number, assignments: Record<string, [string, string | null]>, subgroups: VirtualTreeState['windows'][string]['subgroups'] = {}): VirtualTreeState {
  const now = '2026-12-28T00:00:00.000Z';
  return {
    schemaVersion: 1,
    detachedTabIds: [],
    windows: {
      [String(winId)]: {
        windowId: winId, subgroups, collapsedCategories: [], updatedAt: now,
        assignments: Object.fromEntries(Object.entries(assignments).map(([id, [categoryKey, subgroupId]]) => [
          id, { tabId: Number(id), windowId: winId, categoryKey, subgroupId, assignedBy: 'user', updatedAt: now },
        ])),
      },
    },
  };
}

describe('virtualTreeOps Wave 2 workflows', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('1. organizeVirtualWindows sorts contiguously, never calls tabs.group, protects pinned/audible/protected, pushes wave2-organize', async () => {
    const mock = createChromeMock([
      makeTab(1, 'https://mail.google.com', { index: 0, pinned: true }),
      makeTab(2, 'https://amazon.com/dp/1', { index: 1 }),
      makeTab(3, 'https://youtube.com/watch?v=1', { index: 2, audible: true }),
      makeTab(4, 'https://router.lan/admin', { index: 3 }),
      makeTab(5, 'https://docs.google.com/doc', { index: 4 }),
    ]);

    const res = await organizeVirtualWindows({ scope: 'window', freedomMode: 'balanced', activeWindowId: 1 });
    expect(res.groupedCount).toBe(2);
    expect(res.skippedProtectedCount).toBe(3);
    expect(mock.chromeObj.tabs.group).not.toHaveBeenCalled();
    expect(mock.chromeObj.tabs.move).toHaveBeenCalled();

    const assigns = (await getVirtualTree()).windows['1']?.assignments ?? {};
    expect([assigns['1'], assigns['3'], assigns['4']]).toEqual([undefined, undefined, undefined]);
    expect(assigns['2']?.categoryKey).toBe('shopping');
    expect(assigns['5']?.categoryKey).toBe('productivity');

    expect(mock.chromeObj.tabs.move).toHaveBeenCalledWith([5, 2], { index: 1 });
    const ordered = Array.from(mock.tabsMap.values()).sort((a, b) => a.index - b.index).map((t) => t.id);
    expect(ordered).toEqual([1, 5, 2, 3, 4]);
    expect((await peekUndoStack()).at(-1)?.kind).toBe('wave2-organize');
  });

  it('2a. splitCategoryIntoIntents uses Gemini 4 Helium MINIMAL thinking, strips prefix, keeps standing base direct', async () => {
    createChromeMock([
      makeTab(10, 'https://solar.example.com/12v-kit', { index: 0, title: '12V Solar Panel Kit' }),
      makeTab(11, 'https://solar.example.com/mppt', { index: 1, title: '12V MPPT Controller' }),
      makeTab(12, 'https://displays.example.com/oled-32', { index: 2, title: '32in OLED Monitor' }),
      makeTab(13, 'https://displays.example.com/oled-27', { index: 3, title: '27in OLED Monitor' }),
      makeTab(14, 'https://shop.example.com/cart', { index: 4, title: 'General Cart' }),
      makeTab(15, 'https://solar.example.com/battery', { index: 5, title: '12V LiFePO4 Battery' }),
      makeTab(16, 'https://displays.example.com/oled-arm', { index: 6, title: 'OLED Monitor Arm' }),
    ]);
    await replaceVirtualTree(makeSeedTree(1, {
      '10': ['shopping', null], '11': ['shopping', null], '12': ['shopping', null], '13': ['shopping', null],
      '14': ['shopping', null], '15': ['shopping', null], '16': ['shopping', null],
    }));
    await saveSecrets({ geminiApiKey: 'AIzaTestHeliumKey0123456789012', geminiModel: 'gemini-4-helium' });

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      expect(body.generationConfig.thinkingConfig.thinkingLevel).toBe('MINIMAL');
      expect(String(body.systemInstruction.parts[0].text)).toContain('Split');
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                groups: [
                  { categoryKey: 'shopping', title: 'Shopping - 12V Solar Kits', isStandingBase: false, purposeNote: 'Solar', tabIndices: [0, 1, 5] },
                  { categoryKey: 'shopping', title: 'Shopping - OLED Monitors', isStandingBase: false, purposeNote: 'OLED', tabIndices: [2, 3, 6] },
                  { categoryKey: 'shopping', title: 'Shopping', isStandingBase: true, purposeNote: 'Base', tabIndices: [4] },
                ],
              }),
            }],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    const res = await splitCategoryIntoIntents({ windowId: 1, categoryKey: 'shopping', fetchImpl: fetchMock as unknown as typeof fetch });
    expect(res).toMatchObject({ engine: 'ai', thinkingLevel: 'MINIMAL', subgroupsCreated: 2, movedTabs: 6 });

    const tree = await getVirtualTree();
    expect(Object.values(tree.windows['1']!.subgroups).map((s) => s.title).sort()).toEqual(['12V Solar Kits', 'OLED Monitors']);
    expect(tree.windows['1']!.assignments['14']).toMatchObject({ categoryKey: 'shopping', subgroupId: null });
  });

  it('2b. splitCategoryIntoIntents falls back cleanly to buildLocalSplitPlan when API key missing or fetch fails', async () => {
    createChromeMock([
      makeTab(10, 'https://alpha.org/a', { index: 0 }),
      makeTab(11, 'https://alpha.org/b', { index: 1 }),
      makeTab(12, 'https://beta.net/c', { index: 2 }),
      makeTab(13, 'https://beta.net/d', { index: 3 }),
      makeTab(14, 'https://gamma.io/e', { index: 4 }),
      makeTab(15, 'https://alpha.org/f', { index: 5 }),
      makeTab(16, 'https://beta.net/g', { index: 6 }),
    ]);
    const seed = makeSeedTree(1, {
      '10': ['research', null], '11': ['research', null], '12': ['research', null], '13': ['research', null],
      '14': ['research', null], '15': ['research', null], '16': ['research', null],
    });
    await replaceVirtualTree(seed);

    const noKeyRes = await splitCategoryIntoIntents({ windowId: 1, categoryKey: 'research' });
    expect(noKeyRes.engine).toBe('local');
    expect(noKeyRes.subgroupsCreated).toBe(2);

    await saveSecrets({ geminiApiKey: 'AIzaTestHeliumKey0123456789012', geminiModel: 'gemini-4-helium' });
    await replaceVirtualTree(seed);
    const failFetch = vi.fn(async () => { throw new Error('network down'); });
    const errRes = await splitCategoryIntoIntents({ windowId: 1, categoryKey: 'research', fetchImpl: failFetch as unknown as typeof fetch });
    expect(errRes.engine).toBe('local');
    expect(errRes.subgroupsCreated).toBe(2);

    const cat = { categoryKey: 'research', label: 'Research', enabled: true, description: '', excludeHints: [], color: 'purple' as const, bookmarkFolderPath: '', matchDomains: [], keywords: [], lastActiveAt: null };
    const sigTab = (id: number, pathStem: string) => ({
      tabId: id, windowId: 1, index: id - 1, url: `https://docs.example.com${pathStem}`, title: `T${id}`, groupId: -1,
      currentGroupTitle: null, currentGroupColor: null, currentGroupKey: null, isManualGroup: false,
      subdomainHost: 'docs.example.com', pathStem, registrableDomain: 'example.com', signal: {} as never,
    });
    const pathPlan = buildLocalSplitPlan(cat, [sigTab(1, '/guides/1'), sigTab(2, '/guides/2'), sigTab(3, '/guides/3'), sigTab(4, '/blog/4')]);
    expect(pathPlan.groups.some((g) => !g.isStandingBase && g.title === 'Guides')).toBe(true);
  });

  it('3. dissolveSubgroupUp removes subgroup wrapper keeping tabs in parent category & undoes cleanly', async () => {
    createChromeMock([makeTab(10, 'https://a.com', { index: 0 }), makeTab(11, 'https://b.com', { index: 1 })]);
    await replaceVirtualTree(makeSeedTree(1, { '10': ['shopping', 'sub-1'], '11': ['shopping', 'sub-1'] }, {
      'sub-1': { subgroupId: 'sub-1', parentCategoryKey: 'shopping', title: 'OLED Monitors', collapsed: false, createdAt: '2026-12-28T00:00:00.000Z', origin: 'ai' },
    }));

    expect(await dissolveSubgroupUp(1, 'sub-1')).toEqual({ movedTabs: 2, parentLabel: 'Shopping' });
    let tree = await getVirtualTree();
    expect(tree.windows['1']!.subgroups['sub-1']).toBeUndefined();
    expect(tree.windows['1']!.assignments['10']?.subgroupId).toBeNull();

    await undoLastAction();
    tree = await getVirtualTree();
    expect(tree.windows['1']!.subgroups['sub-1']?.title).toBe('OLED Monitors');
    expect(tree.windows['1']!.assignments['10']?.subgroupId).toBe('sub-1');
  });

  it('4. renameSubgroup trims, strips parent prefix, enforces 2-36 chars, rejects 1-char names', async () => {
    createChromeMock([makeTab(10, 'https://a.com')]);
    await replaceVirtualTree(makeSeedTree(1, { '10': ['shopping', 'sub-1'] }, {
      'sub-1': { subgroupId: 'sub-1', parentCategoryKey: 'shopping', title: 'Old Name', collapsed: false, createdAt: '2026-12-28T00:00:00.000Z', origin: 'user' },
    }));

    const renamed = await renameSubgroup(1, 'sub-1', '  Shopping -  Solar Kits Extra Long Title Beyond Thirty Six Chars  ');
    expect(renamed.title.length).toBeGreaterThanOrEqual(2);
    expect(renamed.title.length).toBeLessThanOrEqual(36);
    expect(renamed.title.startsWith('Solar Kits')).toBe(true);

    await expect(renameSubgroup(1, 'sub-1', ' X ')).rejects.toThrow(/at least 2 characters/i);
    await expect(renameSubgroup(1, 'sub-1', 'Shopping - A')).rejects.toThrow(/at least 2 characters/i);
  });

  it('5. moveTabToTarget moves tab to Category/Subgroup and back to Ungrouped (detachedTabIds)', async () => {
    createChromeMock([makeTab(10, 'https://a.com')]);
    await replaceVirtualTree(makeSeedTree(1, {}, {
      'sub-1': { subgroupId: 'sub-1', parentCategoryKey: 'research', title: 'Docs', collapsed: false, createdAt: '2026-12-28T00:00:00.000Z', origin: 'user' },
    }));

    await moveTabToTarget(1, 10, 'research', 'sub-1');
    let tree = await getVirtualTree();
    expect(tree.windows['1']!.assignments['10']).toMatchObject({ categoryKey: 'research', subgroupId: 'sub-1' });
    expect(tree.detachedTabIds).not.toContain(10);

    await moveTabToTarget(1, 10, null, null);
    tree = await getVirtualTree();
    expect(tree.windows['1']!.assignments['10']).toBeUndefined();
    expect(tree.detachedTabIds).toContain(10);
  });

  it('6. closeVirtualGroup + undoLastAction protects pinned/audible/protected, uses 5-step Undo ring, reopens into fallback window', async () => {
    const mock = createChromeMock([
      makeTab(10, 'https://a.com/1', { index: 0 }),
      makeTab(11, 'https://b.com/2', { index: 1 }),
      makeTab(12, 'https://c.com/pinned', { index: 2, pinned: true }),
      makeTab(13, 'https://router.lan/ui', { index: 3 }),
      makeTab(20, 'https://other.com', { windowId: 2, index: 0 }),
    ], [2, 1]);
    for (let i = 0; i < UNDO_STACK_MAX; i += 1) {
      await pushUndoSnapshot({ kind: 'wave2-move', createdAt: `2026-12-28T00:0${i}:00.000Z`, tabs: [], previousProvenance: {} });
    }
    await replaceVirtualTree(makeSeedTree(1, { '10': ['shopping', 'sub-1'], '11': ['shopping', 'sub-1'], '12': ['shopping', 'sub-1'], '13': ['shopping', 'sub-1'] }, {
      'sub-1': { subgroupId: 'sub-1', parentCategoryKey: 'shopping', title: '12V Solar Kits', collapsed: false, createdAt: '2026-12-28T00:00:00.000Z', origin: 'ai' },
    }));

    const closeRes = await closeVirtualGroup(1, 'shopping', 'sub-1');
    expect(closeRes.closedCount).toBe(2);
    expect(closeRes.skippedProtected).toBe(2);
    expect([mock.tabsMap.has(10), mock.tabsMap.has(12), mock.tabsMap.has(13)]).toEqual([false, true, true]);
    const stack = await peekUndoStack();
    expect(stack).toHaveLength(UNDO_STACK_MAX);
    expect(stack.at(-1)?.kind).toBe('wave2-close-group');

    mock.windowsMap.delete(1);
    const undoRes = await undoLastAction();
    expect(undoRes.restoredTabs).toBe(2);
    expect(mock.chromeObj.tabs.create).toHaveBeenCalledTimes(2);
    const win2 = (await getVirtualTree()).windows['2']!;
    expect(Object.values(win2.assignments)).toHaveLength(2);
    expect(Object.values(win2.assignments).every((a) => a.categoryKey === 'shopping' && a.subgroupId === 'sub-1')).toBe(true);
    expect(win2.subgroups['sub-1']?.title).toBe('12V Solar Kits');
  });

  it('7. saveAndCloseVirtualGroup + undoLastAction saves bookmarks under TMTO Saved and deletes them via removeTree on Undo', async () => {
    const mock = createChromeMock([makeTab(10, 'https://solar.com/1', { index: 0 }), makeTab(11, 'https://solar.com/2', { index: 1 })]);
    await replaceVirtualTree(makeSeedTree(1, { '10': ['shopping', 'sub-1'], '11': ['shopping', 'sub-1'] }, {
      'sub-1': { subgroupId: 'sub-1', parentCategoryKey: 'shopping', title: '12V Solar Kits', collapsed: false, createdAt: '2026-12-28T00:00:00.000Z', origin: 'ai' },
    }));

    const res = await saveAndCloseVirtualGroup(1, 'shopping', 'sub-1');
    expect(res.closedCount).toBe(2);
    const folderId = res.bookmarkFolderIds![0]!;
    expect(mock.bmNodes.get(folderId)?.title).toBe('12V Solar Kits');
    expect(Array.from(mock.bmNodes.values()).find((n) => n.title === 'TMTO Saved')?.parentId).toBe('2');

    const undoRes = await undoLastAction();
    expect(undoRes).toMatchObject({ restoredTabs: 2, removedBookmarkFolders: 1 });
    expect(mock.chromeObj.bookmarks.removeTree).toHaveBeenCalledWith(folderId);
    expect(mock.bmNodes.has(folderId)).toBe(false);
  });

  it('8. pullTabsFromOtherWindow moves live tabs across windows via tabs.move with zero tabs.create and prunes source subgroup', async () => {
    const mock = createChromeMock([makeTab(10, 'https://a.com', { windowId: 1 }), makeTab(20, 'https://b.com', { windowId: 2 })], [1, 2]);
    const tree = makeSeedTree(1, { '10': ['research', null] });
    tree.windows['2'] = makeSeedTree(2, { '20': ['research', 'src-sub'] }, {
      'src-sub': { subgroupId: 'src-sub', parentCategoryKey: 'research', title: 'Source Sub', collapsed: false, createdAt: '2026-12-28T00:00:00.000Z', origin: 'user' },
    }).windows['2']!;
    await replaceVirtualTree(tree);

    const res = await pullTabsFromOtherWindow([20], 1, 'research', null);
    expect(res.movedCount).toBe(1);
    expect(mock.chromeObj.tabs.move).toHaveBeenCalledWith([20], { windowId: 1, index: -1 });
    expect(mock.chromeObj.tabs.create).not.toHaveBeenCalled();
    const next = await getVirtualTree();
    expect(next.windows['1']?.assignments['20']?.categoryKey).toBe('research');
    expect(next.windows['2']?.assignments['20']).toBeUndefined();
    expect(next.windows['2']?.subgroups['src-sub']).toBeUndefined();
  });

  it('9. openTabsFromOtherDevice creates local copies without mutating remote device sync keys and creates subgroup for >= 2 shared titles', async () => {
    const mock = createChromeMock([makeTab(10, 'https://local.com')]);
    await mock.sync.set({
      [`${STORAGE_KEYS.sync.devicePrefix}remote-1:meta`]: { schemaVersion: 1, deviceId: 'remote-1', deviceLabel: 'Laptop', updatedAt: '2026-12-28T00:00:00.000Z', chunkCount: 1, tabCount: 3 },
      [`${STORAGE_KEYS.sync.devicePrefix}remote-1:c0`]: [
        { c: 'shopping', s: 'OLED Monitors', t: 'LG OLED', u: 'https://lg.com/oled' },
        { c: 'shopping', s: 'OLED Monitors', t: 'Sony OLED', u: 'https://sony.com/oled' },
        { c: 'shopping', s: null, t: 'HDMI Cable', u: 'https://cables.com/hdmi' },
      ],
    });
    const beforeSync = structuredClone(Array.from(mock.sync.store.entries()));

    const res = await openTabsFromOtherDevice([
      { title: 'LG OLED', url: 'https://lg.com/oled', subgroupTitle: 'OLED Monitors' },
      { title: 'Sony OLED', url: 'https://sony.com/oled', subgroupTitle: 'OLED Monitors' },
      { title: 'HDMI Cable', url: 'https://cables.com/hdmi', subgroupTitle: null },
    ], 1, 'shopping');

    expect(res).toEqual({ openedCount: 3, createdSubgroupTitle: 'OLED Monitors' });
    expect(mock.chromeObj.tabs.create).toHaveBeenCalledTimes(3);
    expect(Array.from(mock.sync.store.entries())).toEqual(beforeSync);
    expect(Object.values((await getVirtualTree()).windows['1']!.subgroups).map((s) => s.title)).toEqual(['OLED Monitors']);
  });

  it('10. restoreBookmarkItemToTree keeps folder intact; restoreAndClearBookmarkBundle clears full vs preserves partial', async () => {
    const mock = createChromeMock([]);
    const root = await mock.chromeObj.bookmarks.create({ parentId: '2', title: 'TMTO Saved' });
    const cat = await mock.chromeObj.bookmarks.create({ parentId: root.id, title: 'Shopping' });
    const bPartial = await mock.chromeObj.bookmarks.create({ parentId: cat.id, title: 'OLED Monitors (2026-12-28)' });
    const b1 = await mock.chromeObj.bookmarks.create({ parentId: bPartial.id, title: 'LG', url: 'https://lg.com/1' });
    const b2 = await mock.chromeObj.bookmarks.create({ parentId: bPartial.id, title: 'Asus', url: 'https://asus.com/2' });

    expect(await restoreBookmarkItemToTree(b1.id, 1, 'shopping')).toEqual({ openedCount: 1, createdSubgroupTitle: null, clearedFolder: false });
    expect(mock.bmNodes.has(bPartial.id)).toBe(true);

    expect(await restoreAndClearBookmarkBundle(bPartial.id, 1, 'shopping', [b1.id])).toEqual({ openedCount: 1, createdSubgroupTitle: null, clearedFolder: false });
    expect(mock.bmNodes.has(bPartial.id)).toBe(true);
    expect(mock.bmNodes.has(b2.id)).toBe(true);

    const bFull = await mock.chromeObj.bookmarks.create({ parentId: cat.id, title: '12V Solar Kits (2026-12-28)' });
    await mock.chromeObj.bookmarks.create({ parentId: bFull.id, title: 'Panel', url: 'https://solar.com/p' });
    await mock.chromeObj.bookmarks.create({ parentId: bFull.id, title: 'Battery', url: 'https://solar.com/b' });
    expect(await restoreAndClearBookmarkBundle(bFull.id, 1, 'shopping')).toEqual({ openedCount: 2, createdSubgroupTitle: '12V Solar Kits', clearedFolder: true });
    expect(mock.bmNodes.has(bFull.id)).toBe(false);
  });

  it('11. ungroupNativeStrip ungroups legacy native groups and openLooseTab marks guard + detachedTabIds', async () => {
    const mock = createChromeMock([makeTab(10, 'https://a.com', { groupId: 77 }), makeTab(11, 'https://b.com', { groupId: 77 }), makeTab(12, 'https://c.com')]);

    expect(await ungroupNativeStrip(1)).toEqual({ ungroupedCount: 2 });
    expect(mock.chromeObj.tabs.ungroup).toHaveBeenCalledWith([10, 11]);
    expect(mock.tabsMap.get(10)?.groupId).toBe(-1);

    const newTabId = await openLooseTab(1);
    expect(typeof newTabId).toBe('number');
    expect(mock.session.store.get(STORAGE_KEYS.session.looseTabWindow)).toMatchObject({ windowId: 1 });
    expect((await getVirtualTree()).detachedTabIds).toContain(newTabId);
  });
});

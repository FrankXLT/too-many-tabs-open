import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS, UNDO_STACK_MAX } from '../src/config/constants';
import { handleBackgroundMessage } from '../src/grouping/backgroundRunner';
import { reorderCategories, reorderSubgroup } from '../src/grouping/reorderOps';
import { undoLastAction } from '../src/grouping/undoReopen';
import type { VirtualSubgroup, VirtualTreeState } from '../src/models/types';
import { getTaxonomy, peekUndoStack, pushUndoSnapshot } from '../src/storage/localStore';
import { compareSubgroups, getVirtualTree, replaceVirtualTree } from '../src/storage/virtualTreeStore';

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

function createChromeMock(initialTabs: chrome.tabs.Tab[] = [], windowIds: number[] = [1]) {
  const tabsMap = new Map<number, chrome.tabs.Tab>(initialTabs.map((t) => [t.id!, structuredClone(t)]));
  const windowsMap = new Map<number, chrome.windows.Window>(
    windowIds.map((id, i) => [id, { id, focused: i === 0, incognito: false, alwaysOnTop: false, type: 'normal' }]),
  );
  const [local, session, sync] = [createMemoryArea(), createMemoryArea(), createMemoryArea()];
  const reindex = (winId: number) => {
    Array.from(tabsMap.values()).filter((t) => t.windowId === winId).sort((a, b) => a.index - b.index)
      .forEach((t, i) => { t.index = i; });
  };
  const tabs = {
    query: vi.fn(async (info: chrome.tabs.QueryInfo) => {
      const focused = Array.from(windowsMap.values()).find((w) => w.focused)?.id ?? 1;
      return Array.from(tabsMap.values())
        .filter((t) => (typeof info.windowId === 'number' ? t.windowId === info.windowId : info.currentWindow ? t.windowId === focused : true))
        .sort((a, b) => a.windowId - b.windowId || a.index - b.index)
        .map((t) => structuredClone(t));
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
    group: vi.fn(async () => 999),
  };
  const windows = {
    get: vi.fn(async (id: number) => {
      const w = windowsMap.get(id);
      if (!w) throw new Error(`Window ${id} closed`);
      return structuredClone(w);
    }),
    getLastFocused: vi.fn(async () => structuredClone(Array.from(windowsMap.values())[0]!)),
    getAll: vi.fn(async () => Array.from(windowsMap.values()).map((w) => structuredClone(w))),
  };
  const alarms = { create: vi.fn(async () => undefined) };
  const chromeObj = { tabs, windows, alarms, storage: { local, session, sync } };
  vi.stubGlobal('chrome', chromeObj);
  return { chromeObj, tabsMap, local, session, sync, alarms };
}

function makeSubgroup(
  subgroupId: string, parentCategoryKey: string, title: string, overrides: Partial<VirtualSubgroup> = {},
): VirtualSubgroup {
  return {
    subgroupId, parentCategoryKey, title, collapsed: false,
    createdAt: '2026-12-28T00:00:00.000Z', origin: 'ai', ...overrides,
  };
}

function makeSeedTree(
  winId: number,
  assignments: Record<string, [string, string | null]>,
  subgroups: Record<string, VirtualSubgroup> = {},
): VirtualTreeState {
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

const stripOrder = (tabsMap: Map<number, chrome.tabs.Tab>) =>
  Array.from(tabsMap.values()).sort((a, b) => a.index - b.index).map((t) => t.id);

describe('reorderOps & backgroundRunner reorder messages', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  describe('reorderCategories', () => {
    it('updates taxonomy order, preserves unknown envelope/category fields, and appends omitted categories in prior relative order', async () => {
      const mock = createChromeMock([makeTab(1, 'https://example.com', { index: 0 })]);
      const base = await getTaxonomy();
      const seeded = {
        ...base,
        customEnvelopeMeta: { flag: true, nested: { tag: 'keep-me' } },
        categories: base.categories.map((c) => (
          c.categoryKey === 'shopping' || c.categoryKey === 'inbox'
            ? { ...c, customCategoryTag: `meta-${c.categoryKey}` }
            : c
        )),
      };
      mock.local.store.set(STORAGE_KEYS.local.taxonomy, seeded);

      const res = await reorderCategories(1, ['entertainment', 'shopping']);
      expect(res).toEqual({
        moved: true,
        order: ['entertainment', 'shopping', 'productivity', 'inbox', 'social', 'finance', 'research', 'news', 'travel'],
      });

      const saved = await getTaxonomy() as unknown as Record<string, unknown> & Awaited<ReturnType<typeof getTaxonomy>>;
      expect(saved.categories.map((c) => c.categoryKey)).toEqual(res.order);
      expect(saved.customEnvelopeMeta).toEqual({ flag: true, nested: { tag: 'keep-me' } });
      const byKey = new Map(saved.categories.map((c) => [c.categoryKey, c as unknown as Record<string, unknown>]));
      expect(byKey.get('shopping')?.customCategoryTag).toBe('meta-shopping');
      expect(byKey.get('inbox')?.customCategoryTag).toBe('meta-inbox');
    });

    it('contiguously reorders non-protected tabs in windowId while leaving pinned and protected tabs untouched', async () => {
      const mock = createChromeMock([
        makeTab(1, 'https://pin.example.com', { index: 0, pinned: true }),
        makeTab(2, 'https://loose.example.com', { index: 1 }),
        makeTab(3, 'https://docs.google.com', { index: 2 }),
        makeTab(4, 'https://music.example.com', { index: 3, audible: true }),
        makeTab(5, 'https://amazon.com/dp/1', { index: 4 }),
        makeTab(6, 'https://router.lan/admin', { index: 5 }),
        makeTab(7, 'https://mail.example.com', { index: 6 }),
        makeTab(8, 'https://reddit.com/r/ts', { index: 7 }),
      ]);
      await replaceVirtualTree(makeSeedTree(1, {
        '3': ['productivity', null],
        '5': ['shopping', null],
        '6': ['inbox', null],
        '7': ['inbox', null],
        '8': ['social', null],
      }));

      const res = await reorderCategories(1, ['shopping', 'inbox', 'productivity']);
      expect(res.moved).toBe(true);
      expect(mock.chromeObj.tabs.group).not.toHaveBeenCalled();
      expect(mock.chromeObj.tabs.move).toHaveBeenCalledTimes(1);
      expect(mock.chromeObj.tabs.move).toHaveBeenCalledWith([2, 5, 7, 3, 8], { index: 1 });
      expect(stripOrder(mock.tabsMap)).toEqual([1, 2, 5, 7, 3, 8, 4, 6]);
    });

    it('pushes a 5-step Undo snapshot with previousCategoryOrder and undoLastAction restores category order and tab strip', async () => {
      const mock = createChromeMock([
        makeTab(1, 'https://pin.example.com', { index: 0, pinned: true }),
        makeTab(2, 'https://docs.google.com', { index: 1 }),
        makeTab(3, 'https://amazon.com', { index: 2 }),
        makeTab(4, 'https://video.example.com', { index: 3 }),
      ]);
      for (let i = 0; i < UNDO_STACK_MAX; i += 1) {
        await pushUndoSnapshot({ kind: 'wave2-move', createdAt: `2026-12-28T00:0${i}:00.000Z`, tabs: [], previousProvenance: {} });
      }
      const prevOrder = (await getTaxonomy()).categories.map((c) => c.categoryKey);
      await replaceVirtualTree(makeSeedTree(1, {
        '2': ['productivity', null],
        '3': ['shopping', null],
        '4': ['entertainment', null],
      }));

      await reorderCategories(1, ['entertainment', 'shopping', 'productivity']);
      expect(stripOrder(mock.tabsMap)).toEqual([1, 4, 3, 2]);

      const stack = await peekUndoStack();
      expect(stack).toHaveLength(UNDO_STACK_MAX);
      expect(stack.at(-1)?.kind).toBe('wave2-move');
      expect(stack.at(-1)?.previousCategoryOrder).toEqual(prevOrder);

      const undoRes = await undoLastAction();
      expect(undoRes.remainingSteps).toBe(UNDO_STACK_MAX - 1);
      expect((await getTaxonomy()).categories.map((c) => c.categoryKey)).toEqual(prevOrder);
      expect(stripOrder(mock.tabsMap)).toEqual([1, 2, 3, 4]);
    });

    it('returns { moved: false } without pushing Undo or moving tabs when order is unchanged', async () => {
      const mock = createChromeMock([makeTab(1, 'https://docs.google.com', { index: 0 })]);
      const prevOrder = (await getTaxonomy()).categories.map((c) => c.categoryKey);

      const res = await reorderCategories(1, ['productivity', 'inbox']);
      expect(res).toEqual({ moved: false, order: prevOrder });
      expect(await peekUndoStack()).toHaveLength(0);
      expect(mock.chromeObj.tabs.move).not.toHaveBeenCalled();
    });

    it('rejects invalid windowId, empty array, duplicate or blank category keys via handleBackgroundMessage', async () => {
      createChromeMock([makeTab(1, 'https://docs.google.com', { index: 0 })]);

      expect(await handleBackgroundMessage({ type: 'tmto:reorderCategories', windowId: -1, orderedCategoryKeys: ['shopping'] })).toMatchObject({ ok: false });
      expect(await handleBackgroundMessage({ type: 'tmto:reorderCategories', windowId: 1.5, orderedCategoryKeys: ['shopping'] })).toMatchObject({ ok: false });
      expect(await handleBackgroundMessage({ type: 'tmto:reorderCategories', windowId: 1, orderedCategoryKeys: [] })).toMatchObject({ ok: false });
      expect(await handleBackgroundMessage({ type: 'tmto:reorderCategories', windowId: 1, orderedCategoryKeys: ['shopping', 'shopping'] })).toMatchObject({ ok: false });
      expect(await handleBackgroundMessage({ type: 'tmto:reorderCategories', windowId: 1, orderedCategoryKeys: ['shopping', ' shopping '] })).toMatchObject({ ok: false });
      expect(await handleBackgroundMessage({ type: 'tmto:reorderCategories', windowId: 1, orderedCategoryKeys: ['shopping', '   '] })).toMatchObject({ ok: false });

      const valid = await handleBackgroundMessage({ type: 'tmto:reorderCategories', windowId: 1, orderedCategoryKeys: ['shopping', 'productivity'] });
      expect(valid.ok).toBe(true);
      expect((valid as { ok: true; data: { moved: boolean; order: string[] } }).data.moved).toBe(true);
      expect((valid as { ok: true; data: { moved: boolean; order: string[] } }).data.order.slice(0, 2)).toEqual(['shopping', 'productivity']);
    });
  });

  describe('reorderSubgroup', () => {
    it('intra-category reorder updates sortOrder, reorders tabs inside category slice, and undoLastAction reverses both', async () => {
      const mock = createChromeMock([
        makeTab(10, 'https://docs.google.com', { index: 0 }),
        makeTab(11, 'https://shop.example.com/a', { index: 1 }),
        makeTab(12, 'https://shop.example.com/b1', { index: 2 }),
        makeTab(13, 'https://shop.example.com/b2', { index: 3 }),
        makeTab(14, 'https://shop.example.com/c', { index: 4 }),
        makeTab(15, 'https://video.example.com', { index: 5 }),
      ]);
      await replaceVirtualTree(makeSeedTree(1, {
        '10': ['productivity', null],
        '11': ['shopping', 'sub-a'],
        '12': ['shopping', 'sub-b'],
        '13': ['shopping', 'sub-b'],
        '14': ['shopping', 'sub-c'],
        '15': ['media', null],
      }, {
        'sub-a': makeSubgroup('sub-a', 'shopping', 'Alpha', { sortOrder: 0 }),
        'sub-b': makeSubgroup('sub-b', 'shopping', 'Beta', { sortOrder: 1 }),
        'sub-c': makeSubgroup('sub-c', 'shopping', 'Gamma', { sortOrder: 2 }),
      }));

      const res = await reorderSubgroup(1, 'sub-c', 'shopping', 0);
      expect(res).toEqual({ moved: true, parentCategoryKey: 'shopping' });
      expect(stripOrder(mock.tabsMap)).toEqual([10, 14, 11, 12, 13, 15]);

      const afterSubs = (await getVirtualTree()).windows['1']!.subgroups;
      expect([afterSubs['sub-c']?.sortOrder, afterSubs['sub-a']?.sortOrder, afterSubs['sub-b']?.sortOrder]).toEqual([0, 1, 2]);
      expect((await peekUndoStack()).at(-1)?.kind).toBe('wave2-move');

      await undoLastAction();
      const restoredSubs = (await getVirtualTree()).windows['1']!.subgroups;
      expect([restoredSubs['sub-a']?.sortOrder, restoredSubs['sub-b']?.sortOrder, restoredSubs['sub-c']?.sortOrder]).toEqual([0, 1, 2]);
      expect(stripOrder(mock.tabsMap)).toEqual([10, 11, 12, 13, 14, 15]);
    });

    it('cross-category re-parenting updates parentCategoryKey and tab categoryKey, re-indexes both categories, reorders tabs, and undoes cleanly', async () => {
      const mock = createChromeMock([
        makeTab(10, 'https://prod.example.com/0', { index: 0 }),
        makeTab(11, 'https://prod.example.com/1', { index: 1 }),
        makeTab(12, 'https://shop.example.com/0', { index: 2 }),
        makeTab(13, 'https://shop.example.com/1a', { index: 3 }),
        makeTab(14, 'https://shop.example.com/1b', { index: 4 }),
        makeTab(15, 'https://shop.example.com/2', { index: 5 }),
      ]);
      await replaceVirtualTree(makeSeedTree(1, {
        '10': ['productivity', 'sub-p0'],
        '11': ['productivity', 'sub-p1'],
        '12': ['shopping', 'sub-s0'],
        '13': ['shopping', 'sub-s1'],
        '14': ['shopping', 'sub-s1'],
        '15': ['shopping', 'sub-s2'],
      }, {
        'sub-p0': makeSubgroup('sub-p0', 'productivity', 'Prod 0', { sortOrder: 0 }),
        'sub-p1': makeSubgroup('sub-p1', 'productivity', 'Prod 1', { sortOrder: 1 }),
        'sub-s0': makeSubgroup('sub-s0', 'shopping', 'Shop 0', { sortOrder: 0 }),
        'sub-s1': makeSubgroup('sub-s1', 'shopping', 'Shop 1', { sortOrder: 1 }),
        'sub-s2': makeSubgroup('sub-s2', 'shopping', 'Shop 2', { sortOrder: 2 }),
      }));

      const res = await reorderSubgroup(1, 'sub-s1', 'productivity', 1);
      expect(res).toEqual({ moved: true, parentCategoryKey: 'productivity' });
      expect(stripOrder(mock.tabsMap)).toEqual([10, 13, 14, 11, 12, 15]);

      const winAfter = (await getVirtualTree()).windows['1']!;
      expect(winAfter.subgroups['sub-s1']?.parentCategoryKey).toBe('productivity');
      expect([winAfter.assignments['13']?.categoryKey, winAfter.assignments['14']?.categoryKey]).toEqual(['productivity', 'productivity']);
      expect([winAfter.assignments['12']?.categoryKey, winAfter.assignments['15']?.categoryKey]).toEqual(['shopping', 'shopping']);
      expect([winAfter.subgroups['sub-p0']?.sortOrder, winAfter.subgroups['sub-s1']?.sortOrder, winAfter.subgroups['sub-p1']?.sortOrder]).toEqual([0, 1, 2]);
      expect([winAfter.subgroups['sub-s0']?.sortOrder, winAfter.subgroups['sub-s2']?.sortOrder]).toEqual([0, 1]);

      await undoLastAction();
      const winRestored = (await getVirtualTree()).windows['1']!;
      expect(winRestored.subgroups['sub-s1']?.parentCategoryKey).toBe('shopping');
      expect([winRestored.assignments['13']?.categoryKey, winRestored.assignments['14']?.categoryKey]).toEqual(['shopping', 'shopping']);
      expect([winRestored.subgroups['sub-p0']?.sortOrder, winRestored.subgroups['sub-p1']?.sortOrder]).toEqual([0, 1]);
      expect([winRestored.subgroups['sub-s0']?.sortOrder, winRestored.subgroups['sub-s1']?.sortOrder, winRestored.subgroups['sub-s2']?.sortOrder]).toEqual([0, 1, 2]);
      expect(stripOrder(mock.tabsMap)).toEqual([10, 11, 12, 13, 14, 15]);
    });

    it('returns { moved: false } without pushing Undo when same category and same effective index', async () => {
      const mock = createChromeMock([
        makeTab(11, 'https://shop.example.com/a', { index: 0 }),
        makeTab(12, 'https://shop.example.com/b', { index: 1 }),
      ]);
      await replaceVirtualTree(makeSeedTree(1, {
        '11': ['shopping', 'sub-a'],
        '12': ['shopping', 'sub-b'],
      }, {
        'sub-a': makeSubgroup('sub-a', 'shopping', 'Alpha', { sortOrder: 0 }),
        'sub-b': makeSubgroup('sub-b', 'shopping', 'Beta', { sortOrder: 1 }),
      }));

      expect(await reorderSubgroup(1, 'sub-a', 'shopping', 0)).toEqual({ moved: false, parentCategoryKey: 'shopping' });
      expect(await reorderSubgroup(1, 'sub-b', 'shopping', 99)).toEqual({ moved: false, parentCategoryKey: 'shopping' });
      expect(await peekUndoStack()).toHaveLength(0);
      expect(mock.chromeObj.tabs.move).not.toHaveBeenCalled();
    });

    it('rejects missing subgroup, unknown target category, or negative targetIndex via handleBackgroundMessage', async () => {
      createChromeMock([makeTab(11, 'https://shop.example.com/a', { index: 0 })]);
      await replaceVirtualTree(makeSeedTree(1, { '11': ['shopping', 'sub-a'] }, {
        'sub-a': makeSubgroup('sub-a', 'shopping', 'Alpha', { sortOrder: 0 }),
      }));

      expect(await handleBackgroundMessage({ type: 'tmto:reorderSubgroup', windowId: 1, subgroupId: 'sub-a', targetCategoryKey: 'shopping', targetIndex: -1 })).toMatchObject({ ok: false });
      expect(await handleBackgroundMessage({ type: 'tmto:reorderSubgroup', windowId: 1, subgroupId: 'missing', targetCategoryKey: 'shopping', targetIndex: 0 })).toEqual({ ok: false, error: 'Subgroup not found.' });
      expect(await handleBackgroundMessage({ type: 'tmto:reorderSubgroup', windowId: 1, subgroupId: 'sub-a', targetCategoryKey: 'nonexistent', targetIndex: 0 })).toEqual({ ok: false, error: 'Target category not found: nonexistent' });

      const valid = await handleBackgroundMessage({ type: 'tmto:reorderSubgroup', windowId: 1, subgroupId: 'sub-a', targetCategoryKey: 'productivity', targetIndex: 0 });
      expect(valid).toEqual({ ok: true, data: { moved: true, parentCategoryKey: 'productivity' } });
    });
  });

  describe('compareSubgroups & normalizeSubgroups sortOrder persistence', () => {
    it('compareSubgroups avoids NaN when both sortOrder are undefined and respects explicit sortOrder then createdAt/title', () => {
      const older = makeSubgroup('s1', 'shopping', 'Zebra', { createdAt: '2026-12-28T00:00:00.000Z' });
      const newer = makeSubgroup('s2', 'shopping', 'Alpha', { createdAt: '2026-12-28T00:01:00.000Z' });
      const sameTimeAlpha = makeSubgroup('s3', 'shopping', 'Alpha', { createdAt: '2026-12-28T00:00:00.000Z' });

      const diffBothUndefined = compareSubgroups(older, newer);
      expect(Number.isNaN(diffBothUndefined)).toBe(false);
      expect(diffBothUndefined).toBeLessThan(0);
      expect(compareSubgroups(sameTimeAlpha, older)).toBeLessThan(0);

      const orderedLate = makeSubgroup('s4', 'shopping', 'Explicit', { sortOrder: 0, createdAt: '2026-12-29T00:00:00.000Z' });
      const orderedTwo = makeSubgroup('s5', 'shopping', 'Explicit 2', { sortOrder: 2, createdAt: '2026-12-27T00:00:00.000Z' });
      const nanSort = makeSubgroup('s6', 'shopping', 'NaN Sort', { sortOrder: Number.NaN, createdAt: '2026-12-28T00:02:00.000Z' });

      expect(compareSubgroups(orderedLate, older)).toBeLessThan(0);
      expect(compareSubgroups(orderedLate, orderedTwo)).toBeLessThan(0);
      expect(Number.isNaN(compareSubgroups(nanSort, newer))).toBe(false);
      expect([older, orderedTwo, nanSort, orderedLate].sort(compareSubgroups).map((s) => s.subgroupId)).toEqual(['s4', 's5', 's1', 's6']);
    });

    it('normalizeSubgroups persists valid non-negative integer sortOrder and strips invalid values', async () => {
      const mock = createChromeMock();
      mock.session.store.set(STORAGE_KEYS.session.virtualTree, {
        schemaVersion: 1,
        detachedTabIds: [],
        windows: {
          '1': {
            windowId: 1,
            collapsedCategories: [],
            updatedAt: '2026-12-28T00:00:00.000Z',
            assignments: {},
            subgroups: {
              zero: { ...makeSubgroup('zero', 'shopping', 'Zero'), sortOrder: 0 },
              three: { ...makeSubgroup('three', 'shopping', 'Three'), sortOrder: 3 },
              unset: makeSubgroup('unset', 'shopping', 'Unset'),
              neg: { ...makeSubgroup('neg', 'shopping', 'Neg'), sortOrder: -1 },
              frac: { ...makeSubgroup('frac', 'shopping', 'Frac'), sortOrder: 1.5 },
              str: { ...makeSubgroup('str', 'shopping', 'Str'), sortOrder: '2' },
            },
          },
        },
      });

      const readTree = await getVirtualTree();
      const subs = readTree.windows['1']!.subgroups;
      expect(subs.zero?.sortOrder).toBe(0);
      expect(subs.three?.sortOrder).toBe(3);
      expect(subs.unset?.sortOrder).toBeUndefined();
      expect(subs.neg?.sortOrder).toBeUndefined();
      expect(subs.frac?.sortOrder).toBeUndefined();
      expect(subs.str?.sortOrder).toBeUndefined();

      const roundTripped = await replaceVirtualTree(readTree);
      expect(roundTripped.windows['1']!.subgroups.zero?.sortOrder).toBe(0);
      expect(roundTripped.windows['1']!.subgroups.three?.sortOrder).toBe(3);
      expect(roundTripped.windows['1']!.subgroups.unset?.sortOrder).toBeUndefined();
    });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOOSE_TAB_GUARD_TTL_MS, SCHEMA_VERSION, STORAGE_KEYS } from '../src/config/constants';
import type { VirtualSubgroup, VirtualTabAssignment, VirtualTreeState } from '../src/models/types';
import {
  cloneVirtualTree,
  computeContiguousTabOrder,
  consumeExpectLooseTab,
  createEmptyVirtualTree,
  getVirtualTree,
  markExpectLooseTab,
  normalizeSubgroupTitle,
  reconcileTreeWithTabs,
  recordOpenerInheritance,
  removeTabFromTree,
  replaceVirtualTree,
  toggleCategoryCollapsed,
  toggleSubgroupCollapsed,
} from '../src/storage/virtualTreeStore';

let sessionStore: Record<string, unknown>;
let setSpy: ReturnType<typeof vi.fn>;
let removeSpy: ReturnType<typeof vi.fn>;

function createChromeSessionMock() {
  sessionStore = {};
  setSpy = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(sessionStore, items);
  });
  removeSpy = vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) delete sessionStore[key];
  });
  const get = vi.fn(async (keys?: string | string[] | null) => {
    if (typeof keys === 'string') return keys in sessionStore ? { [keys]: sessionStore[keys] } : {};
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) if (k in sessionStore) out[k] = sessionStore[k];
      return out;
    }
    return { ...sessionStore };
  });
  return { storage: { session: { get, set: setSpy, remove: removeSpy } } };
}

function makeSubgroup(overrides: Partial<VirtualSubgroup> = {}): VirtualSubgroup {
  return {
    subgroupId: 'sub-1',
    parentCategoryKey: 'work',
    title: 'Sprint Docs',
    collapsed: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    origin: 'ai',
    ...overrides,
  };
}

function makeAssignment(overrides: Partial<VirtualTabAssignment> = {}): VirtualTabAssignment {
  return {
    tabId: 10,
    windowId: 1,
    categoryKey: 'work',
    subgroupId: null,
    assignedBy: 'rule',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeTreeWithWindow(
  windowId: number,
  subgroups: VirtualSubgroup[] = [],
  assignments: VirtualTabAssignment[] = [],
): VirtualTreeState {
  const tree = createEmptyVirtualTree();
  tree.windows[String(windowId)] = {
    windowId,
    subgroups: Object.fromEntries(subgroups.map((s) => [s.subgroupId, s])),
    collapsedCategories: [],
    assignments: Object.fromEntries(assignments.map((a) => [String(a.tabId), a])),
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  return tree;
}

describe('virtualTreeStore', () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', createChromeSessionMock());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('tree creation, cloning, and storage normalization', () => {
    it('creates an empty tree with current schemaVersion', () => {
      expect(createEmptyVirtualTree()).toEqual({
        schemaVersion: SCHEMA_VERSION,
        windows: {},
        detachedTabIds: [],
      });
    });

    it('deep clones windows, subgroups, assignments, and detachedTabIds', () => {
      const original = makeTreeWithWindow(1, [makeSubgroup()], [makeAssignment({ subgroupId: 'sub-1' })]);
      original.windows['1']!.collapsedCategories.push('work');
      original.detachedTabIds.push(99);

      const copy = cloneVirtualTree(original);
      copy.windows['1']!.subgroups['sub-1']!.title = 'Mutated';
      copy.windows['1']!.assignments['10']!.categoryKey = 'other';
      copy.windows['1']!.collapsedCategories.push('news');
      copy.detachedTabIds.push(100);

      expect(original.windows['1']!.subgroups['sub-1']!.title).toBe('Sprint Docs');
      expect(original.windows['1']!.assignments['10']!.categoryKey).toBe('work');
      expect(original.windows['1']!.collapsedCategories).toEqual(['work']);
      expect(original.detachedTabIds).toEqual([99]);
    });

    it('handles missing and corrupt session storage gracefully in getVirtualTree', async () => {
      expect(await getVirtualTree()).toEqual(createEmptyVirtualTree());

      sessionStore[STORAGE_KEYS.session.virtualTree] = 'corrupt-string';
      expect(await getVirtualTree()).toEqual(createEmptyVirtualTree());

      sessionStore[STORAGE_KEYS.session.virtualTree] = {
        windows: {
          bad: 'not-an-object',
          '1': {
            windowId: 1,
            subgroups: { valid: makeSubgroup({ subgroupId: 'valid' }), bad: { title: 123 } },
            collapsedCategories: ['work', '', 42, 'work'],
            assignments: {
              '5': { tabId: 5, categoryKey: 'work', subgroupId: 'missing-sub', assignedBy: 'ai' },
              '-1': { tabId: -1, categoryKey: 'work', subgroupId: null, assignedBy: 'ai' },
            },
          },
        },
        detachedTabIds: [7, -2, 'x', 7, 12],
      };

      const tree = await getVirtualTree();
      expect(tree.detachedTabIds).toEqual([7, 12]);
      expect(tree.windows['bad']).toBeUndefined();
      expect(tree.windows['1']!.collapsedCategories).toEqual(['work']);
      expect(Object.keys(tree.windows['1']!.subgroups)).toEqual(['valid']);
      expect(tree.windows['1']!.assignments['5']?.subgroupId).toBeNull();
      expect(tree.windows['1']!.assignments['-1']).toBeUndefined();
    });
  });

  describe('loose tab guard (markExpectLooseTab / consumeExpectLooseTab)', () => {
    it('matches windowId, preserves on mismatch, and clears on consume', async () => {
      await markExpectLooseTab(5);

      expect(await consumeExpectLooseTab(99)).toBe(false);
      expect(removeSpy).not.toHaveBeenCalled();

      expect(await consumeExpectLooseTab(5)).toBe(true);
      expect(removeSpy).toHaveBeenCalledWith(STORAGE_KEYS.session.looseTabWindow);
      expect(await consumeExpectLooseTab(5)).toBe(false);
    });

    it('ignores and clears expired loose-tab flags', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

      await markExpectLooseTab(5);
      vi.advanceTimersByTime(LOOSE_TAB_GUARD_TTL_MS + 1);

      expect(await consumeExpectLooseTab(5)).toBe(false);
      expect(removeSpy).toHaveBeenCalledWith(STORAGE_KEYS.session.looseTabWindow);
    });
  });

  describe('recordOpenerInheritance', () => {
    it('inherits categoryKey and subgroupId from same-window opener', async () => {
      await replaceVirtualTree(
        makeTreeWithWindow(1, [makeSubgroup({ subgroupId: 'sub-1' })], [makeAssignment({ tabId: 10, subgroupId: 'sub-1' })]),
      );

      const inherited = await recordOpenerInheritance({ id: 11, windowId: 1, openerTabId: 10 });
      expect(inherited).toMatchObject({
        tabId: 11,
        windowId: 1,
        categoryKey: 'work',
        subgroupId: 'sub-1',
        assignedBy: 'opener',
      });

      const saved = await getVirtualTree();
      expect(saved.windows['1']!.assignments['11']).toEqual(inherited);
    });

    it('inherits categoryKey and drops subgroupId when opener is in another window', async () => {
      await replaceVirtualTree(
        makeTreeWithWindow(1, [makeSubgroup({ subgroupId: 'sub-1' })], [makeAssignment({ tabId: 10, subgroupId: 'sub-1' })]),
      );

      const inherited = await recordOpenerInheritance({ id: 22, windowId: 2, openerTabId: 10 });
      expect(inherited).toMatchObject({
        tabId: 22,
        windowId: 2,
        categoryKey: 'work',
        subgroupId: null,
        assignedBy: 'opener',
      });
    });

    it('exits inheritance and records detachedTabIds when markExpectLooseTab is active', async () => {
      await replaceVirtualTree(
        makeTreeWithWindow(1, [makeSubgroup({ subgroupId: 'sub-1' })], [makeAssignment({ tabId: 10, subgroupId: 'sub-1' })]),
      );
      await markExpectLooseTab(1);

      const res = await recordOpenerInheritance({ id: 15, windowId: 1, openerTabId: 10 });
      expect(res).toBeNull();

      const saved = await getVirtualTree();
      expect(saved.detachedTabIds).toContain(15);
      expect(saved.windows['1']!.assignments['15']).toBeUndefined();
    });

    it('skips pinned tabs and tabs without an id', async () => {
      await replaceVirtualTree(makeTreeWithWindow(1, [], [makeAssignment({ tabId: 10 })]));

      expect(await recordOpenerInheritance({ id: 12, windowId: 1, openerTabId: 10, pinned: true })).toBeNull();
      expect(await recordOpenerInheritance({ windowId: 1, openerTabId: 10 })).toBeNull();

      const saved = await getVirtualTree();
      expect(Object.keys(saved.windows['1']!.assignments)).toEqual(['10']);
    });
  });

  describe('removeTabFromTree and collapse toggles', () => {
    it('deletes assignment and prunes emptied subgroups while retaining non-empty ones', async () => {
      await replaceVirtualTree(
        makeTreeWithWindow(
          1,
          [makeSubgroup({ subgroupId: 'sub-empty' }), makeSubgroup({ subgroupId: 'sub-keep' })],
          [
            makeAssignment({ tabId: 10, subgroupId: 'sub-empty' }),
            makeAssignment({ tabId: 20, subgroupId: 'sub-keep' }),
            makeAssignment({ tabId: 21, subgroupId: 'sub-keep' }),
          ],
        ),
      );

      await removeTabFromTree(10, 1);
      let tree = await getVirtualTree();
      expect(tree.windows['1']!.assignments['10']).toBeUndefined();
      expect(tree.windows['1']!.subgroups['sub-empty']).toBeUndefined();
      expect(tree.windows['1']!.subgroups['sub-keep']).toBeDefined();

      await removeTabFromTree(20, 1);
      tree = await getVirtualTree();
      expect(tree.windows['1']!.subgroups['sub-keep']).toBeDefined();
    });

    it('toggles category and subgroup collapsed state', async () => {
      await replaceVirtualTree(makeTreeWithWindow(1, [makeSubgroup({ subgroupId: 'sub-1', collapsed: false })], []));

      expect(await toggleCategoryCollapsed(1, 'work')).toBe(true);
      expect((await getVirtualTree()).windows['1']!.collapsedCategories).toEqual(['work']);
      expect(await toggleCategoryCollapsed(1, 'work')).toBe(false);
      expect((await getVirtualTree()).windows['1']!.collapsedCategories).toEqual([]);

      expect(await toggleSubgroupCollapsed(1, 'sub-1')).toBe(true);
      expect((await getVirtualTree()).windows['1']!.subgroups['sub-1']!.collapsed).toBe(true);
      expect(await toggleSubgroupCollapsed(1, 'sub-1')).toBe(false);
      expect(await toggleSubgroupCollapsed(1, 'missing')).toBe(false);
    });
  });

  describe('reconcileTreeWithTabs', () => {
    it('removes vanished tabs, cross-window moved tabs, empty subgroups, and vanished empty windows', async () => {
      const win1 = makeTreeWithWindow(
        1,
        [makeSubgroup({ subgroupId: 'sub-gone' }), makeSubgroup({ subgroupId: 'sub-stay' })],
        [
          makeAssignment({ tabId: 1, windowId: 1, subgroupId: 'sub-gone' }), // vanished
          makeAssignment({ tabId: 2, windowId: 1, subgroupId: 'sub-gone' }), // moved to window 2
          makeAssignment({ tabId: 3, windowId: 1, subgroupId: 'sub-stay' }), // stays in window 1
        ],
      );
      const win9 = makeTreeWithWindow(9, [makeSubgroup({ subgroupId: 'sub-9' })], [makeAssignment({ tabId: 90, windowId: 9, subgroupId: 'sub-9' })]);
      win1.windows['9'] = win9.windows['9']!;
      await replaceVirtualTree(win1);

      const reconciled = await reconcileTreeWithTabs([
        { id: 2, windowId: 2 },
        { id: 3, windowId: 1 },
      ]);

      expect(Object.keys(reconciled.windows['1']!.assignments)).toEqual(['3']);
      expect(Object.keys(reconciled.windows['1']!.subgroups)).toEqual(['sub-stay']);
      expect(reconciled.windows['9']).toBeUndefined();

      setSpy.mockClear();
      await reconcileTreeWithTabs([
        { id: 2, windowId: 2 },
        { id: 3, windowId: 1 },
      ]);
      expect(setSpy).not.toHaveBeenCalled();
    });
  });

  describe('computeContiguousTabOrder', () => {
    it('orders ungrouped first by index, then categories with direct tabs and subgroups by createdAt, excluding pinned', () => {
      const winState = makeTreeWithWindow(
        1,
        [
          makeSubgroup({ subgroupId: 's-late', parentCategoryKey: 'work', title: 'B', createdAt: '2026-01-02T00:00:00.000Z' }),
          makeSubgroup({ subgroupId: 's-early', parentCategoryKey: 'work', title: 'A', createdAt: '2026-01-01T00:00:00.000Z' }),
        ],
        [
          makeAssignment({ tabId: 10, categoryKey: 'play', subgroupId: null }),
          makeAssignment({ tabId: 20, categoryKey: 'work', subgroupId: 's-late' }),
          makeAssignment({ tabId: 30, categoryKey: 'work', subgroupId: null }),
          makeAssignment({ tabId: 40, categoryKey: 'work', subgroupId: 's-early' }),
        ],
      ).windows['1']!;

      const liveTabs = [
        { id: 1, pinned: true, index: 0 },
        { id: 10, pinned: false, index: 1 },
        { id: 50, pinned: false, index: 4 }, // ungrouped
        { id: 20, pinned: false, index: 3 },
        { id: 60, pinned: false, index: 2 }, // ungrouped
        { id: 30, pinned: false, index: 5 },
        { id: 40, pinned: false, index: 6 },
      ];

      expect(computeContiguousTabOrder(liveTabs, winState, ['work', 'play'])).toEqual([60, 50, 30, 40, 20, 10]);
    });
  });

  describe('normalizeSubgroupTitle', () => {
    it('strips case-insensitive parent prefix, collapses whitespace, clamps to 36 chars, and rejects < 2 chars', () => {
      expect(normalizeSubgroupTitle('work -   API   Docs  ', 'Work')).toBe('API Docs');
      expect(normalizeSubgroupTitle('  Other   Title  ', 'Work')).toBe('Other Title');
      expect(normalizeSubgroupTitle('A'.repeat(45))).toBe('A'.repeat(36));
      expect(normalizeSubgroupTitle('Work - X', 'work')).toBe('');
      expect(normalizeSubgroupTitle('   a   ')).toBe('');
    });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VirtualSubgroup, VirtualTabAssignment, VirtualTreeState } from '../src/models/types';
import { createEmptyVirtualTree, getVirtualTree } from '../src/storage/virtualTreeStore';
import {
  dismissClosedWindow,
  getWindowFingerprints,
  isReopenInProgress,
  listRecentlyClosedWindows,
  openTabFromClosedWindow,
  recordWindowClosed,
  reopenClosedWindow,
  saveWindowFingerprint,
  tryRehydrateWindow,
} from '../src/storage/windowPersistence';

let localStore: Record<string, unknown>;
let sessionStore: Record<string, unknown>;
let openWindows: Array<{ id: number; tabs?: chrome.tabs.Tab[] }>;
let tabsByWindow: Map<number, chrome.tabs.Tab[]>;
let nextWinId: number;
let nextTabId: number;
let createWindowImpl: (opts: chrome.windows.CreateData) => Promise<chrome.windows.Window>;
let createTabImpl: (opts: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab>;
let moveTabsSpy: ReturnType<typeof vi.fn>;
let updateTabSpy: ReturnType<typeof vi.fn>;

const cloneVal = <T>(v: T): T => structuredClone(v);

function makeStorageArea(backing: () => Record<string, unknown>) {
  return {
    get: vi.fn(async (keys?: string | string[] | null) => {
      const store = backing();
      if (typeof keys === 'string') return keys in store ? { [keys]: cloneVal(store[keys]) } : {};
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (k in store) out[k] = cloneVal(store[k]);
        return out;
      }
      return cloneVal(store);
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const store = backing();
      for (const [k, v] of Object.entries(items)) store[k] = cloneVal(v);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const store = backing();
      for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
    }),
  };
}

function makeTab(id: number, windowId: number, index: number, url: string, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id, windowId, index, url, title: `Tab ${id}`, active: false, highlighted: false,
    pinned: false, incognito: false, selected: false, discarded: false,
    autoDiscardable: true, groupId: -1, frozen: false, lastAccessed: 0, ...overrides,
  } as chrome.tabs.Tab;
}

function makeSubgroup(overrides: Partial<VirtualSubgroup> = {}): VirtualSubgroup {
  return {
    subgroupId: 'sg-orig-1',
    parentCategoryKey: 'productivity',
    title: 'Docs Sprint',
    collapsed: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    origin: 'ai',
    sortOrder: 2,
    ...overrides,
  };
}

function makeAssignment(tabId: number, windowId: number, categoryKey: string, subgroupId: string | null = null): VirtualTabAssignment {
  return { tabId, windowId, categoryKey, subgroupId, assignedBy: 'ai', updatedAt: '2026-12-01T00:00:00.000Z' };
}

function makeTree(windowId: number, subgroups: VirtualSubgroup[], assignments: VirtualTabAssignment[], collapsedCategories: string[] = []): VirtualTreeState {
  const tree = createEmptyVirtualTree();
  tree.windows[String(windowId)] = {
    windowId,
    subgroups: Object.fromEntries(subgroups.map((s) => [s.subgroupId, s])),
    collapsedCategories,
    assignments: Object.fromEntries(assignments.map((a) => [String(a.tabId), a])),
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  return tree;
}

function installChromeMock() {
  localStore = {};
  sessionStore = {};
  openWindows = [];
  tabsByWindow = new Map();
  nextWinId = 100;
  nextTabId = 1000;

  createWindowImpl = async (opts) => {
    const id = nextWinId++;
    const firstUrl = Array.isArray(opts.url) ? (opts.url[0] ?? '') : (opts.url ?? '');
    const tab = makeTab(nextTabId++, id, 0, firstUrl, { active: true });
    tabsByWindow.set(id, [tab]);
    openWindows.push({ id, tabs: [tab] });
    return { id, focused: Boolean(opts.focused), incognito: false, alwaysOnTop: false, tabs: [tab] } as chrome.windows.Window;
  };

  createTabImpl = async (opts) => {
    const windowId = opts.windowId ?? 1;
    const list = tabsByWindow.get(windowId) ?? [];
    const tab = makeTab(nextTabId++, windowId, list.length, opts.url ?? '', { pinned: Boolean(opts.pinned), active: Boolean(opts.active) });
    list.push(tab);
    tabsByWindow.set(windowId, list);
    return tab;
  };

  moveTabsSpy = vi.fn(async (tabIds: number | number[], props: chrome.tabs.MoveProperties) => {
    const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
    const list = tabsByWindow.get(props.windowId ?? 0);
    if (!list) return [];
    const moving = ids.map((id) => list.find((t) => t.id === id)).filter((t): t is chrome.tabs.Tab => Boolean(t));
    const rest = list.filter((t) => !ids.includes(t.id!));
    const insertAt = Math.max(0, Math.min(props.index, rest.length));
    const next = [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)].map((t, i) => ({ ...t, index: i }));
    tabsByWindow.set(props.windowId ?? 0, next);
    return Array.isArray(tabIds) ? moving : moving[0]!;
  });

  updateTabSpy = vi.fn(async (tabId: number, props: chrome.tabs.UpdateProperties) => {
    for (const list of tabsByWindow.values()) {
      const idx = list.findIndex((t) => t.id === tabId);
      if (idx >= 0) {
        const updated = { ...list[idx]!, ...props };
        list[idx] = updated;
        return updated;
      }
    }
    return makeTab(tabId, 0, 0, '');
  });

  vi.stubGlobal('chrome', {
    storage: { local: makeStorageArea(() => localStore), session: makeStorageArea(() => sessionStore) },
    windows: {
      getAll: vi.fn(async () => openWindows.map((w) => ({ id: w.id }))),
      create: vi.fn((opts: chrome.windows.CreateData) => createWindowImpl(opts)),
    },
    tabs: {
      query: vi.fn(async (q: chrome.tabs.QueryInfo) => (q.windowId !== undefined ? cloneVal(tabsByWindow.get(q.windowId) ?? []) : [])),
      create: vi.fn((opts: chrome.tabs.CreateProperties) => createTabImpl(opts)),
      move: moveTabsSpy,
      update: updateTabSpy,
    },
  });
}

describe('windowReopen', () => {
  beforeEach(() => {
    installChromeMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('reopenClosedWindow, openTabFromClosedWindow, and dismissClosedWindow', () => {
    it('restores categories, subgroups, collapsedCategories, pinned tabs, and contiguous order; guards concurrent rehydration', async () => {
      const sub = makeSubgroup({ subgroupId: 'sub-orig', parentCategoryKey: 'productivity', title: 'Launch Plan', collapsed: true, sortOrder: 0 });
      await saveWindowFingerprint(
        80,
        [
          makeTab(1, 80, 0, 'https://pin.example.com', { pinned: true }),
          makeTab(2, 80, 1, 'https://res.example.com'),
          makeTab(3, 80, 2, 'https://prod.example.com'),
          makeTab(4, 80, 3, 'https://broken.example.com'),
        ],
        makeTree(
          80,
          [sub],
          [makeAssignment(1, 80, 'productivity'), makeAssignment(2, 80, 'research'), makeAssignment(3, 80, 'productivity', 'sub-orig')],
          ['research'],
        ),
      );
      const snap = (await recordWindowClosed(80))!;

      let sawGuardActive = false;
      let guardedAttempt: Awaited<ReturnType<typeof tryRehydrateWindow>> | null = null;
      const baseCreateTab = createTabImpl;
      let callCount = 0;
      createTabImpl = async (opts) => {
        callCount += 1;
        if (callCount === 1 && opts.windowId !== undefined) {
          sawGuardActive = isReopenInProgress(opts.windowId);
          guardedAttempt = await tryRehydrateWindow(opts.windowId, [
            makeTab(9001, opts.windowId, 0, 'https://pin.example.com'),
            makeTab(9002, opts.windowId, 1, 'https://res.example.com'),
          ]);
        }
        if (callCount === 3) throw new Error('Simulated transient tab error');
        return baseCreateTab(opts);
      };

      const res = await reopenClosedWindow(snap.snapshotId);
      expect(sawGuardActive).toBe(true);
      expect(guardedAttempt).toEqual({ rehydrated: false, matchedCount: 0, source: null });
      expect(isReopenInProgress(res.windowId)).toBe(false);
      expect(res.tabCount).toBe(3);
      expect(res.subgroupCount).toBe(1);
      expect(updateTabSpy).toHaveBeenCalledWith(expect.any(Number), { pinned: true });
      // Contiguous order places productivity unpinned tab (1002) before research unpinned tab (1001), starting at index=pinnedCount (1)
      expect(moveTabsSpy).toHaveBeenCalledTimes(1);
      const [movedIds, moveOpts] = moveTabsSpy.mock.calls[0]!;
      expect(moveOpts).toEqual({ windowId: res.windowId, index: 1 });
      const winTabs = (await getVirtualTree()).windows[String(res.windowId)]!;
      expect(movedIds.map((id: number) => winTabs.assignments[String(id)]?.categoryKey)).toEqual(['productivity', 'research']);

      expect(winTabs.collapsedCategories).toEqual(['research']);
      expect(Object.values(winTabs.subgroups)).toHaveLength(1);
      expect(Object.values(winTabs.subgroups)[0]!.title).toBe('Launch Plan');
      expect(Object.values(winTabs.assignments).every((a) => a.assignedBy === 'rehydrated')).toBe(true);

      expect(await listRecentlyClosedWindows()).toHaveLength(0);
      expect((await getWindowFingerprints()).active[String(res.windowId)]?.tabs).toHaveLength(3);
    });

    it('keeps closed window snapshot intact when chrome.windows.create fails', async () => {
      await saveWindowFingerprint(
        81,
        [makeTab(1, 81, 0, 'https://keep1.example.com'), makeTab(2, 81, 1, 'https://keep2.example.com')],
        makeTree(81, [], [makeAssignment(1, 81, 'work'), makeAssignment(2, 81, 'work')]),
      );
      const snap = (await recordWindowClosed(81))!;

      createWindowImpl = async () => { throw new Error('Window create denied'); };
      await expect(reopenClosedWindow(snap.snapshotId)).rejects.toThrow('Window create denied');
      expect(await listRecentlyClosedWindows()).toHaveLength(1);
      expect((await listRecentlyClosedWindows())[0]!.snapshotId).toBe(snap.snapshotId);
    });

    it('opens a single tab from a closed window, recreates/reuses subgroup, and leaves snapshot intact', async () => {
      const sub = makeSubgroup({ subgroupId: 's1', parentCategoryKey: 'research', title: 'Deep Dive', collapsed: false });
      await saveWindowFingerprint(
        90,
        [makeTab(1, 90, 0, 'https://r1.example.com'), makeTab(2, 90, 1, 'https://r2.example.com')],
        makeTree(90, [sub], [makeAssignment(1, 90, 'research', 's1'), makeAssignment(2, 90, 'finance')]),
      );
      const snap = (await recordWindowClosed(90))!;

      const first = await openTabFromClosedWindow(snap.snapshotId, 0, 200);
      expect(first.categoryKey).toBe('research');
      const win = (await getVirtualTree()).windows['200']!;
      expect(win.assignments[String(first.tabId)]?.assignedBy).toBe('rehydrated');
      const createdSubId = win.assignments[String(first.tabId)]!.subgroupId!;
      expect(win.subgroups[createdSubId]?.title).toBe('Deep Dive');

      // Second open reuses matching subgroup (case-insensitive)
      const second = await openTabFromClosedWindow(snap.snapshotId, 0, 200);
      const winAfter = (await getVirtualTree()).windows['200']!;
      expect(winAfter.assignments[String(second.tabId)]?.subgroupId).toBe(createdSubId);
      expect(Object.keys(winAfter.subgroups)).toHaveLength(1);

      // Snapshot stays intact
      expect(await listRecentlyClosedWindows()).toHaveLength(1);
      await expect(openTabFromClosedWindow(snap.snapshotId, 99, 200)).rejects.toThrow();
    });

    it('dismisses a closed window snapshot by id and ignores unknown ids', async () => {
      for (let w = 11; w <= 13; w += 1) {
        await saveWindowFingerprint(
          w,
          [makeTab(w * 10, w, 0, `https://w${w}.example.com/1`), makeTab(w * 10 + 1, w, 1, `https://w${w}.example.com/2`)],
          makeTree(w, [], [makeAssignment(w * 10, w, 'productivity'), makeAssignment(w * 10 + 1, w, 'research')]),
        );
        await recordWindowClosed(w);
      }

      const closed = await listRecentlyClosedWindows();
      expect(closed).toHaveLength(3);
      expect(await dismissClosedWindow('missing-id')).toBe(false);
      expect(await dismissClosedWindow(closed[1]!.snapshotId)).toBe(true);

      const afterDismiss = await listRecentlyClosedWindows();
      expect(afterDismiss).toHaveLength(2);
      expect(afterDismiss.map((s) => s.tabs[0]!.urlSig)).toEqual([
        'https://w13.example.com/1',
        'https://w11.example.com/1',
      ]);
    });

    it('rejects double-click reopen and defers tryRehydrateWindow while windows.create is in flight', async () => {
      await saveWindowFingerprint(
        150,
        [makeTab(1, 150, 0, 'https://d1.example.com'), makeTab(2, 150, 1, 'https://d2.example.com')],
        makeTree(150, [], [makeAssignment(1, 150, 'work'), makeAssignment(2, 150, 'work')]),
      );
      const snap = (await recordWindowClosed(150))!;

      const baseCreateWin = createWindowImpl;
      let releaseCreate!: () => void;
      const createStarted = new Promise<void>((resolve) => {
        createWindowImpl = async (opts) => {
          resolve();
          await new Promise<void>((r) => { releaseCreate = r; });
          return baseCreateWin(opts);
        };
      });

      const firstRun = reopenClosedWindow(snap.snapshotId);
      await createStarted;
      await expect(reopenClosedWindow(snap.snapshotId)).rejects.toThrow('already being reopened');
      expect(await tryRehydrateWindow(155, [makeTab(91, 155, 0, 'https://d1.example.com'), makeTab(92, 155, 1, 'https://d2.example.com')]))
        .toEqual({ rehydrated: false, matchedCount: 0, source: null });

      releaseCreate();
      const res = await firstRun;
      expect(res.tabCount).toBe(2);
      expect(await listRecentlyClosedWindows()).toHaveLength(0);
      expect(isReopenInProgress(res.windowId)).toBe(false);
    });

    it('acquires mutationLock and falls back to per-tab moves so a vanished tab never aborts snapshot consumption', async () => {
      await saveWindowFingerprint(
        151,
        [makeTab(1, 151, 0, 'https://m1.example.com'), makeTab(2, 151, 1, 'https://m2.example.com'), makeTab(3, 151, 2, 'https://m3.example.com')],
        makeTree(151, [], [makeAssignment(1, 151, 'research'), makeAssignment(2, 151, 'productivity'), makeAssignment(3, 151, 'research')]),
      );
      const snap = (await recordWindowClosed(151))!;
      const lockSeen: boolean[] = [];
      const baseMove = moveTabsSpy.getMockImplementation() as (tabIds: number | number[], props: chrome.tabs.MoveProperties) => Promise<unknown>;
      moveTabsSpy.mockImplementation(async (tabIds: number | number[], props: chrome.tabs.MoveProperties) => {
        lockSeen.push(Boolean(sessionStore['tmto:mutationLock']));
        if (Array.isArray(tabIds)) throw new Error('Batch move failed: tab gone');
        if (tabIds === 1002) throw new Error('Single vanished tab');
        return baseMove(tabIds, props);
      });

      const res = await reopenClosedWindow(snap.snapshotId);
      expect(res.tabCount).toBe(3);
      expect(lockSeen.length).toBeGreaterThanOrEqual(4);
      expect(lockSeen.every(Boolean)).toBe(true);
      expect(sessionStore['tmto:mutationLock']).toBeUndefined();
      expect(await listRecentlyClosedWindows()).toHaveLength(0);
      expect((await getWindowFingerprints()).active[String(res.windowId)]?.tabs).toHaveLength(3);
    });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GROUP_TITLE_MAX_LEN, SCHEMA_VERSION, STORAGE_KEYS, createDefaultTaxonomy } from '../src/config/constants';
import type { VirtualTreeState, VirtualTreeWindowState } from '../src/models/treeTypes';

const mockTreeState = vi.hoisted(() => ({
  tree: { schemaVersion: 1, windows: {}, detachedTabIds: [] } as VirtualTreeState,
}));

vi.mock('../src/storage/virtualTreeStore', () => {
  const ensureWindowState = (tree: VirtualTreeState, windowId: number): VirtualTreeWindowState => {
    const key = String(windowId);
    return (tree.windows[key] ??= {
      windowId,
      subgroups: {},
      collapsedCategories: [],
      assignments: {},
      updatedAt: new Date().toISOString(),
    });
  };
  return {
    getVirtualTree: vi.fn(async () => structuredClone(mockTreeState.tree)),
    ensureWindowState,
    mutateVirtualTree: vi.fn(async <T>(fn: (tree: VirtualTreeState) => T | Promise<T>): Promise<T> => {
      const next = structuredClone(mockTreeState.tree);
      const result = await fn(next);
      mockTreeState.tree = next;
      return result;
    }),
  };
});

import {
  dissolveMobileGroup,
  focusWindowTab,
  getMobileGroupId,
  hasNonMobileNativeGroups,
  mobileScopeKey,
  pushToMobileGroup,
  reconcileMobileGroups,
} from '../src/grouping/mobileGroupBridge';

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

function makeTab(id: number, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id,
    windowId: 1,
    index: id - 1,
    url: `https://example.com/${id}`,
    title: `Tab ${id}`,
    pinned: false,
    audible: false,
    highlighted: false,
    active: false,
    incognito: false,
    selected: false,
    discarded: false,
    autoDiscardable: true,
    frozen: false,
    groupId: -1,
    lastAccessed: Date.now(),
    ...overrides,
  };
}

function createChromeStub() {
  const tabsMap = new Map<number, chrome.tabs.Tab>();
  const groupsMap = new Map<number, chrome.tabGroups.TabGroup>();
  const windowsMap = new Map<number, chrome.windows.Window>([
    [1, { id: 1, focused: true, alwaysOnTop: false, incognito: false, state: 'normal', type: 'normal' }],
  ]);
  const local = createMemoryArea();
  const session = createMemoryArea();
  let nextGroupId = 700;

  const pruneEmptyGroups = () => {
    const activeIds = new Set(Array.from(tabsMap.values()).map((t) => t.groupId).filter((id) => id >= 0));
    for (const id of groupsMap.keys()) {
      if (!activeIds.has(id)) groupsMap.delete(id);
    }
  };

  const chromeStub = {
    storage: { local, session },
    tabs: {
      query: vi.fn(async (info: chrome.tabs.QueryInfo) => {
        return Array.from(tabsMap.values())
          .filter((t) => (typeof info.windowId === 'number' ? t.windowId === info.windowId : true))
          .sort((a, b) => a.index - b.index)
          .map((t) => structuredClone(t));
      }),
      group: vi.fn(async (opts: { tabIds: number | [number, ...number[]]; createProperties?: { windowId?: number } }) => {
        const ids = Array.isArray(opts.tabIds) ? opts.tabIds : [opts.tabIds];
        const groupId = nextGroupId++;
        groupsMap.set(groupId, {
          id: groupId,
          windowId: opts.createProperties?.windowId ?? 1,
          title: '',
          color: 'grey',
          collapsed: false,
          shared: false,
        });
        for (const id of ids) {
          const t = tabsMap.get(id);
          if (t) t.groupId = groupId;
        }
        pruneEmptyGroups();
        return groupId;
      }),
      ungroup: vi.fn(async (tabIds: number | [number, ...number[]]) => {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        for (const id of ids) {
          const t = tabsMap.get(id);
          if (t) t.groupId = -1;
        }
        pruneEmptyGroups();
      }),
      update: vi.fn(async (tabId: number, props: chrome.tabs.UpdateProperties) => {
        const t = tabsMap.get(tabId);
        if (!t) throw new Error(`Missing tab ${tabId}`);
        Object.assign(t, props);
        return structuredClone(t);
      }),
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      query: vi.fn(async (info: chrome.tabGroups.QueryInfo) => {
        return Array.from(groupsMap.values())
          .filter((g) => (typeof info.windowId === 'number' ? g.windowId === info.windowId : true))
          .map((g) => structuredClone(g));
      }),
      update: vi.fn(async (groupId: number, props: chrome.tabGroups.UpdateProperties) => {
        const g = groupsMap.get(groupId);
        if (!g) throw new Error(`Missing group ${groupId}`);
        Object.assign(g, props);
        return structuredClone(g);
      }),
    },
    windows: {
      get: vi.fn(async (windowId: number) => {
        const w = windowsMap.get(windowId);
        if (!w) throw new Error(`Missing window ${windowId}`);
        return structuredClone(w);
      }),
      update: vi.fn(async (windowId: number, props: chrome.windows.UpdateInfo) => {
        const w = windowsMap.get(windowId);
        if (!w) throw new Error(`Missing window ${windowId}`);
        Object.assign(w, props);
        return structuredClone(w);
      }),
    },
  };

  return { chromeStub, tabsMap, groupsMap, windowsMap, local, session };
}

let env: ReturnType<typeof createChromeStub>;

beforeEach(() => {
  env = createChromeStub();
  vi.stubGlobal('chrome', env.chromeStub);
  const ts = '2026-12-28T00:00:00.000Z';
  mockTreeState.tree = {
    schemaVersion: SCHEMA_VERSION,
    detachedTabIds: [],
    windows: {
      '1': {
        windowId: 1,
        collapsedCategories: [],
        updatedAt: ts,
        subgroups: {
          'sg-arch': {
            subgroupId: 'sg-arch',
            parentCategoryKey: 'research',
            title: 'Architecture Deep Dive With A Very Long Title Exceeding Limit',
            collapsed: false,
            createdAt: ts,
            origin: 'ai',
          },
        },
        assignments: {
          '10': { tabId: 10, windowId: 1, categoryKey: 'research', subgroupId: null, assignedBy: 'rule', updatedAt: ts },
          '11': { tabId: 11, windowId: 1, categoryKey: 'research', subgroupId: 'sg-arch', assignedBy: 'ai', updatedAt: ts },
          '12': { tabId: 12, windowId: 1, categoryKey: 'research', subgroupId: 'sg-arch', assignedBy: 'ai', updatedAt: ts },
          '13': { tabId: 13, windowId: 1, categoryKey: 'research', subgroupId: 'sg-arch', assignedBy: 'ai', updatedAt: ts },
          '14': { tabId: 14, windowId: 1, categoryKey: 'research', subgroupId: null, assignedBy: 'rule', updatedAt: ts },
          '20': { tabId: 20, windowId: 1, categoryKey: 'finance', subgroupId: null, assignedBy: 'rule', updatedAt: ts },
        },
      },
    },
  };
});

describe('mobileScopeKey & getMobileGroupId', () => {
  it('formats category and subgroup scope keys and resolves stored group IDs', () => {
    expect(mobileScopeKey('research', null)).toBe('cat:research');
    expect(mobileScopeKey('research', 'sg-arch')).toBe('sub:sg-arch');

    const win = mockTreeState.tree.windows['1']!;
    expect(getMobileGroupId(win, 'research', null)).toBeNull();
    win.mobileGroups = { 'cat:research': 701, 'sub:sg-arch': 702 };
    expect(getMobileGroupId(win, 'research', null)).toBe(701);
    expect(getMobileGroupId(win, 'research', 'sg-arch')).toBe(702);
    expect(getMobileGroupId(undefined, 'research', null)).toBeNull();
  });
});

describe('pushToMobileGroup', () => {
  it('groups all non-protected category tabs (direct + subgroups), collapses native group, and saves mobileGroups', async () => {
    env.tabsMap.set(10, makeTab(10, { index: 0, url: 'https://news.ycombinator.com' }));
    env.tabsMap.set(11, makeTab(11, { index: 1, url: 'https://developer.chrome.com/docs' }));
    env.tabsMap.set(12, makeTab(12, { index: 2, pinned: true, url: 'https://pinned.example.com' }));
    env.tabsMap.set(13, makeTab(13, { index: 3, audible: true, url: 'https://audio.example.com' }));
    env.tabsMap.set(14, makeTab(14, { index: 4, url: 'https://router.lan/admin' }));
    env.tabsMap.set(20, makeTab(20, { index: 5, url: 'https://bank.example.com' }));

    const result = await pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });

    expect(result).toEqual({
      groupId: 700,
      tabCount: 2,
      scopeKey: 'cat:research',
      title: 'Research',
      undoLabel: 'Synced "Research" to Mobile',
    });
    expect(env.chromeStub.tabs.group).toHaveBeenCalledWith({
      tabIds: [10, 11],
      createProperties: { windowId: 1 },
    });
    expect(env.chromeStub.tabGroups.update).toHaveBeenCalledWith(700, {
      title: 'Research',
      color: 'purple',
      collapsed: true,
    });
    expect(mockTreeState.tree.windows['1']?.mobileGroups).toEqual({ 'cat:research': 700 });
  });

  it('groups only subgroup tabs, caps title to GROUP_TITLE_MAX_LEN, and falls back on invalid category color', async () => {
    const taxonomy = createDefaultTaxonomy('dev-test');
    const research = taxonomy.categories.find((c) => c.categoryKey === 'research')!;
    (research as { color: string }).color = 'neon-invalid';
    await env.local.set({ [STORAGE_KEYS.local.taxonomy]: taxonomy });

    env.tabsMap.set(10, makeTab(10, { index: 0, url: 'https://direct.example.com' }));
    env.tabsMap.set(11, makeTab(11, { index: 1, url: 'https://sub1.example.com' }));
    env.tabsMap.set(12, makeTab(12, { index: 2, url: 'https://sub2.example.com' }));

    const result = await pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: 'sg-arch' });

    expect(result.scopeKey).toBe('sub:sg-arch');
    expect(result.tabCount).toBe(2);
    expect(result.title.length).toBeLessThanOrEqual(GROUP_TITLE_MAX_LEN);
    expect(result.title).toBe('Architecture Deep Dive With A Very L');
    expect(env.chromeStub.tabs.group).toHaveBeenCalledWith({
      tabIds: [11, 12],
      createProperties: { windowId: 1 },
    });
    const updateCall = env.chromeStub.tabGroups.update.mock.calls[0];
    expect(updateCall?.[1]?.collapsed).toBe(true);
    expect(updateCall?.[1]?.color).not.toBe('neon-invalid');
    expect(mockTreeState.tree.windows['1']?.mobileGroups?.['sub:sg-arch']).toBe(result.groupId);
  });

  it('throws a clear error when 0 eligible non-protected tabs exist', async () => {
    env.tabsMap.set(12, makeTab(12, { pinned: true, url: 'https://pinned.example.com' }));
    env.tabsMap.set(14, makeTab(14, { url: 'https://router.lan/settings' }));

    await expect(pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null }))
      .rejects.toThrow(/No eligible non-protected open tabs/i);
    expect(env.chromeStub.tabs.group).not.toHaveBeenCalled();
  });

  it('rejects non-positive or non-integer windowId and returns calm error when mutation lock is busy', async () => {
    await expect(pushToMobileGroup({ windowId: 0, categoryKey: 'research', subgroupId: null })).rejects.toThrow(/Invalid windowId/i);
    await expect(pushToMobileGroup({ windowId: -2, categoryKey: 'research', subgroupId: null })).rejects.toThrow(/Invalid windowId/i);
    await env.session.set({ [STORAGE_KEYS.session.mutationLock]: { token: 'other', expiresAt: Date.now() + 60_000 } });
    await expect(pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null }))
      .rejects.toThrow(/already in progress/i);
    expect(env.chromeStub.tabs.group).not.toHaveBeenCalled();
  });

  it('is idempotent when mobileGroups already maps to a live native group ID', async () => {
    env.tabsMap.set(10, makeTab(10, { index: 0, groupId: 777 }));
    env.tabsMap.set(11, makeTab(11, { index: 1, groupId: 777 }));
    env.groupsMap.set(777, { id: 777, windowId: 1, title: 'Research', color: 'purple', collapsed: true, shared: false });
    mockTreeState.tree.windows['1']!.mobileGroups = { 'cat:research': 777 };

    const result = await pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });
    expect(result).toEqual({ groupId: 777, tabCount: 2, scopeKey: 'cat:research', title: 'Research' });
    expect(env.chromeStub.tabs.group).not.toHaveBeenCalled();
    expect(env.chromeStub.tabGroups.update).not.toHaveBeenCalled();
  });

  it('ungroups orphan native group on tabGroups.update failure, or records groupId if ungroup also fails', async () => {
    env.tabsMap.set(10, makeTab(10, { index: 0 }));
    env.tabsMap.set(11, makeTab(11, { index: 1 }));

    env.chromeStub.tabGroups.update.mockRejectedValueOnce(new Error('update failed'));
    await expect(pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null }))
      .rejects.toThrow('update failed');
    expect(env.chromeStub.tabs.ungroup).toHaveBeenCalledWith([10, 11]);
    expect(env.groupsMap.size).toBe(0);
    expect(mockTreeState.tree.windows['1']?.mobileGroups).toBeUndefined();
    expect(env.session.store.get(STORAGE_KEYS.session.mutationLock)).toBeUndefined();

    env.chromeStub.tabGroups.update.mockRejectedValueOnce(new Error('update failed 2'));
    env.chromeStub.tabs.ungroup.mockRejectedValueOnce(new Error('ungroup failed'));
    await expect(pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null }))
      .rejects.toThrow('update failed 2');
    expect(mockTreeState.tree.windows['1']?.mobileGroups).toEqual({ 'cat:research': 701 });
  });

  it('prunes child sub:* mobileGroups entries of the same category when pushing parent Category', async () => {
    env.tabsMap.set(10, makeTab(10, { index: 0 }));
    env.tabsMap.set(11, makeTab(11, { index: 1, groupId: 701 }));
    env.groupsMap.set(701, { id: 701, windowId: 1, title: 'Arch', color: 'purple', collapsed: true, shared: false });
    mockTreeState.tree.windows['1']!.subgroups['sg-fin'] = {
      subgroupId: 'sg-fin', parentCategoryKey: 'finance', title: 'Banking', collapsed: false, createdAt: '2026-12-28T00:00:00.000Z', origin: 'ai',
    };
    mockTreeState.tree.windows['1']!.mobileGroups = { 'sub:sg-arch': 701, 'sub:sg-fin': 702 };

    const result = await pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });
    expect(mockTreeState.tree.windows['1']?.mobileGroups).toEqual({
      'sub:sg-fin': 702,
      'cat:research': result.groupId,
    });
  });
});

describe('dissolveMobileGroup', () => {
  it('ungroups live tabs in the mobile group, clears mobileGroups entry, and preserves virtual tree', async () => {
    env.tabsMap.set(10, makeTab(10, { groupId: 700 }));
    env.tabsMap.set(11, makeTab(11, { groupId: 700 }));
    env.tabsMap.set(20, makeTab(20, { groupId: 705 }));
    mockTreeState.tree.windows['1']!.mobileGroups = { 'cat:research': 700, 'cat:finance': 705 };

    const result = await dissolveMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });

    expect(result).toEqual({
      dissolvedCount: 2,
      scopeKey: 'cat:research',
      undoLabel: 'Ungrouped "Research" from Mobile',
    });
    expect(env.chromeStub.tabs.ungroup).toHaveBeenCalledWith([10, 11]);
    expect(env.tabsMap.get(10)?.groupId).toBe(-1);
    expect(env.tabsMap.get(11)?.groupId).toBe(-1);
    expect(env.tabsMap.get(20)?.groupId).toBe(705);
    expect(mockTreeState.tree.windows['1']?.mobileGroups).toEqual({ 'cat:finance': 705 });
    expect(Object.keys(mockTreeState.tree.windows['1']?.assignments ?? {})).toHaveLength(6);
    expect(mockTreeState.tree.windows['1']?.subgroups['sg-arch']).toBeDefined();
  });

  it('handles already-missing or emptied mobile group gracefully without calling ungroup', async () => {
    mockTreeState.tree.windows['1']!.mobileGroups = { 'cat:research': 999 };
    env.tabsMap.set(10, makeTab(10, { groupId: -1 }));

    const result = await dissolveMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });

    expect(result).toEqual({ dissolvedCount: 0, scopeKey: 'cat:research' });
    expect(env.chromeStub.tabs.ungroup).not.toHaveBeenCalled();
    expect(mockTreeState.tree.windows['1']?.mobileGroups).toEqual({});

    const missingResult = await dissolveMobileGroup({ windowId: 1, categoryKey: 'finance', subgroupId: null });
    expect(missingResult).toEqual({ dissolvedCount: 0, scopeKey: 'cat:finance' });
  });

  it('clears mobileGroups even if tabs.ungroup throws, rejects invalid windowId, and honors busy lock', async () => {
    await expect(dissolveMobileGroup({ windowId: 0, categoryKey: 'research', subgroupId: null })).rejects.toThrow(/Invalid windowId/i);

    env.tabsMap.set(10, makeTab(10, { groupId: 700 }));
    mockTreeState.tree.windows['1']!.mobileGroups = { 'cat:research': 700 };
    env.chromeStub.tabs.ungroup.mockRejectedValueOnce(new Error('No tab with id: 10.'));

    const res = await dissolveMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });
    expect(res).toEqual({ dissolvedCount: 0, scopeKey: 'cat:research' });
    expect(mockTreeState.tree.windows['1']?.mobileGroups).toEqual({});

    mockTreeState.tree.windows['1']!.mobileGroups = { 'cat:research': 700 };
    env.chromeStub.tabs.ungroup.mockRejectedValueOnce(new Error('Tabs cannot be edited right now'));
    await expect(dissolveMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null }))
      .rejects.toThrow(/cannot be edited/i);
    expect(mockTreeState.tree.windows['1']?.mobileGroups).toEqual({ 'cat:research': 700 });

    await env.session.set({ [STORAGE_KEYS.session.mutationLock]: { token: 'other', expiresAt: Date.now() + 60_000 } });
    await expect(dissolveMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null }))
      .rejects.toThrow(/already in progress/i);
  });
});

describe('hasNonMobileNativeGroups & reconcileMobileGroups', () => {
  it('suppresses migration banner when only Mobile groups exist and shows it when unknown native groups exist', () => {
    const win = mockTreeState.tree.windows['1']!;
    win.mobileGroups = { 'cat:research': 700, 'sub:sg-arch': 701 };

    expect(hasNonMobileNativeGroups(win, [])).toBe(false);
    expect(hasNonMobileNativeGroups(win, [{ id: 700 }, { id: 701 }])).toBe(false);
    expect(hasNonMobileNativeGroups(win, [{ id: 700 }, { id: 888 }])).toBe(true);
    expect(hasNonMobileNativeGroups(undefined, [{ id: 700 }])).toBe(true);
    expect(hasNonMobileNativeGroups(undefined, [])).toBe(false);
  });

  it('prunes dead mobile group IDs during reconciliation and reports whether state mutated', async () => {
    mockTreeState.tree.windows['1']!.mobileGroups = {
      'cat:research': 700,
      'sub:sg-arch': 701,
      'cat:finance': 702,
    };

    const mutated = await reconcileMobileGroups(1, [{ id: 701 }]);
    expect(mutated).toBe(true);
    expect(mockTreeState.tree.windows['1']?.mobileGroups).toEqual({ 'sub:sg-arch': 701 });

    const secondPass = await reconcileMobileGroups(1, [{ id: 701 }]);
    expect(secondPass).toBe(false);

    const unknownWindow = await reconcileMobileGroups(99, [{ id: 701 }]);
    expect(unknownWindow).toBe(false);
  });
});

describe('focusWindowTab', () => {
  it('focuses a normal window and activates the target tab', async () => {
    env.windowsMap.set(2, { id: 2, focused: false, alwaysOnTop: false, incognito: false, state: 'normal', type: 'normal' });
    env.tabsMap.set(42, makeTab(42, { windowId: 2, active: false }));

    const res = await focusWindowTab(2, 42);

    expect(res).toEqual({ focused: true, restoredFromMinimized: false });
    expect(env.chromeStub.windows.update).toHaveBeenCalledWith(2, { focused: true });
    expect(env.chromeStub.tabs.update).toHaveBeenCalledWith(42, { active: true });
  });

  it('restores a minimized window to normal state before activating the target tab', async () => {
    env.windowsMap.set(3, { id: 3, focused: false, alwaysOnTop: false, incognito: false, state: 'minimized', type: 'normal' });
    env.tabsMap.set(77, makeTab(77, { windowId: 3, active: false }));

    const res = await focusWindowTab(3, 77);

    expect(res).toEqual({ focused: true, restoredFromMinimized: true });
    expect(env.chromeStub.windows.update).toHaveBeenCalledWith(3, { state: 'normal', focused: true });
    expect(env.chromeStub.tabs.update).toHaveBeenCalledWith(77, { active: true });
  });

  it('validates positive integer windowId and tabId', async () => {
    await expect(focusWindowTab(0, 10)).rejects.toThrow(/Invalid windowId/i);
    await expect(focusWindowTab(-1, 10)).rejects.toThrow(/Invalid windowId/i);
    await expect(focusWindowTab(1, 0)).rejects.toThrow(/Invalid tabId/i);
    await expect(focusWindowTab(1, 1.5)).rejects.toThrow(/Invalid tabId/i);
  });
});

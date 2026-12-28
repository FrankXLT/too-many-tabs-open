import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeSingleTab, undoLastAction } from '../src/grouping/undoReopen';
import { handleBackgroundMessage } from '../src/grouping/backgroundRunner';
import { peekUndoStack } from '../src/storage/localStore';
import { getVirtualTree, replaceVirtualTree } from '../src/storage/virtualTreeStore';
import type { VirtualTreeState } from '../src/models/types';

function createMemoryArea() {
  const store = new Map<string, unknown>();
  return {
    store,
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

function setupChrome(initialTabs: chrome.tabs.Tab[]) {
  const tabsMap = new Map<number, chrome.tabs.Tab>(initialTabs.map((t) => [t.id!, structuredClone(t)]));
  let nextId = 900;
  const [local, session, sync] = [createMemoryArea(), createMemoryArea(), createMemoryArea()];
  const reindex = () => {
    Array.from(tabsMap.values()).sort((a, b) => a.index - b.index).forEach((t, i) => { t.index = i; });
  };
  const chromeMock = {
    runtime: { id: 'tmto-test', getURL: (p: string) => `chrome-extension://tmto-test/${p}` },
    storage: { local, session, sync },
    alarms: { create: vi.fn(async () => undefined) },
    windows: {
      get: vi.fn(async (id: number) => ({ id, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })),
      getLastFocused: vi.fn(async () => ({ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })),
      getAll: vi.fn(async () => [{ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' }]),
    },
    tabs: {
      get: vi.fn(async (id: number) => {
        const hit = tabsMap.get(id);
        if (!hit) throw new Error(`No tab ${id}`);
        return structuredClone(hit);
      }),
      query: vi.fn(async () => Array.from(tabsMap.values()).sort((a, b) => a.index - b.index).map((t) => structuredClone(t))),
      create: vi.fn(async (props: chrome.tabs.CreateProperties) => {
        const created = makeTab(nextId++, props.url ?? 'chrome://newtab/', {
          windowId: props.windowId ?? 1, index: props.index ?? tabsMap.size, pinned: Boolean(props.pinned),
        });
        tabsMap.set(created.id!, created);
        reindex();
        return structuredClone(created);
      }),
      move: vi.fn(async (ids: number | number[]) => (Array.isArray(ids) ? ids : [ids]).map((id) => tabsMap.get(id)).filter(Boolean)),
      remove: vi.fn(async (ids: number | number[]) => {
        for (const id of Array.isArray(ids) ? ids : [ids]) tabsMap.delete(id);
        reindex();
      }),
    },
  };
  vi.stubGlobal('chrome', chromeMock);
  return { tabsMap, chromeMock };
}

describe('closeSingleTab & tmto:closeTab (Wave 2B Undo-backed close)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('pushes wave2-close-tab onto Undo ring and reopens tab back into its exact subgroup', async () => {
    const env = setupChrome([
      makeTab(10, 'https://solar.example.com/kit', { title: 'Renogy 20W 12V Solar Panel Kit', index: 0 }),
    ]);
    const tree: VirtualTreeState = {
      schemaVersion: 1,
      detachedTabIds: [],
      windows: {
        '1': {
          windowId: 1,
          collapsedCategories: [],
          updatedAt: '2026-12-28T00:00:00Z',
          subgroups: {
            'sg-1': { subgroupId: 'sg-1', parentCategoryKey: 'shopping', title: '12V Solar Kits', collapsed: false, createdAt: '2026-12-28T00:00:00Z', origin: 'ai' },
          },
          assignments: {
            '10': { tabId: 10, windowId: 1, categoryKey: 'shopping', subgroupId: 'sg-1', assignedBy: 'ai', updatedAt: '2026-12-28T00:00:00Z' },
          },
        },
      },
    };
    await replaceVirtualTree(tree);

    const res = await closeSingleTab(1, 10);
    expect(res.closedCount).toBe(1);
    expect(res.skippedProtected).toBe(0);
    expect(res.undoLabel).toContain('Closed "Renogy 20W 12V Solar Panel');
    expect(env.tabsMap.size).toBe(0);
    expect((await peekUndoStack()).at(-1)?.kind).toBe('wave2-close-tab');

    const undone = await undoLastAction();
    expect(undone.restoredTabs).toBe(1);
    expect(env.tabsMap.size).toBe(1);
    const reopenedId = Array.from(env.tabsMap.keys())[0]!;
    const afterTree = await getVirtualTree();
    const assignment = afterTree.windows['1']?.assignments[String(reopenedId)];
    expect(assignment?.categoryKey).toBe('shopping');
    expect(Object.values(afterTree.windows['1']?.subgroups ?? {})[0]?.title).toBe('12V Solar Kits');
  });

  it('closes blank newtab/about:blank without pushing onto Undo ring', async () => {
    setupChrome([makeTab(20, 'chrome://newtab/'), makeTab(21, 'about:blank', { index: 1 })]);
    const r1 = await closeSingleTab(1, 20);
    const r2 = await closeSingleTab(1, 21);
    expect(r1).toEqual({ closedCount: 1, skippedProtected: 0, undoLabel: '' });
    expect(r2).toEqual({ closedCount: 1, skippedProtected: 0, undoLabel: '' });
    expect(await peekUndoStack()).toHaveLength(0);
  });

  it('refuses to close pinned, audible, or protected-domain tabs', async () => {
    const env = setupChrome([
      makeTab(30, 'https://example.com', { pinned: true }),
      makeTab(31, 'https://music.example.com', { audible: true, index: 1 }),
      makeTab(32, 'https://router.lan/admin', { index: 2 }),
    ]);
    expect(await closeSingleTab(1, 30)).toEqual({ closedCount: 0, skippedProtected: 1, undoLabel: '' });
    expect(await closeSingleTab(1, 31)).toEqual({ closedCount: 0, skippedProtected: 1, undoLabel: '' });
    expect(await closeSingleTab(1, 32)).toEqual({ closedCount: 0, skippedProtected: 1, undoLabel: '' });
    expect(env.tabsMap.size).toBe(3);
    expect(await peekUndoStack()).toHaveLength(0);
  });

  it('routes tmto:closeTab via backgroundRunner and rejects invalid IDs', async () => {
    setupChrome([makeTab(40, 'https://docs.example.com', { title: 'Docs' })]);
    const badWin = await handleBackgroundMessage({ type: 'tmto:closeTab', windowId: -1, tabId: 40 });
    expect(badWin.ok).toBe(false);
    const badTab = await handleBackgroundMessage({ type: 'tmto:closeTab', windowId: 1, tabId: 0 });
    expect(badTab.ok).toBe(false);
    const okRes = await handleBackgroundMessage({ type: 'tmto:closeTab', windowId: 1, tabId: 40 });
    expect(okRes.ok).toBe(true);
  });
});

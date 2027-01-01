import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/grouping/bookmarkReorgPlanner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/grouping/bookmarkReorgPlanner')>();
  return {
    ...actual,
    prepareBookmarkReorgAiBatch: vi.fn(actual.prepareBookmarkReorgAiBatch),
    previewBookmarkReorganization: vi.fn(actual.previewBookmarkReorganization),
    tweakBookmarkReorganization: vi.fn(actual.tweakBookmarkReorganization),
  };
});

vi.mock('../src/grouping/organizePipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/grouping/organizePipeline')>();
  return {
    ...actual,
    organizeWithPipeline: vi.fn(actual.organizeWithPipeline),
  };
});

import { openBookmarkFolderAutoSort } from '../src/grouping/bookmarkOps';
import {
  prepareBookmarkReorgAiBatch,
  previewBookmarkReorganization,
  tweakBookmarkReorganization,
} from '../src/grouping/bookmarkReorgPlanner';
import { organizeWithPipeline } from '../src/grouping/organizePipeline';
import { splitCategoryIntoIntents } from '../src/grouping/virtualTreeOps';
import { handleWave8Message } from '../src/grouping/wave8MessageHandler';
import { DEFAULT_REORG_SCOPE, type ReorgProposal, type VirtualTreeState } from '../src/models/types';
import { getPreferences, savePreferences, saveSecrets } from '../src/storage/localStore';
import { replaceVirtualTree } from '../src/storage/virtualTreeStore';

type BNode = chrome.bookmarks.BookmarkTreeNode;

function createMemArea() {
  const store = new Map<string, unknown>();
  return {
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

function makeTab(id: number, url: string, index: number): chrome.tabs.Tab {
  return {
    id, windowId: 1, index, url, title: `Tab ${id}`, pinned: false, audible: false,
    highlighted: false, active: false, incognito: false, selected: false, discarded: false,
    autoDiscardable: true, frozen: false, groupId: -1, lastAccessed: Date.now(),
  };
}

function createChromeEnv(opts: { otherChildren?: BNode[]; barChildren?: BNode[]; tabs?: chrome.tabs.Tab[] } = {}) {
  const root: BNode = {
    id: '0', title: '', syncing: false,
    children: [
      { id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', syncing: false, children: opts.barChildren ?? [] },
      { id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other', syncing: false, children: opts.otherChildren ?? [] },
      { id: '3', parentId: '0', title: 'Mobile Bookmarks', folderType: 'mobile', syncing: false, children: [] },
    ],
  };
  const byId = new Map<string, BNode>();
  const index = (node: BNode) => { byId.set(node.id, node); node.children?.forEach(index); };
  index(root);
  const clone = (n: BNode): BNode => ({ ...n, children: n.children?.map(clone) });

  const tabsList = (opts.tabs ?? []).map((t) => structuredClone(t));
  let nextTabId = 500;
  const [local, session, sync] = [createMemArea(), createMemArea(), createMemArea()];

  const chromeStub = {
    storage: { local, session, sync },
    alarms: { create: vi.fn(async () => undefined) },
    bookmarks: {
      getTree: vi.fn(async () => [clone(root)]),
      getSubTree: vi.fn(async (id: string) => [clone(byId.get(id)!)]),
      get: vi.fn(async (id: string) => [clone(byId.get(id)!)]),
      getChildren: vi.fn(async (id: string) => (byId.get(id)?.children ?? []).map(clone)),
    },
    tabs: {
      query: vi.fn(async (q: chrome.tabs.QueryInfo) =>
        tabsList.filter((t) => (typeof q.windowId === 'number' ? t.windowId === q.windowId : true)).map((t) => structuredClone(t))),
      create: vi.fn(async (p: chrome.tabs.CreateProperties) => {
        const created = makeTab(nextTabId++, p.url ?? 'https://example.com', tabsList.length);
        created.windowId = p.windowId ?? 1;
        tabsList.push(created);
        return structuredClone(created);
      }),
      move: vi.fn(async () => []),
      group: vi.fn(async () => 900),
      ungroup: vi.fn(async () => undefined),
    },
    windows: {
      get: vi.fn(async (id: number) => ({ id, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })),
      getLastFocused: vi.fn(async () => ({ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })),
      getCurrent: vi.fn(async () => ({ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })),
      getAll: vi.fn(async () => [{ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' }]),
    },
  };
  vi.stubGlobal('chrome', chromeStub);
  return { local, session, sync, chromeStub };
}

function makeSeedTree(assignments: Record<string, [string, string | null]>): VirtualTreeState {
  const now = '2026-12-31T00:00:00.000Z';
  return {
    schemaVersion: 1,
    detachedTabIds: [],
    windows: {
      '1': {
        windowId: 1,
        collapsedCategories: [],
        subgroups: {},
        assignments: Object.fromEntries(
          Object.entries(assignments).map(([id, [categoryKey, subgroupId]]) => [
            id,
            { tabId: Number(id), windowId: 1, categoryKey, subgroupId, assignedBy: 'rule', updatedAt: now },
          ]),
        ),
        updatedAt: now,
      },
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Wave 8 bridge security & Wave R contract regressions', () => {
  it('P1-3: rejects bogus aiEngineMode without failing open or saving, and persists valid builtin mode', async () => {
    const { local } = createChromeEnv();
    const badRes = await handleWave8Message({ type: 'tmto:setAiEngineMode', mode: 'bogus' });
    expect(badRes).toEqual({ ok: false, error: 'Invalid aiEngineMode.' });
    expect(local.set).not.toHaveBeenCalled();
    expect((await getPreferences()).aiEngineMode).toBe('auto');

    const okRes = await handleWave8Message({ type: 'tmto:setAiEngineMode', mode: 'builtin' });
    expect(okRes).toEqual({ ok: true, data: { aiEngineMode: 'builtin' } });
    expect(local.set).toHaveBeenCalledTimes(1);
    expect((await getPreferences()).aiEngineMode).toBe('builtin');
  });

  it('P1-4: bookmark_autosort prepareAiBatch scrubs secrets from both url and raw-URL title', async () => {
    createChromeEnv({
      otherChildren: [
        {
          id: 'f1', parentId: '2', title: 'Auth Links', syncing: false,
          children: [
            {
              id: 'b1', parentId: 'f1', syncing: false,
              title: 'https://app.example.com/auth?token=secret123&email=a@b.com',
              url: 'https://app.example.com/auth?token=secret123&email=a@b.com',
            },
            {
              id: 'b2', parentId: 'f1', syncing: false,
              title: 'Account for a@b.com',
              url: 'https://portal.example.com/login?access_token=secret123&user=a@b.com',
            },
          ],
        },
      ],
    });

    const res = await handleWave8Message({ type: 'tmto:prepareAiBatch', kind: 'bookmark_autosort', folderId: 'f1' });
    expect(res?.ok).toBe(true);
    const items = (res as { ok: true; data: { unresolvedItems: Array<{ url: string; title: string }> } }).data.unresolvedItems;
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.url).not.toContain('secret123');
      expect(item.url).not.toContain('a@b.com');
      expect(item.title).not.toContain('secret123');
      expect(item.title).not.toContain('a@b.com');
    }
  });

  it('P1-8: bookmark_reorg prepareAiBatch preserves minSubgroupItems, softMaxSubgroupItems, and maxDepth', async () => {
    createChromeEnv({
      barChildren: [{ id: 'b1', parentId: '1', title: 'Docs', url: 'https://docs.example.dev/guide', syncing: false }],
    });

    const snappedRes = await handleWave8Message({
      type: 'tmto:prepareAiBatch',
      kind: 'bookmark_reorg',
      mode: 'category_purpose',
      scope: { ...DEFAULT_REORG_SCOPE, includeBookmarksBar: true, minSubgroupItems: 5, softMaxSubgroupItems: 9 },
      maxDepth: 3,
    });
    expect(snappedRes?.ok).toBe(true);
    expect(prepareBookmarkReorgAiBatch).toHaveBeenLastCalledWith(expect.objectContaining({
      mode: 'category_purpose',
      scope: expect.objectContaining({ includeBookmarksBar: true, minSubgroupItems: 5, softMaxSubgroupItems: 10, maxDepth: 3 }),
    }));
    expect((snappedRes as { ok: true; data: { maxDepth: number } }).data.maxDepth).toBe(3);

    const exactRes = await handleWave8Message({
      type: 'tmto:prepareAiBatch',
      kind: 'bookmark_reorg',
      mode: 'category_purpose',
      scope: { ...DEFAULT_REORG_SCOPE, includeBookmarksBar: true, minSubgroupItems: 5, softMaxSubgroupItems: 15 },
      maxDepth: 3,
    });
    expect(exactRes?.ok).toBe(true);
    expect(prepareBookmarkReorgAiBatch).toHaveBeenLastCalledWith(expect.objectContaining({
      scope: expect.objectContaining({ minSubgroupItems: 5, softMaxSubgroupItems: 15, maxDepth: 3 }),
    }));
  });

  it('P1-7: finalizeBookmarkReorg action="tweak" dispatches to tweakBookmarkReorganization instead of preview', async () => {
    createChromeEnv({
      otherChildren: [{ id: 'b1', parentId: '2', title: 'Guide', url: 'https://example.org/guide', syncing: false }],
    });
    const validProposal: ReorgProposal = {
      proposalId: 'prop-1', mode: 'category', scope: { ...DEFAULT_REORG_SCOPE }, guidance: '',
      engine: 'local', modelId: 'local-rules', tweaked: false,
      stats: { movedCount: 1, createdFolders: 2, dedupedCount: 0, promotedCount: 0, renamedFolders: 0 },
      rootFolders: [{
        kind: 'folder', title: 'Research', categoryKey: 'research', toolbarState: 'none', action: 'create',
        children: [{
          kind: 'folder', title: 'Docs', categoryKey: 'research', toolbarState: 'none', action: 'create',
          children: [{ kind: 'bookmark', bookmarkId: 'b1', title: 'Guide', url: 'https://example.org/guide', categoryKey: 'research', toolbarPromoted: false, sourceRoot: 'other', action: 'move' }],
        }],
      }],
      removedDuplicateIds: [], excludedCount: 0, elapsedMs: 1, createdAt: '2026-12-31T00:00:00.000Z',
    };

    const res = await handleWave8Message({
      type: 'tmto:finalizeBookmarkReorg', action: 'tweak', mode: 'category',
      proposal: validProposal, engineSource: 'local', guidance: 'flatten',
    });

    expect(res?.ok).toBe(true);
    expect(tweakBookmarkReorganization).toHaveBeenCalledTimes(1);
    expect(previewBookmarkReorganization).not.toHaveBeenCalled();
    expect((res as { ok: true; data: ReorgProposal }).data.tweaked).toBe(true);
  });

  it('P0-1: openBookmarkFolderAutoSort and Wave 8 handler force skipCloud: true when aiEngineMode is builtin/off or engineSource is builtin', async () => {
    createChromeEnv({
      otherChildren: [
        { id: 'f1', parentId: '2', title: 'Folder', syncing: false, children: [{ id: 'b1', parentId: 'f1', title: 'A', url: 'https://a.example.com', syncing: false }] },
      ],
    });
    const stubRun = {
      engine: 'local' as const, scopeMode: 'clean_window' as const, freedomMode: 'balanced' as const,
      groupedCount: 1, skippedProtectedCount: 0, unchangedCount: 0, newGroupsCreated: 1,
    };

    for (const aiEngineMode of ['builtin', 'off'] as const) {
      await savePreferences({ aiEngineMode });
      vi.mocked(organizeWithPipeline).mockResolvedValueOnce(stubRun);
      await openBookmarkFolderAutoSort({ folderId: 'f1', windowId: 1 });
      expect(organizeWithPipeline).toHaveBeenLastCalledWith(expect.objectContaining({ skipCloud: true }));
    }

    await savePreferences({ aiEngineMode: 'auto' });
    vi.mocked(organizeWithPipeline).mockResolvedValueOnce(stubRun);
    const msgRes = await handleWave8Message({
      type: 'tmto:applyPrecomputedFolderAutoSort', folderId: 'f1', windowId: 1, engineSource: 'builtin',
    });
    expect(msgRes?.ok).toBe(true);
    expect(organizeWithPipeline).toHaveBeenLastCalledWith(expect.objectContaining({ engineSource: 'builtin', skipCloud: true }));
  });

  it('P0-2 / P1-6: previewBookmarkReorganization with empty precomputedFolders and engineSource="local" stays local-rules', async () => {
    createChromeEnv({
      otherChildren: [{ id: 'b1', parentId: '2', title: 'Research Article', url: 'https://en.wikipedia.org/wiki/Tab', syncing: false }],
    });
    await saveSecrets({ geminiApiKey: 'AIzaTestFakeKey123456789012345', geminiModel: 'gemini-4-helium' });

    const direct = await previewBookmarkReorganization({
      mode: 'category', scope: { ...DEFAULT_REORG_SCOPE }, precomputedFolders: [], engineSource: 'local', skipCloud: true,
    });
    expect(direct.engine).toBe('local');
    expect(direct.modelId).toBe('local-rules');

    const msgRes = await handleWave8Message({
      type: 'tmto:finalizeBookmarkReorg', mode: 'category', engineSource: 'local', folders: [],
    });
    expect(msgRes?.ok).toBe(true);
    const data = (msgRes as { ok: true; data: ReorgProposal }).data;
    expect(data.engine).toBe('local');
    expect(data.modelId).toBe('local-rules');
  });

  it('P1-5: splitCategoryIntoIntents with precomputedGroups: [] and engineSource="local" runs local clustering fallback', async () => {
    createChromeEnv({
      tabs: [
        makeTab(10, 'https://alpha.org/a', 0),
        makeTab(11, 'https://alpha.org/b', 1),
        makeTab(12, 'https://beta.net/c', 2),
        makeTab(13, 'https://beta.net/d', 3),
        makeTab(14, 'https://gamma.io/e', 4),
        makeTab(15, 'https://alpha.org/f', 5),
        makeTab(16, 'https://beta.net/g', 6),
      ],
    });
    const seed = makeSeedTree({
      '10': ['research', null], '11': ['research', null], '12': ['research', null],
      '13': ['research', null], '14': ['research', null], '15': ['research', null], '16': ['research', null],
    });
    await replaceVirtualTree(seed);

    const direct = await splitCategoryIntoIntents({
      windowId: 1, categoryKey: 'research', precomputedGroups: [], engineSource: 'local',
    });
    expect(direct.engine).toBe('local');
    expect(direct.subgroupsCreated).toBe(2);
    expect(direct.movedTabs).toBe(6);

    await replaceVirtualTree(seed);
    const msgRes = await handleWave8Message({
      type: 'tmto:applyPrecomputedSplit', windowId: 1, categoryKey: 'research', groups: [], engineSource: 'local',
    });
    expect(msgRes?.ok).toBe(true);
    expect((msgRes as { ok: true; data: typeof direct }).data).toMatchObject({
      engine: 'local', subgroupsCreated: 2, movedTabs: 6,
    });
  });
});

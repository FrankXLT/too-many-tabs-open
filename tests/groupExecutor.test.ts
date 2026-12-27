import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GEMINI_MODEL, DEFAULT_PROTECTED_TABS, STORAGE_KEYS } from '../src/config/constants';
import { isTabProtected, runOrganize, undoLastGrouping } from '../src/grouping/groupExecutor';
import { getActivityLog } from '../src/storage/activityLog';
import { saveSecrets, setProvenanceEntries } from '../src/storage/localStore';
import type { GroupingPlan, TabGroupColor } from '../src/models/types';

function createMemoryArea() {
  const store = new Map<string, unknown>();
  return {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      const out: Record<string, unknown> = {};
      if (keys === undefined || keys === null) {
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

function makeChromeTab(id: number, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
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
  const local = createMemoryArea();
  const session = createMemoryArea();
  let nextGroupId = 500;

  const tabs = {
    query: vi.fn(async (info: chrome.tabs.QueryInfo) => {
      const all = Array.from(tabsMap.values()).map((t) => structuredClone(t));
      if (typeof info.windowId === 'number') return all.filter((t) => t.windowId === info.windowId);
      if (info.currentWindow) return all.filter((t) => t.windowId === 1);
      return all;
    }),
    get: vi.fn(async (tabId: number) => {
      const tab = tabsMap.get(tabId);
      if (!tab) throw new Error(`No tab with id: ${tabId}.`);
      return structuredClone(tab);
    }),
    group: vi.fn(async (opts: { groupId?: number; tabIds: number | [number, ...number[]]; createProperties?: { windowId?: number } }) => {
      const ids = Array.isArray(opts.tabIds) ? opts.tabIds : [opts.tabIds];
      const firstTab = tabsMap.get(ids[0] ?? -1);
      const targetId = opts.groupId ?? nextGroupId++;
      if (!groupsMap.has(targetId)) {
        groupsMap.set(targetId, {
          id: targetId,
          windowId: opts.createProperties?.windowId ?? firstTab?.windowId ?? 1,
          title: '',
          color: 'grey',
          collapsed: false,
          shared: false,
        });
      }
      for (const id of ids) {
        const tab = tabsMap.get(id);
        if (tab) tab.groupId = targetId;
      }
      return targetId;
    }),
    ungroup: vi.fn(async (tabIds: number | [number, ...number[]]) => {
      const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
      for (const id of ids) {
        const tab = tabsMap.get(id);
        if (tab) tab.groupId = -1;
      }
    }),
    move: vi.fn(async (tabId: number, props: { windowId?: number; index: number }) => {
      const tab = tabsMap.get(tabId);
      if (!tab) throw new Error(`No tab with id: ${tabId}.`);
      if (props.windowId !== undefined) tab.windowId = props.windowId;
      tab.index = props.index;
      return structuredClone(tab);
    }),
    remove: vi.fn(async () => undefined),
  };

  const tabGroups = {
    TAB_GROUP_ID_NONE: -1,
    query: vi.fn(async () => Array.from(groupsMap.values()).map((g) => structuredClone(g))),
    get: vi.fn(async (groupId: number) => {
      const group = groupsMap.get(groupId);
      if (!group) throw new Error(`No group with id: ${groupId}.`);
      return structuredClone(group);
    }),
    update: vi.fn(async (groupId: number, props: { title?: string; color?: TabGroupColor; collapsed?: boolean }) => {
      const group = groupsMap.get(groupId);
      if (!group) throw new Error(`No group with id: ${groupId}.`);
      if (props.title !== undefined) group.title = props.title;
      if (props.color !== undefined) group.color = props.color;
      if (props.collapsed !== undefined) group.collapsed = props.collapsed;
      return structuredClone(group);
    }),
  };

  const windows = {
    getAll: vi.fn(async () => [{ id: 1, focused: true, alwaysOnTop: false, incognito: false, type: 'normal' as const }]),
  };

  return {
    chromeMock: { storage: { local, session }, tabs, tabGroups, windows },
    tabsMap,
    groupsMap,
    addTab: (id: number, overrides: Partial<chrome.tabs.Tab> = {}) => {
      const tab = makeChromeTab(id, overrides);
      tabsMap.set(id, tab);
      return tab;
    },
    addGroup: (id: number, title: string, color: TabGroupColor = 'blue', collapsed = false, windowId = 1) => {
      groupsMap.set(id, { id, windowId, title, color, collapsed, shared: false });
    },
  };
}

function makeGeminiSuccessFetch(plan: GroupingPlan) {
  return vi.fn<typeof fetch>(async () =>
    new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(plan) }] } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  );
}

describe('groupExecutor', () => {
  let stub: ReturnType<typeof createChromeStub>;

  beforeEach(() => {
    stub = createChromeStub();
    vi.stubGlobal('chrome', stub.chromeMock);
  });

  it('isTabProtected skips pinned, audible, and exact or wildcard protected domains', () => {
    expect(isTabProtected(makeChromeTab(1, { pinned: true }), DEFAULT_PROTECTED_TABS)).toBe(true);
    expect(isTabProtected(makeChromeTab(2, { audible: true }), DEFAULT_PROTECTED_TABS)).toBe(true);
    expect(isTabProtected(makeChromeTab(3, { url: 'https://router.lan/admin' }), DEFAULT_PROTECTED_TABS)).toBe(true);
    expect(isTabProtected(makeChromeTab(4, { url: 'https://grafana.app.internal/d/1' }), DEFAULT_PROTECTED_TABS)).toBe(true);
    expect(isTabProtected(makeChromeTab(5, { url: 'https://github.com/org/repo' }), DEFAULT_PROTECTED_TABS)).toBe(false);
  });

  it('returns emptyReason when there are no ungrouped tabs to organize', async () => {
    const result = await runOrganize({ scopeMode: 'organize_ungrouped' });

    expect(result.groupedCount).toBe(0);
    expect(result.emptyReason).toBe('No ungrouped tabs to organize.');
    expect(stub.chromeMock.tabs.remove).not.toHaveBeenCalled();
  });

  it('never passes protected tabs to Gemini prompt and never moves them with tabs.group', async () => {
    await saveSecrets({ geminiApiKey: 'AIzaTestKeyProtected' });
    stub.addTab(1, { pinned: true, url: 'https://github.com/pinned', title: 'Pinned Secret' });
    stub.addTab(2, { audible: true, url: 'https://spotify.com/play', title: 'Playing Music' });
    stub.addTab(3, { url: 'https://router.lan/status', title: 'Home Router Admin' });
    stub.addTab(4, { url: 'https://metrics.app.internal/cpu', title: 'Internal Grafana' });
    stub.addTab(5, { url: 'https://github.com/org/repo', title: 'Repo PR' });

    const fetchImpl = makeGeminiSuccessFetch({
      groups: [{ categoryKey: 'work-and-projects', title: 'Work and Projects', isStandingBase: true, purposeNote: 'Dev repo', tabIndices: [0] }],
    });

    const result = await runOrganize({ scopeMode: 'organize_ungrouped', fetchImpl });

    expect(result.engine).toBe('ai');
    expect(result.modelUsed).toBe(DEFAULT_GEMINI_MODEL);
    expect(['MINIMAL', 'LOW']).toContain(result.thinkingLevel);
    expect(typeof result.elapsedMs).toBe('number');
    expect(result.skippedProtectedCount).toBe(4);
    expect(result.groupedCount).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const requestBody = String(fetchImpl.mock.calls[0]?.[1]?.body ?? '');
    expect(requestBody).not.toContain('Pinned Secret');
    expect(requestBody).not.toContain('Playing Music');
    expect(requestBody).not.toContain('router.lan');
    expect(requestBody).not.toContain('app.internal');
    expect(requestBody).toContain('Repo PR');

    const logMessages = (await getActivityLog()).map((entry) => entry.message);
    expect(logMessages.some((m) => m.includes(`Calling ${DEFAULT_GEMINI_MODEL} (thinking: ${result.thinkingLevel}`))).toBe(true);
    expect(logMessages.some((m) => m.includes(`${DEFAULT_GEMINI_MODEL} (thinking: ${result.thinkingLevel}) returned 1 groups in `) && m.includes(' ms.'))).toBe(true);

    for (const id of [1, 2, 3, 4]) {
      expect(stub.tabsMap.get(id)?.groupId).toBe(-1);
    }
    expect(stub.chromeMock.tabs.remove).not.toHaveBeenCalled();
  });

  it('includes existing manual groups in AI prompt and reuses groupId without duplicates', async () => {
    await saveSecrets({ geminiApiKey: 'AIzaTestKeyManual' });
    stub.addGroup(50, 'Solar Cabin', 'green');
    stub.addTab(1, { groupId: 50, url: 'https://renogy.com/inverter', title: 'Inverter Spec' });
    stub.addTab(2, { url: 'https://amazon.com/solar-wire', title: '10AWG Solar Wire' });

    const fetchImpl = makeGeminiSuccessFetch({
      groups: [{ categoryKey: 'solar-cabin', title: 'Solar Cabin', isStandingBase: false, purposeNote: 'Cabin parts', tabIndices: [0] }],
    });

    const result = await runOrganize({ scopeMode: 'organize_ungrouped', fetchImpl });

    const requestBody = String(fetchImpl.mock.calls[0]?.[1]?.body ?? '');
    expect(requestBody).toContain('Solar Cabin');
    expect(stub.chromeMock.tabs.group).toHaveBeenCalledWith({ groupId: 50, tabIds: [2] });
    expect(result.newGroupsCreated).toBe(0);
    expect(stub.groupsMap.size).toBe(1);
  });

  it('falls back locally without API key and on HTTP 429 with zero retries and no key leak', async () => {
    stub.addTab(1, { url: 'https://github.com/my/project', title: 'Project PR' });
    const noKeyResult = await runOrganize({ scopeMode: 'organize_ungrouped' });

    expect(noKeyResult.engine).toBe('local');
    expect(noKeyResult.fallbackReason).toBe('No Gemini API key saved — used local domain rules.');
    expect(noKeyResult.groupedCount).toBe(1);

    const apiKey = 'AIzaSuperSecretNeverEchoKey';
    await saveSecrets({ geminiApiKey: apiKey });
    stub.addTab(2, { url: 'https://chase.com/accounts', title: 'Chase Checking' });
    const fetch429 = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ error: { message: 'Rate limited' } }), { status: 429 }),
    );

    const quotaResult = await runOrganize({ scopeMode: 'organize_ungrouped', fetchImpl: fetch429 });

    expect(fetch429).toHaveBeenCalledTimes(1);
    expect(quotaResult.engine).toBe('local');
    expect(quotaResult.fallbackReason).toContain('HTTP 429');
    expect(quotaResult.fallbackReason).toContain('Rate limited');
    expect(quotaResult.fallbackReason).not.toContain(apiKey);
    expect(quotaResult.groupedCount).toBe(1);
  });

  it('acquires and releases tmto:mutationLock even when tabs.group throws', async () => {
    stub.addTab(1, { url: 'https://github.com/org/repo', title: 'Repo' });
    stub.chromeMock.tabs.group.mockRejectedValueOnce(new Error('Chrome tab group failed'));

    await expect(runOrganize({ scopeMode: 'organize_ungrouped' })).rejects.toThrow('Chrome tab group failed');

    expect(stub.chromeMock.storage.session.set).toHaveBeenCalledWith(
      expect.objectContaining({ [STORAGE_KEYS.session.mutationLock]: expect.objectContaining({ token: expect.any(String) }) }),
    );
    const lockCheck = await stub.chromeMock.storage.session.get(STORAGE_KEYS.session.mutationLock);
    expect(lockCheck[STORAGE_KEYS.session.mutationLock]).toBeUndefined();
    expect(stub.chromeMock.tabs.remove).not.toHaveBeenCalled();
  });

  it('retains only the 5 most recent snapshots in tmto:undoStack with FIFO eviction', async () => {
    for (let i = 1; i <= 6; i += 1) {
      stub.addTab(100 + i, { url: `https://github.com/org/repo-${i}`, title: `Repo ${i}` });
      await runOrganize({ scopeMode: 'organize_ungrouped' });
    }

    const stored = await stub.chromeMock.storage.session.get(STORAGE_KEYS.session.undoStack);
    const stack = stored[STORAGE_KEYS.session.undoStack] as Array<{ tabs: Array<{ tabId: number }> }>;

    expect(stack).toHaveLength(5);
    expect(stack.map((snap) => snap.tabs[0]?.tabId)).toEqual([102, 103, 104, 105, 106]);
  });

  it('undoLastGrouping reverses ungrouped tabs, grouped tab metadata, and previousProvenance', async () => {
    stub.addGroup(10, 'Work and Projects', 'blue', true);
    stub.addTab(1, { groupId: 10, index: 0, url: 'https://chase.com/statement', title: 'Chase Checking Statement' });
    stub.addTab(2, { groupId: -1, index: 1, url: 'https://github.com/org/app', title: 'GitHub App PR' });
    await setProvenanceEntries({
      '1': { assignedBy: 'user', assignedGroupKey: 'work-and-projects', updatedAt: '2026-01-01T00:00:00.000Z' },
    });

    await runOrganize({ scopeMode: 'clean_window' });
    expect(stub.tabsMap.get(1)?.groupId).not.toBe(10);
    expect(stub.tabsMap.get(2)?.groupId).toBe(10);

    const undoResult = await undoLastGrouping();

    expect(undoResult).toEqual({ restoredTabs: 2, remainingSteps: 0, skippedClosedTabs: 0 });
    expect(stub.chromeMock.tabs.ungroup).toHaveBeenCalledWith([2]);
    expect(stub.tabsMap.get(2)?.groupId).toBe(-1);
    expect(stub.tabsMap.get(1)?.groupId).toBe(10);
    expect(stub.groupsMap.get(10)).toMatchObject({ title: 'Work and Projects', color: 'blue', collapsed: true });

    const provStored = await stub.chromeMock.storage.session.get(STORAGE_KEYS.session.provenance);
    expect(provStored[STORAGE_KEYS.session.provenance]).toEqual({
      '1': { assignedBy: 'user', assignedGroupKey: 'work-and-projects', updatedAt: '2026-01-01T00:00:00.000Z' },
    });
  });

  it('undoLastGrouping gracefully skips closed tabs without aborting restoration of remaining tabs', async () => {
    stub.addTab(1, { url: 'https://github.com/org/one', title: 'Repo One' });
    stub.addTab(2, { url: 'https://github.com/org/two', title: 'Repo Two' });

    await runOrganize({ scopeMode: 'organize_ungrouped' });
    stub.tabsMap.delete(2);

    const undoResult = await undoLastGrouping();

    expect(undoResult).toEqual({ restoredTabs: 1, remainingSteps: 0, skippedClosedTabs: 1 });
    expect(stub.tabsMap.get(1)?.groupId).toBe(-1);
  });

  it('logs Helium MINIMAL to LOW thinking fallback on HTTP 400 and records active tier and elapsedMs', async () => {
    await saveSecrets({ geminiApiKey: 'AIzaTestKeyHelium', geminiModel: 'gemini-4-helium' });
    stub.addTab(1, { url: 'https://github.com/org/repo', title: 'Repo' });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'work-and-projects', title: 'Work and Projects', isStandingBase: true, purposeNote: 'Dev', tabIndices: [0] }],
    };
    let calls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: 'thinkingLevel MINIMAL unsupported' } }), { status: 400 });
      }
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(plan) }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const result = await runOrganize({ scopeMode: 'organize_ungrouped', fetchImpl });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.engine).toBe('ai');
    expect(result.modelUsed).toBe('gemini-4-helium');
    expect(result.thinkingLevel).toBe('LOW');
    expect(typeof result.elapsedMs).toBe('number');
    const logMessages = (await getActivityLog()).map((entry) => entry.message);
    expect(logMessages.some((m) => m.includes('Calling gemini-4-helium (thinking: MINIMAL'))).toBe(true);
    expect(logMessages.some((m) => m.includes('HTTP 400 on MINIMAL — retrying LOW'))).toBe(true);
    expect(logMessages.some((m) => m.includes('gemini-4-helium (thinking: LOW) returned 1 groups in ') && m.includes(' ms.'))).toBe(true);
  });
});

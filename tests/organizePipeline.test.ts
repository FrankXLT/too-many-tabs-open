import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../src/config/constants';
import { maybeAutoRoutePinnedTab, organizeWithPipeline } from '../src/grouping/organizePipeline';
import { getActiveRun, getActivityLog } from '../src/storage/activityLog';
import { listDomainRules, pinDomainRule, recordDomainLearn } from '../src/storage/domainRuleStore';
import { acquireMutationLock, getTaxonomy, peekUndoStack, releaseMutationLock, saveSecrets } from '../src/storage/localStore';
import { getVirtualTree, replaceVirtualTree } from '../src/storage/virtualTreeStore';
import { getWindowFingerprints, reopenClosedWindow } from '../src/storage/windowPersistence';
import type { ActiveRunPhase, VirtualTreeState } from '../src/models/types';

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

function setupChromeEnv(initialTabs: chrome.tabs.Tab[] = [], windowIds: number[] = [1]) {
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
      const idSet = new Set(ids);
      const rest = Array.from(tabsMap.values()).filter((t) => t.windowId === targetWinId && !idSet.has(t.id!)).sort((a, b) => a.index - b.index);
      const at = props.index < 0 ? rest.length : Math.min(props.index, rest.length);
      moved.forEach((t) => { t.windowId = targetWinId; });
      rest.splice(at, 0, ...moved);
      rest.forEach((t, i) => { t.index = i; });
      reindex(targetWinId);
      return moved.map((t) => structuredClone(t));
    }),
    group: vi.fn(async () => 999),
  };
  const windows = { getAll: vi.fn(async () => Array.from(windowsMap.values()).map((w) => structuredClone(w))) };
  const alarms = { create: vi.fn(async () => undefined) };
  vi.stubGlobal('chrome', { tabs, windows, alarms, storage: { local, session, sync } });
  return { tabsMap, tabs, alarms, local, session };
}

function geminiJsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function seedWindowTree(winId: number, assignments: Record<string, [string, 'rule' | 'ai' | 'user']>, detachedTabIds: number[] = []): VirtualTreeState {
  const now = '2026-12-28T00:00:00.000Z';
  return {
    schemaVersion: 1,
    detachedTabIds,
    windows: {
      [String(winId)]: {
        windowId: winId, subgroups: {}, collapsedCategories: [], updatedAt: now,
        assignments: Object.fromEntries(Object.entries(assignments).map(([id, [categoryKey, assignedBy]]) => [
          id, { tabId: Number(id), windowId: winId, categoryKey, subgroupId: null, assignedBy, updatedAt: now },
        ])),
      },
    },
  };
}

describe('organizePipeline', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('1. standard Organize with 100% matched pinned/high-confidence rules skips Gemini completely', async () => {
    const env = setupChromeEnv([
      makeTab(1, 'https://mail.google.com', { index: 0, pinned: true }),
      makeTab(2, 'https://amazon.com/dp/123', { index: 1, title: 'Amazon Cart' }),
      makeTab(3, 'https://rust-lang.org/learn', { index: 2, title: 'Rust Docs' }),
    ]);
    const taxonomy = await getTaxonomy();
    await pinDomainRule('amazon.com', 'shopping', taxonomy);
    expect(await recordDomainLearn([{ urlOrDomain: 'github.com', categoryKey: 'productivity', source: 'drag' }], taxonomy)).toBe(0);
    await recordDomainLearn([{ urlOrDomain: 'rust-lang.org', categoryKey: 'productivity', source: 'drag' }], taxonomy);
    await saveSecrets({ geminiApiKey: 'AIzaTestKey1234567890123456', geminiModel: 'gemini-4-helium' });

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const phases: ActiveRunPhase[] = [];
    const res = await organizeWithPipeline({
      scopeMode: 'clean_window', freedomMode: 'balanced', activeWindowId: 1, onPhase: (p) => phases.push(p),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.engine).toBe('local');
    expect(res.groupedCount).toBe(2);
    expect(res.skippedProtectedCount).toBe(1);
    expect(res.metrics).toMatchObject({ geminiMs: 0, modelId: 'local-rules', localCount: 2, aiCount: 0, mode: 'group' });
    expect(phases).toEqual(['local_rules', 'complete']);

    const tree = await getVirtualTree();
    expect(tree.windows['1']?.assignments['2']?.assignedBy).toBe('rule');
    expect(tree.windows['1']?.assignments['2']?.categoryKey).toBe('shopping');
    expect(tree.windows['1']?.assignments['3']?.categoryKey).toBe('productivity');
    expect(env.tabs.move).toHaveBeenCalledWith([3, 2], { index: 1 });
    expect((await peekUndoStack()).at(-1)?.kind).toBe('wave2-organize');
    expect((await getWindowFingerprints()).active['1']?.tabs.length).toBe(3);

    const active = await getActiveRun();
    expect(active.running).toBe(false);
    expect(active.phase).toBe('complete');
    const log = await getActivityLog();
    expect(log.at(-1)?.message).toContain('model=local-rules');
    expect(log.at(-1)?.message).toContain('gemini=0ms');
  });

  it('2. standard Organize with mixed tabs sends ONLY unmatched tabs to Gemini and learns unpinned rules', async () => {
    setupChromeEnv([
      makeTab(10, 'https://github.com/acme/app', { index: 0, title: 'Acme Repo' }),
      makeTab(11, 'https://novel-site.example.org/guide', { index: 1, title: 'Novel Reference Guide' }),
    ]);
    const taxonomy = await getTaxonomy();
    await pinDomainRule('github.com', 'productivity', taxonomy);
    await saveSecrets({ geminiApiKey: 'AIzaTestMixedKey0123456789012', geminiModel: 'gemini-4-helium' });

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const promptText = String(body.contents?.[0]?.parts?.[0]?.text ?? '');
      const jsonStart = promptText.indexOf('{');
      const payload = JSON.parse(promptText.slice(jsonStart));
      expect(payload.tabs).toHaveLength(1);
      expect(payload.tabs[0].subdomainHost).toBe('novel-site.example.org');
      return geminiJsonResponse({ groups: [{ target: 'research', tabs: [0] }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await organizeWithPipeline({ scopeMode: 'organize_ungrouped', freedomMode: 'balanced', activeWindowId: 1 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.engine).toBe('ai');
    expect(res.groupedCount).toBe(2);
    expect(res.metrics).toMatchObject({ localCount: 1, aiCount: 1, modelId: 'gemini-4-helium', mode: 'group' });

    const assigns = (await getVirtualTree()).windows['1']?.assignments ?? {};
    expect(assigns['10']).toMatchObject({ categoryKey: 'productivity', assignedBy: 'rule' });
    expect(assigns['11']).toMatchObject({ categoryKey: 'research', assignedBy: 'ai' });

    const learned = await listDomainRules(taxonomy);
    expect(learned.find((r) => r.domain === 'novel-site.example.org')).toMatchObject({
      categoryKey: 'research', pinned: false, hitCount: 1,
    });
  });

  it('3. Organize + Intents invokes ONE single group_and_split call, emits phases, and records metrics', async () => {
    setupChromeEnv([
      makeTab(20, 'https://github.com/org/pr-1', { index: 0, title: 'PR 1' }),
      makeTab(21, 'https://solar.example.com/kit-12v', { index: 1, title: '12V Solar Kit' }),
      makeTab(22, 'https://solar.example.com/mppt', { index: 2, title: 'MPPT Charge Controller' }),
      makeTab(23, 'https://displays.example.com/oled', { index: 3, title: '32in OLED Monitor' }),
      makeTab(24, 'https://displays.example.com/arm', { index: 4, title: 'Monitor Arm' }),
      makeTab(25, 'https://solar.example.com/battery', { index: 5, title: 'LiFePO4 Battery' }),
      makeTab(26, 'https://displays.example.com/stand', { index: 6, title: 'Desk Riser' }),
    ]);
    const taxonomy = await getTaxonomy();
    await pinDomainRule('github.com', 'productivity', taxonomy);
    await saveSecrets({ geminiApiKey: 'AIzaTestIntentsKey01234567890', geminiModel: 'gemini-4-helium' });

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      expect(body.generationConfig.thinkingConfig.thinkingLevel).toBe('MINIMAL');
      expect(body.generationConfig.responseJsonSchema.properties.groups.items.required).toEqual(['target', 'tabs', 'intents']);
      return geminiJsonResponse({
        groups: [
          { target: 'productivity', tabs: [1], intents: [] },
          {
            target: 'shopping',
            tabs: [],
            intents: [
              { label: 'Solar Setup', tabs: [2, 3, 6] },
              { label: 'Desk Displays', tabs: [4, 5, 7] },
            ],
          },
        ],
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const phases: ActiveRunPhase[] = [];
    const res = await organizeWithPipeline({
      scopeMode: 'clean_window', freedomMode: 'balanced', activeWindowId: 1, withIntents: true, onPhase: (p) => phases.push(p),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(phases).toEqual(['local_rules', 'sending', 'waiting', 'complete']);
    expect(res.engine).toBe('ai');
    expect(res.modelUsed).toBe('gemini-4-helium');
    expect(res.metrics).toMatchObject({ localCount: 1, aiCount: 6, modelId: 'gemini-4-helium', mode: 'group_and_split' });

    const win = (await getVirtualTree()).windows['1']!;
    expect(Object.values(win.subgroups).map((s) => s.title).sort()).toEqual(['Desk Displays', 'Solar Setup']);
    expect(win.assignments['20']?.categoryKey).toBe('productivity');
    expect(win.assignments['21']?.subgroupId).toBeTruthy();

    const lastLog = (await getActivityLog()).at(-1);
    expect(lastLog?.message).toContain('localRules=');
    expect(lastLog?.message).toContain('gemini=');
    expect(lastLog?.message).toContain('total=');
    expect(lastLog?.message).toContain('model=gemini-4-helium');
  });

  it('4. Organize + Intents skips Gemini when all matched & <4 per bucket, and falls back offline without key', async () => {
    setupChromeEnv([
      makeTab(30, 'https://github.com/a', { index: 0, title: 'Repo A' }),
      makeTab(31, 'https://amazon.com/dp/1', { index: 1, title: 'Item 1' }),
    ]);
    const taxonomy = await getTaxonomy();
    await pinDomainRule('github.com', 'productivity', taxonomy);
    await pinDomainRule('amazon.com', 'shopping', taxonomy);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const skipped = await organizeWithPipeline({ scopeMode: 'clean_window', freedomMode: 'balanced', activeWindowId: 1, withIntents: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(skipped.metrics).toMatchObject({ geminiMs: 0, modelId: 'local-rules', mode: 'group_and_split' });

    // Offline fallback (no API key) with >=4 tabs in one category and >=3 sharing a registrable domain
    setupChromeEnv([
      makeTab(40, 'https://solar.org/1', { index: 0, title: 'Solar 1' }),
      makeTab(41, 'https://solar.org/2', { index: 1, title: 'Solar 2' }),
      makeTab(42, 'https://solar.org/3', { index: 2, title: 'Solar 3' }),
      makeTab(43, 'https://alpha.org/x', { index: 3, title: 'Alpha X' }),
      makeTab(44, 'https://alpha.org/y', { index: 4, title: 'Alpha Y' }),
    ]);
    const offline = await organizeWithPipeline({ scopeMode: 'clean_window', freedomMode: 'balanced', activeWindowId: 1, withIntents: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(offline.engine).toBe('local');
    expect(offline.fallbackReason).toContain('No Gemini API key');
    expect(offline.metrics).toMatchObject({ geminiMs: 0, modelId: 'local-rules', mode: 'group_and_split' });
    const win = (await getVirtualTree()).windows['1']!;
    expect(Object.values(win.subgroups).some((s) => s.title === 'Solar' && s.origin === 'local')).toBe(true);
    expect(Object.values(win.subgroups).some((s) => s.title === 'Alpha')).toBe(false);
    expect(win.assignments['43']?.subgroupId).toBeNull();
    expect(win.assignments['44']?.subgroupId).toBeNull();
  });

  it('4b. Organize + Intents runs Gemini once for >=4 matched local tabs and scrubs secret on error fallback', async () => {
    setupChromeEnv([
      makeTab(60, 'https://github.com/a/1', { index: 0, title: 'PR 1' }),
      makeTab(61, 'https://github.com/a/2', { index: 1, title: 'PR 2' }),
      makeTab(62, 'https://docs.google.com/d/1', { index: 2, title: 'Spec 1' }),
      makeTab(63, 'https://docs.google.com/d/2', { index: 3, title: 'Spec 2' }),
    ]);
    const taxonomy = await getTaxonomy();
    await pinDomainRule('github.com', 'productivity', taxonomy);
    await pinDomainRule('docs.google.com', 'productivity', taxonomy);
    await saveSecrets({ geminiApiKey: 'AIzaSecretFallbackKey012345678', geminiModel: 'gemini-4-helium' });

    const errorFetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Bad AIzaSecretFallbackKey012345678' } }), { status: 403 }));
    vi.stubGlobal('fetch', errorFetch);

    const res = await organizeWithPipeline({ scopeMode: 'clean_window', freedomMode: 'balanced', activeWindowId: 1, withIntents: true });
    expect(errorFetch).toHaveBeenCalledTimes(1);
    expect(res.engine).toBe('local');
    expect(res.fallbackReason).toContain('[redacted]');
    expect(res.fallbackReason).not.toContain('AIzaSecretFallbackKey012345678');
    expect((await getActivityLog()).at(-1)?.message).not.toContain('AIzaSecretFallbackKey012345678');
  });

  it('5. maybeAutoRoutePinnedTab routes pinned rules in 0ms, ignores learned/protected/detached, respects user drags', async () => {
    const env = setupChromeEnv([
      makeTab(1, 'https://mail.google.com', { index: 0, pinned: true }),
      makeTab(50, 'https://github.com/org/repo', { index: 1 }),
      makeTab(51, 'https://medium.com/post', { index: 2 }),
      makeTab(52, 'https://router.lan/settings', { index: 3 }),
      makeTab(53, 'https://github.com/detached', { index: 4 }),
      makeTab(54, 'https://github.com/audible', { index: 5, audible: true }),
      makeTab(55, 'https://github.com/dragged', { index: 6 }),
      makeTab(56, 'chrome://settings', { index: 7 }),
    ]);
    const taxonomy = await getTaxonomy();
    await pinDomainRule('github.com', 'productivity', taxonomy);
    await recordDomainLearn([{ urlOrDomain: 'medium.com', categoryKey: 'research', source: 'drag' }], taxonomy);
    await replaceVirtualTree(seedWindowTree(1, { '55': ['shopping', 'user'] }, [53]));

    // Pinned rule routes immediately and wakes empty category
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(50)!)).toBe(true);
    expect((await getVirtualTree()).windows['1']?.assignments['50']).toMatchObject({
      categoryKey: 'productivity', subgroupId: null, assignedBy: 'rule',
    });
    expect(env.tabs.move).toHaveBeenCalled();

    // Same category already -> returns false
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(50)!)).toBe(false);

    // Unpinned high-confidence learned rule -> false
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(51)!)).toBe(false);

    // Protected domain, detached tab, audible tab, pinned tab, chrome:// URL -> all false
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(52)!)).toBe(false);
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(53)!)).toBe(false);
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(54)!)).toBe(false);
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(1)!)).toBe(false);
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(56)!)).toBe(false);

    // Manual user drag respected unless urlChanged is true
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(55)!)).toBe(false);
    expect((await getVirtualTree()).windows['1']?.assignments['55']?.categoryKey).toBe('shopping');
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(55)!, { urlChanged: true })).toBe(true);
    expect((await getVirtualTree()).windows['1']?.assignments['55']?.categoryKey).toBe('productivity');
  });

  it('6. combinedIntentSchema redacts Google API keys and JWTs in prompt titles and echoed intent labels', async () => {
    const apiKey = 'AIzaSyTestLeakKey12345678901234';
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.sig12345';
    setupChromeEnv([
      makeTab(70, 'https://auth.example.com/1', { index: 0, title: `Token ${apiKey}` }),
      makeTab(71, 'https://auth.example.com/2', { index: 1, title: `Session ${jwt}` }),
      makeTab(72, 'https://auth.example.com/3', { index: 2, title: 'Auth Docs' }),
    ]);
    await saveSecrets({ geminiApiKey: 'AIzaTestCombinedSecret012345678', geminiModel: 'gemini-4-helium' });

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const text = String(JSON.parse(String(init?.body ?? '{}')).contents?.[0]?.parts?.[0]?.text ?? '');
      expect(text).not.toContain(apiKey);
      expect(text).not.toContain(jwt);
      const payload = JSON.parse(text.slice(text.indexOf('{')));
      expect(payload.tabs[0].title).toBe('Token redacted');
      expect(payload.tabs[1].title).toBe('Session redacted');
      return geminiJsonResponse({
        groups: [{ target: 'productivity', tabs: [], intents: [{ label: `Key ${apiKey} ${jwt}`, tabs: [1, 2, 3] }] }],
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await organizeWithPipeline({ scopeMode: 'clean_window', freedomMode: 'balanced', activeWindowId: 1, withIntents: true });
    expect(res.engine).toBe('ai');
    const titles = Object.values((await getVirtualTree()).windows['1']!.subgroups).map((s) => s.title);
    expect(titles).toEqual(['Key redacted redacted']);
    expect(titles[0]).not.toContain('AIza');
    expect(titles[0]).not.toContain('eyJ');
  });

  it('7. split-batch domain dedup skips ties and learns strict-majority domain rules only once per run', async () => {
    setupChromeEnv([
      makeTab(80, 'https://www.split-tie.example.com/1', { index: 0, title: 'Tie 1' }),
      makeTab(81, 'https://split-tie.example.com/2', { index: 1, title: 'Tie 2' }),
      makeTab(82, 'https://www.split-win.example.com/1', { index: 2, title: 'Win 1' }),
      makeTab(83, 'https://split-win.example.com/2', { index: 3, title: 'Win 2' }),
      makeTab(84, 'https://split-win.example.com/3', { index: 4, title: 'Win 3' }),
    ]);
    const taxonomy = await getTaxonomy();
    await saveSecrets({ geminiApiKey: 'AIzaTestDedupKey01234567890123', geminiModel: 'gemini-4-helium' });

    vi.stubGlobal('fetch', vi.fn(async () => geminiJsonResponse({
      groups: [
        { target: 'research', tabs: [0] },
        { target: 'shopping', tabs: [1, 4] },
        { target: 'productivity', tabs: [2, 3] },
      ],
    })));

    await organizeWithPipeline({ scopeMode: 'clean_window', freedomMode: 'balanced', activeWindowId: 1 });
    const learned = await listDomainRules(taxonomy);
    expect(learned.find((r) => r.domain === 'split-tie.example.com')).toBeUndefined();
    expect(learned.find((r) => r.domain === 'split-win.example.com')).toMatchObject({
      categoryKey: 'productivity', pinned: false, hitCount: 1,
    });
  });

  it('8. maybeAutoRoutePinnedTab returns false when mutation lock is busy or window reopen is in progress', async () => {
    const env = setupChromeEnv([makeTab(50, 'https://github.com/org/repo', { index: 0 })]);
    const taxonomy = await getTaxonomy();
    await pinDomainRule('github.com', 'productivity', taxonomy);

    const lockToken = await acquireMutationLock();
    expect(lockToken).toBeTruthy();
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(50)!)).toBe(false);
    await releaseMutationLock(lockToken!);

    await env.local.set({
      [STORAGE_KEYS.local.windowFingerprints]: {
        schemaVersion: 1, updatedAt: '2026-12-28T00:00:00.000Z', active: {},
        closed: [{
          snapshotId: 'snap-1', closedAt: '2026-12-28T00:00:00.000Z', collapsedCategories: [], subgroups: [],
          categoryKeys: ['productivity'], tabCount: 2,
          tabs: [
            { urlSig: 'https://example.com/1', reopenUrl: 'https://example.com/1', title: '1', position: 0, categoryKey: 'productivity', subgroupKey: null, pinned: false },
            { urlSig: 'https://example.com/2', reopenUrl: 'https://example.com/2', title: '2', position: 1, categoryKey: 'productivity', subgroupKey: null, pinned: false },
          ],
        }],
      },
    });
    let releaseCreate!: (tab: chrome.tabs.Tab) => void;
    (chrome.windows as unknown as Record<string, unknown>).create = vi.fn(async () => ({
      id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal',
      tabs: [makeTab(101, 'https://example.com/1', { windowId: 1, index: 0 })],
    }));
    (chrome.tabs as unknown as Record<string, unknown>).create = vi.fn(
      () => new Promise<chrome.tabs.Tab>((resolve) => { releaseCreate = resolve; }),
    );

    const reopenPromise = reopenClosedWindow('snap-1');
    for (let i = 0; i < 10 && !releaseCreate; i += 1) await Promise.resolve();
    expect(releaseCreate).toBeTypeOf('function');
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(50)!)).toBe(false);

    releaseCreate(makeTab(102, 'https://example.com/2', { windowId: 1, index: 1 }));
    await reopenPromise;
    expect(await maybeAutoRoutePinnedTab(env.tabsMap.get(50)!)).toBe(true);
  });
});

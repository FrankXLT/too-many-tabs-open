import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBookmarkIndexMap, chunkIntoBatches, planBookmarkReorgWithBuiltInAi,
  planCombinedWithBuiltInAi, planSplitCategoryWithBuiltInAi, planStandardWithBuiltInAi, sanitizeBuiltInTitle,
} from '../src/ai/builtInAiPlanner';
import { BUILT_IN_AI_BATCH_CAP, STORAGE_KEYS } from '../src/config/constants';
import { createWave8BuiltInAiController, type Wave8WiringHost } from '../entrypoints/sidepanel/wave8BuiltInAiWiring';
import type {
  AiEngineMode, BuiltInAiStatusSnapshot, LanguageModelConstructor, LanguageModelCreateOptions,
  LanguageModelDownloadProgressEvent, LanguageModelSession, OrganizeRunResult, PreparedBookmarkItem, PreparedTabItem,
} from '../src/models/types';
import { getPreferences, savePreferences } from '../src/storage/localStore';
import type { StatusFooterController } from '../src/ui/statusFooter';

const ORIGINAL_HAD_LM = 'LanguageModel' in globalThis;
const ORIGINAL_LM = (globalThis as { LanguageModel?: unknown }).LanguageModel;
const STD_SEL = { scopeMode: 'organize_ungrouped', freedomMode: 'balanced', withIntents: false } as const;
const CATEGORIES = [
  { key: 'dev', label: 'Development', description: 'Code and API docs' },
  { key: 'work', label: 'Work', description: 'Team apps and tickets' },
  { key: 'other', label: 'Other', description: 'Fallback bucket' },
];

function setGlobalLanguageModel(api: Partial<LanguageModelConstructor> | undefined): void {
  if (api === undefined) { Reflect.deleteProperty(globalThis, 'LanguageModel'); return; }
  Object.defineProperty(globalThis, 'LanguageModel', { value: api, configurable: true, writable: true });
}

function makeNamedError(name: string, message = name): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

function hasMaxLengthKey(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => hasMaxLengthKey(item));
  return Object.entries(value as Record<string, unknown>).some(([k, v]) => k === 'maxLength' || hasMaxLengthKey(v));
}

const makeTabs = (count: number): PreparedTabItem[] =>
  Array.from({ length: count }, (_, i) => ({
    tabId: 100 + i, windowId: 1, url: `https://example-${i}.dev/docs/${i}`, title: `Example Tab ${i}`, domain: `example-${i}.dev`,
  }));

const makeBookmarks = (count: number): PreparedBookmarkItem[] =>
  Array.from({ length: count }, (_, i) => ({
    bookmarkId: `bm-${i}`, title: `Bookmark ${i}`, domain: `docs-${i}.dev`, url: `https://docs-${i}.dev/${i}`, parentPath: 'Bookmarks Bar/Tech',
  }));

interface LmPromptRecord { systemPrompt: string; userPrompt: string; responseConstraint?: Record<string, unknown>; }

function createLmMock(opts: {
  availability?: string | (() => Promise<string> | string);
  onPrompt?: (rec: LmPromptRecord, callIndex: number) => Promise<string> | string;
  onCreate?: (options?: LanguageModelCreateOptions) => Promise<void> | void;
  measureUsage?: number;
}) {
  const promptCalls: LmPromptRecord[] = [];
  const availability = vi.fn(async () =>
    typeof opts.availability === 'function' ? await opts.availability() : (opts.availability ?? 'available'),
  );
  const create = vi.fn(async (createOpts?: LanguageModelCreateOptions): Promise<LanguageModelSession> => {
    await opts.onCreate?.(createOpts);
    const systemPrompt = createOpts?.initialPrompts?.find((m) => m.role === 'system')?.content ?? '';
    return {
      contextWindow: 4096, contextUsage: 100,
      measureContextUsage: vi.fn(async () => opts.measureUsage ?? 100),
      prompt: vi.fn(async (input, promptOpts) => {
        const userPrompt = typeof input === 'string' ? input : (input[0]?.content ?? '');
        const rec: LmPromptRecord = { systemPrompt, userPrompt, responseConstraint: promptOpts?.responseConstraint };
        const idx = promptCalls.length;
        promptCalls.push(rec);
        return opts.onPrompt ? await opts.onPrompt(rec, idx) : '{"groups":[]}';
      }),
      destroy: vi.fn(),
    };
  });
  return { api: { availability, create } satisfies LanguageModelConstructor, availability, create, promptCalls };
}

function createDownloadLm(loadedRatio: number) {
  return createLmMock({
    availability: 'downloadable',
    onCreate: (createOpts) => {
      createOpts?.monitor?.({
        addEventListener: (_t: string, fn: (ev: LanguageModelDownloadProgressEvent) => void) => {
          fn({ type: 'downloadprogress', loaded: loadedRatio, total: 1 } as LanguageModelDownloadProgressEvent);
        },
        removeEventListener: vi.fn(), dispatchEvent: vi.fn(() => true),
      } as unknown as Parameters<NonNullable<LanguageModelCreateOptions['monitor']>>[0]);
    },
  });
}

function createWiringHost(opts: { mode: AiEngineMode; items?: PreparedTabItem[]; hasGeminiKey?: boolean }) {
  const sentMessages: Array<Record<string, unknown>> = [];
  const snapshots: BuiltInAiStatusSnapshot[] = [];
  const toasts: Array<{ text: string; tone: string; action?: { label: string; onClick: () => void } }> = [];
  const progressCalls: Array<{ pct: number | null; label?: string }> = [];
  const completeCalls: Array<string | undefined> = [];
  const items = opts.items ?? makeTabs(3);

  const statusFooter: StatusFooterController = {
    update: vi.fn(),
    setDownloadProgress: vi.fn((s) => progressCalls.push({ pct: s.pct, label: s.label })),
    setDownloadComplete: vi.fn((msg) => completeCalls.push(msg)),
    clearDownload: vi.fn(),
    dispose: vi.fn(),
  };

  const mockSendMessage = vi.fn(async (msg: Record<string, unknown>): Promise<unknown> => {
    sentMessages.push(msg);
    if (msg.type === 'tmto:prepareAiBatch') {
      return { unresolvedItems: items, categories: CATEGORIES, hasGeminiKey: Boolean(opts.hasGeminiKey) };
    }
    if (msg.type === 'tmto:applyPrecomputedOrganize') {
      return {
        engine: msg.engineSource === 'builtin' ? 'ai' : 'local', scopeMode: 'organize_ungrouped',
        freedomMode: 'balanced', groupedCount: items.length, skippedProtectedCount: 0, unchangedCount: 0, newGroupsCreated: 1,
      } satisfies OrganizeRunResult;
    }
    return {};
  });

  const host: Wave8WiringHost = {
    sendMessage: <T>(msg: Record<string, unknown>) => mockSendMessage(msg) as Promise<T>,
    getEngineMode: () => opts.mode,
    getActiveWindowId: vi.fn(async () => 1),
    onStatusSnapshot: vi.fn((snap) => snapshots.push(snap)),
    statusFooter,
    showToast: vi.fn((text, tone, action) => toasts.push({ text, tone, action })),
    onAfterMutate: vi.fn(async () => {}),
  };

  const lastApplyMsg = () => sentMessages.find((m) => m.type === 'tmto:applyPrecomputedOrganize');
  return { host, sentMessages, snapshots, toasts, progressCalls, completeCalls, lastApplyMsg };
}

function createChromeLocalStorageMock() {
  const store: Record<string, unknown> = {};
  return {
    store,
    chrome: {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | null) => {
            if (typeof keys === 'string') return keys in store ? { [keys]: structuredClone(store[keys]) } : {};
            if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, structuredClone(store[k])]));
            return structuredClone(store);
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(items)) store[k] = structuredClone(v);
          }),
        },
      },
    },
  };
}

afterEach(() => {
  if (ORIGINAL_HAD_LM) Object.defineProperty(globalThis, 'LanguageModel', { value: ORIGINAL_LM, configurable: true, writable: true });
  else Reflect.deleteProperty(globalThis, 'LanguageModel');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('builtInAiPlanner', () => {
  it('chunkIntoBatches caps batches at <= 25 items', () => {
    expect(BUILT_IN_AI_BATCH_CAP).toBe(25);
    expect(chunkIntoBatches([])).toEqual([]);
    expect(chunkIntoBatches(Array.from({ length: 26 }, (_, i) => i)).map((b) => b.length)).toEqual([25, 1]);
    expect(chunkIntoBatches(Array.from({ length: 60 }, (_, i) => i)).map((b) => b.length)).toEqual([25, 25, 10]);
  });

  it('sanitizeBuiltInTitle clamps to <= 36 chars at word boundary and rejects short/junk labels', () => {
    const longTitle = 'Comprehensive Distributed Systems Architecture Notes';
    const sanitized = sanitizeBuiltInTitle(longTitle);
    expect(sanitized).not.toBeNull();
    expect(sanitized!.length).toBeLessThanOrEqual(36);
    expect(longTitle.startsWith(sanitized!)).toBe(true);

    expect(sanitizeBuiltInTitle('A')).toBeNull();
    expect(sanitizeBuiltInTitle(' ')).toBeNull();
    for (const junk of ['Misc', 'Miscellaneous', 'Other', 'General', 'Various', 'Assorted', 'Stuff', 'Uncategorized', 'Unsorted']) {
      expect(sanitizeBuiltInTitle(junk)).toBeNull();
    }
    expect(sanitizeBuiltInTitle('Misc', 'API Reference')).toBe('API Reference');
  });

  it('buildBookmarkIndexMap builds compact 0-based index mappings <-> bookmarkId', () => {
    const { byIndex, lines } = buildBookmarkIndexMap(makeBookmarks(4));
    expect(byIndex.size).toBe(4);
    expect(byIndex.get(0)?.bookmarkId).toBe('bm-0');
    expect(byIndex.get(3)?.bookmarkId).toBe('bm-3');
    expect(lines[0]).toMatch(/^0: Bookmark 0 \| docs-0\.dev/);
    expect(lines[3]).toMatch(/^3: Bookmark 3 \| docs-3\.dev/);
  });

  it('planStandardWithBuiltInAi strips maxLength, includes example, chunks >25, deduplicates/backfills, and propagates quota_exceeded', async () => {
    const items = makeTabs(28);
    const lm = createLmMock({
      onPrompt: (_rec, idx) =>
        idx === 0
          ? JSON.stringify({ groups: [{ target: 'dev', tabs: [0, 0, 1] }, { target: 'work', tabs: [1, 2] }] })
          : JSON.stringify({ groups: [{ target: 'dev', tabs: [0] }] }),
    });
    setGlobalLanguageModel(lm.api);

    const res = await planStandardWithBuiltInAi(items, CATEGORIES);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.batches).toBe(2);
    expect(lm.promptCalls[0]?.systemPrompt).toContain('Example: {"groups":');
    expect(hasMaxLengthKey(lm.promptCalls[0]?.responseConstraint)).toBe(false);
    expect(res.value.map((a) => a.tabId).sort((a, b) => a - b)).toEqual(items.map((t) => t.tabId));
    expect(new Set(res.value.map((a) => a.tabId)).size).toBe(28);

    setGlobalLanguageModel(createLmMock({ availability: 'available', measureUsage: 4000 }).api);
    expect(await planStandardWithBuiltInAi(makeTabs(2), CATEGORIES)).toMatchObject({ ok: false, kind: 'quota_exceeded' });
  });

  it('planCombinedWithBuiltInAi uses 1-based indices across >25 items, keeps zero dropped tabs, and propagates unavailable', async () => {
    const items = makeTabs(27);
    const lm = createLmMock({
      onPrompt: (_rec, idx) =>
        idx === 0
          ? JSON.stringify({
              groups: [{
                target: 'dev', tabs: [1, 1],
                intents: [{ label: 'API Docs', tabs: [2, 3, 4] }, { label: 'Miscellaneous', tabs: [5, 6, 7] }],
              }],
            })
          : JSON.stringify({ groups: [{ target: 'work', tabs: [1] }] }),
    });
    setGlobalLanguageModel(lm.api);

    const res = await planCombinedWithBuiltInAi(items, CATEGORIES);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.batches).toBe(2);
    expect(lm.promptCalls[0]?.systemPrompt).toContain('Example: {"groups":');
    expect(hasMaxLengthKey(lm.promptCalls[0]?.responseConstraint)).toBe(false);
    expect(new Set(res.value.map((a) => a.tabId)).size).toBe(27);
    expect(res.value.filter((a) => a.subgroupLabel === 'API Docs').map((a) => a.tabId)).toEqual([101, 102, 103]);
    expect(res.value.some((a) => a.subgroupLabel === 'Miscellaneous')).toBe(false);

    setGlobalLanguageModel(createLmMock({ availability: 'unavailable' }).api);
    expect(await planCombinedWithBuiltInAi(makeTabs(2), CATEGORIES)).toMatchObject({ ok: false, kind: 'unavailable' });
  });

  it('planSplitCategoryWithBuiltInAi chunks >25 items, deduplicates, leaves omitted tabs unassigned, and propagates unavailable', async () => {
    const lm = createLmMock({
      onPrompt: () => JSON.stringify({ groups: [{ title: 'SDK Guides', tabs: [0, 0, 1, 2] }, { title: 'Other', tabs: [3, 4] }] }),
    });
    setGlobalLanguageModel(lm.api);

    const res = await planSplitCategoryWithBuiltInAi('Developer Tools', makeTabs(28));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.batches).toBe(2);
    expect(lm.promptCalls[0]?.systemPrompt).toContain('Example: {"groups":');
    expect(hasMaxLengthKey(lm.promptCalls[0]?.responseConstraint)).toBe(false);
    expect(res.value).toEqual([{ title: 'SDK Guides', tabIds: [100, 101, 102, 125, 126, 127] }]);
    expect(res.value.some((g) => g.title === 'Other' || g.title === 'Developer Tools' || g.title === 'Focused Cluster')).toBe(false);

    setGlobalLanguageModel(createLmMock({ availability: 'downloadable' }).api);
    expect(await planSplitCategoryWithBuiltInAi('Developer Tools', makeTabs(3))).toMatchObject({ ok: false, kind: 'unavailable' });
  });

  it('planBookmarkReorgWithBuiltInAi uses index map across >25 items, rejects junk folders, backfills all IDs, and propagates quota_exceeded', async () => {
    const lm = createLmMock({
      onPrompt: () => JSON.stringify({
        folders: [{ folderName: 'Cloud Docs', categoryKey: 'dev', bookmarks: [0, 0, 1] }, { folderName: 'Unsorted', categoryKey: 'work', bookmarks: [2] }],
      }),
    });
    setGlobalLanguageModel(lm.api);

    const res = await planBookmarkReorgWithBuiltInAi(makeBookmarks(27), CATEGORIES);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.batches).toBe(2);
    expect(lm.promptCalls[0]?.systemPrompt).toContain('Example: {"folders":');
    expect(hasMaxLengthKey(lm.promptCalls[0]?.responseConstraint)).toBe(false);
    const allIds = res.value.flatMap((f) => f.bookmarkIds);
    expect(allIds).toHaveLength(27);
    expect(new Set(allIds).size).toBe(27);
    expect(res.value.some((f) => f.folderName === 'Unsorted')).toBe(false);

    setGlobalLanguageModel(createLmMock({ availability: 'available', onCreate: () => { throw makeNamedError('QuotaExceededError'); } }).api);
    expect(await planBookmarkReorgWithBuiltInAi(makeBookmarks(2), CATEGORIES)).toMatchObject({ ok: false, kind: 'quota_exceeded' });
  });
});

describe('wave8BuiltInAiWiring 4-mode routing & Chrome 160+ idle purge', () => {
  it('Auto (<= 40 items, available): runs Built-in AI offline first with engineSource: builtin', async () => {
    const lm = createLmMock({ availability: 'available', onPrompt: () => JSON.stringify({ groups: [{ target: 'dev', tabs: [0, 1, 2, 3, 4] }] }) });
    setGlobalLanguageModel(lm.api);
    const harness = createWiringHost({ mode: 'auto', items: makeTabs(5), hasGeminiKey: true });
    const controller = createWave8BuiltInAiController(harness.host);

    const result = await controller.runOrganize(STD_SEL);
    expect(result?.engine).toBe('ai');
    expect(harness.lastApplyMsg()).toMatchObject({ engineSource: 'builtin' });
    expect('notice' in harness.lastApplyMsg()!).toBe(false);
    expect(lm.create).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('Auto (> 40 items, hasGeminiKey: true): returns undefined so cloud Gemini 4 runs', async () => {
    const lm = createLmMock({ availability: 'available' });
    setGlobalLanguageModel(lm.api);
    const harness = createWiringHost({ mode: 'auto', items: makeTabs(41), hasGeminiKey: true });
    const controller = createWave8BuiltInAiController(harness.host);

    expect(await controller.runOrganize(STD_SEL)).toBeUndefined();
    expect(lm.create).not.toHaveBeenCalled();
    expect(harness.lastApplyMsg()).toBeUndefined();
    controller.dispose();
  });

  it('Auto (downloadable, hasGeminiKey: false): finishes via local rules and emits Download toast triggering startDownload()', async () => {
    setGlobalLanguageModel(createDownloadLm(0.5).api);
    const harness = createWiringHost({ mode: 'auto', items: makeTabs(4), hasGeminiKey: false });
    const controller = createWave8BuiltInAiController(harness.host);

    const result = await controller.runOrganize(STD_SEL);
    expect(result?.engine).toBe('local');
    expect(harness.lastApplyMsg()).toMatchObject({ engineSource: 'local' });
    expect(controller.consumeDownloadToast()).toBe(true);
    expect(controller.consumeDownloadToast()).toBe(false);
    expect(harness.toasts).toHaveLength(1);
    const toast = harness.toasts[0]!;
    expect(toast.text).toBe('Offline Chrome AI available — Download');
    expect(toast.action?.label).toBe('Download');

    toast.action!.onClick();
    await vi.waitFor(() => expect(harness.completeCalls).toContain('Chrome local AI ready offline'));
    expect(harness.progressCalls.some((p) => p.pct === 50)).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({ availability: 'available', progressPct: 100, downloading: false });
    controller.dispose();
  });

  it('Built-in Chrome AI (builtin): never falls back to cloud; starts download if downloadable and uses local if unavailable', async () => {
    const dlLm = createDownloadLm(0.25);
    setGlobalLanguageModel(dlLm.api);
    const harness = createWiringHost({ mode: 'builtin', items: makeTabs(3), hasGeminiKey: true });
    const controller = createWave8BuiltInAiController(harness.host);

    const dlRes = await controller.runOrganize(STD_SEL);
    expect(dlRes?.engine).toBe('local');
    expect(harness.lastApplyMsg()).toMatchObject({ engineSource: 'local' });
    await vi.waitFor(() => expect(dlLm.create).toHaveBeenCalledTimes(1));
    expect(harness.progressCalls.some((p) => p.pct === 25)).toBe(true);

    setGlobalLanguageModel(createLmMock({ availability: 'unavailable' }).api);
    await controller.refreshAvailability();
    const unavailRes = await controller.runOrganize(STD_SEL);
    expect(unavailRes?.engine).toBe('local');
    controller.dispose();
  });

  it('Gemini API Key (cloud): returns undefined when hasGeminiKey: true, and fallbackOrganizeWithBuiltIn uses offline AI when available', async () => {
    const lm = createLmMock({ availability: 'available', onPrompt: () => JSON.stringify({ groups: [{ target: 'work', tabs: [0, 1, 2] }] }) });
    setGlobalLanguageModel(lm.api);
    const harness = createWiringHost({ mode: 'cloud', items: makeTabs(3), hasGeminiKey: true });
    const controller = createWave8BuiltInAiController(harness.host);

    expect(await controller.runOrganize(STD_SEL)).toBeUndefined();
    expect(lm.create).not.toHaveBeenCalled();

    const fallback = await controller.fallbackOrganizeWithBuiltIn(STD_SEL);
    expect(fallback?.engine).toBe('ai');
    expect(harness.lastApplyMsg()).toMatchObject({ engineSource: 'builtin' });
    expect(lm.create).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('Off (off): zero LanguageModel session/inference calls and zero cloud calls', async () => {
    const lm = createLmMock({ availability: 'available' });
    setGlobalLanguageModel(lm.api);
    const harness = createWiringHost({ mode: 'off', items: makeTabs(4), hasGeminiKey: true });
    const controller = createWave8BuiltInAiController(harness.host);

    const result = await controller.runOrganize(STD_SEL);
    expect(result?.engine).toBe('local');
    expect(harness.lastApplyMsg()).toMatchObject({ engineSource: 'local' });

    await controller.runSplitCategory(1, 'dev');
    const splitMsg = harness.sentMessages.find((m) => m.type === 'tmto:applyPrecomputedSplit');
    expect(splitMsg).toMatchObject({ engineSource: 'local' });
    expect('groups' in splitMsg!).toBe(false);

    const reorgRes = await controller.runBookmarkReorg({ mode: 'smart', scope: { kind: 'all' }, maxDepth: 2 });
    expect(reorgRes.handled).toBe(true);
    const reorgMsg = harness.sentMessages.find((m) => m.type === 'tmto:finalizeBookmarkReorg');
    expect(reorgMsg).toMatchObject({ engineSource: 'local' });
    expect('folders' in reorgMsg!).toBe(false);

    expect(lm.create).not.toHaveBeenCalled();
    expect(lm.promptCalls).toHaveLength(0);
    controller.dispose();
  });

  it('Chrome 160+ idle purge recovery: cached available -> live availability() downloadable refreshes snapshot cleanly', async () => {
    let currentAvail = 'available';
    setGlobalLanguageModel(createLmMock({ availability: () => currentAvail }).api);
    const harness = createWiringHost({ mode: 'auto', items: makeTabs(3), hasGeminiKey: false });
    const controller = createWave8BuiltInAiController(harness.host);

    await controller.refreshAvailability();
    expect(controller.getSnapshot().availability).toBe('available');

    currentAvail = 'downloadable';
    const result = await controller.runOrganize(STD_SEL);
    expect(result?.engine).toBe('local');
    expect(controller.getSnapshot()).toMatchObject({ availability: 'downloadable', downloading: false });
    expect(harness.toasts[0]?.text).toBe('Offline Chrome AI available — Download');
    controller.dispose();
  });
});

describe('localStore aiEngineMode preference normalization', () => {
  it('defaults to auto, accepts valid modes, resets bogus values, and preserves unknown fields', async () => {
    const mock = createChromeLocalStorageMock();
    vi.stubGlobal('chrome', mock.chrome);

    expect((await getPreferences()).aiEngineMode).toBe('auto');
    for (const mode of ['builtin', 'cloud', 'off', 'auto'] as const) {
      await savePreferences({ aiEngineMode: mode });
      expect((await getPreferences()).aiEngineMode).toBe(mode);
    }

    mock.store[STORAGE_KEYS.local.preferences] = { freedomMode: 'strict', aiEngineMode: 'bogus-engine', customWave8Flag: 'keep-me' };
    expect(await getPreferences()).toMatchObject({ aiEngineMode: 'auto', freedomMode: 'strict' });

    const saved = await savePreferences({ aiEngineMode: 'builtin' });
    expect(saved.aiEngineMode).toBe('builtin');
    expect((mock.store[STORAGE_KEYS.local.preferences] as Record<string, unknown>).customWave8Flag).toBe('keep-me');
  });
});

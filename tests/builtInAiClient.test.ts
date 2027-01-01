import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXPECTED_BUILT_IN_AI_MODALITIES,
  checkBuiltInAiAvailability,
  extractJsonObject,
  getSafeLanguageModelParams,
  normalizeBuiltInAiAvailability,
  runBuiltInAiJsonPrompt,
  startBuiltInAiDownload,
} from '../src/ai/builtInAiClient';
import type {
  LanguageModelConstructor,
  LanguageModelCreateMonitor,
  LanguageModelDownloadProgressEvent,
  LanguageModelSession,
} from '../src/models/wave8Types';

const ORIGINAL_HAD_LANGUAGE_MODEL = 'LanguageModel' in globalThis;
const ORIGINAL_LANGUAGE_MODEL = (globalThis as { LanguageModel?: unknown }).LanguageModel;

function setGlobalLanguageModel(mockApi: Partial<LanguageModelConstructor> | undefined): void {
  if (mockApi === undefined) {
    Reflect.deleteProperty(globalThis, 'LanguageModel');
    return;
  }
  Object.defineProperty(globalThis, 'LanguageModel', {
    value: mockApi,
    configurable: true,
    writable: true,
  });
}

function makeNamedError(name: string, message = name): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

function makeMockSession(
  overrides: Partial<Pick<LanguageModelSession, 'contextWindow' | 'contextUsage' | 'prompt' | 'measureContextUsage'>> = {},
) {
  const listeners = new Map<string, Set<() => void>>();
  const session = {
    contextWindow: 4096,
    contextUsage: 120,
    prompt: vi.fn<LanguageModelSession['prompt']>(async () => '{"ok":true}'),
    measureContextUsage: vi.fn<NonNullable<LanguageModelSession['measureContextUsage']>>(async () => 120),
    addEventListener: vi.fn<NonNullable<LanguageModelSession['addEventListener']>>((type, fn) => {
      const set = listeners.get(type) ?? new Set<() => void>();
      set.add(fn);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn<NonNullable<LanguageModelSession['removeEventListener']>>((type, fn) => {
      listeners.get(type)?.delete(fn);
    }),
    destroy: vi.fn<LanguageModelSession['destroy']>(),
    emitOverflow() {
      for (const fn of listeners.get('contextoverflow') ?? []) fn();
    },
    ...overrides,
  };
  return session;
}

function makeMonitor(): {
  monitor: LanguageModelCreateMonitor;
  emitProgress: (loaded: number, total?: number) => void;
} {
  const listeners = new Set<(ev: LanguageModelDownloadProgressEvent) => void>();
  const monitor = {
    addEventListener: vi.fn((type: string, fn: (ev: LanguageModelDownloadProgressEvent) => void) => {
      if (type === 'downloadprogress') listeners.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: (ev: LanguageModelDownloadProgressEvent) => void) => {
      if (type === 'downloadprogress') listeners.delete(fn);
    }),
    dispatchEvent: vi.fn(() => true),
  } as unknown as LanguageModelCreateMonitor;

  return {
    monitor,
    emitProgress(loaded: number, total?: number) {
      const ev = { type: 'downloadprogress', loaded, total } as LanguageModelDownloadProgressEvent;
      for (const fn of listeners) fn(ev);
    },
  };
}

const SAMPLE_PROMPT_ARGS = {
  systemPrompt: 'Classify tabs into JSON.',
  userPrompt: 'Tabs: [example.com]',
  responseConstraint: { type: 'object', properties: { groups: { type: 'array' } } },
};

afterEach(() => {
  if (ORIGINAL_HAD_LANGUAGE_MODEL) {
    Object.defineProperty(globalThis, 'LanguageModel', {
      value: ORIGINAL_LANGUAGE_MODEL,
      configurable: true,
      writable: true,
    });
  } else {
    Reflect.deleteProperty(globalThis, 'LanguageModel');
  }
  vi.restoreAllMocks();
});

describe('builtInAiClient', () => {
  describe('missing globalThis.LanguageModel', () => {
    it('returns unavailable across availability, download, and prompt helpers', async () => {
      setGlobalLanguageModel(undefined);

      expect(await checkBuiltInAiAvailability()).toBe('unavailable');
      expect(await startBuiltInAiDownload()).toMatchObject({ ok: false, availability: 'unavailable' });
      expect(await runBuiltInAiJsonPrompt(SAMPLE_PROMPT_ARGS)).toMatchObject({
        ok: false,
        kind: 'unavailable',
        availability: 'unavailable',
      });
    });
  });

  describe('availability normalization and error handling', () => {
    it.each([
      ['available', 'available'],
      ['downloadable', 'downloadable'],
      ['downloading', 'downloading'],
      ['unavailable', 'unavailable'],
      ['readily', 'available'],
      ['after-download', 'downloadable'],
      ['no', 'unavailable'],
      ['unexpected-state', 'unavailable'],
    ] as const)('normalizes %s to %s', async (rawState, expected) => {
      expect(normalizeBuiltInAiAvailability(rawState)).toBe(expected);

      const availability = vi.fn(async () => rawState);
      setGlobalLanguageModel({ availability, create: vi.fn() });

      expect(await checkBuiltInAiAvailability()).toBe(expected);
      expect(availability).toHaveBeenCalledWith(EXPECTED_BUILT_IN_AI_MODALITIES);
    });

    it.each(['NotSupportedError', 'NotAllowedError'])('resolves %s rejection quietly to unavailable', async (errName) => {
      setGlobalLanguageModel({
        availability: vi.fn(async () => {
          throw makeNamedError(errName, 'blocked');
        }),
        create: vi.fn(),
      });

      await expect(checkBuiltInAiAvailability()).resolves.toBe('unavailable');
    });
  });

  describe('EXPECTED_BUILT_IN_AI_MODALITIES consistency', () => {
    it('passes the exact same en text modalities to both availability() and create()', async () => {
      expect(EXPECTED_BUILT_IN_AI_MODALITIES).toEqual({
        expectedInputs: [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
      });

      const session = makeMockSession();
      const availability = vi.fn<LanguageModelConstructor['availability']>(async () => 'available');
      const create = vi.fn<LanguageModelConstructor['create']>(async () => session);
      setGlobalLanguageModel({ availability, create });

      await startBuiltInAiDownload();
      expect(availability).not.toHaveBeenCalled();
      expect(create.mock.calls[0]?.[0]).toMatchObject(EXPECTED_BUILT_IN_AI_MODALITIES);

      await runBuiltInAiJsonPrompt(SAMPLE_PROMPT_ARGS);
      expect(availability).toHaveBeenCalledWith(EXPECTED_BUILT_IN_AI_MODALITIES);
      expect(create.mock.calls[1]?.[0]).toMatchObject(EXPECTED_BUILT_IN_AI_MODALITIES);
    });
  });

  describe('startBuiltInAiDownload', () => {
    it('reports fractional and loaded/total downloadprogress events and destroys session in finally', async () => {
      const session = makeMockSession();
      const { monitor, emitProgress } = makeMonitor();
      setGlobalLanguageModel({
        availability: vi.fn(async () => 'downloadable'),
        create: vi.fn(async (opts) => {
          opts?.monitor?.(monitor);
          emitProgress(0);
          emitProgress(0.42);
          emitProgress(42, 100);
          emitProgress(100, 100);
          return session;
        }),
      });

      const progress: Array<[number, number]> = [];
      const res = await startBuiltInAiDownload({
        onProgress: (pct, loaded) => progress.push([pct, loaded]),
      });

      expect(res).toEqual({ ok: true, availability: 'available' });
      expect(progress).toEqual([
        [0, 0],
        [42, 0.42],
        [42, 0.42],
        [100, 1],
        [100, 1],
      ]);
      expect(session.destroy).toHaveBeenCalledTimes(1);
    });

    it('handles pre-aborted and mid-download AbortController cancellation without throwing and destroys session', async () => {
      const preAborted = new AbortController();
      preAborted.abort();
      const createSpy = vi.fn();
      setGlobalLanguageModel({
        availability: vi.fn(async () => 'downloadable'),
        create: createSpy,
      });

      const preRes = await startBuiltInAiDownload({ signal: preAborted.signal });
      expect(preRes).toMatchObject({ ok: false, cancelled: true, availability: 'downloadable' });
      expect(createSpy).not.toHaveBeenCalled();

      const midController = new AbortController();
      const session = makeMockSession();
      setGlobalLanguageModel({
        availability: vi.fn(async () => 'downloading'),
        create: vi.fn(async () => {
          midController.abort();
          return session;
        }),
      });

      const midRes = await startBuiltInAiDownload({ signal: midController.signal });
      expect(midRes).toMatchObject({ ok: false, cancelled: true, availability: 'downloading' });
      expect(session.destroy).toHaveBeenCalledTimes(1);

      const errController = new AbortController();
      setGlobalLanguageModel({
        availability: vi.fn(async () => 'downloadable'),
        create: vi.fn(async () => {
          throw makeNamedError('AbortError', 'User cancelled');
        }),
      });

      const errRes = await startBuiltInAiDownload({ signal: errController.signal });
      expect(errRes).toMatchObject({ ok: false, cancelled: true, availability: 'downloadable' });
    });
  });

  describe('sampling parameters and fallback retry', () => {
    it('clamps temperature to 0 and topK within [1, maxTopK]', async () => {
      const clamped = await getSafeLanguageModelParams({
        availability: vi.fn(),
        create: vi.fn(),
        params: vi.fn(async () => ({ defaultTopK: 16, maxTopK: 8, defaultTemperature: 0.8, maxTemperature: 2 })),
      });
      expect(clamped).toEqual({ temperature: 0, topK: 8 });

      const lowTopK = await getSafeLanguageModelParams({
        availability: vi.fn(),
        create: vi.fn(),
        params: vi.fn(async () => ({ defaultTopK: 0, maxTopK: 5, defaultTemperature: 1, maxTemperature: 1 })),
      });
      expect(lowTopK).toEqual({ temperature: 0, topK: 1 });
    });

    it.each(['RangeError', 'TypeError'])('retries create() without sampling options on %s', async (errName) => {
      const session = makeMockSession();
      const create = vi
        .fn()
        .mockRejectedValueOnce(makeNamedError(errName, 'bad sampling'))
        .mockResolvedValueOnce(session);

      setGlobalLanguageModel({
        availability: vi.fn(async () => 'available'),
        params: vi.fn(async () => ({ defaultTopK: 12, maxTopK: 6, defaultTemperature: 0.9, maxTemperature: 2 })),
        create,
      });

      const res = await runBuiltInAiJsonPrompt(SAMPLE_PROMPT_ARGS);
      expect(res).toMatchObject({ ok: true, text: '{"ok":true}' });
      expect(create).toHaveBeenCalledTimes(2);
      expect(create.mock.calls[0]?.[0]).toMatchObject({ temperature: 0, topK: 6 });
      expect(create.mock.calls[1]?.[0]).not.toHaveProperty('temperature');
      expect(create.mock.calls[1]?.[0]).not.toHaveProperty('topK');
      expect(session.destroy).toHaveBeenCalledTimes(1);
    });
  });

  describe('runBuiltInAiJsonPrompt context budget, overflow, and cleanup', () => {
    it('passes responseConstraint + omitResponseConstraintInput, attaches/removes contextoverflow, and destroys session', async () => {
      const session = makeMockSession({
        prompt: vi.fn(async () => {
          session.emitOverflow();
          return '{"ok":true}';
        }),
      });
      setGlobalLanguageModel({
        availability: vi.fn(async () => 'available'),
        create: vi.fn(async () => session),
      });

      const onContextOverflow = vi.fn();
      const res = await runBuiltInAiJsonPrompt({ ...SAMPLE_PROMPT_ARGS, onContextOverflow });

      expect(res).toEqual({ ok: true, text: '{"ok":true}', contextUsage: 120, contextWindow: 4096 });
      expect(session.prompt).toHaveBeenCalledWith(
        SAMPLE_PROMPT_ARGS.userPrompt,
        expect.objectContaining({
          responseConstraint: SAMPLE_PROMPT_ARGS.responseConstraint,
          omitResponseConstraintInput: true,
        }),
      );
      expect(onContextOverflow).toHaveBeenCalledTimes(1);

      const addedListener = session.addEventListener.mock.calls.find((c) => c[0] === 'contextoverflow')?.[1];
      expect(addedListener).toBeTypeOf('function');
      expect(session.removeEventListener).toHaveBeenCalledWith('contextoverflow', addedListener);
      expect(session.destroy).toHaveBeenCalledTimes(1);
    });

    it('returns quota_exceeded before prompt() when measureContextUsage exceeds contextWindow', async () => {
      const session = makeMockSession({
        contextWindow: 1000,
        measureContextUsage: vi.fn(async () => 950),
      });
      setGlobalLanguageModel({
        availability: vi.fn(async () => 'available'),
        create: vi.fn(async () => session),
      });

      const res = await runBuiltInAiJsonPrompt(SAMPLE_PROMPT_ARGS);
      expect(res).toMatchObject({ ok: false, kind: 'quota_exceeded' });
      expect(session.prompt).not.toHaveBeenCalled();
      expect(session.destroy).toHaveBeenCalledTimes(1);
    });

    it('catches QuotaExceededError from prompt(), cleans up listener, and destroys session in finally', async () => {
      const session = makeMockSession({
        prompt: vi.fn(async () => {
          throw makeNamedError('QuotaExceededError', 'too many tokens');
        }),
      });
      setGlobalLanguageModel({
        availability: vi.fn(async () => 'available'),
        create: vi.fn(async () => session),
      });

      const res = await runBuiltInAiJsonPrompt(SAMPLE_PROMPT_ARGS);
      expect(res).toMatchObject({ ok: false, kind: 'quota_exceeded', message: 'too many tokens' });

      const addedListener = session.addEventListener.mock.calls.find((c) => c[0] === 'contextoverflow')?.[1];
      expect(session.removeEventListener).toHaveBeenCalledWith('contextoverflow', addedListener);
      expect(session.destroy).toHaveBeenCalledTimes(1);
    });
  });

  describe('extractJsonObject', () => {
    it('parses plain JSON, markdown fenced JSON, and returns null on invalid text', () => {
      expect(extractJsonObject('{"groups":[{"id":1}]}')).toEqual({ groups: [{ id: 1 }] });
      expect(extractJsonObject('```json\n{"groups":[1,2]}\n```')).toEqual({ groups: [1, 2] });
      expect(extractJsonObject('Here you go:\n```\n{"a":"b"}\n```')).toEqual({ a: 'b' });
      expect(extractJsonObject('Prefix {"nested":true} suffix')).toEqual({ nested: true });
      expect(extractJsonObject('not valid json at all')).toBeNull();
      expect(extractJsonObject('   ')).toBeNull();
    });
  });
});

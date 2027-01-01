/**
 * Chrome Built-in AI (`globalThis.LanguageModel` — Gemini Nano) adapter for Side Panel use.
 * Strictly on-device: zero cloud network calls, zero legacy namespace fallbacks, zero DOM HTML sinks.
 */

import type {
  BuiltInAiAvailability,
  LanguageModelConstructor,
  LanguageModelCreateMonitor,
  LanguageModelDownloadProgressEvent,
  LanguageModelExpectedModality,
  LanguageModelParams,
  LanguageModelSession,
} from '../models/wave8Types';

/** Fixed English text modality specification for Built-in AI availability checks and sessions. */
export const EXPECTED_BUILT_IN_AI_MODALITIES: {
  expectedInputs: LanguageModelExpectedModality[];
  expectedOutputs: LanguageModelExpectedModality[];
} = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

/** Options accepted by `startBuiltInAiDownload`. */
export interface DownloadBuiltInAiOptions {
  signal?: AbortSignal;
  onProgress?: (pct: number, loaded: number) => void;
  host?: typeof globalThis;
}

/** Result returned by `startBuiltInAiDownload`. */
export interface DownloadBuiltInAiResult {
  ok: boolean;
  availability: BuiltInAiAvailability;
  cancelled?: boolean;
  error?: string;
}

/** Options accepted by `runBuiltInAiJsonPrompt`. */
export interface RunBuiltInAiPromptOptions {
  systemPrompt: string;
  userPrompt: string;
  responseConstraint: Record<string, unknown>;
  signal?: AbortSignal;
  host?: typeof globalThis;
  onContextOverflow?: () => void;
}

/** Discriminated result returned by `runBuiltInAiJsonPrompt`. */
export type RunBuiltInAiPromptResult =
  | { ok: true; text: string; contextUsage?: number; contextWindow?: number }
  | {
      ok: false;
      kind: 'unavailable' | 'quota_exceeded' | 'aborted' | 'not_allowed' | 'error';
      message: string;
      availability?: BuiltInAiAvailability;
    };

type SafeSamplingParams = { temperature?: number; topK?: number };
type SessionCreateOptions = NonNullable<Parameters<LanguageModelConstructor['create']>[0]>;
type SessionPromptOptions = NonNullable<Parameters<LanguageModelSession['prompt']>[1]>;

function isErrorNamed(err: unknown, name: string): boolean {
  if (err instanceof Error && err.name === name) return true;
  if (typeof err === 'object' && err !== null && 'name' in err) {
    return (err as { name?: unknown }).name === name;
  }
  return false;
}

function getErrorMessage(err: unknown, fallback = 'Built-in AI operation failed.'): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim().length > 0) return msg;
  }
  if (typeof err === 'string' && err.trim().length > 0) return err;
  return fallback;
}

function safeDestroy(session: LanguageModelSession | null | undefined): void {
  if (!session) return;
  try {
    if (typeof session.destroy === 'function') {
      const maybePromise: unknown = session.destroy();
      if (
        maybePromise &&
        typeof maybePromise === 'object' &&
        'catch' in maybePromise &&
        typeof (maybePromise as Promise<unknown>).catch === 'function'
      ) {
        (maybePromise as Promise<unknown>).catch(() => {});
      }
    }
  } catch {
    // Ignore errors from destroying an aborted or already-disposed session.
  }
}

function getSessionContextWindow(session: LanguageModelSession): number | undefined {
  if (typeof session.contextWindow === 'number' && Number.isFinite(session.contextWindow) && session.contextWindow > 0) {
    return session.contextWindow;
  }
  if (typeof session.inputQuota === 'number' && Number.isFinite(session.inputQuota) && session.inputQuota > 0) {
    return session.inputQuota;
  }
  return undefined;
}

function getSessionContextUsage(session: LanguageModelSession, fallback?: number): number | undefined {
  if (typeof session.contextUsage === 'number' && Number.isFinite(session.contextUsage)) {
    return session.contextUsage;
  }
  if (typeof session.inputUsage === 'number' && Number.isFinite(session.inputUsage)) {
    return session.inputUsage;
  }
  return fallback !== undefined && Number.isFinite(fallback) ? fallback : undefined;
}

async function createSessionWithSamplingFallback(
  api: LanguageModelConstructor,
  baseOptions: SessionCreateOptions,
  sampling: SafeSamplingParams,
  signal?: AbortSignal,
): Promise<LanguageModelSession> {
  const hasSampling = sampling.temperature !== undefined || sampling.topK !== undefined;
  if (!hasSampling) {
    return api.create(baseOptions);
  }
  try {
    return await api.create({ ...baseOptions, ...sampling });
  } catch (err) {
    const isParamRejection =
      isErrorNamed(err, 'RangeError') ||
      isErrorNamed(err, 'TypeError') ||
      isErrorNamed(err, 'NotSupportedError');
    if (!signal?.aborted && isParamRejection) {
      return api.create(baseOptions);
    }
    throw err;
  }
}

function classifyPromptError(err: unknown, signal?: AbortSignal): RunBuiltInAiPromptResult {
  if (signal?.aborted || isErrorNamed(err, 'AbortError')) {
    return {
      ok: false,
      kind: 'aborted',
      message: getErrorMessage(err, 'Built-in AI prompt was aborted.'),
    };
  }
  if (isErrorNamed(err, 'QuotaExceededError')) {
    return {
      ok: false,
      kind: 'quota_exceeded',
      message: getErrorMessage(err, 'Prompt exceeds local model context window.'),
    };
  }
  if (isErrorNamed(err, 'NotAllowedError')) {
    return {
      ok: false,
      kind: 'not_allowed',
      message: getErrorMessage(err, 'Built-in AI access was not allowed.'),
    };
  }
  if (isErrorNamed(err, 'NotSupportedError')) {
    return {
      ok: false,
      kind: 'unavailable',
      message: getErrorMessage(err, 'Built-in AI model is not supported on this device.'),
      availability: 'unavailable',
    };
  }
  return {
    ok: false,
    kind: 'error',
    message: getErrorMessage(err),
  };
}

/** Normalize current and legacy Chrome Built-in AI availability states. */
export function normalizeBuiltInAiAvailability(raw: unknown): BuiltInAiAvailability {
  switch (raw) {
    case 'available':
    case 'readily':
      return 'available';
    case 'downloadable':
    case 'after-download':
      return 'downloadable';
    case 'downloading':
      return 'downloading';
    case 'unavailable':
    case 'no':
    default:
      return 'unavailable';
  }
}

/** Safely resolve `globalThis.LanguageModel` without throwing in restricted contexts. */
export function getLanguageModelApi(host: typeof globalThis = globalThis): LanguageModelConstructor | null {
  try {
    if (!host || (typeof host !== 'object' && typeof host !== 'function')) {
      return null;
    }
    if (!('LanguageModel' in host)) {
      return null;
    }
    const candidate = (host as { LanguageModel?: unknown }).LanguageModel;
    if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function')) {
      return null;
    }
    const api = candidate as Partial<LanguageModelConstructor>;
    if (typeof api.availability !== 'function' || typeof api.create !== 'function') {
      return null;
    }
    return candidate as LanguageModelConstructor;
  } catch {
    return null;
  }
}

/** Query and normalize Built-in AI availability for English text sessions. */
export async function checkBuiltInAiAvailability(
  host: typeof globalThis = globalThis,
): Promise<BuiltInAiAvailability> {
  const api = getLanguageModelApi(host);
  if (!api) return 'unavailable';
  try {
    const raw = await api.availability(EXPECTED_BUILT_IN_AI_MODALITIES);
    return normalizeBuiltInAiAvailability(raw);
  } catch {
    return 'unavailable';
  }
}

/** Read and clamp deterministic sampling parameters (`temperature` near 0, bounded `topK`). */
export async function getSafeLanguageModelParams(
  api: LanguageModelConstructor,
): Promise<{ temperature?: number; topK?: number }> {
  if (typeof api.params !== 'function') {
    return {};
  }
  try {
    const params: LanguageModelParams | null | undefined = await api.params();
    if (!params || typeof params !== 'object') {
      return {};
    }
    const safe: { temperature?: number; topK?: number } = {};
    if (typeof params.maxTemperature === 'number' && Number.isFinite(params.maxTemperature) && params.maxTemperature >= 0) {
      const clampedUpper = Math.min(2, params.maxTemperature);
      safe.temperature = Math.max(0, Math.min(clampedUpper, 0));
    }
    if (typeof params.defaultTopK === 'number' && Number.isFinite(params.defaultTopK)) {
      const roundedDefault = Math.max(1, Math.round(params.defaultTopK));
      if (typeof params.maxTopK === 'number' && Number.isFinite(params.maxTopK)) {
        const flooredMax = Math.floor(params.maxTopK);
        if (flooredMax >= 1) {
          safe.topK = Math.min(roundedDefault, flooredMax);
        }
      } else {
        safe.topK = roundedDefault;
      }
    }
    return safe;
  } catch {
    return {};
  }
}

/** Trigger an on-device Gemini Nano download via `LanguageModel.create()` and report progress. */
export async function startBuiltInAiDownload(
  options: DownloadBuiltInAiOptions = {},
): Promise<DownloadBuiltInAiResult> {
  const host = options.host ?? globalThis;
  const api = getLanguageModelApi(host);
  if (!api) {
    return {
      ok: false,
      availability: 'unavailable',
      error: 'Built-in AI not available on this device.',
    };
  }
  if (options.signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      availability: await checkBuiltInAiAvailability(host),
    };
  }

  let session: LanguageModelSession | null = null;
  try {
    session = await api.create({
      ...EXPECTED_BUILT_IN_AI_MODALITIES,
      signal: options.signal,
      monitor(m: LanguageModelCreateMonitor) {
        m.addEventListener('downloadprogress', (ev: LanguageModelDownloadProgressEvent) => {
          const raw = ev.total && ev.total > 0 ? ev.loaded / ev.total : ev.loaded;
          const clamped = Math.max(0, Math.min(1, Number.isFinite(raw) ? raw : 0));
          options.onProgress?.(Math.round(clamped * 100), clamped);
        });
      },
    });
    if (options.signal?.aborted) {
      return {
        ok: false,
        cancelled: true,
        availability: await checkBuiltInAiAvailability(host),
      };
    }
    options.onProgress?.(100, 1);
    return { ok: true, availability: 'available' };
  } catch (err) {
    if (options.signal?.aborted || isErrorNamed(err, 'AbortError')) {
      return {
        ok: false,
        cancelled: true,
        availability: await checkBuiltInAiAvailability(host),
      };
    }
    if (isErrorNamed(err, 'NotSupportedError') || isErrorNamed(err, 'NotAllowedError')) {
      return {
        ok: false,
        availability: 'unavailable',
        error: getErrorMessage(err),
      };
    }
    return {
      ok: false,
      availability: await checkBuiltInAiAvailability(host),
      error: getErrorMessage(err),
    };
  } finally {
    safeDestroy(session);
  }
}

async function executePromptWithinBudget(
  session: LanguageModelSession,
  options: RunBuiltInAiPromptOptions,
): Promise<RunBuiltInAiPromptResult> {
  const promptOpts: SessionPromptOptions = {
    responseConstraint: options.responseConstraint,
    omitResponseConstraintInput: true,
    signal: options.signal,
  };
  const windowSize = getSessionContextWindow(session);
  let measuredUsage: number | undefined;

  if (typeof session.measureContextUsage === 'function') {
    measuredUsage = await session.measureContextUsage(options.userPrompt, promptOpts);
    if (windowSize !== undefined && Number.isFinite(measuredUsage)) {
      const safeLimit = Math.floor(windowSize * 0.92);
      if (measuredUsage >= windowSize || (safeLimit > 0 && measuredUsage > safeLimit)) {
        return {
          ok: false,
          kind: 'quota_exceeded',
          message: 'Prompt exceeds local model context window.',
        };
      }
    }
  }

  if (options.signal?.aborted) {
    return { ok: false, kind: 'aborted', message: 'Built-in AI prompt was aborted.' };
  }

  const rawText = await session.prompt(options.userPrompt, promptOpts);
  if (options.signal?.aborted) {
    return { ok: false, kind: 'aborted', message: 'Built-in AI prompt was aborted.' };
  }

  const contextUsage = getSessionContextUsage(session, measuredUsage);
  return {
    ok: true,
    text: typeof rawText === 'string' ? rawText : String(rawText ?? ''),
    ...(contextUsage !== undefined ? { contextUsage } : {}),
    ...(windowSize !== undefined ? { contextWindow: windowSize } : {}),
  };
}

/** Run a single-shot structured JSON prompt against Chrome Built-in AI with budget & cleanup guards. */
export async function runBuiltInAiJsonPrompt(
  options: RunBuiltInAiPromptOptions,
): Promise<RunBuiltInAiPromptResult> {
  if (options.signal?.aborted) {
    return { ok: false, kind: 'aborted', message: 'Built-in AI prompt was aborted.' };
  }
  const host = options.host ?? globalThis;
  const api = getLanguageModelApi(host);
  if (!api) {
    return {
      ok: false,
      kind: 'unavailable',
      message: 'Built-in AI not available on this device.',
      availability: 'unavailable',
    };
  }
  const avail = await checkBuiltInAiAvailability(host);
  if (avail !== 'available') {
    return {
      ok: false,
      kind: 'unavailable',
      message: 'Built-in AI model is not ready offline.',
      availability: avail,
    };
  }

  const sampling = await getSafeLanguageModelParams(api);
  const baseCreateOptions: SessionCreateOptions = {
    ...EXPECTED_BUILT_IN_AI_MODALITIES,
    initialPrompts: [{ role: 'system', content: options.systemPrompt }],
    signal: options.signal,
  };

  let session: LanguageModelSession | null = null;
  let overflowHandler: (() => void) | null = null;
  try {
    session = await createSessionWithSamplingFallback(api, baseCreateOptions, sampling, options.signal);
    if (options.signal?.aborted) {
      return { ok: false, kind: 'aborted', message: 'Built-in AI prompt was aborted.' };
    }
    if (typeof session.addEventListener === 'function') {
      overflowHandler = () => {
        options.onContextOverflow?.();
      };
      session.addEventListener('contextoverflow', overflowHandler);
    }
    return await executePromptWithinBudget(session, options);
  } catch (err) {
    return classifyPromptError(err, options.signal);
  } finally {
    if (session && overflowHandler && typeof session.removeEventListener === 'function') {
      try {
        session.removeEventListener('contextoverflow', overflowHandler);
      } catch {
        // Ignore listener cleanup errors.
      }
    }
    safeDestroy(session);
  }
}

/** Strip optional markdown code fences and parse JSON safely without throwing. */
export function extractJsonObject(raw: string): unknown | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const tryParse = (candidate: string): unknown | null => {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      return null;
    }
  };

  const direct = tryParse(trimmed);
  if (direct !== null) return direct;

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch && fencedMatch[1]) {
    const fencedParsed = tryParse(fencedMatch[1].trim());
    if (fencedParsed !== null) return fencedParsed;
  }

  const strippedFences = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (strippedFences && strippedFences !== trimmed) {
    const strippedParsed = tryParse(strippedFences);
    if (strippedParsed !== null) return strippedParsed;
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return tryParse(trimmed.slice(firstBrace, lastBrace + 1));
  }

  return null;
}

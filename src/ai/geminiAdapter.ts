import { DEFAULT_GEMINI_MODEL, GEMINI_API_BASE, GEMINI_TIMEOUT_MS } from '../config/constants';
import type { CachedModelEntry, GeminiRawModel, GroupPlanInput, GroupingPlan } from '../models/types';
import { GROUPING_PLAN_SCHEMA, buildPromptText, buildSystemInstruction, validateGroupPlan } from './promptBuilder';

const MAX_MODEL_PAGES = 5;
const EXCLUDED_MODEL_VARIANT_RE = /(embedding|imagen|veo|-tts|-image|aqa|robotics|computer-use)/i;
const VERSION_RE = /gemini-(\d+(?:\.\d+)?)/i;
const UNSTABLE_MODEL_RE = /(exp|preview)/i;

/** Categorized failure modes returned by the Gemini REST adapter. */
export type GeminiErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'quota'
  | 'timeout'
  | 'network'
  | 'http'
  | 'invalid_response';

/** Structured Gemini API error that never exposes raw API credentials. */
export class GeminiError extends Error {
  readonly kind: GeminiErrorKind;
  readonly status?: number;

  constructor(kind: GeminiErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'GeminiError';
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

function getModelTier(id: string): number {
  if (/flash-lite/i.test(id)) return 0;
  if (/flash/i.test(id)) return 1;
  return 2;
}

function getModelVersion(id: string): number {
  const match = VERSION_RE.exec(id);
  const parsed = match?.[1] ? Number.parseFloat(match[1]) : -1;
  return Number.isFinite(parsed) ? parsed : -1;
}

function compareModels(a: CachedModelEntry, b: CachedModelEntry): number {
  const tierDiff = getModelTier(a.id) - getModelTier(b.id);
  if (tierDiff !== 0) return tierDiff;

  const versionDiff = getModelVersion(b.id) - getModelVersion(a.id);
  if (versionDiff !== 0) return versionDiff;

  const unstableDiff = Number(UNSTABLE_MODEL_RE.test(a.id)) - Number(UNSTABLE_MODEL_RE.test(b.id));
  return unstableDiff !== 0 ? unstableDiff : a.id.localeCompare(b.id);
}

/** Filters `generateContent` text models, deduplicates by ID, and sorts Flash-Lite/Flash first. */
export function filterAndSortModels(rawModels: GeminiRawModel[]): CachedModelEntry[] {
  const byId = new Map<string, CachedModelEntry>();

  for (const model of rawModels) {
    if (typeof model.name !== 'string' || model.name.trim().length === 0) continue;
    if (!Array.isArray(model.supportedGenerationMethods)) continue;
    if (!model.supportedGenerationMethods.includes('generateContent')) continue;

    const id = model.name.trim().replace(/^models\//, '');
    if (!id || EXCLUDED_MODEL_VARIANT_RE.test(id) || byId.has(id)) continue;

    const displayName = typeof model.displayName === 'string' && model.displayName.trim().length > 0
      ? model.displayName.trim()
      : id;
    byId.set(id, { id, displayName, isFastTier: /flash/i.test(id) });
  }

  return Array.from(byId.values()).sort(compareModels);
}

function requireTrimmedKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) throw new GeminiError('unauthorized', 'Enter a Gemini API key first.');
  return trimmed;
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return typeof error === 'object' && error !== null && 'name' in error
    && (error as { name: unknown }).name === 'AbortError';
}

function mapHttpStatusToError(status: number): GeminiError {
  if (status === 401) return new GeminiError('unauthorized', 'Gemini API key was rejected (HTTP 401).', status);
  if (status === 403) return new GeminiError('forbidden', 'Gemini API access denied for this key (HTTP 403).', status);
  if (status === 429) return new GeminiError('quota', 'Gemini API quota or rate limit reached (HTTP 429).', status);
  return new GeminiError('http', `Gemini API request failed with HTTP ${status}.`, status);
}

async function fetchJsonWithTimeout(url: string, init: RequestInit, fetchImpl: typeof fetch): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  try {
    let response: Response;
    try {
      response = await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (error) {
      if (isAbortError(error, controller.signal)) {
        throw new GeminiError('timeout', `Gemini API request timed out after ${GEMINI_TIMEOUT_MS}ms.`);
      }
      throw new GeminiError('network', 'Network error while contacting Gemini API.');
    }

    if (!response.ok) throw mapHttpStatusToError(response.status);

    try {
      return await response.json();
    } catch (error) {
      if (isAbortError(error, controller.signal)) {
        throw new GeminiError('timeout', `Gemini API request timed out after ${GEMINI_TIMEOUT_MS}ms.`);
      }
      if (error instanceof SyntaxError) {
        throw new GeminiError('invalid_response', 'Gemini API returned malformed JSON.');
      }
      throw new GeminiError('network', 'Network error while contacting Gemini API.');
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Verifies the API key via `GET /v1beta/models` (max 5 pages) and returns sorted text models. */
export async function verifyAndLoadModels(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CachedModelEntry[]> {
  const trimmedKey = requireTrimmedKey(apiKey);
  const collected: GeminiRawModel[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_MODEL_PAGES; page += 1) {
    const query = pageToken ? `pageSize=1000&pageToken=${encodeURIComponent(pageToken)}` : 'pageSize=1000';
    const payload = await fetchJsonWithTimeout(
      `${GEMINI_API_BASE}/models?${query}`,
      { method: 'GET', headers: { 'x-goog-api-key': trimmedKey } },
      fetchImpl,
    );

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new GeminiError('invalid_response', 'Unexpected models response format from Gemini API.');
    }
    const record = payload as { models?: unknown; nextPageToken?: unknown };
    if (record.models !== undefined && !Array.isArray(record.models)) {
      throw new GeminiError('invalid_response', 'Gemini models field is not an array.');
    }
    if (Array.isArray(record.models)) collected.push(...(record.models as GeminiRawModel[]));

    if (typeof record.nextPageToken === 'string' && record.nextPageToken.trim().length > 0) {
      pageToken = record.nextPageToken.trim();
    } else {
      break;
    }
  }

  const sorted = filterAndSortModels(collected);
  if (sorted.length === 0) {
    throw new GeminiError('invalid_response', 'No text-generation Gemini models were returned for this key.');
  }
  return sorted;
}

function extractCandidateText(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new GeminiError('invalid_response', 'Gemini generateContent returned a non-object body.');
  }
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new GeminiError('invalid_response', 'Gemini returned no candidate responses.');
  }
  const parts = (candidates[0] as { content?: { parts?: unknown } } | undefined)?.content?.parts;
  if (!Array.isArray(parts)) {
    throw new GeminiError('invalid_response', 'Gemini candidate contained no content parts.');
  }

  const text = parts
    .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
      ? (part as { text: string }).text
      : ''))
    .join('')
    .trim();

  if (!text) throw new GeminiError('invalid_response', 'Gemini candidate contained empty text.');
  return text;
}

/** Requests a structured JSON GroupingPlan from Gemini `generateContent` and validates it. */
export async function requestGroupingPlan(
  apiKey: string,
  modelId: string,
  input: GroupPlanInput,
  fetchImpl: typeof fetch = fetch,
): Promise<GroupingPlan> {
  const trimmedKey = requireTrimmedKey(apiKey);
  const cleanModelId = modelId.trim().replace(/^models\//, '') || DEFAULT_GEMINI_MODEL;
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(cleanModelId)}:generateContent`;

  const body = {
    systemInstruction: { parts: [{ text: buildSystemInstruction(input) }] },
    contents: [{ role: 'user', parts: [{ text: buildPromptText(input) }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: GROUPING_PLAN_SCHEMA,
    },
  };

  const payload = await fetchJsonWithTimeout(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': trimmedKey },
      body: JSON.stringify(body),
    },
    fetchImpl,
  );

  const rawText = extractCandidateText(payload);
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new GeminiError('invalid_response', 'Gemini returned invalid JSON for GroupingPlan.');
  }

  try {
    return validateGroupPlan(parsed, input);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Invalid GroupingPlan structure.';
    throw new GeminiError('invalid_response', reason);
  }
}

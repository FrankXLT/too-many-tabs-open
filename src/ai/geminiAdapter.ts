import { DEFAULT_GEMINI_MODEL, GEMINI_API_BASE, GEMINI_TIMEOUT_MS } from '../config/constants';
import type {
  CachedModelEntry,
  GeminiRawModel,
  GeminiThinkingLevel,
  GroupPlanInput,
  GroupingPlan,
} from '../models/types';
import { buildPromptText, buildSystemInstruction, getSchemaForMode, validateGroupPlan } from './promptBuilder';

const MAX_MODEL_PAGES = 5;
const MAX_ERROR_DETAIL_LEN = 180;
const GOOGLE_KEY_GLOBAL_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;
const GOOGLE_KEY_TEST_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/;
const GEMINI_4_MODEL_RE = /^gemini-(?:4(?:\.\d+)?-|helium(?:-|$))/i;
const HELIUM_MODEL_RE = /^gemini-(?:4(?:\.\d+)?-)?helium(?:-|$)/i;
const FAST_TIER_RE = /(?:hydrogen|helium)/i;
const EXCLUDED_MODEL_VARIANT_RE =
  /(gemma|learnlm|bison|aqa|embedding|imagen|veo|-tts|\btts\b|audio|native-audio|-live|\blive\b|image|vision|robotics|computer-use|deep-research|customtools|tuning|thinking-exp|(?:-|^)argon(?:-|$))/i;
const ALIAS_SUFFIX_RE = /(?:-latest|-\d{4}-\d{2}-\d{2}|-\d{8}|-\d{2}-\d{4}|-\d{2}-\d{2}|-\d{4}|-\d{3})$/i;
const VERSION_RE = /gemini-(\d+(?:\.\d+)?)/i;
const UNSTABLE_MODEL_RE = /(?:^|-)(?:exp|preview)(?:-|$)/i;

/** Categorized failure modes returned by the Gemini REST adapter. */
export type GeminiErrorKind =
  | 'unauthorized' | 'forbidden' | 'quota' | 'timeout' | 'network' | 'http' | 'invalid_response';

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

/** Returns true only for Gemini 4 text-generation model IDs. */
export function isUsableGeminiTextModel(id: string): boolean {
  return GEMINI_4_MODEL_RE.test(id) && !EXCLUDED_MODEL_VARIANT_RE.test(id);
}

function isAliasDuplicate(id: string, validIds: Set<string>): boolean {
  const withoutDate = id.replace(ALIAS_SUFFIX_RE, '');
  if (withoutDate === id) return false;
  if (validIds.has(withoutDate)) return true;
  const withoutPreviewAndDate = withoutDate.replace(/-preview$/i, '');
  return withoutPreviewAndDate !== withoutDate && validIds.has(withoutPreviewAndDate);
}

function getModelTier(id: string): number {
  if (/helium/i.test(id)) return 0;
  if (/hydrogen/i.test(id)) return 1;
  if (/carbon/i.test(id)) return 2;
  if (/neon/i.test(id)) return 3;
  return 4;
}

/** Returns a concise human-readable speed/capability hint for a Gemini 4 model ID. */
export function getModelSpeedHint(id: string): string {
  if (/helium/i.test(id)) return 'Fastest default · Minimal thinking';
  if (/hydrogen/i.test(id)) return 'Fast · Low thinking';
  if (/carbon/i.test(id)) return 'Balanced · Low thinking';
  if (/neon/i.test(id)) return 'Deep reasoning · Low thinking';
  return 'Gemini 4 · Low thinking';
}

/** Returns the preferred Gemini thinkingLevel for a given model ID. */
export function getPreferredThinkingLevel(modelId: string): GeminiThinkingLevel {
  const clean = modelId.trim().replace(/^models\//, '');
  return HELIUM_MODEL_RE.test(clean) ? 'MINIMAL' : 'LOW';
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

function dedupeAndSortEntries(entries: Iterable<CachedModelEntry>): CachedModelEntry[] {
  const byId = new Map<string, CachedModelEntry>();
  for (const entry of entries) {
    const id = entry.id.trim().replace(/^models\//, '');
    if (!id || !isUsableGeminiTextModel(id) || byId.has(id)) continue;
    byId.set(id, { id, displayName: entry.displayName.trim() || id, isFastTier: FAST_TIER_RE.test(id) });
  }
  const validIds = new Set(byId.keys());
  return Array.from(byId.values())
    .filter((entry) => !isAliasDuplicate(entry.id, validIds))
    .sort(compareModels);
}

/** Filters, alias-deduplicates, and sorts cached model entries (strips stale/non-text models). */
export function filterCachedModels(models: CachedModelEntry[]): CachedModelEntry[] {
  const sanitized = models.flatMap((model) => {
    if (!model || typeof model.id !== 'string') return [];
    const displayName = typeof model.displayName === 'string' ? model.displayName : '';
    return [{ id: model.id, displayName, isFastTier: FAST_TIER_RE.test(model.id) }];
  });
  return dedupeAndSortEntries(sanitized);
}

/** Filters `generateContent` text models, deduplicates aliases/IDs, and sorts Gemini 4 Helium-first. */
export function filterAndSortModels(rawModels: GeminiRawModel[]): CachedModelEntry[] {
  const candidates = rawModels.flatMap((model) => {
    if (typeof model.name !== 'string' || model.name.trim().length === 0) return [];
    if (!Array.isArray(model.supportedGenerationMethods) || !model.supportedGenerationMethods.includes('generateContent')) {
      return [];
    }
    const id = model.name.trim().replace(/^models\//, '');
    const displayName = typeof model.displayName === 'string' && model.displayName.trim().length > 0
      ? model.displayName.trim()
      : id;
    return [{ id, displayName, isFastTier: FAST_TIER_RE.test(id) }];
  });
  return dedupeAndSortEntries(candidates);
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

function timeoutError(timeoutMs = GEMINI_TIMEOUT_MS): GeminiError {
  return new GeminiError('timeout', `Gemini API request timed out after ${timeoutMs}ms.`);
}

function buildEncodedSecretRegex(encoded: string): RegExp {
  const escaped = encoded.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = escaped.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
    `%${[...hex].map((c) => (/[a-f]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : c)).join('')}`,
  );
  return new RegExp(pattern, 'g');
}

/** Scrubs Google API keys and encoded/escaped variants of `secret` from error text (fail closed). */
export function redactSecret(text: string, secret?: string): string {
  if (!text) return '';
  let out = text;
  const key = secret?.trim() ?? '';
  if (key.length > 0) {
    const jsonEscaped = JSON.stringify(key).slice(1, -1);
    const encoded = encodeURIComponent(key);
    for (const v of new Set([key, jsonEscaped, key.replace(/\//g, '\\/'), jsonEscaped.replace(/\//g, '\\/'), key.replace(/ /g, '+')])) {
      if (v) out = out.split(v).join('[redacted]');
    }
    for (const ev of new Set([encoded, encoded.replace(/%20/g, '+')])) {
      if (ev) out = out.replace(buildEncodedSecretRegex(ev), '[redacted]');
    }
  }
  out = out.replace(GOOGLE_KEY_GLOBAL_RE, '[redacted]');

  const unescaped = out
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\\//g, '/');
  const candidates = [unescaped];
  for (const raw of [unescaped, unescaped.replace(/\+/g, ' ')]) {
    try { candidates.push(decodeURIComponent(raw)); } catch { /* ignore malformed % */ }
  }
  if (candidates.some((c) => (key.length > 0 && c.includes(key)) || GOOGLE_KEY_TEST_RE.test(c))) {
    return '[redacted error detail]';
  }
  return out;
}

function clampErrorDetail(detail: string): string {
  const collapsed = detail.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > MAX_ERROR_DETAIL_LEN ? `${collapsed.slice(0, MAX_ERROR_DETAIL_LEN - 3)}...` : collapsed;
}

function sanitizeErrorDetail(rawText: string, secretToScrub?: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    let msg = '';
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const errObj = (parsed as { error?: unknown }).error;
      if (errObj && typeof errObj === 'object' && typeof (errObj as { message?: unknown }).message === 'string') {
        msg = (errObj as { message: string }).message;
      } else if (typeof (parsed as { message?: unknown }).message === 'string') {
        msg = (parsed as { message: string }).message;
      }
    }
    return msg.trim() ? clampErrorDetail(redactSecret(msg, secretToScrub)) : '';
  } catch {
    // Non-JSON / HTML / truncated body; strip HTML tags, redact, and clamp.
  }
  const stripped = trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return stripped ? clampErrorDetail(redactSecret(stripped, secretToScrub)) : '';
}

function mapHttpStatusToError(status: number, detail = ''): GeminiError {
  const suffix = detail ? `: ${detail}` : '.';
  if (status === 401) return new GeminiError('unauthorized', `Gemini API key was rejected (HTTP 401)${suffix}`, status);
  if (status === 403) return new GeminiError('forbidden', `Gemini API access denied for this key (HTTP 403)${suffix}`, status);
  if (status === 429) return new GeminiError('quota', `Gemini API quota or rate limit reached (HTTP 429)${suffix}`, status);
  const message = detail ? `Gemini API request failed (HTTP ${status}): ${detail}` : `Gemini API request failed with HTTP ${status}.`;
  return new GeminiError('http', message, status);
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  secretToScrub?: string,
  timeoutMs = GEMINI_TIMEOUT_MS,
  onWaiting?: () => void,
): Promise<unknown> {
  if (timeoutMs <= 0) throw timeoutError(timeoutMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));

  try {
    let response: Response;
    try {
      onWaiting?.();
      response = await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (error) {
      throw isAbortError(error, controller.signal)
        ? timeoutError(timeoutMs)
        : new GeminiError('network', 'Network error while contacting Gemini API.');
    }

    if (!response.ok) {
      let rawText = '';
      try {
        rawText = await response.text();
      } catch (error) {
        if (isAbortError(error, controller.signal)) throw timeoutError(timeoutMs);
      }
      throw mapHttpStatusToError(response.status, sanitizeErrorDetail(rawText, secretToScrub));
    }

    try {
      return await response.json();
    } catch (error) {
      if (isAbortError(error, controller.signal)) throw timeoutError(timeoutMs);
      if (error instanceof SyntaxError) throw new GeminiError('invalid_response', 'Gemini API returned malformed JSON.');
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
      trimmedKey,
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

function stripMarkdownFences(text: string): string {
  const trimmed = text.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match ? match[1]!.trim() : trimmed;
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
    .filter((part) => !(part && typeof part === 'object' && (part as { thought?: unknown }).thought === true))
    .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
      ? (part as { text: string }).text
      : ''))
    .join('');

  const cleaned = stripMarkdownFences(text);
  if (!cleaned) throw new GeminiError('invalid_response', 'Gemini candidate contained empty text.');
  return cleaned;
}

function isThinkingRejectedError(message: string): boolean {
  return /(?:thinking[_ ]?level|thinking[_ ]?config|minimal)/i.test(message);
}

function isSchemaRejectedError(message: string): boolean {
  return /(?:response[_ ]?json[_ ]?schema|additionalproperties|json[_ ]?schema|schema)/i.test(message);
}

/** Optional callbacks notified during `requestGroupingPlan` phases, retries, and completion. */
export interface RequestGroupingOptions {
  tabWindowIds?: readonly number[];
  onPhase?: (phase: 'sending' | 'waiting') => void;
  onSchemaRetry?: (reason: string) => void;
  onThinkingRetry?: (reason: string, fallbackLevel: GeminiThinkingLevel) => void;
  onComplete?: (meta: { modelId: string; thinkingLevel: GeminiThinkingLevel; elapsedMs: number }) => void;
}

/** Options for `requestGeminiRawJson` schema-constrained raw JSON calls. */
export interface RequestGeminiRawJsonOptions {
  apiKey: string;
  modelId: string;
  systemInstruction: string;
  promptText: string;
  responseJsonSchema: Record<string, unknown>;
  timeoutMs?: number;
  onPhase?: (phase: 'sending' | 'waiting') => void;
  fetchImpl?: typeof fetch;
}

async function postGroupingAttempt(
  url: string, trimmedKey: string, systemText: string, promptText: string, activeSchema: unknown,
  thinkingLevel: GeminiThinkingLevel, includeSchema: boolean, fetchImpl: typeof fetch,
  timeoutMs = GEMINI_TIMEOUT_MS, onWaiting?: () => void,
): Promise<unknown> {
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: systemText }] },
    contents: [{ role: 'user', parts: [{ text: promptText }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel, includeThoughts: false },
      ...(includeSchema ? { responseJsonSchema: activeSchema } : {}),
    },
  });
  return fetchJsonWithTimeout(
    url,
    { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': trimmedKey }, body },
    fetchImpl, trimmedKey, timeoutMs, onWaiting,
  );
}

async function executeGeminiJsonRequest(
  options: Omit<RequestGeminiRawJsonOptions, 'responseJsonSchema'> & {
    responseJsonSchema: unknown;
    onSchemaRetry?: (reason: string) => void;
    onThinkingRetry?: (reason: string, fallbackLevel: GeminiThinkingLevel) => void;
  },
): Promise<{ parsed: unknown; modelId: string; thinkingLevel: GeminiThinkingLevel; elapsedMs: number }> {
  const startedAt = Date.now();
  const effectiveTimeoutMs = options.timeoutMs ?? GEMINI_TIMEOUT_MS;
  const deadlineAt = startedAt + effectiveTimeoutMs;
  const trimmedKey = requireTrimmedKey(options.apiKey);
  const cleanModelId = options.modelId.trim().replace(/^models\//, '') || DEFAULT_GEMINI_MODEL;
  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(cleanModelId)}:generateContent`;
  const fetchImpl = options.fetchImpl ?? fetch;

  let activeThinkingLevel = getPreferredThinkingLevel(cleanModelId);
  let includeSchema = true;
  let retriedThinking = false;
  let retriedSchema = false;
  let systemText = options.systemInstruction;
  let payload: unknown = undefined;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) throw timeoutError(effectiveTimeoutMs);
    try {
      payload = await postGroupingAttempt(
        url, trimmedKey, systemText, options.promptText, options.responseJsonSchema,
        activeThinkingLevel, includeSchema, fetchImpl, remainingMs, () => options.onPhase?.('waiting'),
      );
      break;
    } catch (error) {
      if (!(error instanceof GeminiError) || error.status !== 400) throw error;
      if (deadlineAt - Date.now() <= 0) throw timeoutError(effectiveTimeoutMs);
      const canDowngradeThinking = activeThinkingLevel === 'MINIMAL' && !retriedThinking;
      const canDropSchema = includeSchema && !retriedSchema;

      if (
        canDowngradeThinking &&
        (isThinkingRejectedError(error.message) || !canDropSchema || !isSchemaRejectedError(error.message))
      ) {
        activeThinkingLevel = 'LOW';
        retriedThinking = true;
        options.onThinkingRetry?.(error.message, 'LOW');
        continue;
      }
      if (canDropSchema) {
        includeSchema = false;
        retriedSchema = true;
        systemText = `${options.systemInstruction}\n\nReturn strict JSON matching this JSON Schema:\n${JSON.stringify(options.responseJsonSchema)}`;
        options.onSchemaRetry?.(error.message);
        continue;
      }
      throw error;
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(extractCandidateText(payload));
  } catch (error) {
    if (error instanceof GeminiError) throw error;
    throw new GeminiError('invalid_response', 'Gemini returned invalid JSON for GroupingPlan.');
  }
  return { parsed, modelId: cleanModelId, thinkingLevel: activeThinkingLevel, elapsedMs: Math.max(0, Date.now() - startedAt) };
}

/** Requests schema-constrained raw JSON from Gemini `generateContent` with retry and thought stripping. */
export async function requestGeminiRawJson(
  options: RequestGeminiRawJsonOptions,
): Promise<{ parsed: unknown; modelId: string; thinkingLevel: GeminiThinkingLevel }> {
  requireTrimmedKey(options.apiKey);
  options.onPhase?.('sending');
  const { parsed, modelId, thinkingLevel } = await executeGeminiJsonRequest(options);
  return { parsed, modelId, thinkingLevel };
}

/** Requests a structured JSON GroupingPlan from Gemini `generateContent` and validates it. */
export async function requestGroupingPlan(
  apiKey: string,
  modelId: string,
  input: GroupPlanInput,
  fetchImpl: typeof fetch = fetch,
  options?: RequestGroupingOptions,
): Promise<GroupingPlan> {
  requireTrimmedKey(apiKey);
  options?.onPhase?.('sending');
  const { parsed, modelId: cleanModelId, thinkingLevel, elapsedMs } = await executeGeminiJsonRequest({
    apiKey, modelId,
    systemInstruction: buildSystemInstruction(input),
    promptText: buildPromptText(input, options?.tabWindowIds),
    responseJsonSchema: getSchemaForMode(input.mode),
    fetchImpl,
    onPhase: options?.onPhase, onSchemaRetry: options?.onSchemaRetry, onThinkingRetry: options?.onThinkingRetry,
  });

  let plan: GroupingPlan;
  try {
    plan = validateGroupPlan(parsed, input);
  } catch (error) {
    throw new GeminiError('invalid_response', error instanceof Error ? error.message : 'Invalid GroupingPlan structure.');
  }
  options?.onComplete?.({ modelId: cleanModelId, thinkingLevel, elapsedMs });
  return plan;
}

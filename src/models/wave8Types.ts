/**
 * Wave 8 (v0.8.0) TypeScript data contracts for Chrome Built-in AI (`LanguageModel`),
 * 4-mode `AiEngineMode`, availability snapshots, and Side Panel <-> Background bridge contracts.
 */

/** User-selectable AI execution mode. */
export type AiEngineMode = 'auto' | 'builtin' | 'cloud' | 'off';

/** Normalized availability state for Chrome's on-device `LanguageModel` API. */
export type BuiltInAiAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

/** Provenance identifying which engine produced an AI grouping/reorg result. */
export type AiEngineSource = 'builtin' | 'cloud' | 'local';

/** Maximum eligible item count for Auto mode to prefer Built-in AI before choosing Cloud. */
export const BUILT_IN_AI_AUTO_MAX_ITEMS = 40;

/** Maximum item count per Built-in AI prompt batch. */
export const BUILT_IN_AI_BATCH_CAP = 25;

/** Default AI engine mode for new or unconfigured installs. */
export const DEFAULT_AI_ENGINE_MODE: AiEngineMode = 'auto';

/** Normalize unknown persisted or UI values into a valid `AiEngineMode`. */
export function normalizeAiEngineMode(value: unknown): AiEngineMode {
  if (value === 'auto' || value === 'builtin' || value === 'cloud' || value === 'off') {
    return value;
  }
  return DEFAULT_AI_ENGINE_MODE;
}

/** Prompt message role accepted by Chrome's `LanguageModel` API. */
export type LanguageModelRole = 'system' | 'user' | 'assistant';

/** Single structured prompt turn for `LanguageModel` sessions. */
export interface LanguageModelMessage {
  role: LanguageModelRole;
  content: string;
}

/** Modality declaration passed to `LanguageModel.availability()` and `create()`. */
export interface LanguageModelExpectedModality {
  type: 'text' | 'image' | 'audio';
  languages?: string[];
}

/** Sampling parameter bounds exposed by `LanguageModel.params()`. */
export interface LanguageModelParams {
  defaultTopK: number;
  maxTopK: number;
  defaultTemperature: number;
  maxTemperature: number;
}

/** Progress event emitted while Chrome downloads the on-device Gemini Nano weights. */
export interface LanguageModelDownloadProgressEvent extends Event {
  loaded: number;
  total?: number;
}

/** Download monitor passed to `LanguageModelCreateOptions.monitor`. */
export interface LanguageModelCreateMonitor extends EventTarget {
  addEventListener(type: 'downloadprogress', listener: (ev: LanguageModelDownloadProgressEvent) => void): void;
  addEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: 'downloadprogress', listener: (ev: LanguageModelDownloadProgressEvent) => void): void;
  removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void;
}

/** Options accepted by `LanguageModel.create()`. */
export interface LanguageModelCreateOptions {
  expectedInputs?: LanguageModelExpectedModality[];
  expectedOutputs?: LanguageModelExpectedModality[];
  initialPrompts?: LanguageModelMessage[];
  temperature?: number;
  topK?: number;
  signal?: AbortSignal;
  monitor?: (monitor: LanguageModelCreateMonitor) => void;
}

/** Per-prompt options accepted by `LanguageModelSession.prompt()`. */
export interface LanguageModelPromptOptions {
  responseConstraint?: Record<string, unknown>;
  omitResponseConstraintInput?: boolean;
  signal?: AbortSignal;
}

/** Active Chrome Built-in AI `LanguageModel` session handle. */
export interface LanguageModelSession {
  prompt(input: string | LanguageModelMessage[], options?: LanguageModelPromptOptions): Promise<string>;
  promptStreaming?(input: string | LanguageModelMessage[], options?: LanguageModelPromptOptions): AsyncIterable<string>;
  measureContextUsage?(input: string | LanguageModelMessage[], options?: LanguageModelPromptOptions): Promise<number>;
  readonly contextUsage?: number;
  readonly contextWindow?: number;
  readonly inputUsage?: number;
  readonly inputQuota?: number;
  addEventListener?(type: 'contextoverflow', listener: () => void): void;
  removeEventListener?(type: 'contextoverflow', listener: () => void): void;
  destroy(): void;
}

/** Global `LanguageModel` constructor exposed in Chrome extension UI/worker contexts. */
export interface LanguageModelConstructor {
  availability(options?: {
    expectedInputs?: LanguageModelExpectedModality[];
    expectedOutputs?: LanguageModelExpectedModality[];
  }): Promise<string>;
  params?(): Promise<LanguageModelParams>;
  create(options?: LanguageModelCreateOptions): Promise<LanguageModelSession>;
}

/** UI status snapshot describing on-device model readiness and download progress. */
export interface BuiltInAiStatusSnapshot {
  availability: BuiltInAiAvailability;
  progressPct: number | null;
  downloading: boolean;
  error?: string;
}

/** Supported batch preparation kinds requested by Side Panel before Built-in AI execution. */
export type PrepareAiBatchKind =
  | 'organize'
  | 'organize_intents'
  | 'split_category'
  | 'bookmark_autosort'
  | 'bookmark_reorg';

/** Compact, prompt-ready tab metadata returned by `tmto:prepareAiBatch`. */
export interface PreparedTabItem {
  tabId: number;
  windowId: number;
  url: string;
  title: string;
  domain: string;
  pathHint?: string;
  referrerDomain?: string;
  queryHint?: string;
  preAssignedCategoryKey?: string;
}

/** Compact, prompt-ready bookmark metadata returned by `tmto:prepareAiBatch`. */
export interface PreparedBookmarkItem {
  bookmarkId: string;
  title: string;
  domain: string;
  url: string;
  parentPath: string;
}

/** Precomputed standard category assignment produced by Built-in AI in the Side Panel. */
export interface Wave8PrecomputedStandardAssignment {
  tabId: number;
  categoryKey: string;
}

/** Precomputed category + optional subgroup assignment produced by Built-in AI. */
export interface Wave8PrecomputedCombinedAssignment {
  tabId: number;
  categoryKey: string;
  subgroupLabel?: string;
}

/** Precomputed subgroup split produced by Built-in AI for a single category. */
export interface Wave8PrecomputedSplitGroup {
  title: string;
  tabIds: number[];
}

/** Precomputed bookmark folder grouping produced by Built-in AI for reorg. */
export interface Wave8PrecomputedBookmarkFolder {
  folderName: string;
  bookmarkIds: string[];
  categoryKey?: string;
}

/** Optional metadata attached to results indicating which AI engine ran and fallback usage. */
export interface Wave8EngineMeta {
  engineSource?: AiEngineSource;
  fallbackUsed?: boolean;
}

/** Discriminated Wave 8 request messages sent between Side Panel and Background. */
export type Wave8MessageRequest =
  | { type: 'tmto:setAiEngineMode'; mode: AiEngineMode }
  | { type: 'tmto:prepareAiBatch'; kind: PrepareAiBatchKind; scopeMode?: string; freedomMode?: string; activeWindowId?: number; withIntents?: boolean; windowId?: number; categoryKey?: string; folderId?: string; targetCategoryKey?: string; rootIds?: string[]; mode?: string; maxDepth?: number; scopeKey?: string; scope?: Record<string, unknown>; guidance?: string; instruction?: string; currentProposalId?: string }
  | { type: 'tmto:applyPrecomputedOrganize'; scopeMode: string; freedomMode: string; activeWindowId?: number; withIntents?: boolean; engineSource: AiEngineSource; standardAssignments?: Wave8PrecomputedStandardAssignment[]; combinedAssignments?: Wave8PrecomputedCombinedAssignment[]; notice?: string }
  | { type: 'tmto:applyPrecomputedSplit'; windowId: number; categoryKey: string; engineSource: AiEngineSource; groups?: Wave8PrecomputedSplitGroup[]; notice?: string }
  | { type: 'tmto:finalizeBookmarkReorg'; action?: 'preview' | 'tweak'; proposal?: Record<string, unknown>; scopeKey?: string; scope?: Record<string, unknown>; mode: string; maxDepth?: number; engineSource: AiEngineSource; folders?: Wave8PrecomputedBookmarkFolder[]; guidance?: string; instruction?: string; notice?: string }
  | { type: 'tmto:applyPrecomputedFolderAutoSort'; folderId: string; windowId?: number; withIntents?: boolean; engineSource: AiEngineSource; notice?: string };

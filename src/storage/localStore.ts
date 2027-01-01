import {
  DEFAULT_AI_ENGINE_MODE, DEFAULT_GEMINI_MODEL, DEFAULT_PREFERENCES, MUTATION_LOCK_TTL_MS, STORAGE_KEYS, TAB_GROUP_COLORS, UNDO_STACK_MAX,
  createDefaultCorrectionLedger, createDefaultTaxonomy,
} from '../config/constants';
import type {
  CorrectionLedgerEnvelope, DeviceInfo, FreedomMode, ModelCache, MutationLock, Preferences,
  ProvenanceEntry, ScopeMode, SecretsStore, SyncQueueState, TaxonomyEnvelope, UndoSnapshot,
} from '../models/types';
import { filterCachedModels, isUsableGeminiTextModel } from '../ai/geminiAdapter';
import { isPlainObject, parseEnvelope, updateEnvelope } from './envelope';
import { normalizeSubgroupBounds } from '../grouping/hierarchyPolicy';
import { migrateTaxonomyForWave7, normalizeWave7Prefs } from './taxonomyMigration';

const FORBIDDEN_EXPORT_KEYS = new Set<string>(['geminiApiKey', 'geminiModel', 'modelCache', 'tabId', 'windowId', 'groupId', 'bookmarkFolderId']);
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

/** Generates a v4 UUID using `crypto.randomUUID()` with a byte-level fallback. */
export function generateUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Reads or initializes machine-local device metadata (`tmto:device`). */
export async function ensureDeviceInfo(): Promise<DeviceInfo> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.local.device);
  const raw = stored[STORAGE_KEYS.local.device];

  if (isPlainObject(raw) && typeof raw.deviceId === 'string' && raw.deviceId.trim().length > 0) {
    const deviceLabel =
      typeof raw.deviceLabel === 'string' && raw.deviceLabel.trim().length > 0
        ? raw.deviceLabel
        : 'Chrome Desktop';
    const windowProfile = typeof raw.windowProfile === 'string' ? raw.windowProfile : null;
    if (raw.deviceLabel === deviceLabel && (raw.windowProfile === null || typeof raw.windowProfile === 'string')) {
      return {
        deviceId: raw.deviceId,
        deviceLabel,
        windowProfile,
      };
    }
    const normalized: DeviceInfo = { deviceId: raw.deviceId, deviceLabel, windowProfile };
    await chrome.storage.local.set({ [STORAGE_KEYS.local.device]: normalized });
    return normalized;
  }

  const created: DeviceInfo = {
    deviceId: generateUuid(),
    deviceLabel: 'Chrome Desktop',
    windowProfile: null,
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.local.device]: created });
  return created;
}

function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return async function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await fn(); } finally { release(); }
  };
}
const enqueueSecretsOp = createSerialQueue();
const runMutationLockOp = createSerialQueue();
const enqueueUndoOp = createSerialQueue();
const enqueueTaxonomyOp = createSerialQueue();
const enqueuePreferencesOp = createSerialQueue();
function withBrowserLock<T>(enqueue: <U>(fn: () => Promise<U>) => Promise<U>, lockName: string, fn: () => Promise<T>): Promise<T> {
  return enqueue(async () => (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function' ? navigator.locks.request(lockName, fn) : fn()));
}
const runSecretsOp = <T>(fn: () => Promise<T>): Promise<T> => withBrowserLock(enqueueSecretsOp, 'tmto:secrets', fn);
const runUndoOp = <T>(fn: () => Promise<T>): Promise<T> => withBrowserLock(enqueueUndoOp, 'tmto:undoStack', fn);
const runTaxonomyOp = <T>(fn: () => Promise<T>): Promise<T> => withBrowserLock(enqueueTaxonomyOp, 'tmto:taxonomy', fn);
const runPreferencesOp = <T>(fn: () => Promise<T>): Promise<T> => withBrowserLock(enqueuePreferencesOp, 'tmto:preferences', fn);

async function readTaxonomyUnlocked(): Promise<{ raw: unknown; taxonomy: TaxonomyEnvelope; changed: boolean }> {
  const device = await ensureDeviceInfo();
  const raw = (await chrome.storage.local.get(STORAGE_KEYS.local.taxonomy))[STORAGE_KEYS.local.taxonomy];
  const fallback = createDefaultTaxonomy(device.deviceId);
  const parsed = parseEnvelope<TaxonomyEnvelope>(raw, fallback, { categories: 'categoryKey' });
  if (isPlainObject(raw) && raw.wave7eNewsSeeded !== true) {
    if (raw.wave7eNewsSeeded === false) parsed.wave7eNewsSeeded = false;
    else delete parsed.wave7eNewsSeeded;
  }
  if (!isPlainObject(parsed.protectedTabs) || !Array.isArray(parsed.protectedTabs.protectedDomains)) parsed.protectedTabs = fallback.protectedTabs;
  if (!Array.isArray(parsed.categories)) parsed.categories = fallback.categories;
  return { raw, ...migrateTaxonomyForWave7(parsed) };
}

async function readAndMigrateTaxonomyLocked(): Promise<TaxonomyEnvelope> {
  const { raw, taxonomy, changed } = await readTaxonomyUnlocked();
  if (changed && isPlainObject(raw)) {
    try { await chrome.storage.local.set({ [STORAGE_KEYS.local.taxonomy]: taxonomy }); } catch { /* read-only */ }
  }
  return taxonomy;
}

/** Reads `tmto:taxonomy` and parses it while preserving unknown fields verbatim. */
export async function getTaxonomy(): Promise<TaxonomyEnvelope> {
  const initial = await readTaxonomyUnlocked();
  return initial.changed && isPlainObject(initial.raw) ? runTaxonomyOp(readAndMigrateTaxonomyLocked) : initial.taxonomy;
}

/** Updates and persists `tmto:taxonomy`, preserving unknown fields and incrementing revision. */
export async function saveTaxonomy(next: TaxonomyEnvelope): Promise<TaxonomyEnvelope> {
  const device = await ensureDeviceInfo();
  const raw = (await chrome.storage.local.get(STORAGE_KEYS.local.taxonomy))[STORAGE_KEYS.local.taxonomy];
  const updated = updateEnvelope<TaxonomyEnvelope>(raw, next, createDefaultTaxonomy(device.deviceId), { categories: 'categoryKey' });
  await chrome.storage.local.set({ [STORAGE_KEYS.local.taxonomy]: updated });
  return updated;
}

/** Atomically reads, transforms, and persists `tmto:taxonomy` under lock, skipping write if `mutator` returns `current`. */
export function mutateTaxonomy(mutator: (current: TaxonomyEnvelope) => TaxonomyEnvelope | Promise<TaxonomyEnvelope>): Promise<TaxonomyEnvelope> {
  return runTaxonomyOp(async () => {
    const current = await readAndMigrateTaxonomyLocked();
    const next = await mutator(current);
    return next === current ? current : saveTaxonomy(next);
  });
}

/** Restores the 8 default categories while preserving protectedTabs, unknown envelope fields, and incrementing revision. */
export async function resetDefaultCategories(): Promise<TaxonomyEnvelope> {
  const device = await ensureDeviceInfo();
  const current = await getTaxonomy();
  const { taxonomy } = migrateTaxonomyForWave7(createDefaultTaxonomy(device.deviceId));
  return saveTaxonomy({ ...current, categories: taxonomy.categories });
}

async function readSecretsUnlocked(): Promise<{ secrets: SecretsStore; needsModelMigration: boolean }> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.local.secrets);
  const raw = stored[STORAGE_KEYS.local.secrets];
  const secrets: SecretsStore = {};
  if (!isPlainObject(raw)) return { secrets, needsModelMigration: false };
  if (typeof raw.geminiApiKey === 'string' && raw.geminiApiKey.length > 0) secrets.geminiApiKey = raw.geminiApiKey;
  let needsModelMigration = false;
  if (typeof raw.geminiModel === 'string' && raw.geminiModel.trim().length > 0) {
    const model = raw.geminiModel.trim();
    if (isUsableGeminiTextModel(model)) {
      secrets.geminiModel = model;
    } else {
      secrets.geminiModel = DEFAULT_GEMINI_MODEL;
      needsModelMigration = true;
    }
  }
  return { secrets, needsModelMigration };
}

/** Reads machine-local secrets (`tmto:secrets`), never synced to Drive, auto-migrating legacy models. */
export async function getSecrets(): Promise<SecretsStore> {
  const initial = await readSecretsUnlocked();
  if (!initial.needsModelMigration) return initial.secrets;
  return runSecretsOp(async () => {
    const latest = await readSecretsUnlocked();
    if (latest.needsModelMigration) {
      await chrome.storage.local.set({ [STORAGE_KEYS.local.secrets]: latest.secrets });
    }
    return latest.secrets;
  });
}

async function applySecretsPatchUnlocked(patch: Partial<SecretsStore>): Promise<SecretsStore> {
  const { secrets: current } = await readSecretsUnlocked();
  const next: SecretsStore = { ...current };
  if (patch.geminiApiKey !== undefined) {
    if (patch.geminiApiKey.length > 0) next.geminiApiKey = patch.geminiApiKey;
    else delete next.geminiApiKey;
  }
  if (patch.geminiModel !== undefined) {
    const trimmedModel = patch.geminiModel.trim();
    if (trimmedModel.length > 0) {
      next.geminiModel = isUsableGeminiTextModel(trimmedModel) ? trimmedModel : DEFAULT_GEMINI_MODEL;
    } else {
      delete next.geminiModel;
    }
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.local.secrets]: next });
  return next;
}

/** Runs an async critical section under the serialized `tmto:secrets` lock. */
export function runWithSecretsLock<T>(fn: () => Promise<T>): Promise<T> {
  return runSecretsOp(fn);
}

/** Applies a partial patch to machine-local secrets (`tmto:secrets`). */
export async function saveSecrets(patch: Partial<SecretsStore>): Promise<SecretsStore> {
  return runSecretsOp(() => applySecretsPatchUnlocked(patch));
}

/** Removes `geminiApiKey` from `tmto:secrets` while leaving other fields clean. */
export async function clearGeminiApiKey(): Promise<SecretsStore> {
  return runSecretsOp(() => applySecretsPatchUnlocked({ geminiApiKey: '' }));
}

/** Atomically persists verified models and selected model only if `geminiApiKey` is unchanged. */
export async function commitVerifiedModelsIfKeyMatches(
  expectedKey: string,
  cache: ModelCache,
  preferredModel?: string,
): Promise<{ saved: boolean; geminiModel?: string }> {
  const expected = expectedKey.trim();
  if (!expected) return { saved: false };
  return runSecretsOp(async () => {
    const { secrets: current } = await readSecretsUnlocked();
    if ((current.geminiApiKey?.trim() ?? '') !== expected) return { saved: false };
    const models = filterCachedModels(cache.models);
    const candidate = preferredModel?.trim() || current.geminiModel?.trim();
    const geminiModel = candidate && models.some((m) => m.id === candidate)
      ? candidate
      : (models[0]?.id ?? DEFAULT_GEMINI_MODEL);
    await chrome.storage.local.set({
      [STORAGE_KEYS.local.modelCache]: { verifiedAt: cache.verifiedAt, models },
      [STORAGE_KEYS.local.secrets]: { ...current, geminiModel },
    });
    return { saved: true, geminiModel };
  });
}

/** Reads locally cached Gemini models (`tmto:modelCache`), or `null` if absent/invalid. */
export async function getModelCache(): Promise<ModelCache | null> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.local.modelCache);
  const raw = stored[STORAGE_KEYS.local.modelCache];
  if (!isPlainObject(raw) || typeof raw.verifiedAt !== 'string' || !Array.isArray(raw.models)) return null;
  const models = raw.models.filter(
    (entry): entry is ModelCache['models'][number] =>
      isPlainObject(entry) &&
      typeof entry.id === 'string' &&
      typeof entry.displayName === 'string' &&
      typeof entry.isFastTier === 'boolean',
  );
  return { verifiedAt: raw.verifiedAt, models: filterCachedModels(models) };
}

/** Saves verified Gemini models to local cache (`tmto:modelCache`), filtering stale/alias entries. */
export async function saveModelCache(cache: ModelCache): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.local.modelCache]: { verifiedAt: cache.verifiedAt, models: filterCachedModels(cache.models) },
  });
}

/** Clears the locally cached Gemini models (`tmto:modelCache`). */
export async function clearModelCache(): Promise<void> {
  await chrome.storage.local.remove(STORAGE_KEYS.local.modelCache);
}

const KNOWN_PREF_KEYS = new Set<string>(['freedomMode', 'scopeMode', 'learnFromDrags', 'organizeScopeAll', 'organizeWithIntents', 'liveTabsMaxDepth', 'bookmarksMaxDepth', 'minSubgroupItems', 'softMaxSubgroupItems', 'aiEngineMode']);
const normAiEngine = (v: unknown): 'auto' | 'builtin' | 'cloud' | 'off' => (v === 'auto' || v === 'builtin' || v === 'cloud' || v === 'off' ? v : DEFAULT_AI_ENGINE_MODE);

function copySafeFields(raw: unknown, excludeKeys?: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (isPlainObject(raw)) for (const [k, v] of Object.entries(raw)) if (!FORBIDDEN_KEYS.has(k) && !excludeKeys?.has(k)) out[k] = v;
  return out;
}

function normalizePreferences(raw: unknown): Preferences {
  if (!isPlainObject(raw)) return normalizeWave7Prefs({ ...DEFAULT_PREFERENCES });
  const freedomMode: FreedomMode = raw.freedomMode === 'strict' || raw.freedomMode === 'balanced' || raw.freedomMode === 'flexible' ? raw.freedomMode : DEFAULT_PREFERENCES.freedomMode;
  const scopeMode: ScopeMode = raw.scopeMode === 'organize_ungrouped' || raw.scopeMode === 'clean_window' || raw.scopeMode === 'clean_all_windows' ? raw.scopeMode : DEFAULT_PREFERENCES.scopeMode;
  const bounds = normalizeSubgroupBounds(raw.minSubgroupItems, raw.softMaxSubgroupItems);
  return normalizeWave7Prefs({
    freedomMode, scopeMode, aiEngineMode: normAiEngine(raw.aiEngineMode),
    learnFromDrags: typeof raw.learnFromDrags === 'boolean' ? raw.learnFromDrags : true,
    ...(typeof raw.organizeScopeAll === 'boolean' ? { organizeScopeAll: raw.organizeScopeAll } : {}),
    ...(typeof raw.organizeWithIntents === 'boolean' ? { organizeWithIntents: raw.organizeWithIntents } : {}),
    ...(typeof raw.liveTabsMaxDepth === 'number' ? { liveTabsMaxDepth: raw.liveTabsMaxDepth as 1 | 2 } : {}),
    ...(typeof raw.bookmarksMaxDepth === 'number' ? { bookmarksMaxDepth: raw.bookmarksMaxDepth as 1 | 2 | 3 } : {}),
    minSubgroupItems: bounds.minSubgroupItems, softMaxSubgroupItems: bounds.softMaxSubgroupItems,
  });
}

/** Reads user organize preferences (`tmto:preferences`), merged over `DEFAULT_PREFERENCES`. */
export async function getPreferences(): Promise<Preferences> {
  return normalizePreferences((await chrome.storage.local.get(STORAGE_KEYS.local.preferences))[STORAGE_KEYS.local.preferences]);
}

/** Atomically reads, transforms, and persists `tmto:preferences` under lock, preserving safe unknown fields. */
export function mutatePreferences(mutator: (current: Preferences) => Preferences | Promise<Preferences>): Promise<Preferences> {
  return runPreferencesOp(async () => {
    const raw = (await chrome.storage.local.get(STORAGE_KEYS.local.preferences))[STORAGE_KEYS.local.preferences];
    const current = normalizePreferences(raw);
    const next = await mutator(current);
    if (next === current) return current;
    const normalized = normalizePreferences(next);
    const toStore = { ...copySafeFields(raw, KNOWN_PREF_KEYS), ...copySafeFields(next, KNOWN_PREF_KEYS), ...normalized };
    await chrome.storage.local.set({ [STORAGE_KEYS.local.preferences]: toStore });
    return toStore as Preferences;
  });
}

/** Merges and persists user organize preferences (`tmto:preferences`), preserving safe unknown fields. */
export function savePreferences(patch: Partial<Preferences>): Promise<Preferences> {
  return mutatePreferences((current) => ({ ...current, ...copySafeFields(patch) }));
}

/** Dormant Wave 5 read helper for `tmto:correctionLedger`. */
export async function getCorrectionLedger(): Promise<CorrectionLedgerEnvelope> {
  const device = await ensureDeviceInfo();
  const stored = await chrome.storage.local.get(STORAGE_KEYS.local.correctionLedger);
  const parsed = parseEnvelope<CorrectionLedgerEnvelope>(stored[STORAGE_KEYS.local.correctionLedger], createDefaultCorrectionLedger(device.deviceId));
  if (!Array.isArray(parsed.correctionLedger)) parsed.correctionLedger = [];
  return parsed;
}

/** Dormant Wave 2/3 read helper for `tmto:syncQueue`. */
export async function getSyncQueue(): Promise<SyncQueueState> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.local.syncQueue);
  const raw = stored[STORAGE_KEYS.local.syncQueue];
  if (!isPlainObject(raw)) {
    return { pendingParkUuids: [], taxonomyDirty: false };
  }
  const pendingParkUuids = Array.isArray(raw.pendingParkUuids)
    ? raw.pendingParkUuids.filter((item): item is string => typeof item === 'string')
    : [];
  const taxonomyDirty = typeof raw.taxonomyDirty === 'boolean' ? raw.taxonomyDirty : false;
  return { pendingParkUuids, taxonomyDirty };
}

function sanitizeExportValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeExportValue(item));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const clone: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_EXPORT_KEYS.has(key) || entry === undefined) {
      continue;
    }
    clone[key] = sanitizeExportValue(entry);
  }
  return clone;
}

/** Returns a sanitized deep clone of taxonomy with secrets and machine-local IDs stripped. */
export function exportableTaxonomyPayload(taxonomy: TaxonomyEnvelope): TaxonomyEnvelope {
  return sanitizeExportValue(taxonomy) as TaxonomyEnvelope;
}

function isProvenanceEntry(value: unknown): value is ProvenanceEntry {
  return (
    isPlainObject(value) &&
    (value.assignedBy === 'rule' || value.assignedBy === 'ai' || value.assignedBy === 'user') &&
    typeof value.assignedGroupKey === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

/** Reads per-tab assignment provenance from `chrome.storage.session`. */
export async function getProvenance(): Promise<Record<string, ProvenanceEntry>> {
  const stored = await chrome.storage.session.get(STORAGE_KEYS.session.provenance);
  const raw = stored[STORAGE_KEYS.session.provenance];
  if (!isPlainObject(raw)) {
    return {};
  }
  const result: Record<string, ProvenanceEntry> = {};
  for (const [tabKey, entry] of Object.entries(raw)) {
    if (isProvenanceEntry(entry)) {
      result[tabKey] = { ...entry };
    }
  }
  return result;
}

/** Merges new provenance entries into existing `chrome.storage.session` provenance. */
export async function setProvenanceEntries(
  entries: Record<string, ProvenanceEntry>,
): Promise<void> {
  const current = await getProvenance();
  const next: Record<string, ProvenanceEntry> = { ...current, ...entries };
  await chrome.storage.session.set({ [STORAGE_KEYS.session.provenance]: next });
}

/** Replaces the entire session provenance map. */
export async function replaceProvenance(next: Record<string, ProvenanceEntry>): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEYS.session.provenance]: { ...next } });
}

const VALID_UNDO_KINDS = new Set<string>([
  'wave1-group', 'wave2-organize', 'wave2-split', 'wave2-dissolve',
  'wave2-close-tab', 'wave2-close-group', 'wave2-save-close', 'wave2-move',
  'wave4-split', 'wave4-open-bookmarks', 'wave5-bookmark-edit', 'wave7-mobile-push', 'wave7-mobile-dissolve',
]);

const VALID_GROUP_COLORS = new Set<string>(TAB_GROUP_COLORS);
const isStringArray = (v: unknown): boolean => Array.isArray(v) && v.every((s) => typeof s === 'string');
const isRestoredBundleBackup = (v: unknown): boolean => isPlainObject(v) && typeof v.categoryKey === 'string' && typeof v.categoryLabel === 'string' && typeof v.bundleTitle === 'string' && (v.folderId === undefined || typeof v.folderId === 'string') && Array.isArray(v.tabs) && v.tabs.every((t) => isPlainObject(t) && typeof t.title === 'string' && typeof t.url === 'string');
const isBookmarkUndo = (v: unknown): boolean => isPlainObject(v) && typeof v.reason === 'string' && isStringArray(v.createdFolderIds) && (v.backupFolderId === undefined || typeof v.backupFolderId === 'string') && Array.isArray(v.rootNodes) && v.rootNodes.every((n) => isPlainObject(n) && typeof n.id === 'string' && typeof n.parentId === 'string' && typeof n.index === 'number' && Number.isFinite(n.index) && typeof n.title === 'string' && (n.url === undefined || typeof n.url === 'string'));
const isMobileUndo = (v: unknown, kind: string): boolean => isPlainObject(v) && v.action === (kind === 'wave7-mobile-push' ? 'push' : 'dissolve')
  && typeof v.windowId === 'number' && Number.isInteger(v.windowId) && v.windowId > 0 && typeof v.categoryKey === 'string' && v.categoryKey.length > 0
  && (v.subgroupId === null || (typeof v.subgroupId === 'string' && v.subgroupId.length > 0)) && typeof v.scopeKey === 'string' && v.scopeKey === (v.subgroupId ? `sub:${v.subgroupId}` : `cat:${v.categoryKey}`)
  && typeof v.groupId === 'number' && Number.isInteger(v.groupId) && v.groupId >= 0 && typeof v.title === 'string' && typeof v.color === 'string' && VALID_GROUP_COLORS.has(v.color) && Array.isArray(v.tabIds) && v.tabIds.every((id) => typeof id === 'number' && Number.isInteger(id) && id >= 0);

function isUndoSnapshot(value: unknown): value is UndoSnapshot {
  return (
    isPlainObject(value) && typeof value.kind === 'string' && VALID_UNDO_KINDS.has(value.kind) &&
    typeof value.createdAt === 'string' && Array.isArray(value.tabs) && isPlainObject(value.previousProvenance) &&
    (value.closedTabs === undefined || Array.isArray(value.closedTabs)) &&
    (value.createdBookmarkFolderIds === undefined || isStringArray(value.createdBookmarkFolderIds)) &&
    (value.previousVirtualTree === undefined || (isPlainObject(value.previousVirtualTree) && isPlainObject(value.previousVirtualTree.windows))) &&
    (value.previousCategoryOrder === undefined || isStringArray(value.previousCategoryOrder)) &&
    (value.openedTabIds === undefined || (Array.isArray(value.openedTabIds) && value.openedTabIds.every((n) => typeof n === 'number' && Number.isFinite(n)))) &&
    (value.restoredBundleBackup === undefined || isRestoredBundleBackup(value.restoredBundleBackup)) &&
    (value.bookmarkUndo === undefined || isBookmarkUndo(value.bookmarkUndo)) &&
    (value.kind === 'wave7-mobile-push' || value.kind === 'wave7-mobile-dissolve' ? isMobileUndo(value.mobileUndo, value.kind) : value.mobileUndo === undefined)
  );
}

/** Reads the session Undo ring buffer without modifying it. */
export async function peekUndoStack(): Promise<UndoSnapshot[]> {
  const stored = await chrome.storage.session.get(STORAGE_KEYS.session.undoStack);
  const raw = stored[STORAGE_KEYS.session.undoStack];
  return Array.isArray(raw) ? raw.filter(isUndoSnapshot) : [];
}

/** Appends a newest snapshot and trims oldest FIFO so length stays `<= UNDO_STACK_MAX`. */
export async function pushUndoSnapshot(snapshot: UndoSnapshot): Promise<UndoSnapshot[]> {
  return runUndoOp(async () => {
    const stack = await peekUndoStack();
    const combined = [...stack, snapshot];
    const trimmed = combined.length > UNDO_STACK_MAX ? combined.slice(combined.length - UNDO_STACK_MAX) : combined;
    await chrome.storage.session.set({ [STORAGE_KEYS.session.undoStack]: trimmed });
    return trimmed;
  });
}

/** Removes and returns the newest Undo snapshot, or `null` if the stack is empty. */
export async function popUndoSnapshot(): Promise<UndoSnapshot | null> {
  return runUndoOp(async () => {
    const stack = await peekUndoStack();
    if (stack.length === 0) return null;
    const popped = stack[stack.length - 1] ?? null;
    await chrome.storage.session.set({ [STORAGE_KEYS.session.undoStack]: stack.slice(0, -1) });
    return popped;
  });
}

/** Replaces the top Undo snapshot in place if the stack is non-empty. */
export async function replaceTopUndoSnapshot(next: UndoSnapshot): Promise<void> {
  return runUndoOp(async () => {
    const stack = await peekUndoStack();
    if (stack.length === 0) return;
    await chrome.storage.session.set({ [STORAGE_KEYS.session.undoStack]: [...stack.slice(0, -1), next] });
  });
}

async function tryAcquireMutationLock(ttlMs: number): Promise<string | null> {
  const stored = await chrome.storage.session.get(STORAGE_KEYS.session.mutationLock);
  const raw = stored[STORAGE_KEYS.session.mutationLock];
  const now = Date.now();
  if (isPlainObject(raw) && typeof raw.token === 'string' && raw.token.length > 0 && typeof raw.expiresAt === 'number' && raw.expiresAt > now) return null;
  const token = generateUuid();
  const lock: MutationLock = { token, expiresAt: now + ttlMs };
  await chrome.storage.session.set({ [STORAGE_KEYS.session.mutationLock]: lock });
  const verifyStored = await chrome.storage.session.get(STORAGE_KEYS.session.mutationLock);
  const verified = verifyStored[STORAGE_KEYS.session.mutationLock];
  if (!isPlainObject(verified) || verified.token !== token) return null;
  return token;
}

const runMutationLockGuard = <T>(fn: () => Promise<T>): Promise<T> =>
  withBrowserLock(runMutationLockOp, 'tmto:mutationLock', fn);

/** Acquires the short-lived session mutation lock if unheld or expired. */
export async function acquireMutationLock(ttlMs: number = MUTATION_LOCK_TTL_MS): Promise<string | null> {
  return runMutationLockGuard(() => tryAcquireMutationLock(ttlMs));
}

/** Releases the session mutation lock only if the stored token matches. */
export async function releaseMutationLock(token: string): Promise<void> {
  return runMutationLockGuard(async () => {
    const stored = await chrome.storage.session.get(STORAGE_KEYS.session.mutationLock);
    const raw = stored[STORAGE_KEYS.session.mutationLock];
    if (isPlainObject(raw) && raw.token === token) {
      await chrome.storage.session.remove(STORAGE_KEYS.session.mutationLock);
    }
  });
}

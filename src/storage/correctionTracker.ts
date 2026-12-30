/**
 * Wave 6 manual-drag correction ledger, Chameleon Hub-aware graduation signature
 * derivation, 3-drag rule graduation workflow, and Wave 6 settings snapshot.
 */

import { CORRECTION_LEDGER_MAX, DRAG_GRADUATION_THRESHOLD, STORAGE_KEYS, createDefaultCorrectionLedger } from '../config/constants';
import { classifyChameleonHub, extractEntityTokens, extractScopedCandidate, isAuthSink } from '../grouping/chameleonHubs';
import type { CategoryEntry, CorrectionEntry, CorrectionLedgerEnvelope, Preferences, TaxonomyEnvelope } from '../models/types';
import type { GraduationAction, GraduationSignature, ScopedRuleKind, Wave6GraduationResult, Wave6SettingsSnapshot } from '../models/wave6Types';
import { extractUrlSignals, getRegistrableDomain, normalizeHostname } from '../utils/urlUtils';
import { pinDomainRule } from './domainRuleStore';
import { isPlainObject, parseEnvelope, updateEnvelope } from './envelope';
import { ensureDeviceInfo, getPreferences, savePreferences } from './localStore';
import { getCustomChameleonHubs, listScopedRules, pinScopedRule } from './scopedRuleStore';
import { isTabCategoryEnabled, resolveCategoryKeyAlias } from './taxonomyMigration';

type Wave6CorrectionLedgerEnvelope = CorrectionLedgerEnvelope & {
  graduations?: Record<string, GraduationSignature>;
};

export interface RecordManualDragInput {
  tabUrl: string;
  tabTitle: string;
  fromCategoryKey: string | null;
  toCategoryKey: string;
  taxonomy: TaxonomyEnvelope;
  nowIso?: string;
  customHubs?: readonly string[];
}

export interface RecordManualDragResult {
  pendingGraduation: GraduationSignature | null;
  recorded: boolean;
}

const VALID_SCOPE_KINDS = new Set<ScopedRuleKind>(['p', 'r', 'h', 't']);

function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

const enqueueCorrectionOp = createSerialQueue();
const enqueuePrefsOp = createSerialQueue();

function runLockedOp<T>(
  enqueue: <U>(fn: () => Promise<U>) => Promise<U>,
  lockName: string,
  fn: () => Promise<T>,
): Promise<T> {
  return enqueue(async () =>
    typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
      ? navigator.locks.request(lockName, fn)
      : fn(),
  );
}

const runCorrectionOp = <T>(fn: () => Promise<T>): Promise<T> =>
  runLockedOp(enqueueCorrectionOp, STORAGE_KEYS.local.correctionLedger, fn);

const runPrefsOp = <T>(fn: () => Promise<T>): Promise<T> =>
  runLockedOp(enqueuePrefsOp, STORAGE_KEYS.local.preferences, fn);

function findEnabledCategory(taxonomy: TaxonomyEnvelope, categoryKey: string): CategoryEntry | null {
  const canonicalKey = resolveCategoryKeyAlias(categoryKey).toLowerCase();
  for (const cat of taxonomy.categories) {
    if (isTabCategoryEnabled(cat) && resolveCategoryKeyAlias(cat.categoryKey).toLowerCase() === canonicalKey) return cat;
  }
  return null;
}

function parseHttpUrl(rawUrl: string): URL | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') return null;
    return parsed.hostname ? parsed : null;
  } catch {
    return null;
  }
}

function isValidGraduationSignature(raw: unknown): raw is GraduationSignature {
  if (!isPlainObject(raw)) return false;
  const scopeValid =
    raw.scopeKind === null
    || (typeof raw.scopeKind === 'string' && VALID_SCOPE_KINDS.has(raw.scopeKind as ScopedRuleKind));
  return (
    typeof raw.signatureKey === 'string' && raw.signatureKey.length > 0
    && typeof raw.isChameleonHub === 'boolean'
    && typeof raw.hubLabel === 'string'
    && typeof raw.host === 'string' && raw.host.length > 0
    && scopeValid
    && (raw.scopeValue === null || typeof raw.scopeValue === 'string')
    && typeof raw.displayPattern === 'string'
    && (raw.fromCategoryKey === null || typeof raw.fromCategoryKey === 'string')
    && typeof raw.toCategoryKey === 'string' && raw.toCategoryKey.length > 0
    && typeof raw.toCategoryLabel === 'string'
    && typeof raw.count === 'number' && Number.isInteger(raw.count) && raw.count >= 0
    && typeof raw.lastSeenAt === 'string'
    && typeof raw.dismissed === 'boolean'
    && typeof raw.graduatedToRule === 'boolean'
  );
}

function sanitizeGraduations(raw: unknown): Record<string, GraduationSignature> {
  if (!isPlainObject(raw)) return {};
  const result: Record<string, GraduationSignature> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isValidGraduationSignature(value)) {
      result[key] = { ...value };
    }
  }
  return result;
}

const GRADUATIONS_MAX = 200;

const getGraduationsMap = (
  envelope: Wave6CorrectionLedgerEnvelope,
): Record<string, GraduationSignature> => sanitizeGraduations(envelope.graduations);

/** Prunes graduation signatures to `GRADUATIONS_MAX`, keeping graduated rules first, then newest `lastSeenAt`. */
function pruneGraduations(
  graduations: Record<string, GraduationSignature>,
): Record<string, GraduationSignature> {
  const entries = Object.entries(graduations);
  if (entries.length <= GRADUATIONS_MAX) return graduations;
  entries.sort(([, a], [, b]) => {
    if (a.graduatedToRule !== b.graduatedToRule) return a.graduatedToRule ? -1 : 1;
    const aTime = Date.parse(a.lastSeenAt);
    const bTime = Date.parse(b.lastSeenAt);
    const diff = (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
    return diff !== 0 ? diff : b.lastSeenAt.localeCompare(a.lastSeenAt);
  });
  return Object.fromEntries(entries.slice(0, GRADUATIONS_MAX));
}

async function readLedgerEnvelope(): Promise<Wave6CorrectionLedgerEnvelope> {
  const device = await ensureDeviceInfo();
  const stored = await chrome.storage.local.get(STORAGE_KEYS.local.correctionLedger);
  const parsed = parseEnvelope<Wave6CorrectionLedgerEnvelope>(
    stored[STORAGE_KEYS.local.correctionLedger],
    createDefaultCorrectionLedger(device.deviceId),
  );
  if (!Array.isArray(parsed.correctionLedger)) parsed.correctionLedger = [];
  parsed.graduations = sanitizeGraduations(parsed.graduations);
  return parsed;
}

async function writeLedgerEnvelope(
  current: Wave6CorrectionLedgerEnvelope,
  correctionLedger: CorrectionEntry[],
  graduations: Record<string, GraduationSignature>,
): Promise<Wave6CorrectionLedgerEnvelope> {
  const device = await ensureDeviceInfo();
  const next = updateEnvelope<Wave6CorrectionLedgerEnvelope>(
    current,
    { correctionLedger, graduations: pruneGraduations(graduations) },
    createDefaultCorrectionLedger(device.deviceId),
  );
  await chrome.storage.local.set({ [STORAGE_KEYS.local.correctionLedger]: next });
  return next;
}

function pickPendingGraduation(
  envelope: Wave6CorrectionLedgerEnvelope,
  taxonomy: TaxonomyEnvelope,
): GraduationSignature | null {
  const graduations = getGraduationsMap(envelope);
  let best: GraduationSignature | null = null;
  let bestTime = -1;
  for (const sig of Object.values(graduations)) {
    if (sig.count < DRAG_GRADUATION_THRESHOLD || sig.dismissed || sig.graduatedToRule) continue;
    const targetCat = findEnabledCategory(taxonomy, sig.toCategoryKey);
    if (!targetCat) continue;
    const seenMs = Date.parse(sig.lastSeenAt);
    const rank = Number.isFinite(seenMs) ? seenMs : 0;
    if (!best || rank > bestTime || (rank === bestTime && sig.lastSeenAt > best.lastSeenAt)) {
      best = { ...sig, toCategoryLabel: targetCat.label || sig.toCategoryLabel };
      bestTime = rank;
    }
  }
  return best;
}

/** Returns whether automatic drag-learning graduation prompts are enabled (defaults to `true`). */
export async function isLearnFromDragsEnabled(): Promise<boolean> {
  const prefs = await getPreferences();
  if (typeof prefs.learnFromDrags === 'boolean') return prefs.learnFromDrags;
  if (typeof chrome !== 'undefined' && typeof chrome.storage?.local?.get === 'function') {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.local.preferences);
    const raw = stored[STORAGE_KEYS.local.preferences];
    if (isPlainObject(raw) && typeof raw.learnFromDrags === 'boolean') return raw.learnFromDrags;
  }
  return prefs.learnFromDrags !== false;
}

/** Updates `learnFromDrags` preference while preserving all other user preference fields. */
export async function setLearnFromDrags(enabled: boolean): Promise<Preferences> {
  return runPrefsOp(async () => {
    const next = await savePreferences({ learnFromDrags: enabled });
    if (next.learnFromDrags === enabled) return next;
    const merged: Preferences = { ...next, learnFromDrags: enabled };
    if (typeof chrome !== 'undefined' && typeof chrome.storage?.local?.set === 'function') {
      await chrome.storage.local.set({ [STORAGE_KEYS.local.preferences]: merged });
    }
    return merged;
  });
}

/**
 * Derives a Chameleon Hub-aware graduation signature for a manual tab drag.
 * Returns `null` when the target is invalid/unchanged, the URL is an auth sink,
 * or a Chameleon Hub tab lacks a safe scoped candidate.
 */
export function deriveGraduationSignature(
  tabUrl: string,
  tabTitle: string,
  fromCategoryKey: string | null,
  toCategoryKey: string,
  taxonomy: TaxonomyEnvelope,
  customHubs?: readonly string[],
): GraduationSignature | null {
  if (!toCategoryKey || fromCategoryKey === toCategoryKey) return null;
  const targetCategory = findEnabledCategory(taxonomy, toCategoryKey);
  if (!targetCategory) return null;
  const parsed = parseHttpUrl(tabUrl);
  if (!parsed || isAuthSink(tabUrl)) return null;

  const base = {
    fromCategoryKey: fromCategoryKey ?? null,
    toCategoryKey: targetCategory.categoryKey,
    toCategoryLabel: targetCategory.label || targetCategory.categoryKey,
    count: 0,
    lastSeenAt: '',
    dismissed: false,
    graduatedToRule: false,
  };

  const hub = classifyChameleonHub(tabUrl, customHubs);
  if (hub) {
    const candidate = extractScopedCandidate(tabUrl, tabTitle, customHubs);
    if (!candidate) return null;
    const signatureKey =
      `scoped::${candidate.hubHost}::${candidate.scopeKind}::${candidate.scopeValue.toLowerCase()}::${targetCategory.categoryKey}`;
    return {
      ...base,
      signatureKey,
      isChameleonHub: true,
      hubLabel: hub.shortLabel,
      host: candidate.hubHost,
      scopeKind: candidate.scopeKind,
      scopeValue: candidate.scopeValue,
      displayPattern: candidate.displayLabel,
    };
  }

  let host = normalizeHostname(parsed.hostname);
  if (host.startsWith('www.') && host.length > 4) host = host.slice(4);
  if (!host) host = getRegistrableDomain(parsed.hostname);
  if (!host) return null;

  return {
    ...base,
    signatureKey: `host::${host}::${targetCategory.categoryKey}`,
    isChameleonHub: false,
    hubLabel: '',
    host,
    scopeKind: null,
    scopeValue: null,
    displayPattern: host,
  };
}

/**
 * Records a manual tab drag correction in `tmto:correctionLedger` and updates
 * graduation counters, returning a pending graduation prompt once the threshold is reached.
 */
export async function recordManualDragCorrection(
  input: RecordManualDragInput,
): Promise<RecordManualDragResult> {
  const { tabUrl, tabTitle, fromCategoryKey, toCategoryKey, taxonomy } = input;
  if (!(await isLearnFromDragsEnabled())) {
    return { pendingGraduation: null, recorded: false };
  }
  if (!toCategoryKey || fromCategoryKey === toCategoryKey) {
    return { pendingGraduation: null, recorded: false };
  }

  const customHubs = input.customHubs ?? (await getCustomChameleonHubs());
  const derived = deriveGraduationSignature(
    tabUrl,
    tabTitle,
    fromCategoryKey,
    toCategoryKey,
    taxonomy,
    customHubs,
  );
  if (!derived) {
    return { pendingGraduation: null, recorded: false };
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const urlSignals = extractUrlSignals(tabUrl);

  return runCorrectionOp(async () => {
    const envelope = await readLedgerEnvelope();
    const graduations = getGraduationsMap(envelope);
    const existing = graduations[derived.signatureKey];

    const nextCount = (existing?.count ?? 0) + 1;
    const graduatedToRule = existing?.graduatedToRule ?? false;
    const dismissed = graduatedToRule
      ? Boolean(existing?.dismissed)
      : nextCount >= DRAG_GRADUATION_THRESHOLD
        ? false
        : Boolean(existing?.dismissed);

    const updatedSig: GraduationSignature = {
      ...derived,
      count: nextCount,
      lastSeenAt: nowIso,
      dismissed,
      graduatedToRule,
    };
    graduations[derived.signatureKey] = updatedSig;

    const entry: CorrectionEntry = {
      domain: derived.host,
      pathPrefix: urlSignals.pathStem || '/',
      titleTokens: extractEntityTokens(tabTitle, tabUrl),
      openerQuery: '',
      fromCategoryKey: fromCategoryKey ?? '',
      toCategoryKey: derived.toCategoryKey,
      count: nextCount,
      lastSeenAt: nowIso,
      graduatedToRule,
    };
    const nextLedger = [...envelope.correctionLedger, entry].slice(-CORRECTION_LEDGER_MAX);
    await writeLedgerEnvelope(envelope, nextLedger, graduations);

    const pendingGraduation =
      !graduatedToRule && nextCount >= DRAG_GRADUATION_THRESHOLD ? updatedSig : null;
    return { pendingGraduation, recorded: true };
  });
}

/** Returns the most recent eligible graduation prompt, or `null` if disabled or none ready. */
export async function getPendingGraduation(
  taxonomy: TaxonomyEnvelope,
): Promise<GraduationSignature | null> {
  if (!(await isLearnFromDragsEnabled())) return null;
  const envelope = await readLedgerEnvelope();
  return pickPendingGraduation(envelope, taxonomy);
}

async function applyGraduationPin(
  envelope: Wave6CorrectionLedgerEnvelope,
  graduations: Record<string, GraduationSignature>,
  signatureKey: string,
  sig: GraduationSignature,
  fallbackError: string,
  pinFn: () => Promise<{ ok: boolean; savedRuleLabel: string; error?: string }>,
): Promise<Wave6GraduationResult> {
  try {
    const res = await pinFn();
    if (!res.ok) {
      return { ok: false, error: res.error ?? fallbackError };
    }
    graduations[signatureKey] = { ...sig, graduatedToRule: true, dismissed: false };
    await writeLedgerEnvelope(envelope, envelope.correctionLedger, graduations);
    return { ok: true, savedRuleLabel: res.savedRuleLabel };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Resolves a pending drag-learning graduation action (`dismiss`, `save_scoped`, or `save_host`). */
export async function resolveGraduationAction(
  signatureKey: string,
  action: GraduationAction,
  taxonomy: TaxonomyEnvelope,
): Promise<Wave6GraduationResult> {
  return runCorrectionOp(async () => {
    const envelope = await readLedgerEnvelope();
    const graduations = getGraduationsMap(envelope);
    const sig = graduations[signatureKey];
    if (!sig) {
      return { ok: false, error: 'Pending graduation signature not found.' };
    }

    if (action === 'dismiss') {
      graduations[signatureKey] = { ...sig, dismissed: true, count: 0 };
      await writeLedgerEnvelope(envelope, envelope.correctionLedger, graduations);
      return { ok: true };
    }

    if (action === 'save_scoped') {
      if (!sig.isChameleonHub || !sig.scopeKind || !sig.scopeValue) {
        return { ok: false, error: 'Scoped rule is not available for this signature.' };
      }
      const { scopeKind, scopeValue } = sig;
      return applyGraduationPin(
        envelope,
        graduations,
        signatureKey,
        sig,
        'Failed to save scoped rule.',
        async () => {
          const res = await pinScopedRule(sig.host, scopeKind, scopeValue, findEnabledCategory(taxonomy, sig.toCategoryKey)?.categoryKey ?? sig.toCategoryKey, taxonomy);
          return {
            ok: res.ok,
            savedRuleLabel: res.rule?.displayLabel ?? sig.displayPattern,
            error: res.error,
          };
        },
      );
    }

    if (action === 'save_host') {
      if (sig.scopeKind === 'h') {
        return { ok: false, error: 'Host-wide rule is not available for host:port scopes.' };
      }
      return applyGraduationPin(
        envelope,
        graduations,
        signatureKey,
        sig,
        'Failed to save domain rule.',
        async () => {
          const res = await pinDomainRule(sig.host, findEnabledCategory(taxonomy, sig.toCategoryKey)?.categoryKey ?? sig.toCategoryKey, taxonomy);
          return res.ok
            ? { ok: true, savedRuleLabel: sig.host }
            : { ok: false, savedRuleLabel: sig.host, error: res.error };
        },
      );
    }

    return { ok: false, error: `Unsupported graduation action: ${String(action)}` };
  });
}

/** Resets non-graduated pending drag counts and dismissals, returning the number cleared. */
export async function clearPendingCorrections(): Promise<number> {
  return runCorrectionOp(async () => {
    const envelope = await readLedgerEnvelope();
    const graduations = getGraduationsMap(envelope);
    let cleared = 0;
    let deleted = 0;
    for (const [key, sig] of Object.entries(graduations)) {
      if (!sig.graduatedToRule) {
        if (sig.count > 0 || sig.dismissed) cleared += 1;
        delete graduations[key];
        deleted += 1;
      }
    }
    if (deleted > 0) await writeLedgerEnvelope(envelope, envelope.correctionLedger, graduations);
    return cleared;
  });
}

/** Returns the Wave 6 settings and drag-graduation snapshot for UI panels. */
export async function getWave6SettingsSnapshot(
  taxonomy: TaxonomyEnvelope,
): Promise<Wave6SettingsSnapshot> {
  const [learnFromDrags, customChameleonHubs, scopedRules, envelope] = await Promise.all([
    isLearnFromDragsEnabled(),
    getCustomChameleonHubs(),
    listScopedRules(taxonomy),
    readLedgerEnvelope(),
  ]);

  let pendingDragCount = 0;
  for (const sig of Object.values(getGraduationsMap(envelope))) {
    if (!sig.dismissed && !sig.graduatedToRule && sig.count > 0) {
      pendingDragCount += sig.count;
    }
  }

  return {
    learnFromDrags,
    customChameleonHubs,
    scopedRules,
    pendingGraduation: learnFromDrags ? pickPendingGraduation(envelope, taxonomy) : null,
    pendingDragCount,
  };
}

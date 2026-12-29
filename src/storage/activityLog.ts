import { ACTIVITY_LOG_MAX, STORAGE_KEYS } from '../config/constants';
import type {
  ActiveRunKind,
  ActiveRunPhase,
  ActiveRunState,
  ActivityEntry,
  ActivityTone,
} from '../models/types';
import { isPlainObject } from './envelope';

const ACTIVITY_MESSAGE_MAX_LEN = 500;
const PHASE_MESSAGE_MAX_LEN = 120;

const DEFAULT_ACTIVE_RUN: ActiveRunState = {
  running: false,
  kind: null,
  startedAt: null,
  phase: 'idle',
  startedAtMs: null,
  completedElapsedMs: null,
  phaseMessage: null,
};

let seq = 0;

function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return async function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

const enqueueActivityOp = createSerialQueue();
const enqueueActiveRunOp = createSerialQueue();

function runLockedOp<T>(
  enqueue: <U>(fn: () => Promise<U>) => Promise<U>,
  lockName: string,
  fn: () => Promise<T>,
): Promise<T> {
  return enqueue(async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function') {
      return navigator.locks.request(lockName, fn);
    }
    return fn();
  });
}

function runActivityOp<T>(fn: () => Promise<T>): Promise<T> {
  return runLockedOp(enqueueActivityOp, 'tmto:activityLog', fn);
}

function runActiveRunOp<T>(fn: () => Promise<T>): Promise<T> {
  return runLockedOp(enqueueActiveRunOp, 'tmto:activeRun', fn);
}

function isActivityTone(value: unknown): value is ActivityTone {
  return value === 'info' || value === 'success' || value === 'warning' || value === 'error';
}

function isActivityEntry(value: unknown): value is ActivityEntry {
  return (
    isPlainObject(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.at === 'string' &&
    value.at.length > 0 &&
    isActivityTone(value.tone) &&
    typeof value.message === 'string'
  );
}

const ACTIVE_RUN_KINDS: ReadonlySet<string> = new Set<ActiveRunKind>([
  'organize', 'organize_intents', 'bookmark_autosort', 'bookmark_reorg', 'split', 'undo', 'verify_models',
  'close', 'save_close', 'sync', 'mobile', 'rehydrate',
]);

const ACTIVE_RUN_PHASES: ReadonlySet<string> = new Set<ActiveRunPhase>([
  'idle', 'local_rules', 'sending', 'waiting', 'complete', 'error',
]);

function isActiveRunKind(value: unknown): value is ActiveRunKind {
  return typeof value === 'string' && ACTIVE_RUN_KINDS.has(value);
}

function isActiveRunPhase(value: unknown): value is ActiveRunPhase {
  return typeof value === 'string' && ACTIVE_RUN_PHASES.has(value);
}

function normalizeNonNegativeMs(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function normalizePhaseMessage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const bounded = value.trim().slice(0, PHASE_MESSAGE_MAX_LEN);
  return bounded.length > 0 ? bounded : null;
}

function normalizeActiveRunState(raw: Record<string, unknown> | Partial<ActiveRunState>): ActiveRunState {
  if (typeof raw.running !== 'boolean') {
    return { ...DEFAULT_ACTIVE_RUN };
  }
  return {
    running: raw.running,
    kind: isActiveRunKind(raw.kind) ? raw.kind : null,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    phase: isActiveRunPhase(raw.phase) ? raw.phase : 'idle',
    startedAtMs: normalizeNonNegativeMs(raw.startedAtMs),
    completedElapsedMs: normalizeNonNegativeMs(raw.completedElapsedMs),
    phaseMessage: normalizePhaseMessage(raw.phaseMessage),
  };
}

/** Reads and validates the session activity log (`tmto:activityLog`). */
export async function getActivityLog(): Promise<ActivityEntry[]> {
  const stored = await chrome.storage.session.get(STORAGE_KEYS.session.activityLog);
  const raw = stored[STORAGE_KEYS.session.activityLog];
  if (!Array.isArray(raw)) {
    return [];
  }
  const entries: ActivityEntry[] = [];
  for (const item of raw) {
    if (isActivityEntry(item)) {
      entries.push({
        id: item.id,
        at: item.at,
        tone: item.tone,
        message: item.message,
      });
    }
  }
  return entries;
}

/** Appends a timestamped entry to the session activity log, capping FIFO at `ACTIVITY_LOG_MAX`. */
export async function appendActivity(
  message: string,
  tone: ActivityTone = 'info',
): Promise<ActivityEntry[]> {
  const boundedMessage = message.trim().slice(0, ACTIVITY_MESSAGE_MAX_LEN);
  return runActivityOp(async () => {
    const current = await getActivityLog();
    const entry: ActivityEntry = {
      id: `${Date.now()}-${seq++}`,
      at: new Date().toISOString(),
      tone,
      message: boundedMessage,
    };
    const combined = [...current, entry];
    const next =
      combined.length > ACTIVITY_LOG_MAX
        ? combined.slice(combined.length - ACTIVITY_LOG_MAX)
        : combined;
    await chrome.storage.session.set({ [STORAGE_KEYS.session.activityLog]: next });
    return next;
  });
}

/** Clears all entries from the session activity log. */
export async function clearActivityLog(): Promise<void> {
  await runActivityOp(async () => {
    await chrome.storage.session.remove(STORAGE_KEYS.session.activityLog);
  });
}

/** Reads the current background execution state (`tmto:activeRun`). */
export async function getActiveRun(): Promise<ActiveRunState> {
  const stored = await chrome.storage.session.get(STORAGE_KEYS.session.activeRun);
  const raw = stored[STORAGE_KEYS.session.activeRun];
  if (!isPlainObject(raw)) return { ...DEFAULT_ACTIVE_RUN };
  return normalizeActiveRunState(raw);
}

/** Persists the current background execution state (`tmto:activeRun`). */
export async function setActiveRun(state: ActiveRunState): Promise<void> {
  await runActiveRunOp(async () => {
    const next = normalizeActiveRunState(state);
    await chrome.storage.session.set({ [STORAGE_KEYS.session.activeRun]: next });
  });
}

/** Applies a partial phase/timing update to `tmto:activeRun` and returns the normalized state. */
export async function updateActiveRunPhase(
  patch: Partial<ActiveRunState>,
): Promise<ActiveRunState> {
  return runActiveRunOp(async () => {
    const current = await getActiveRun();
    const merged: Record<string, unknown> = { ...current };
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) merged[key] = value;
    }
    const next = normalizeActiveRunState(merged);
    await chrome.storage.session.set({ [STORAGE_KEYS.session.activeRun]: next });
    return next;
  });
}

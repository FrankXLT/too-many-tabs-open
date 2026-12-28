import { ACTIVITY_LOG_MAX, STORAGE_KEYS } from '../config/constants';
import type {
  ActiveRunKind,
  ActiveRunState,
  ActivityEntry,
  ActivityTone,
} from '../models/types';
import { isPlainObject } from './envelope';

const ACTIVITY_MESSAGE_MAX_LEN = 500;

const DEFAULT_ACTIVE_RUN: ActiveRunState = {
  running: false,
  kind: null,
  startedAt: null,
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

function runActivityOp<T>(fn: () => Promise<T>): Promise<T> {
  return enqueueActivityOp(async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function') {
      return navigator.locks.request('tmto:activityLog', fn);
    }
    return fn();
  });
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
  'organize',
  'split',
  'undo',
  'verify_models',
  'close',
  'save_close',
  'sync',
]);

function isActiveRunKind(value: unknown): value is ActiveRunKind {
  return typeof value === 'string' && ACTIVE_RUN_KINDS.has(value);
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
  if (!isPlainObject(raw) || typeof raw.running !== 'boolean') {
    return { ...DEFAULT_ACTIVE_RUN };
  }
  const kind = raw.kind === null ? null : isActiveRunKind(raw.kind) ? raw.kind : null;
  const startedAt = typeof raw.startedAt === 'string' ? raw.startedAt : null;
  return {
    running: raw.running,
    kind,
    startedAt,
  };
}

/** Persists the current background execution state (`tmto:activeRun`). */
export async function setActiveRun(state: ActiveRunState): Promise<void> {
  const next: ActiveRunState = {
    running: state.running,
    kind: state.kind,
    startedAt: state.startedAt,
  };
  await chrome.storage.session.set({ [STORAGE_KEYS.session.activeRun]: next });
}

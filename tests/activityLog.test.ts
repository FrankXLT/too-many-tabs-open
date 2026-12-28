import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_LOG_MAX, STORAGE_KEYS } from '../src/config/constants';
import type { ActiveRunState, ActivityTone } from '../src/models/types';
import {
  appendActivity,
  clearActivityLog,
  getActiveRun,
  getActivityLog,
  setActiveRun,
  updateActiveRunPhase,
} from '../src/storage/activityLog';

function createSessionStorageStub() {
  const store = new Map<string, unknown>();
  return {
    store,
    session: {
      get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
        await Promise.resolve();
        const out: Record<string, unknown> = {};
        if (keys === undefined || keys === null) {
          for (const [k, v] of store.entries()) out[k] = structuredClone(v);
          return out;
        }
        const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        for (const k of list) {
          if (store.has(k)) out[k] = structuredClone(store.get(k));
          else if (!Array.isArray(keys) && typeof keys === 'object') out[k] = structuredClone(keys[k]);
        }
        return out;
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        await Promise.resolve();
        for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        await Promise.resolve();
        for (const k of typeof keys === 'string' ? [keys] : keys) store.delete(k);
      }),
    },
  };
}

describe('activityLog', () => {
  let stub: ReturnType<typeof createSessionStorageStub>;

  beforeEach(() => {
    stub = createSessionStorageStub();
    vi.stubGlobal('chrome', { storage: { session: stub.session } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('appends chronological entries with ISO timestamp, id, tones, trimming, and 500-char cap', async () => {
    const tones: ActivityTone[] = ['info', 'success', 'warning', 'error'];
    for (const tone of tones) {
      await appendActivity(`  message for ${tone}  `, tone);
    }

    const longMessage = `  ${'x'.repeat(550)}  `;
    const entries = await appendActivity(longMessage);

    expect(entries).toHaveLength(5);
    expect(entries.map((e) => e.tone)).toEqual(['info', 'success', 'warning', 'error', 'info']);
    expect(entries.slice(0, 4).map((e) => e.message)).toEqual([
      'message for info',
      'message for success',
      'message for warning',
      'message for error',
    ]);
    expect(entries[4]?.message).toBe('x'.repeat(500));
    expect(entries[4]?.message).toHaveLength(500);

    const ids = new Set<string>();
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      expect(entry.id.length).toBeGreaterThan(0);
      ids.add(entry.id);
      expect(new Date(entry.at).toISOString()).toBe(entry.at);
      if (i > 0) {
        expect(entry.at >= entries[i - 1]!.at).toBe(true);
      }
    }
    expect(ids.size).toBe(entries.length);
  });

  it('enforces 60-entry FIFO ring buffer under concurrent Promise.all appends without losing entries', async () => {
    expect(ACTIVITY_LOG_MAX).toBe(60);

    const total = 70;
    await Promise.all(
      Array.from({ length: total }, (_, idx) => appendActivity(`entry-${String(idx).padStart(2, '0')}`, 'info')),
    );

    const stored = await getActivityLog();
    expect(stored).toHaveLength(60);
    expect(stored.map((e) => e.message)).toEqual(
      Array.from({ length: 60 }, (_, idx) => `entry-${String(idx + 10).padStart(2, '0')}`),
    );
  });

  it('clears the activity log cleanly with clearActivityLog()', async () => {
    await appendActivity('first entry', 'info');
    await appendActivity('second entry', 'success');
    expect(await getActivityLog()).toHaveLength(2);

    await clearActivityLog();

    expect(await getActivityLog()).toEqual([]);
    expect(stub.store.has(STORAGE_KEYS.session.activityLog)).toBe(false);
  });

  it('returns default activeRun and persists updates via setActiveRun()', async () => {
    expect(await getActiveRun()).toEqual({
      running: false,
      kind: null,
      startedAt: null,
      phase: 'idle',
      startedAtMs: null,
      completedElapsedMs: null,
      phaseMessage: null,
    });

    const active: ActiveRunState = {
      running: true,
      kind: 'organize',
      startedAt: '2026-12-27T16:00:00.000Z',
    };
    await setActiveRun(active);
    expect(await getActiveRun()).toEqual({
      ...active,
      phase: 'idle',
      startedAtMs: null,
      completedElapsedMs: null,
      phaseMessage: null,
    });

    const verifying: ActiveRunState = {
      running: true,
      kind: 'verify_models',
      startedAt: '2026-12-27T16:01:00.000Z',
      phase: 'waiting',
      startedAtMs: 1234,
      completedElapsedMs: null,
      phaseMessage: 'Checking models',
    };
    await setActiveRun(verifying);
    expect(await getActiveRun()).toEqual(verifying);

    const idle: ActiveRunState = { running: false, kind: null, startedAt: null };
    await setActiveRun(idle);
    expect(await getActiveRun()).toEqual({
      ...idle,
      phase: 'idle',
      startedAtMs: null,
      completedElapsedMs: null,
      phaseMessage: null,
    });
  });

  it('transitions activeRun phases via updateActiveRunPhase() and validates Wave 3 bounds', async () => {
    await setActiveRun({
      running: true,
      kind: 'organize_intents',
      startedAt: '2026-12-28T11:40:00.000Z',
      phase: 'local_rules',
      startedAtMs: 1000,
      completedElapsedMs: null,
      phaseMessage: 'Applying domain rules',
    });

    const updated = await updateActiveRunPhase({
      phase: 'sending',
      phaseMessage: `  ${'m'.repeat(150)}  `,
    });
    expect(updated).toEqual({
      running: true,
      kind: 'organize_intents',
      startedAt: '2026-12-28T11:40:00.000Z',
      phase: 'sending',
      startedAtMs: 1000,
      completedElapsedMs: null,
      phaseMessage: 'm'.repeat(120),
    });

    const completed = await updateActiveRunPhase({
      running: false,
      phase: 'complete',
      completedElapsedMs: 420,
      startedAtMs: -5,
      phaseMessage: 'Done',
    });
    expect(completed).toEqual({
      running: false,
      kind: 'organize_intents',
      startedAt: '2026-12-28T11:40:00.000Z',
      phase: 'complete',
      startedAtMs: null,
      completedElapsedMs: 420,
      phaseMessage: 'Done',
    });
  });
});

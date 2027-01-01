import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveRunState } from '../src/models/types';
import {
  createStatusFooterController,
  formatElapsedTenths,
  PHASE_LABELS,
  type StatusFooterElements,
} from '../src/ui/statusFooter';

interface FakeProgressElement {
  hidden: boolean;
  max: number;
  value: number;
  hasAttribute: (name: string) => boolean;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, val: string) => void;
  removeAttribute: (name: string) => void;
}

interface FakeCancelButton {
  hidden: boolean;
  disabled: boolean;
  onclick: (() => void) | null;
  addEventListener: (type: string, listener: (() => void) | { handleEvent: (ev: Event) => void }) => void;
  removeEventListener: (type: string, listener: (() => void) | { handleEvent: (ev: Event) => void }) => void;
  click: () => void;
}

function toDatasetKey(attrName: string): string {
  return attrName
    .slice(5)
    .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function createFakeElements(): {
  elements: StatusFooterElements;
  labelWrites: string[];
  progress: FakeProgressElement;
  cancelBtn: FakeCancelButton;
} {
  const labelWrites: string[] = [];
  let labelText = '';
  const labelObj = {
    dataset: {} as Record<string, string>,
  };
  Object.defineProperty(labelObj, 'textContent', {
    get: () => labelText,
    set: (value: string | null) => {
      labelText = value ?? '';
      labelWrites.push(labelText);
    },
    enumerable: true,
  });

  const makeBox = (hidden = false) => {
    const dataset: Record<string, string> = {};
    return {
      hidden,
      dataset,
      textContent: '',
      setAttribute: (name: string, val: string) => {
        if (name.startsWith('data-')) {
          dataset[toDatasetKey(name)] = String(val);
        }
      },
      removeAttribute: (name: string) => {
        if (name.startsWith('data-')) {
          delete dataset[toDatasetKey(name)];
        }
      },
    };
  };

  const progressAttrs = new Map<string, string>([['max', '100']]);
  let progressMax = 100;
  const progress: FakeProgressElement = {
    hidden: true,
    get max() {
      return progressMax;
    },
    set max(v: number) {
      progressMax = v;
      progressAttrs.set('max', String(v));
    },
    get value() {
      return progressAttrs.has('value') ? Number(progressAttrs.get('value')) : 0;
    },
    set value(v: number) {
      progressAttrs.set('value', String(v));
    },
    hasAttribute: (name: string) => progressAttrs.has(name),
    getAttribute: (name: string) => progressAttrs.get(name) ?? null,
    setAttribute: (name: string, val: string) => {
      progressAttrs.set(name, String(val));
      if (name === 'max') progressMax = Number(val);
    },
    removeAttribute: (name: string) => {
      progressAttrs.delete(name);
    },
  };

  const clickListeners = new Set<(() => void) | { handleEvent: (ev: Event) => void }>();
  const cancelBtn: FakeCancelButton = {
    hidden: true,
    disabled: false,
    onclick: null,
    addEventListener: (type, listener) => {
      if (type === 'click') clickListeners.add(listener);
    },
    removeEventListener: (type, listener) => {
      if (type === 'click') clickListeners.delete(listener);
    },
    click: () => {
      if (cancelBtn.onclick) cancelBtn.onclick();
      for (const listener of clickListeners) {
        if (typeof listener === 'function') {
          listener();
        } else {
          listener.handleEvent({} as Event);
        }
      }
    },
  };

  return {
    elements: {
      root: makeBox(true) as unknown as HTMLElement,
      dot: makeBox(false) as unknown as HTMLElement,
      label: labelObj as unknown as HTMLElement,
      timer: makeBox(false) as unknown as HTMLElement,
      progress: progress as unknown as HTMLProgressElement,
      cancelBtn: cancelBtn as unknown as HTMLButtonElement,
    } as unknown as StatusFooterElements,
    labelWrites,
    progress,
    cancelBtn,
  };
}

function makeState(overrides: Partial<ActiveRunState>): ActiveRunState {
  return {
    running: true,
    kind: 'organize',
    startedAt: null,
    ...overrides,
  };
}

describe('formatElapsedTenths', () => {
  it('formats non-negative ms in tenths and clamps negative or NaN to 0.0s', () => {
    expect(formatElapsedTenths(0)).toBe('0.0s');
    expect(formatElapsedTenths(100)).toBe('0.1s');
    expect(formatElapsedTenths(1_200)).toBe('1.2s');
    expect(formatElapsedTenths(1_600)).toBe('1.6s');
    expect(formatElapsedTenths(-250)).toBe('0.0s');
    expect(formatElapsedTenths(Number.NaN)).toBe('0.0s');
    expect(formatElapsedTenths(Number.POSITIVE_INFINITY)).toBe('0.0s');
  });
});

describe('createStatusFooterController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders exact one-liner labels across active phases without rewriting unchanged label text', () => {
    const { elements, labelWrites } = createFakeElements();
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const controller = createStatusFooterController(elements);
    const startMs = Date.now();

    controller.update(makeState({ phase: 'local_rules', startedAtMs: startMs }));
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('local_rules');
    expect(elements.label.textContent).toBe(PHASE_LABELS.local_rules);
    expect(elements.label.textContent).toBe('Local domain rules');
    expect(elements.timer.textContent).toBe('0.0s');

    vi.advanceTimersByTime(100);
    expect(elements.timer.textContent).toBe('0.1s');

    // Repeated update in same phase and ticks must not rewrite label.textContent
    controller.update(makeState({ phase: 'local_rules', startedAtMs: startMs }));
    expect(labelWrites).toEqual(['Local domain rules']);

    controller.update(makeState({ phase: 'sending', startedAtMs: startMs }));
    expect(elements.root.dataset.phase).toBe('sending');
    expect(elements.label.textContent).toBe('Sending to Gemini');

    vi.advanceTimersByTime(1_100);
    expect(elements.timer.textContent).toBe('1.2s');

    controller.update(makeState({ phase: 'waiting', startedAtMs: startMs }));
    expect(elements.root.dataset.phase).toBe('waiting');
    expect(elements.label.textContent).toBe('Waiting');

    // Zero duplicate intervals created across phase changes
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(labelWrites).toEqual(['Local domain rules', 'Sending to Gemini', 'Waiting']);
    controller.dispose();
  });

  it('snaps to completedElapsedMs on complete and holds 5000ms before hiding to idle', () => {
    const { elements } = createFakeElements();
    const controller = createStatusFooterController(elements);
    const startMs = Date.now();

    controller.update(makeState({ phase: 'waiting', startedAtMs: startMs }));
    vi.advanceTimersByTime(1_400);
    expect(elements.timer.textContent).toBe('1.4s');

    controller.update(
      makeState({ running: false, phase: 'complete', startedAtMs: startMs, completedElapsedMs: 1_600 }),
    );

    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('complete');
    expect(elements.label.textContent).toBe('Received complete');
    expect(elements.timer.textContent).toBe('1.6s');

    // Subsequent idle broadcast during the 5s hold window keeps Received complete visible
    controller.update(makeState({ running: false, kind: null, phase: 'idle' }));
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('complete');

    // Interval stopped immediately; advancing time does not change snapped 1.6s
    vi.advanceTimersByTime(4_999);
    expect(elements.root.hidden).toBe(false);
    expect(elements.timer.textContent).toBe('1.6s');

    vi.advanceTimersByTime(1);
    expect(elements.root.hidden).toBe(true);
    expect(elements.root.dataset.phase).toBe('idle');
    expect(elements.label.textContent).toBe('');
    controller.dispose();
  });

  it('overrides complete hold immediately when a new active run begins', () => {
    const { elements } = createFakeElements();
    const controller = createStatusFooterController(elements);
    const startMs = Date.now();

    controller.update(
      makeState({ running: false, phase: 'complete', startedAtMs: startMs, completedElapsedMs: 800 }),
    );
    vi.advanceTimersByTime(2_000);
    expect(elements.root.hidden).toBe(false);

    const secondStartMs = Date.now();
    controller.update(makeState({ phase: 'sending', startedAtMs: secondStartMs }));
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('sending');
    expect(elements.label.textContent).toBe('Sending to Gemini');
    expect(elements.timer.textContent).toBe('0.0s');

    // Old 5s complete hold timer was cleared and does not hide the new run
    vi.advanceTimersByTime(3_500);
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('sending');
    expect(elements.timer.textContent).toBe('3.5s');
    controller.dispose();
  });

  it('displays error message or fallback and holds 7000ms before fading to idle', () => {
    const { elements } = createFakeElements();
    const controller = createStatusFooterController(elements);

    controller.update(makeState({ running: false, phase: 'error', phaseMessage: 'Gemini timed out' }));
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('error');
    expect(elements.label.textContent).toBe('Gemini timed out');

    vi.advanceTimersByTime(6_999);
    expect(elements.root.hidden).toBe(false);
    vi.advanceTimersByTime(1);
    expect(elements.root.hidden).toBe(true);
    expect(elements.root.dataset.phase).toBe('idle');

    controller.update(makeState({ running: false, phase: 'error', phaseMessage: null }));
    expect(elements.label.textContent).toBe('Could not finish');
    controller.dispose();
  });

  it('clears active interval and hold timer on dispose()', () => {
    const { elements } = createFakeElements();
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const controller = createStatusFooterController(elements);
    const startMs = Date.now();

    controller.update(makeState({ phase: 'waiting', startedAtMs: startMs }));
    controller.dispose();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(500);
    expect(elements.timer.textContent).toBe('0.0s');

    const { elements: el2 } = createFakeElements();
    const controller2 = createStatusFooterController(el2);
    controller2.update(
      makeState({ running: false, phase: 'complete', startedAtMs: startMs, completedElapsedMs: 500 }),
    );
    controller2.dispose();
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(6_000);
    expect(el2.root.hidden).toBe(false);
  });

  it('does not extend the 5s hold or re-show on repeated update() calls for the same complete state', () => {
    const { elements } = createFakeElements();
    const controller = createStatusFooterController(elements);
    const startMs = Date.now();
    const completeState = makeState({
      running: false,
      phase: 'complete',
      startedAtMs: startMs,
      completedElapsedMs: 900,
    });

    controller.update(completeState);
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('complete');

    // Re-emitting the identical complete state mid-hold must not reset the 5000ms timer
    vi.advanceTimersByTime(3_000);
    controller.update(completeState);
    expect(elements.root.hidden).toBe(false);

    vi.advanceTimersByTime(1_999);
    expect(elements.root.hidden).toBe(false);

    vi.advanceTimersByTime(1);
    expect(elements.root.hidden).toBe(true);
    expect(elements.root.dataset.phase).toBe('idle');

    // Re-emitting the same complete state after expiry must stay hidden
    controller.update(completeState);
    expect(elements.root.hidden).toBe(true);
    expect(elements.root.dataset.phase).toBe('idle');
    controller.dispose();
  });

  it('keeps a stale completed state older than 5s hidden on initial mount', () => {
    const { elements } = createFakeElements();
    const controller = createStatusFooterController(elements);
    const startMs = Date.now() - 6_500;

    controller.update(
      makeState({
        running: false,
        phase: 'complete',
        startedAtMs: startMs,
        completedElapsedMs: 1_000,
      }),
    );

    expect(elements.root.hidden).toBe(true);
    expect(elements.root.dataset.phase).toBe('idle');
    expect(elements.label.textContent).toBe('');
    controller.dispose();
  });

  it('resets lastTerminalKey on a new active run so a subsequent identical terminal state displays', () => {
    const { elements } = createFakeElements();
    const controller = createStatusFooterController(elements);
    const startMs = Date.now();
    const completeState = makeState({
      running: false,
      phase: 'complete',
      startedAtMs: startMs,
      completedElapsedMs: 700,
    });

    controller.update(completeState);
    expect(elements.root.hidden).toBe(false);
    vi.advanceTimersByTime(5_000);
    expect(elements.root.hidden).toBe(true);

    controller.update(makeState({ phase: 'local_rules', startedAtMs: startMs }));
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('local_rules');

    controller.update(completeState);
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('complete');
    expect(elements.timer.textContent).toBe('0.7s');
    controller.dispose();
  });

  it('displays errors lacking completedElapsedMs even when startedAt is older than 7s', () => {
    const { elements } = createFakeElements();
    const controller = createStatusFooterController(elements);
    const oldStartIso = new Date(Date.now() - 25_000).toISOString();
    controller.update(makeState({ running: false, phase: 'error', startedAt: oldStartIso, startedAtMs: null, completedElapsedMs: null, phaseMessage: 'Gemini request timed out.' }));
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('error');
    expect(elements.label.textContent).toBe('Gemini request timed out.');
    vi.advanceTimersByTime(7_000);
    expect(elements.root.hidden).toBe(true);
    controller.dispose();
  });

  it('shows download progress, hides timer, reveals cancelBtn, and invokes onCancel once across ticks', () => {
    const { elements, progress, cancelBtn } = createFakeElements();
    const controller = createStatusFooterController(elements);
    const onCancel = vi.fn();

    controller.setDownloadProgress({ pct: 0, onCancel });
    controller.setDownloadProgress({ pct: 42, onCancel });

    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('downloading');
    expect(elements.label.textContent).toBe('Downloading Chrome local AI · 42%');
    expect(progress.hidden).toBe(false);
    expect(progress.max).toBe(100);
    expect(progress.value).toBe(42);
    expect(elements.timer.hidden).toBe(true);
    expect(cancelBtn.hidden).toBe(false);

    controller.setDownloadProgress({ pct: 75, onCancel });
    expect(elements.label.textContent).toBe('Downloading Chrome local AI · 75%');
    expect(progress.value).toBe(75);

    cancelBtn.click();
    expect(onCancel).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('removes value attribute on <progress> for indeterminate progress (pct: null)', () => {
    const { elements, progress } = createFakeElements();
    const controller = createStatusFooterController(elements);

    controller.setDownloadProgress({ pct: 42 });
    expect(progress.hasAttribute('value')).toBe(true);

    controller.setDownloadProgress({ pct: null });
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('downloading');
    expect(progress.hidden).toBe(false);
    expect(progress.hasAttribute('value')).toBe(false);
    controller.dispose();
  });

  it('does not hide or clobber downloading footer on incoming background idle update', () => {
    const { elements, progress, cancelBtn } = createFakeElements();
    const controller = createStatusFooterController(elements);
    const onCancel = vi.fn();

    controller.setDownloadProgress({ pct: 42, onCancel });
    controller.update(makeState({ running: false, kind: null, phase: 'idle' }));

    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.phase).toBe('downloading');
    expect(elements.label.textContent).toBe('Downloading Chrome local AI · 42%');
    expect(progress.hidden).toBe(false);
    expect(progress.value).toBe(42);
    expect(cancelBtn.hidden).toBe(false);
    controller.dispose();
  });

  it('sets data-download-hold="true" on setDownloadComplete and returns to idle after hold timeout', () => {
    const { elements, progress, cancelBtn } = createFakeElements();
    const controller = createStatusFooterController(elements);

    controller.setDownloadProgress({ pct: 75, onCancel: vi.fn() });
    controller.setDownloadComplete('Chrome local AI ready offline');

    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.downloadHold).toBe('true');
    expect(elements.label.textContent).toBe('Chrome local AI ready offline');
    expect(progress.hidden).toBe(true);
    expect(cancelBtn.hidden).toBe(true);

    vi.advanceTimersByTime(4_999);
    expect(elements.root.hidden).toBe(false);
    expect(elements.root.dataset.downloadHold).toBe('true');

    vi.advanceTimersByTime(1);
    expect(elements.root.hidden).toBe(true);
    expect(elements.root.dataset.phase).toBe('idle');
    expect(elements.root.dataset.downloadHold).toBeUndefined();
    controller.dispose();
  });

  it('resets immediately to idle and hides <progress> and cancelBtn on clearDownload()', () => {
    const { elements, progress, cancelBtn } = createFakeElements();
    const controller = createStatusFooterController(elements);

    controller.setDownloadProgress({ pct: 42, onCancel: vi.fn() });
    expect(elements.root.hidden).toBe(false);
    expect(progress.hidden).toBe(false);
    expect(cancelBtn.hidden).toBe(false);

    controller.clearDownload();

    expect(elements.root.hidden).toBe(true);
    expect(elements.root.dataset.phase).toBe('idle');
    expect(elements.label.textContent).toBe('');
    expect(progress.hidden).toBe(true);
    expect(cancelBtn.hidden).toBe(true);
    controller.dispose();
  });
});

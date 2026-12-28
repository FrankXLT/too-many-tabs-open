import { STATUS_COMPLETE_HOLD_MS } from '../config/constants';
import type { ActiveRunPhase, ActiveRunState } from '../models/types';

/** Duration (ms) to hold an error status message before fading back to idle. */
export const STATUS_ERROR_HOLD_MS = 7_000;
const TICK_INTERVAL_MS = 100;

/** Canonical one-line status labels keyed by `ActiveRunPhase`. */
export const PHASE_LABELS: Readonly<Record<ActiveRunPhase, string>> = {
  local_rules: 'Local domain rules',
  sending: 'Sending to Gemini',
  waiting: 'Waiting',
  complete: 'Received complete',
  error: 'Could not finish',
  idle: '',
};

/** DOM element references managed by the live status footer controller. */
export interface StatusFooterElements {
  root: HTMLElement;
  dot: HTMLElement;
  label: HTMLElement;
  timer: HTMLElement;
}

/** Optional timing hooks for deterministic testing. */
export interface StatusFooterOptions {
  now?: () => number;
  setIntervalFn?: (handler: () => void, timeout: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  setTimeoutFn?: (handler: () => void, timeout: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
}

/** Controller interface driving the live sidepanel status footer. */
export interface StatusFooterController {
  update(state: ActiveRunState): void;
  dispose(): void;
}

/** Formats non-negative elapsed milliseconds into tenth-of-a-second strings (`0.0s`). */
export function formatElapsedTenths(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  return `${(safeMs / 1000).toFixed(1)}s`;
}

function isActivePhase(phase: ActiveRunPhase): boolean {
  return phase === 'local_rules' || phase === 'sending' || phase === 'waiting';
}

function computeTerminalKey(phase: ActiveRunPhase, state: ActiveRunState): string {
  return `${phase}:${state.startedAt ?? ''}:${state.startedAtMs ?? ''}:${state.completedElapsedMs ?? ''}:${state.phaseMessage ?? ''}`;
}

function computeTerminalEndMs(state: ActiveRunState): number {
  if (
    typeof state.startedAtMs === 'number'
    && Number.isFinite(state.startedAtMs)
    && typeof state.completedElapsedMs === 'number'
    && Number.isFinite(state.completedElapsedMs)
  ) {
    return state.startedAtMs + state.completedElapsedMs;
  }
  return Number.NaN;
}

function resolvePhase(state: ActiveRunState): ActiveRunPhase {
  if (state.phase) {
    return state.phase;
  }
  return state.running ? 'waiting' : 'idle';
}

function resolveStartedAtMs(
  state: ActiveRunState,
  currentStartedAtMs: number | null,
  now: () => number,
): number {
  if (typeof state.startedAtMs === 'number' && Number.isFinite(state.startedAtMs)) {
    return state.startedAtMs;
  }
  if (state.startedAt) {
    const parsed = Date.parse(state.startedAt);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return currentStartedAtMs ?? now();
}

function writeTextIfChanged(el: HTMLElement, text: string): void {
  if (el.textContent !== text) {
    el.textContent = text;
  }
}

function setPhaseVisuals(
  elements: StatusFooterElements,
  phase: ActiveRunPhase,
  visible: boolean,
  labelText: string,
  timerText: string,
): void {
  elements.root.hidden = !visible;
  elements.root.dataset.phase = phase;
  if (elements.dot.dataset) {
    elements.dot.dataset.phase = phase;
  }
  writeTextIfChanged(elements.label, labelText);
  writeTextIfChanged(elements.timer, timerText);
}

/**
 * Creates a live status footer controller that ticks every 100ms during active runs,
 * avoids redundant `label.textContent` writes, and holds completion/error states cleanly.
 */
export function createStatusFooterController(
  elements: StatusFooterElements,
  options: StatusFooterOptions = {},
): StatusFooterController {
  const now = options.now ?? (() => Date.now());
  const setIntervalFn = options.setIntervalFn ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearIntervalFn = options.clearIntervalFn ?? ((id) => globalThis.clearInterval(id));
  const setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));

  let tickInterval: ReturnType<typeof setInterval> | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let activeStartedAtMs: number | null = null;
  let lastTerminalKey: string | null = null;
  let disposed = false;

  const clearTick = (): void => {
    if (tickInterval !== null) {
      clearIntervalFn(tickInterval);
      tickInterval = null;
    }
  };

  const clearHold = (): void => {
    if (holdTimer !== null) {
      clearTimeoutFn(holdTimer);
      holdTimer = null;
    }
  };

  const transitionToIdle = (): void => {
    clearTick();
    clearHold();
    activeStartedAtMs = null;
    setPhaseVisuals(elements, 'idle', false, '', '');
  };

  const scheduleHoldToIdle = (durationMs: number): void => {
    clearHold();
    holdTimer = setTimeoutFn(() => {
      holdTimer = null;
      if (!disposed) {
        transitionToIdle();
      }
    }, durationMs);
  };

  const update = (state: ActiveRunState): void => {
    if (disposed) {
      return;
    }
    const phase = resolvePhase(state);

    if (phase === 'idle') {
      if (holdTimer !== null) {
        return;
      }
      transitionToIdle();
      return;
    }

    if (isActivePhase(phase)) {
      clearHold();
      lastTerminalKey = null;
      activeStartedAtMs = resolveStartedAtMs(state, activeStartedAtMs, now);
      setPhaseVisuals(
        elements,
        phase,
        true,
        PHASE_LABELS[phase],
        formatElapsedTenths(now() - activeStartedAtMs),
      );
      if (tickInterval === null) {
        tickInterval = setIntervalFn(() => {
          if (!disposed && activeStartedAtMs !== null) {
            writeTextIfChanged(elements.timer, formatElapsedTenths(now() - activeStartedAtMs));
          }
        }, TICK_INTERVAL_MS);
      }
      return;
    }

    const terminalKey = computeTerminalKey(phase, state);
    if (terminalKey === lastTerminalKey) {
      return;
    }
    const holdMs = phase === 'complete' ? STATUS_COMPLETE_HOLD_MS : STATUS_ERROR_HOLD_MS;
    const endMs = computeTerminalEndMs(state);
    lastTerminalKey = terminalKey;
    if (Number.isFinite(endMs) && now() - endMs > holdMs) {
      transitionToIdle();
      return;
    }

    clearTick();
    const fallbackStart = resolveStartedAtMs(state, activeStartedAtMs, now);
    const hasExplicitElapsed =
      typeof state.completedElapsedMs === 'number' && Number.isFinite(state.completedElapsedMs);
    const elapsedMs = hasExplicitElapsed ? (state.completedElapsedMs as number) : now() - fallbackStart;
    activeStartedAtMs = null;

    if (phase === 'complete') {
      setPhaseVisuals(elements, 'complete', true, PHASE_LABELS.complete, formatElapsedTenths(elapsedMs));
      scheduleHoldToIdle(holdMs);
      return;
    }

    const errorMessage = state.phaseMessage || PHASE_LABELS.error;
    const errorTimer = hasExplicitElapsed || state.startedAtMs != null || state.startedAt != null
      ? formatElapsedTenths(elapsedMs)
      : '';
    setPhaseVisuals(elements, 'error', true, errorMessage, errorTimer);
    scheduleHoldToIdle(holdMs);
  };

  const dispose = (): void => {
    disposed = true;
    clearTick();
    clearHold();
    activeStartedAtMs = null;
    lastTerminalKey = null;
  };

  return { update, dispose };
}

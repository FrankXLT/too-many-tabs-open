/**
 * Pause/resume auto-dismiss timer controller for floating Chrome snackbar toasts.
 * Tracks remaining time accurately across hover/focus interruptions.
 */

export interface AutoDismissTimer {
  start(): void;
  pause(): void;
  resume(): void;
  clear(): void;
  isActive(): boolean;
  isPaused(): boolean;
  remainingMs(): number;
}

/** Creates a single-shot auto-dismiss timer with hover/focus pause and resume support. */
export function createAutoDismissTimer(
  onDismiss: () => void,
  delayMs: number = 6_000,
): AutoDismissTimer {
  let handle: ReturnType<typeof setTimeout> | null = null;
  let startedAt = 0;
  let remaining = Math.max(0, delayMs);
  let active = false;
  let paused = false;

  const stopHandle = () => {
    if (handle !== null) {
      clearTimeout(handle);
      handle = null;
    }
  };

  const schedule = (ms: number) => {
    stopHandle();
    startedAt = Date.now();
    handle = setTimeout(() => {
      handle = null;
      active = false;
      paused = false;
      remaining = 0;
      onDismiss();
    }, ms);
  };

  return {
    start() {
      stopHandle();
      remaining = Math.max(0, delayMs);
      active = true;
      paused = false;
      schedule(remaining);
    },
    pause() {
      if (!active || paused) return;
      const elapsed = Math.max(0, Date.now() - startedAt);
      remaining = Math.max(0, remaining - elapsed);
      stopHandle();
      paused = true;
    },
    resume() {
      if (!active || !paused) return;
      paused = false;
      schedule(remaining);
    },
    clear() {
      stopHandle();
      active = false;
      paused = false;
      remaining = 0;
    },
    isActive: () => active,
    isPaused: () => paused,
    remainingMs: () => {
      if (!active) return 0;
      if (paused) return remaining;
      return Math.max(0, remaining - Math.max(0, Date.now() - startedAt));
    },
  };
}

/**
 * @module entrypoints/sidepanel/springLoadExpand
 * Spring-loaded auto-expand controller for collapsed side-panel headers during drag-and-drop.
 * At most one header may be armed at a time across the entire side panel.
 */

export const SPRING_EXPAND_DELAY_MS = 500;
export const SPRING_ARMING_CLASS = 'is-spring-arming';

export interface SpringLoadOptions {
  isCollapsed: () => boolean;
  canAcceptDrag: (e: DragEvent) => boolean;
  onExpand: () => void;
  delayMs?: number;
}

interface ActiveSpringState {
  headerEl: HTMLElement;
  timerId: ReturnType<typeof setTimeout>;
  onCancel?: () => void;
}

let activeSpring: ActiveSpringState | null = null;
let docListenersAttached = false;

function onDocKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && activeSpring) {
    e.preventDefault?.();
    e.stopPropagation?.();
    cancelActiveSpringExpand();
  }
}

function attachDocumentListeners(): void {
  if (docListenersAttached || typeof document === 'undefined') return;
  document.addEventListener?.('keydown', onDocKeyDown, true);
  document.addEventListener?.('dragend', cancelActiveSpringExpand);
  document.addEventListener?.('drop', cancelActiveSpringExpand);
  docListenersAttached = true;
}

function detachDocumentListeners(): void {
  if (!docListenersAttached || typeof document === 'undefined') return;
  document.removeEventListener?.('keydown', onDocKeyDown, true);
  document.removeEventListener?.('dragend', cancelActiveSpringExpand);
  document.removeEventListener?.('drop', cancelActiveSpringExpand);
  docListenersAttached = false;
}

/**
 * Cancels any currently armed spring-load expand timer, removes the arming class,
 * and detaches document-level cancellation listeners.
 */
export function cancelActiveSpringExpand(): void {
  const current = activeSpring;
  activeSpring = null;
  detachDocumentListeners();
  if (!current) return;
  clearTimeout(current.timerId);
  current.headerEl.classList?.remove?.(SPRING_ARMING_CLASS);
  current.onCancel?.();
}

function shouldKeepArmedOnLeave(headerEl: HTMLElement, e: DragEvent): boolean {
  const related = e.relatedTarget as Node | null | undefined;
  if (related != null) {
    return typeof headerEl.contains === 'function' && headerEl.contains(related);
  }
  if (typeof headerEl.getBoundingClientRect !== 'function') return false;
  if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return false;
  const rect = headerEl.getBoundingClientRect();
  if (!rect || rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0) return false;
  return (
    e.clientX >= rect.left &&
    e.clientX <= rect.right &&
    e.clientY >= rect.top &&
    e.clientY <= rect.bottom
  );
}

/**
 * Binds spring-loaded expand drag handlers to a collapsible header element.
 * Returns a cleanup function removing all listeners and disarming if active.
 */
export function bindSpringLoadExpand(
  headerEl: HTMLElement,
  opts: SpringLoadOptions,
): () => void {
  const arm = (e: DragEvent): void => {
    if (!opts.isCollapsed() || !opts.canAcceptDrag(e)) {
      if (activeSpring?.headerEl === headerEl) {
        cancelActiveSpringExpand();
      }
      return;
    }
    if (activeSpring?.headerEl === headerEl) {
      return;
    }
    cancelActiveSpringExpand();
    headerEl.classList?.add?.(SPRING_ARMING_CLASS);
    attachDocumentListeners();
    const timerId = setTimeout(() => {
      if (activeSpring?.headerEl !== headerEl) return;
      const stillCollapsed = opts.isCollapsed();
      activeSpring = null;
      detachDocumentListeners();
      headerEl.classList?.remove?.(SPRING_ARMING_CLASS);
      if (headerEl.isConnected === false) return;
      if (stillCollapsed) {
        opts.onExpand();
      }
    }, opts.delayMs ?? SPRING_EXPAND_DELAY_MS);
    activeSpring = { headerEl, timerId };
  };

  const onDragLeave = (e: DragEvent): void => {
    if (activeSpring?.headerEl !== headerEl) return;
    if (!shouldKeepArmedOnLeave(headerEl, e)) {
      cancelActiveSpringExpand();
    }
  };

  const onEndOrDrop = (): void => {
    cancelActiveSpringExpand();
  };

  headerEl.addEventListener?.('dragenter', arm);
  headerEl.addEventListener?.('dragover', arm);
  headerEl.addEventListener?.('dragleave', onDragLeave);
  headerEl.addEventListener?.('drop', onEndOrDrop);
  headerEl.addEventListener?.('dragend', onEndOrDrop);

  return () => {
    headerEl.removeEventListener?.('dragenter', arm);
    headerEl.removeEventListener?.('dragover', arm);
    headerEl.removeEventListener?.('dragleave', onDragLeave);
    headerEl.removeEventListener?.('drop', onEndOrDrop);
    headerEl.removeEventListener?.('dragend', onEndOrDrop);
    if (activeSpring?.headerEl === headerEl) {
      cancelActiveSpringExpand();
    }
  };
}

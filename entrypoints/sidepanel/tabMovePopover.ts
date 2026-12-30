import type { TabGroupColor } from '../../src/models/types';

export interface TabMoveCategoryOption {
  categoryKey: string;
  label: string;
  color: TabGroupColor;
  isLoaded: boolean;
}

export interface TabMovePopoverTab {
  id: number;
  url: string;
  title: string;
}

export interface TabMovePopoverCallbacks {
  onMove: (tabId: number, categoryKey: string, alsoPin: boolean, tab: TabMovePopoverTab) => void;
  onClose?: () => void;
}

export interface TabMoveOpenOptions {
  anchorEl: HTMLButtonElement;
  tab: TabMovePopoverTab;
  currentCategoryKey: string | null;
  categories: TabMoveCategoryOption[];
  canPin: boolean;
}

export interface TabMovePopoverController {
  open(opts: TabMoveOpenOptions): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  dispose(): void;
}

interface PopoverState {
  callbacks: TabMovePopoverCallbacks;
  popEl: HTMLDivElement | null;
  activeAnchor: HTMLButtonElement | null;
  pinCheckbox: HTMLInputElement | null;
  openState: boolean;
  usedNativePopover: boolean;
  outsidePointerBound: boolean;
  disposed: boolean;
  onOutsidePointerDown: (event: Event) => void;
  onToggle: (event: Event) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onFocusOut: (event: FocusEvent) => void;
}

const VIEWPORT_PADDING = 6;
const ANCHOR_GAP = 4;
const DEFAULT_POP_WIDTH = 220;
const DEFAULT_POP_HEIGHT = 240;

function positionPopover(popEl: HTMLElement, anchorEl: HTMLElement): void {
  const anchorRect = anchorEl.getBoundingClientRect();
  const popRect = popEl.getBoundingClientRect();
  const popW = popRect.width > 0 ? popRect.width : DEFAULT_POP_WIDTH;
  const popH = popRect.height > 0 ? popRect.height : DEFAULT_POP_HEIGHT;
  const viewportW = window.innerWidth || document.documentElement.clientWidth || 360;
  const viewportH = window.innerHeight || document.documentElement.clientHeight || 640;

  const maxLeft = Math.max(VIEWPORT_PADDING, viewportW - popW - VIEWPORT_PADDING);
  const preferredLeft = anchorRect.left + popW > viewportW - VIEWPORT_PADDING
    ? anchorRect.right - popW
    : anchorRect.left;
  const left = Math.max(VIEWPORT_PADDING, Math.min(maxLeft, preferredLeft));

  const maxTop = Math.max(VIEWPORT_PADDING, viewportH - popH - VIEWPORT_PADDING);
  const spaceBelow = viewportH - anchorRect.bottom - VIEWPORT_PADDING;
  const spaceAbove = anchorRect.top - VIEWPORT_PADDING;
  const flipAbove = spaceBelow < popH + ANCHOR_GAP && spaceAbove > spaceBelow;
  const rawTop = flipAbove ? anchorRect.top - popH - ANCHOR_GAP : anchorRect.bottom + ANCHOR_GAP;
  const top = Math.max(VIEWPORT_PADDING, Math.min(maxTop, rawTop));

  popEl.style.position = 'fixed';
  popEl.style.margin = '0';
  popEl.style.left = `${Math.round(left)}px`;
  popEl.style.top = `${Math.round(top)}px`;
}

function buildOptionButton(
  cat: TabMoveCategoryOption,
  isCurrent: boolean,
  isInitialFocus: boolean,
  onSelect: () => void,
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tab-move-option';
  btn.setAttribute('role', 'menuitemradio');
  btn.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
  btn.dataset.categoryKey = cat.categoryKey;
  btn.dataset.groupColor = cat.color;
  btn.tabIndex = isInitialFocus ? 0 : -1;

  const dot = document.createElement('span');
  dot.className = 'tab-move-dot';
  dot.dataset.groupColor = cat.color;
  dot.setAttribute('aria-hidden', 'true');

  const label = document.createElement('span');
  label.className = 'tab-move-label';
  label.textContent = cat.label;

  btn.append(dot, label);

  if (isCurrent || !cat.isLoaded) {
    const meta = document.createElement('span');
    meta.className = isCurrent ? 'tab-move-meta is-current' : 'tab-move-meta is-empty';
    meta.textContent = isCurrent ? 'Current' : 'Empty';
    btn.appendChild(meta);
  }

  btn.addEventListener('click', onSelect);
  return btn;
}

function buildPinFooter(canPin: boolean): {
  sepEl: HTMLHRElement;
  pinRow: HTMLLabelElement;
  checkbox: HTMLInputElement;
} {
  const sepEl = document.createElement('hr');
  sepEl.className = 'tab-move-sep';
  sepEl.setAttribute('aria-hidden', 'true');

  const pinRow = document.createElement('label');
  pinRow.className = canPin ? 'tab-move-pin-row' : 'tab-move-pin-row is-disabled';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'tab-move-pin-checkbox';
  checkbox.disabled = !canPin;
  checkbox.checked = false;

  const text = document.createElement('span');
  text.textContent = 'Always open this site here';

  pinRow.append(checkbox, text);

  if (!canPin) {
    checkbox.setAttribute('aria-disabled', 'true');
    pinRow.setAttribute('aria-disabled', 'true');
    pinRow.title = 'Protected or browser page';
    const hint = document.createElement('span');
    hint.className = 'tab-move-pin-hint';
    hint.textContent = 'Protected or browser page';
    pinRow.appendChild(hint);
  }

  return { sepEl, pinRow, checkbox };
}

function focusMenuOption(options: HTMLButtonElement[], targetIdx: number): void {
  const target = options[targetIdx];
  if (!target) return;
  for (let i = 0; i < options.length; i += 1) {
    const opt = options[i];
    if (opt) opt.tabIndex = i === targetIdx ? 0 : -1;
  }
  target.focus();
}

function removeOutsidePointerListener(state: PopoverState): void {
  if (!state.outsidePointerBound) return;
  document.removeEventListener('pointerdown', state.onOutsidePointerDown);
  state.outsidePointerBound = false;
}

function attachOutsidePointerListener(state: PopoverState): void {
  if (state.outsidePointerBound) return;
  document.addEventListener('pointerdown', state.onOutsidePointerDown);
  state.outsidePointerBound = true;
}

function closePopover(state: PopoverState, restoreFocus = false, notifyClose = true): void {
  if (!state.openState) return;
  const anchor = state.activeAnchor;
  const wasNative = state.usedNativePopover;
  state.openState = false;
  state.usedNativePopover = false;
  state.activeAnchor = null;
  removeOutsidePointerListener(state);

  if (anchor) anchor.setAttribute('aria-expanded', 'false');
  if (state.popEl) {
    if (wasNative && typeof state.popEl.hidePopover === 'function') {
      try {
        state.popEl.hidePopover();
      } catch {
        // Ignore if the browser already closed the native popover.
      }
    }
    state.popEl.hidden = true;
  }
  if (restoreFocus && anchor && anchor.isConnected) {
    anchor.focus();
  }
  if (notifyClose && !state.disposed) {
    state.callbacks.onClose?.();
  }
}

function handlePopoverKeyDown(state: PopoverState, event: KeyboardEvent): void {
  if (!state.openState || !state.popEl) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closePopover(state, true);
    return;
  }

  const options = Array.from(state.popEl.querySelectorAll<HTMLButtonElement>('.tab-move-option'));

  if (event.key === 'Tab') {
    const checkboxEnabled = Boolean(state.pinCheckbox && !state.pinCheckbox.disabled);
    const onCheckbox = Boolean(state.pinCheckbox && document.activeElement === state.pinCheckbox);
    const leavingBackward = event.shiftKey && !onCheckbox;
    const leavingForward = !event.shiftKey && (onCheckbox || !checkboxEnabled);
    if (leavingBackward || leavingForward) {
      closePopover(state, false);
    }
    return;
  }

  if (options.length === 0) return;
  const activeIdx = options.indexOf(document.activeElement as HTMLButtonElement);
  let nextIdx: number | null = null;

  if (event.key === 'ArrowDown') {
    nextIdx = activeIdx >= 0 ? (activeIdx + 1) % options.length : 0;
  } else if (event.key === 'ArrowUp') {
    nextIdx = activeIdx >= 0 ? (activeIdx - 1 + options.length) % options.length : options.length - 1;
  } else if (event.key === 'Home') {
    nextIdx = 0;
  } else if (event.key === 'End') {
    nextIdx = options.length - 1;
  }

  if (nextIdx !== null) {
    event.preventDefault();
    focusMenuOption(options, nextIdx);
  }
}

function ensurePopoverElement(state: PopoverState): HTMLDivElement {
  if (state.popEl) {
    if (!state.popEl.isConnected && document.body) {
      document.body.appendChild(state.popEl);
    }
    return state.popEl;
  }
  const el = document.createElement('div');
  el.id = 'tab-move-popover';
  el.className = 'tab-move-popover';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Move tab to category');
  el.setAttribute('popover', 'auto');
  el.hidden = true;
  el.addEventListener('toggle', state.onToggle);
  el.addEventListener('keydown', state.onKeyDown);
  el.addEventListener('focusout', state.onFocusOut);
  document.body.appendChild(el);
  state.popEl = el;
  return el;
}

function renderPopoverContents(
  state: PopoverState,
  pop: HTMLDivElement,
  opts: TabMoveOpenOptions,
): HTMLButtonElement | null {
  const header = document.createElement('div');
  header.className = 'tab-move-header';
  header.textContent = 'Move to category';

  const menu = document.createElement('div');
  menu.className = 'tab-move-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Categories');

  const { sepEl, pinRow, checkbox } = buildPinFooter(opts.canPin);
  state.pinCheckbox = checkbox;

  const currentIdx = opts.categories.findIndex((c) => c.categoryKey === opts.currentCategoryKey);
  const initialIdx = currentIdx >= 0 ? currentIdx : 0;
  let initialFocusBtn: HTMLButtonElement | null = null;

  for (let i = 0; i < opts.categories.length; i += 1) {
    const cat = opts.categories[i];
    if (!cat) continue;
    const isCurrent = cat.categoryKey === opts.currentCategoryKey;
    const btn = buildOptionButton(cat, isCurrent, i === initialIdx, () => {
      const alsoPin = opts.canPin && Boolean(state.pinCheckbox?.checked);
      closePopover(state, true);
      state.callbacks.onMove(opts.tab.id, cat.categoryKey, alsoPin, opts.tab);
    });
    if (i === initialIdx) initialFocusBtn = btn;
    menu.appendChild(btn);
  }

  if (opts.categories.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'tab-move-empty';
    empty.textContent = 'No categories available';
    menu.appendChild(empty);
  }

  pop.replaceChildren(header, menu, sepEl, pinRow);
  return initialFocusBtn;
}

function openPopover(state: PopoverState, opts: TabMoveOpenOptions): void {
  if (state.disposed) return;
  if (state.openState && state.activeAnchor === opts.anchorEl) {
    closePopover(state, true);
    return;
  }
  if (state.openState) {
    closePopover(state, false, false);
  }

  const pop = ensurePopoverElement(state);
  const initialFocusBtn = renderPopoverContents(state, pop, opts);

  state.activeAnchor = opts.anchorEl;
  state.activeAnchor.setAttribute('aria-expanded', 'true');
  state.openState = true;
  pop.hidden = false;

  state.usedNativePopover = false;
  if (typeof pop.showPopover === 'function') {
    try {
      pop.showPopover();
      state.usedNativePopover = true;
    } catch {
      state.usedNativePopover = false;
    }
  }
  if (!state.usedNativePopover) {
    attachOutsidePointerListener(state);
  }

  positionPopover(pop, opts.anchorEl);
  initialFocusBtn?.focus();
}

/**
 * Creates a lazily mounted popover controller for moving a tab to any loaded
 * or unloaded category with optional domain pinning.
 */
export function createTabMovePopoverController(
  callbacks: TabMovePopoverCallbacks,
): TabMovePopoverController {
  const state: PopoverState = {
    callbacks,
    popEl: null,
    activeAnchor: null,
    pinCheckbox: null,
    openState: false,
    usedNativePopover: false,
    outsidePointerBound: false,
    disposed: false,
    onOutsidePointerDown: (event) => {
      if (!state.openState || !state.popEl) return;
      const target = event.target as Node | null;
      if (target && (state.popEl.contains(target) || state.activeAnchor?.contains(target))) return;
      closePopover(state, false);
    },
    onToggle: (event) => {
      const toggleEvent = event as Event & { newState?: string };
      if (toggleEvent.newState !== 'closed' || !state.openState) return;
      if (state.usedNativePopover && state.popEl?.matches?.(':popover-open')) return;
      const anchor = state.activeAnchor;
      state.openState = false;
      state.usedNativePopover = false;
      state.activeAnchor = null;
      removeOutsidePointerListener(state);
      if (anchor) anchor.setAttribute('aria-expanded', 'false');
      if (state.popEl) state.popEl.hidden = true;
      if (!state.disposed) state.callbacks.onClose?.();
    },
    onKeyDown: (event) => handlePopoverKeyDown(state, event),
    onFocusOut: (event) => {
      if (!state.openState || !state.popEl) return;
      if (event.relatedTarget instanceof Node && !state.popEl.contains(event.relatedTarget)) {
        closePopover(state, false);
      }
    },
  };

  return {
    open: (opts) => openPopover(state, opts),
    close: (restoreFocus = false) => closePopover(state, restoreFocus),
    isOpen: () => state.openState,
    dispose: () => {
      if (state.disposed) return;
      state.disposed = true;
      closePopover(state, false, false);
      removeOutsidePointerListener(state);
      if (state.popEl) {
        state.popEl.removeEventListener('toggle', state.onToggle);
        state.popEl.removeEventListener('keydown', state.onKeyDown);
        state.popEl.removeEventListener('focusout', state.onFocusOut);
        state.popEl.remove();
        state.popEl = null;
      }
      state.pinCheckbox = null;
    },
  };
}

/**
 * Wave 7F semantic floating context menu and compact inline dialog controller.
 * Leaf UI module: pure DOM construction (zero innerHTML, zero confirm/alert).
 */
import { TAB_GROUP_COLORS } from '../../src/config/constants';
import type { TabGroupColor } from '../../src/models/types';

const VIEWPORT_PADDING = 6;
const MENU_ROLES = new Set(['menuitem', 'menuitemcheckbox', 'menuitemradio']);
let expandSeq = 0;

export type ContextMenuEntry =
  | { kind: 'divider' }
  | { kind: 'action'; id: string; label: string; shortcut?: string; danger?: boolean; disabled?: boolean; onSelect: () => void }
  | { kind: 'checkbox'; id: string; label: string; checked: boolean; disabled?: boolean; onSelect: () => void }
  | {
      kind: 'expandable';
      id: string;
      label: string;
      items: Array<{ id: string; label: string; color?: TabGroupColor; meta?: string; current?: boolean; disabled?: boolean; onSelect: () => void }>;
    }
  | { kind: 'color-row'; id: string; label: string; selectedColor: TabGroupColor | null; onSelect: (color: TabGroupColor | null) => void };

export interface ContextMenuDialogSpec {
  title: string;
  fields?: Array<{ name: string; label: string; value: string; type?: 'text' | 'url'; placeholder?: string }>;
  folderOptions?: Array<{ id: string; label: string; depth: number; current?: boolean }>;
  confirmLabel: string;
  onSubmit: (values: Record<string, string>) => string | null | Promise<string | null>;
}

export interface ContextMenuController {
  open(anchor: { x: number; y: number }, entries: ContextMenuEntry[], restoreFocusEl?: HTMLElement | null): void;
  openDialog(anchor: { x: number; y: number }, spec: ContextMenuDialogSpec, restoreFocusEl?: HTMLElement | null): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  dispose(): void;
}

/**
 * Computes viewport-clamped fixed coordinates, flipping left/above on right/bottom overflow.
 */
export function computeClampedMenuPosition(
  anchor: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  padding = VIEWPORT_PADDING,
): { left: number; top: number } {
  const pad = Number.isFinite(padding) && padding >= 0 ? padding : VIEWPORT_PADDING;
  const w = Number.isFinite(size.width) && size.width > 0 ? size.width : 0;
  const h = Number.isFinite(size.height) && size.height > 0 ? size.height : 0;
  const vpW = Number.isFinite(viewport.width) ? viewport.width : 390;
  const vpH = Number.isFinite(viewport.height) ? viewport.height : 600;
  const x = Number.isFinite(anchor.x) ? anchor.x : pad;
  const y = Number.isFinite(anchor.y) ? anchor.y : pad;
  const lx = x + w + pad > vpW ? x - w : x;
  const ty = y + h + pad > vpH ? y - h : y;
  return {
    left: Math.min(Math.max(lx, pad), Math.max(pad, vpW - w - pad)),
    top: Math.min(Math.max(ty, pad), Math.max(pad, vpH - h - pad)),
  };
}

function mk<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
  attrs?: Record<string, string>,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (tag === 'button') (el as HTMLButtonElement).type = 'button';
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function isNodeInside(container: HTMLElement | null, target: EventTarget | null): boolean {
  if (!container || !target) return false;
  if (container === target) return true;
  if (typeof container.contains === 'function') return container.contains(target as Node);
  let cur = (target as { parentNode?: unknown }).parentNode ?? null;
  while (cur) { if (cur === container) return true; cur = (cur as { parentNode?: unknown }).parentNode ?? null; }
  return false;
}

function findAncestorByClass(el: HTMLElement, cls: string, root: HTMLElement): HTMLElement | null {
  for (let cur: HTMLElement | null = el; cur && cur !== root; cur = cur.parentElement) {
    if (cur.classList?.contains(cls)) return cur;
  }
  return null;
}

function getFocusableMenuItems(root: HTMLElement): HTMLButtonElement[] {
  const out: HTMLButtonElement[] = [];
  for (const btn of Array.from(root.querySelectorAll('button'))) {
    if (!MENU_ROLES.has(btn.getAttribute('role') ?? '') || btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
    let hidden = false;
    for (let cur: HTMLElement | null = btn; cur && cur !== root; cur = cur.parentElement) if (cur.hidden) { hidden = true; break; }
    if (!hidden) out.push(btn);
  }
  return out;
}

function buildMenuBtn(opts: {
  id: string;
  label: string;
  role?: 'menuitem' | 'menuitemcheckbox';
  className?: string;
  checked?: boolean;
  current?: boolean;
  disabled?: boolean;
  color?: TabGroupColor;
  meta?: string;
  shortcut?: string;
  onClick: (btn: HTMLButtonElement) => void;
}): HTMLButtonElement {
  const attrs: Record<string, string> = { role: opts.role ?? 'menuitem', 'data-ctx-id': opts.id };
  if (opts.checked !== undefined) attrs['aria-checked'] = String(opts.checked);
  if (opts.current) attrs['aria-current'] = 'true';
  if (opts.disabled) attrs['aria-disabled'] = 'true';
  const btn = mk('button', opts.className ?? 'ctx-item', undefined, attrs);
  if (opts.disabled) btn.disabled = true;
  if (opts.color) btn.appendChild(mk('span', 'ctx-cat-dot', undefined, { 'data-group-color': opts.color, 'aria-hidden': 'true' }));
  btn.appendChild(mk('span', 'ctx-item-label', opts.label));
  if (opts.meta) btn.appendChild(mk('span', 'ctx-item-meta', opts.meta));
  if (opts.shortcut) btn.appendChild(mk('span', 'ctx-item-shortcut', opts.shortcut, { 'aria-hidden': 'true' }));
  btn.addEventListener('click', () => { if (!opts.disabled) opts.onClick(btn); });
  return btn;
}

function buildExpandable(entry: Extract<ContextMenuEntry, { kind: 'expandable' }>, close: (r?: boolean) => void, reposition: () => void): HTMLDivElement {
  const wrap = mk('div', 'ctx-expand-section', undefined, { 'data-ctx-id': entry.id });
  const listId = `tmto-ctx-expand-${++expandSeq}`;
  const toggle = mk('button', 'ctx-item ctx-expand-toggle', undefined, { role: 'menuitem', 'aria-expanded': 'false', 'aria-controls': listId });
  toggle.append(mk('span', 'ctx-item-label', entry.label), mk('span', 'ctx-expand-chevron', undefined, { 'aria-hidden': 'true' }));
  const list = mk('div', 'ctx-expand-list', undefined, { id: listId, role: 'group', 'aria-label': entry.label });
  list.hidden = true;
  for (const item of entry.items) {
    list.appendChild(buildMenuBtn({
      ...item,
      className: item.current ? 'ctx-item ctx-expand-item is-current' : 'ctx-item ctx-expand-item',
      onClick: () => { close(false); item.onSelect(); },
    }));
  }
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    list.hidden = !open;
    reposition();
  });
  wrap.append(toggle, list);
  return wrap;
}

function buildColorRow(entry: Extract<ContextMenuEntry, { kind: 'color-row' }>, close: (r?: boolean) => void): HTMLDivElement {
  const section = mk('div', 'ctx-color-section', undefined, { role: 'group', 'aria-label': entry.label, 'data-ctx-id': entry.id });
  const labelRow = mk('div', 'ctx-color-label-row');
  labelRow.appendChild(mk('span', 'ctx-color-label', entry.label));
  const resetBtn = mk('button', 'ctx-color-reset', 'Grey (default)', {
    role: 'menuitemradio', 'aria-checked': String(entry.selectedColor === null), 'aria-label': 'Grey (default)', 'data-color': 'default',
  });
  const radios: HTMLButtonElement[] = [resetBtn];
  const pick = (color: TabGroupColor | null, activeBtn: HTMLButtonElement): void => {
    for (const r of radios) r.setAttribute('aria-checked', String(r === activeBtn));
    close(false);
    entry.onSelect(color);
  };
  resetBtn.addEventListener('click', () => pick(null, resetBtn));
  labelRow.appendChild(resetBtn);
  const dots = mk('div', 'ctx-color-dots');
  for (const color of TAB_GROUP_COLORS) {
    const label = color.charAt(0).toUpperCase() + color.slice(1);
    const dot = mk('button', 'ctx-color-dot', undefined, {
      role: 'menuitemradio', 'aria-checked': String(entry.selectedColor === color), 'aria-label': label, title: label, 'data-group-color': color, 'data-color': color,
    });
    dot.addEventListener('click', () => pick(color, dot));
    radios.push(dot);
    dots.appendChild(dot);
  }
  section.append(labelRow, dots);
  return section;
}

function buildFolderPicker(spec: ContextMenuDialogSpec, onPick: (id: string) => void, onQuickSubmit: (id: string) => void): { list: HTMLDivElement; initialId: string; initialBtn: HTMLButtonElement | null } {
  const opts = spec.folderOptions ?? [];
  const initialId = (opts.find((o) => o.current) ?? opts[0])?.id ?? '';
  const list = mk('div', 'ctx-folder-list ctx-folder-picker', undefined, { role: 'listbox', 'aria-label': spec.title });
  const btns: HTMLButtonElement[] = [];
  let initialBtn: HTMLButtonElement | null = null;
  for (const opt of opts) {
    const selected = opt.id === initialId;
    const btn = mk('button', selected ? 'ctx-folder-option is-selected' : 'ctx-folder-option', opt.label, {
      role: 'option', 'aria-selected': String(selected), 'data-folder-id': opt.id,
    });
    btn.style.paddingInlineStart = `${8 + Math.max(0, Math.min(opt.depth, 6)) * 12}px`;
    btn.addEventListener('click', () => {
      onPick(opt.id);
      for (const b of btns) { const a = b === btn; b.setAttribute('aria-selected', String(a)); b.className = a ? 'ctx-folder-option is-selected' : 'ctx-folder-option'; }
    });
    btn.addEventListener('dblclick', () => onQuickSubmit(opt.id));
    if (selected) initialBtn = btn;
    btns.push(btn);
    list.appendChild(btn);
  }
  return { list, initialId, initialBtn };
}

function buildDialogContent(
  menu: HTMLDivElement,
  spec: ContextMenuDialogSpec,
  close: (r?: boolean) => void,
  reposition: () => void,
  isCurrent: () => boolean,
): HTMLElement | null {
  menu.appendChild(mk('h2', 'ctx-dialog-title', spec.title));
  const form = mk('form', 'ctx-dialog-form');
  form.noValidate = true;
  const inputs: Array<{ name: string; input: HTMLInputElement }> = [];
  for (const f of spec.fields ?? []) {
    const wrap = mk('label', 'ctx-field');
    wrap.appendChild(mk('span', 'ctx-field-label', f.label));
    const input = mk('input', 'ctx-input');
    input.type = f.type ?? 'text';
    input.name = f.name;
    input.value = f.value;
    if (f.placeholder) input.placeholder = f.placeholder;
    wrap.appendChild(input);
    form.appendChild(wrap);
    inputs.push({ name: f.name, input });
  }
  let folderId = '';
  let initialFolder: HTMLButtonElement | null = null;
  let submitting = false;
  const errorEl = mk('div', 'ctx-error', undefined, { role: 'alert' });
  errorEl.hidden = true;
  const confirmBtn = mk('button', 'ctx-btn ctx-btn-confirm', spec.confirmLabel, { type: 'submit' });
  const runSubmit = async (): Promise<void> => {
    if (submitting) return;
    submitting = true;
    confirmBtn.disabled = true;
    const values: Record<string, string> = {};
    for (const { name, input } of inputs) values[name] = input.value;
    if (spec.folderOptions) values.folderId = folderId;
    try {
      const err = await spec.onSubmit(values);
      if (!isCurrent()) return;
      if (err) { errorEl.textContent = err; errorEl.hidden = false; reposition(); return; }
      close(true);
    } catch (e) {
      if (!isCurrent()) return;
      errorEl.textContent = e instanceof Error ? e.message : 'Action failed';
      errorEl.hidden = false;
      reposition();
    } finally { submitting = false; confirmBtn.disabled = false; }
  };
  if (spec.folderOptions?.length) {
    const picker = buildFolderPicker(spec, (id) => { folderId = id; }, (id) => { folderId = id; void runSubmit(); });
    folderId = picker.initialId;
    initialFolder = picker.initialBtn;
    form.appendChild(picker.list);
  }
  const actions = mk('div', 'ctx-dialog-actions');
  const cancelBtn = mk('button', 'ctx-btn ctx-btn-cancel', 'Cancel');
  cancelBtn.addEventListener('click', () => close(true));
  actions.append(cancelBtn, confirmBtn);
  form.append(errorEl, actions);
  form.addEventListener('submit', (ev) => { ev.preventDefault(); void runSubmit(); });
  menu.appendChild(form);
  return inputs[0]?.input ?? initialFolder ?? confirmBtn;
}

function handleMenuKeyDown(ev: KeyboardEvent, menu: HTMLDivElement, close: (r?: boolean) => void, reposition: () => void): void {
  if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(true); return; }
  if (ev.key === 'Tab') { close(false); return; }
  const items = getFocusableMenuItems(menu);
  if (!items.length) return;
  const active = document.activeElement as HTMLButtonElement | null;
  const idx = active ? items.indexOf(active) : -1;
  if (ev.key === 'ArrowDown') { ev.preventDefault(); items[(idx + 1) % items.length]?.focus?.(); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); items[idx <= 0 ? items.length - 1 : idx - 1]?.focus?.(); }
  else if (ev.key === 'Home') { ev.preventDefault(); items[0]?.focus?.(); }
  else if (ev.key === 'End') { ev.preventDefault(); items[items.length - 1]?.focus?.(); }
  else if ((ev.key === 'Enter' || ev.key === ' ') && active && isNodeInside(menu, active) && MENU_ROLES.has(active.getAttribute('role') ?? '')) {
    ev.preventDefault();
    active.click();
  } else if (ev.key === 'ArrowRight' && active?.classList?.contains('ctx-expand-toggle')) {
    ev.preventDefault();
    const list = findAncestorByClass(active, 'ctx-expand-section', menu)?.querySelector('.ctx-expand-list') as HTMLElement | null;
    if (active.getAttribute('aria-expanded') !== 'true') { active.setAttribute('aria-expanded', 'true'); if (list) list.hidden = false; reposition(); }
    if (list) getFocusableMenuItems(list)[0]?.focus?.();
  } else if (ev.key === 'ArrowLeft' && active) {
    const section = findAncestorByClass(active, 'ctx-expand-section', menu);
    const toggle = section?.querySelector('.ctx-expand-toggle') as HTMLButtonElement | null;
    const list = section?.querySelector('.ctx-expand-list') as HTMLElement | null;
    if (toggle && toggle.getAttribute('aria-expanded') === 'true') {
      ev.preventDefault(); toggle.setAttribute('aria-expanded', 'false'); if (list) list.hidden = true; reposition(); toggle.focus?.();
    }
  }
}

/** Creates a singleton floating context menu and inline dialog controller. */
export function createContextMenuController(options?: { host?: HTMLElement }): ContextMenuController {
  let menuEl: HTMLDivElement | null = null;
  let restoreTarget: HTMLElement | null = null;
  let anchorPos = { x: 0, y: 0 };
  let mode: 'menu' | 'dialog' | null = null;
  let attached = false;
  let disposed = false;

  const reposition = (): void => {
    if (!menuEl) return;
    const rect = typeof menuEl.getBoundingClientRect === 'function' ? menuEl.getBoundingClientRect() : null;
    const size = {
      width: rect && rect.width > 0 ? rect.width : menuEl.offsetWidth || 220,
      height: rect && rect.height > 0 ? rect.height : menuEl.scrollHeight || menuEl.offsetHeight || 160,
    };
    const vp = typeof window === 'undefined' ? { width: 390, height: 600 } : { width: window.innerWidth || 390, height: window.innerHeight || 600 };
    const pos = computeClampedMenuPosition(anchorPos, size, vp);
    menuEl.style.left = `${pos.left}px`;
    menuEl.style.top = `${pos.top}px`;
  };
  const onDismissEvent = (ev: Event): void => { if (!isNodeInside(menuEl, ev.target)) close(false); };
  const onViewport = (): void => close(false);
  const onKeyDown = (ev: Event): void => {
    if (!menuEl) return;
    if (mode === 'dialog') { if ((ev as KeyboardEvent).key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(true); } return; }
    handleMenuKeyDown(ev as KeyboardEvent, menuEl, close, reposition);
  };
  const toggleListeners = (on: boolean): void => {
    if (on === attached) return;
    attached = on;
    const m = on ? 'addEventListener' : 'removeEventListener';
    document[m]('pointerdown', onDismissEvent, true);
    document[m]('mousedown', onDismissEvent, true);
    document[m]('scroll', onDismissEvent, true);
    document[m]('keydown', onKeyDown, true);
    if (typeof window !== 'undefined') { window[m]('resize', onViewport); window[m]('blur', onViewport); }
  };
  const close = (restoreFocus = false): void => {
    toggleListeners(false);
    if (menuEl) { menuEl.remove(); menuEl = null; }
    mode = null;
    const target = restoreTarget;
    restoreTarget = null;
    if (restoreFocus && target && target.isConnected !== false) target.focus?.();
  };
  const mount = (anchor: { x: number; y: number }, cls: string, attrs: Record<string, string>, restoreFocusEl?: HTMLElement | null): HTMLDivElement => {
    close(false);
    anchorPos = anchor;
    restoreTarget = restoreFocusEl ?? null;
    const el = mk('div', cls, undefined, { id: 'tmto-context-menu', ...attrs });
    el.addEventListener('contextmenu', (ev) => {
      const t = ev.target as HTMLElement | null;
      if (!t || (t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA')) ev.preventDefault();
    });
    (options?.host ?? document.body).appendChild(el);
    menuEl = el;
    return el;
  };
  return {
    open(anchor, entries, restoreFocusEl) {
      if (disposed) return;
      const menu = mount(anchor, 'tmto-context-menu', { role: 'menu' }, restoreFocusEl);
      mode = 'menu';
      for (const e of entries) {
        if (e.kind === 'divider') menu.appendChild(mk('hr', 'ctx-divider', undefined, { 'aria-hidden': 'true' }));
        else if (e.kind === 'action') menu.appendChild(buildMenuBtn({ ...e, className: e.danger ? 'ctx-item is-danger' : 'ctx-item', onClick: () => { close(false); e.onSelect(); } }));
        else if (e.kind === 'checkbox') menu.appendChild(buildMenuBtn({ ...e, role: 'menuitemcheckbox', onClick: (b) => { b.setAttribute('aria-checked', String(!e.checked)); close(false); e.onSelect(); } }));
        else if (e.kind === 'expandable') menu.appendChild(buildExpandable(e, close, reposition));
        else if (e.kind === 'color-row') menu.appendChild(buildColorRow(e, close));
      }
      reposition();
      toggleListeners(true);
      getFocusableMenuItems(menu)[0]?.focus?.();
    },
    openDialog(anchor, spec, restoreFocusEl) {
      if (disposed) return;
      const menu = mount(anchor, 'tmto-context-menu ctx-dialog', { role: 'dialog', 'aria-modal': 'false', 'aria-label': spec.title }, restoreFocusEl);
      mode = 'dialog';
      const focusEl = buildDialogContent(menu, spec, close, reposition, () => menuEl === menu);
      reposition();
      toggleListeners(true);
      focusEl?.focus?.();
    },
    close,
    isOpen: () => menuEl !== null,
    dispose() { disposed = true; close(false); },
  };
}

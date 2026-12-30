import type { PanelTabItem } from '../../src/models/types';
import { isPotentialExternalDrag, registerInternalDragPredicate } from './externalDrop';
import type { TreeCallbacks } from './panelState';
import { bindSpringLoadExpand, cancelActiveSpringExpand, SPRING_EXPAND_DELAY_MS } from './springLoadExpand';

/** Active drag payload inside the side-panel virtual tab tree. */
export type ActiveTreeDrag =
  | { kind: 'tab'; tabId: number; index: number; categoryKey: string | null; subgroupId: string | null }
  | { kind: 'subgroup'; subgroupId: string; categoryKey: string }
  | { kind: 'category'; categoryKey: string };

/** Optional callbacks notified when a collapsed header spring-expands during a drag. */
export interface TreeSpringExpandCallbacks {
  onExpandCategory?: (categoryKey: string) => void;
  onExpandSubgroup?: (subgroupId: string) => void;
}

const DRAG_CLASSES = ['dragging', 'drag-over', 'drop-before', 'drop-after', 'is-dragging'] as const;
const DRAG_SELECTOR = '.dragging, .drag-over, .drop-before, .drop-after, .is-dragging';
let activeTreeDrag: ActiveTreeDrag | null = null;
let announceTimer: ReturnType<typeof setTimeout> | null = null;
let onTreeDragStartCb: ((drag: ActiveTreeDrag) => void) | null = null;
let onTreeDragEndCb: (() => void) | null = null;
let springExpandCallbacks: TreeSpringExpandCallbacks = {};
let docDragEndRegistered = false;

registerInternalDragPredicate(() => activeTreeDrag !== null);

/** Returns the active tree drag payload, if a tree drag is in progress. */
export function getActiveTreeDrag(): ActiveTreeDrag | null { return activeTreeDrag; }

/** Sets the active tree drag payload (also useful for deterministic tests). */
export function setActiveTreeDrag(drag: ActiveTreeDrag | null): void { activeTreeDrag = drag; }

/** Clears the active tree drag payload and cancels any armed spring-load expand. */
export function clearActiveTreeDrag(): void { activeTreeDrag = null; cancelActiveSpringExpand(); }

/** Registers an optional callback invoked whenever a tree drag starts. */
export function setTreeDragStartCallback(cb: ((drag: ActiveTreeDrag) => void) | null): void { onTreeDragStartCb = cb; }

/** Registers an optional callback invoked whenever tree drag state is cleared. */
export function setTreeDragEndCallback(cb: (() => void) | null): void { onTreeDragEndCb = cb; }

/** Registers optional callbacks invoked when a collapsed category or subgroup spring-expands. */
export function setTreeSpringExpandCallbacks(cb: TreeSpringExpandCallbacks): void { springExpandCallbacks = cb ?? {}; }

/** Returns whether pointer Y is in the upper half of a target bounding box. */
export function isPointerBeforeMidpoint(clientY: number, rect: { top: number; height: number }): boolean {
  return clientY < rect.top + rect.height / 2;
}

/** Computes a reordered key list after moving `draggedKey` relative to `targetKey`, or `null` on invalid/no-op. */
export function computeReorderedKeys(
  keys: readonly string[], draggedKey: string, targetKey: string, insertBefore: boolean,
): string[] | null {
  if (!draggedKey || !targetKey || draggedKey === targetKey) return null;
  const fromIdx = keys.indexOf(draggedKey);
  const targetIdx = keys.indexOf(targetKey);
  if (fromIdx === -1 || targetIdx === -1) return null;
  const next = keys.filter((_, i) => i !== fromIdx);
  const adjTarget = fromIdx < targetIdx ? targetIdx - 1 : targetIdx;
  const insertAt = Math.max(0, Math.min(next.length, insertBefore ? adjTarget : adjTarget + 1));
  next.splice(insertAt, 0, draggedKey);
  return next.every((k, i) => k === keys[i]) ? null : next;
}

/** Computes the clamped destination index for a subgroup moved relative to `targetId`. */
export function computeSubgroupDropIndex(
  subgroupIds: readonly string[], draggedId: string, targetId: string, insertBefore: boolean,
): number {
  const filtered = subgroupIds.filter((id) => id !== draggedId);
  const targetIdx = filtered.indexOf(targetId);
  if (targetIdx === -1) {
    const orig = targetId === draggedId ? subgroupIds.indexOf(draggedId) : -1;
    return orig >= 0 ? Math.min(orig, filtered.length) : filtered.length;
  }
  return Math.max(0, Math.min(filtered.length, insertBefore ? targetIdx : targetIdx + 1));
}

/** Removes drag visual state classes from `root` and all matching descendants. */
export function clearDragClasses(root: ParentNode | null): void {
  if (!root) return;
  if ('classList' in root && root.classList) (root as Element).classList.remove(...DRAG_CLASSES);
  for (const el of root.querySelectorAll(DRAG_SELECTOR)) el.classList.remove(...DRAG_CLASSES);
}

/** Announces a tree reorder/move message via `#tree-live-region` with a brief reset so repeats announce. */
export function announceTreeMove(message: string): void {
  if (typeof document === 'undefined') return;
  const region = document.getElementById('tree-live-region');
  if (!region) return;
  if (announceTimer !== null) clearTimeout(announceTimer);
  region.textContent = '';
  announceTimer = setTimeout(() => { region.textContent = message; announceTimer = null; }, 20);
}

function clearTreeDragState(fromEl: Element | null): void {
  activeTreeDrag = null;
  cancelActiveSpringExpand();
  clearDragClasses(fromEl?.closest('.tree-container') ?? (typeof document !== 'undefined' ? document.querySelector('.tree-container') : null));
  onTreeDragEndCb?.();
}

/** Cancels any active tree drag, clearing drag classes and invoking the drag-end callback. */
export function cancelActiveTreeDrag(): boolean {
  if (!activeTreeDrag) return false;
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    for (const el of document.querySelectorAll('.dragging')) el.classList.remove('dragging');
  }
  clearTreeDragState(null);
  return true;
}

function ensureDocumentDragEndListener(): void {
  if (docDragEndRegistered || typeof document === 'undefined') return;
  docDragEndRegistered = true;
  document.addEventListener('dragend', () => {
    if (!activeTreeDrag && !document.querySelector('.tree-container.is-dragging')) return;
    clearTreeDragState(null);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !activeTreeDrag) return;
    if (document.querySelector?.('#tab-move-popover:not([hidden]), #organize-menu:popover-open')) return;
    if (cancelActiveTreeDrag()) { e.preventDefault?.(); e.stopPropagation?.(); }
  }, true);
}

ensureDocumentDragEndListener();

function dataTransferMatches(e: DragEvent, expected: string): boolean {
  const transfer = e.dataTransfer?.getData?.('text/plain') ?? '';
  return transfer === '' || transfer === expected;
}

function beginTreeDrag(e: DragEvent, draggingEl: Element, payload: string, drag: ActiveTreeDrag): void {
  ensureDocumentDragEndListener();
  e.stopPropagation();
  activeTreeDrag = drag;
  draggingEl.classList.add('dragging');
  draggingEl.closest('.tree-container')?.classList.add('is-dragging');
  onTreeDragStartCb?.(drag);
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', payload);
  }
}

function bindMidpointDropTarget(
  el: HTMLElement, canAccept: () => boolean, onDrop: (before: boolean, e: DragEvent) => void, stopProp = true,
): void {
  el.addEventListener('dragover', (e) => {
    if (!canAccept()) return;
    e.preventDefault();
    if (stopProp) e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const before = isPointerBeforeMidpoint(e.clientY, el.getBoundingClientRect());
    el.classList.toggle('drop-before', before);
    el.classList.toggle('drop-after', !before);
  });
  el.addEventListener('dragleave', (e) => {
    if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove('drop-before', 'drop-after');
  });
  el.addEventListener('drop', (e) => {
    if (!canAccept()) return;
    e.preventDefault();
    if (stopProp) e.stopPropagation();
    const before = el.classList.contains('drop-before')
      || (!el.classList.contains('drop-after') && isPointerBeforeMidpoint(e.clientY, el.getBoundingClientRect()));
    onDrop(before, e);
  });
}

function getSubgroupOrderInSection(groupSection: ParentNode | null): string[] {
  if (!groupSection) return [];
  const sections = groupSection.querySelectorAll<HTMLElement>('[data-subgroup-section-id]');
  const nodes = sections.length > 0 ? sections : groupSection.querySelectorAll<HTMLElement>('[data-subgroup-id]');
  return Array.from(nodes, (el) => el.dataset.subgroupSectionId ?? el.dataset.subgroupId ?? '').filter(Boolean);
}

function collectDataKeys(root: ParentNode | null, selector: string, keyName: 'categorySectionKey' | 'categoryKey'): string[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(selector), (el) => el.dataset[keyName] ?? '').filter(Boolean);
}

function wireTreeSectionDrag(
  section: HTMLElement, header: HTMLElement, ignoreSelector: string, payload: string,
  createDrag: () => ActiveTreeDrag, canDrop: (drag: ActiveTreeDrag | null) => boolean,
  onDrop: (drag: ActiveTreeDrag, before: boolean, e: DragEvent) => void,
): void {
  ensureDocumentDragEndListener();
  header.draggable = true;
  let downTarget: Element | null = null;
  header.addEventListener('mousedown', (e) => { downTarget = e.target instanceof Element ? e.target : null; });
  header.addEventListener('mouseup', () => { downTarget = null; });
  header.addEventListener('dragstart', (e) => {
    const isIgnored = Boolean(
      downTarget?.closest(ignoreSelector)
      || (e.target instanceof Element && e.target.closest(ignoreSelector)),
    );
    downTarget = null;
    if (isIgnored) {
      e.preventDefault(); e.stopPropagation();
      return;
    }
    beginTreeDrag(e, section, payload, createDrag());
  });
  header.addEventListener('dragend', (e) => { e.stopPropagation(); clearTreeDragState(section); });
  bindMidpointDropTarget(section, () => canDrop(activeTreeDrag), (before, e) => {
    if (activeTreeDrag) onDrop(activeTreeDrag, before, e);
  });
}

/** Wires HTML5 drag-and-drop events on a single tab row for tab reordering and reassignment. */
export function wireTabDragEvents(
  row: HTMLDivElement, tab: PanelTabItem, categoryKey: string | null, subgroupId: string | null, treeCb: TreeCallbacks,
): void {
  ensureDocumentDragEndListener();
  row.draggable = true;
  row.addEventListener('dragstart', (e) => beginTreeDrag(e, row, String(tab.tabId), {
    kind: 'tab', tabId: tab.tabId, index: tab.index, categoryKey, subgroupId,
  }));
  row.addEventListener('dragend', (e) => { e.stopPropagation(); clearTreeDragState(row); });
  bindMidpointDropTarget(row, () => activeTreeDrag?.kind === 'tab' && activeTreeDrag.tabId !== tab.tabId, (before, e) => {
    if (activeTreeDrag?.kind !== 'tab') return;
    const dragged = activeTreeDrag;
    if (!dataTransferMatches(e, String(dragged.tabId))) { clearTreeDragState(row); return; }
    clearTreeDragState(row);
    const rawIdx = before ? tab.index : tab.index + 1;
    announceTreeMove('Moved tab');
    treeCb.onMoveTab(dragged.tabId, categoryKey, subgroupId, dragged.index < tab.index ? Math.max(0, rawIdx - 1) : rawIdx);
  });
}

function isTreeHeaderCollapsed(headerEl: HTMLElement): boolean {
  if (headerEl.getAttribute?.('aria-expanded') === 'false' || headerEl.classList?.contains?.('is-collapsed')) return true;
  return headerEl.querySelector?.('.group-toggle, .subgroup-toggle')?.getAttribute?.('aria-expanded') === 'false';
}

function findHeaderChildrenContainer(headerEl: HTMLElement): HTMLElement | null {
  const toggle = headerEl.querySelector?.('.group-toggle, .subgroup-toggle, [aria-controls]') as HTMLElement | null;
  const controlsId = headerEl.getAttribute?.('aria-controls') || toggle?.getAttribute?.('aria-controls');
  const controlled = controlsId && typeof document !== 'undefined' ? document.getElementById?.(controlsId) : null;
  if (controlled) return controlled;
  if (headerEl.nextElementSibling) return headerEl.nextElementSibling as HTMLElement;
  const host = headerEl.parentElement ?? headerEl.closest?.('.group-section, .subgroup');
  return (host?.querySelector?.('.group-body, .subgroup-body, .group-children, .subgroup-children') as HTMLElement | null) ?? null;
}

function expandTreeHeaderInPlace(headerEl: HTMLElement): void {
  headerEl.classList?.remove?.('is-collapsed');
  headerEl.parentElement?.classList?.remove?.('is-collapsed');
  headerEl.closest?.('.group-section, .subgroup')?.classList?.remove?.('is-collapsed');
  headerEl.setAttribute?.('aria-expanded', 'true');
  (headerEl.querySelector?.('.group-toggle, .subgroup-toggle, [aria-expanded]') as HTMLElement | null)?.setAttribute?.('aria-expanded', 'true');
  const caret = headerEl.querySelector?.('.caret-tab-icon, .caret') as HTMLElement | null;
  if (caret?.style) caret.style.transform = '';
  const childrenEl = findHeaderChildrenContainer(headerEl);
  if (childrenEl) childrenEl.hidden = false;
}

/** Wires a category/subgroup header or loose zone as a drop target for tabs and category-level subgroup re-parenting. */
export function wireHeaderDropTarget(
  el: HTMLElement, categoryKey: string | null, subgroupId: string | null, treeCb: TreeCallbacks,
): void {
  const accepts = (drag: ActiveTreeDrag | null): boolean =>
    drag?.kind === 'tab' || (drag?.kind === 'subgroup' && categoryKey !== null && subgroupId === null);
  el.addEventListener('dragover', (e) => {
    if (!accepts(activeTreeDrag)) return;
    e.preventDefault(); e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    el.classList.add('drag-over');
  });
  el.addEventListener('dragleave', (e) => {
    if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove('drag-over');
  });
  el.addEventListener('drop', (e) => {
    cancelActiveSpringExpand();
    const dragged = activeTreeDrag;
    if (!accepts(dragged) || !dragged) return;
    e.preventDefault(); e.stopPropagation();
    if (dragged.kind === 'tab') {
      if (!dataTransferMatches(e, String(dragged.tabId))) { clearTreeDragState(el); return; }
      clearTreeDragState(el);
      announceTreeMove('Moved tab');
      treeCb.onMoveTab(dragged.tabId, categoryKey, subgroupId);
    } else if (dragged.kind === 'subgroup' && categoryKey !== null && subgroupId === null) {
      if (!dataTransferMatches(e, dragged.subgroupId)) { clearTreeDragState(el); return; }
      const siblingIds = getSubgroupOrderInSection(el.closest('.group-section'));
      clearTreeDragState(el);
      announceTreeMove('Moved subgroup');
      treeCb.onReorderSubgroup(dragged.subgroupId, categoryKey, siblingIds.filter((id) => id !== dragged.subgroupId).length);
    }
  });
  if (categoryKey !== null) {
    bindSpringLoadExpand(el, {
      delayMs: SPRING_EXPAND_DELAY_MS,
      isCollapsed: () => isTreeHeaderCollapsed(el),
      canAcceptDrag: (e) => getActiveTreeDrag() !== null || isPotentialExternalDrag(e.dataTransfer),
      onExpand: () => {
        expandTreeHeaderInPlace(el);
        if (subgroupId) springExpandCallbacks.onExpandSubgroup?.(subgroupId);
        else springExpandCallbacks.onExpandCategory?.(categoryKey);
      },
    });
  }
}

/** Wires HTML5 drag-and-drop for subgroup reordering within or across categories. */
export function wireSubgroupDrag(
  section: HTMLElement, header: HTMLElement, subgroupId: string, categoryKey: string, treeCb: TreeCallbacks,
): void {
  section.dataset.subgroupSectionId = subgroupId;
  wireTreeSectionDrag(
    section, header, 'button.header-action-btn, .rename-input, input', subgroupId,
    () => ({ kind: 'subgroup', subgroupId, categoryKey }),
    (drag) => drag?.kind === 'subgroup' && drag.subgroupId !== subgroupId,
    (drag, before, e) => {
      if (drag.kind !== 'subgroup') return;
      if (!dataTransferMatches(e, drag.subgroupId)) { clearTreeDragState(section); return; }
      const siblingIds = getSubgroupOrderInSection(section.closest('.group-section'));
      clearTreeDragState(section);
      announceTreeMove('Moved subgroup');
      treeCb.onReorderSubgroup(drag.subgroupId, categoryKey, computeSubgroupDropIndex(siblingIds, drag.subgroupId, subgroupId, before));
    },
  );
}

/** Wires HTML5 drag-and-drop for top-level category reordering inside `.tree-container`. */
export function wireCategoryDrag(
  section: HTMLElement, header: HTMLElement, categoryKey: string, treeCb: TreeCallbacks,
): void {
  section.dataset.categorySectionKey = categoryKey;
  wireTreeSectionDrag(
    section, header, 'button.header-action-btn, input', categoryKey,
    () => ({ kind: 'category', categoryKey }),
    (drag) => drag?.kind === 'category' && drag.categoryKey !== categoryKey,
    (drag, before, e) => {
      if (drag.kind !== 'category') return;
      if (!dataTransferMatches(e, drag.categoryKey)) { clearTreeDragState(section); return; }
      const keys = collectDataKeys(section.closest('.tree-container'), '[data-category-section-key]', 'categorySectionKey');
      clearTreeDragState(section);
      const nextOrder = computeReorderedKeys(keys, drag.categoryKey, categoryKey, before);
      if (!nextOrder) return;
      announceTreeMove('Reordered category');
      treeCb.onReorderCategories(nextOrder);
    },
  );
}

/** Wires isolated HTML5 drag-and-drop for `.category-row[data-category-key]` inside Settings. */
export function wireSettingsCategoryListDrag(listEl: HTMLElement, onReorder: (orderedKeys: string[]) => void): void {
  let draggedKey: string | null = null;
  for (const row of listEl.querySelectorAll<HTMLElement>('.category-row[data-category-key]')) {
    const key = row.dataset.categoryKey;
    if (!key) continue;
    if (!row.querySelector('.category-edit-form')) row.draggable = true;
    let downTarget: Element | null = null;
    row.addEventListener('mousedown', (e) => { downTarget = e.target instanceof Element ? e.target : null; });
    row.addEventListener('mouseup', () => { downTarget = null; });
    row.addEventListener('dragstart', (e) => {
      const isIgnored = Boolean(
        downTarget?.closest('button, input, textarea, select')
        || (e.target instanceof Element && e.target.closest('button, input, textarea, select')),
      );
      downTarget = null;
      if (row.querySelector('.category-edit-form') || isIgnored) {
        e.preventDefault(); return;
      }
      draggedKey = key;
      row.classList.add('dragging');
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', key); }
    });
    row.addEventListener('dragend', () => { draggedKey = null; clearDragClasses(listEl); });
    bindMidpointDropTarget(row, () => Boolean(draggedKey && draggedKey !== key), (before) => {
      const sourceKey = draggedKey;
      const keys = collectDataKeys(listEl, '.category-row[data-category-key]', 'categoryKey');
      draggedKey = null;
      clearDragClasses(listEl);
      const nextOrder = sourceKey ? computeReorderedKeys(keys, sourceKey, key, before) : null;
      if (nextOrder) onReorder(nextOrder);
    }, false);
  }
}

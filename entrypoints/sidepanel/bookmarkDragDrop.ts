/**
 * @module entrypoints/sidepanel/bookmarkDragDrop
 * Drag-and-drop controller for Chrome bookmarks, folders, and root sections in the side panel.
 * Supports internal reorder/reparent, external HTTP(S) drops, cycle prevention, read-only guards,
 * and 500 ms spring-loaded auto-expand on collapsed headers.
 */
import { isPotentialExternalDrag, parseExternalDropData, registerInternalDragPredicate } from './externalDrop';
import { bindSpringLoadExpand, cancelActiveSpringExpand } from './springLoadExpand';
import { getActiveTreeDrag } from './treeDragDrop';

export type BookmarkDropZone = 'before' | 'inside' | 'after';
export type BookmarkSectionKey = 'saved' | 'bookmarks-bar' | 'other' | 'mobile';

export interface ActiveBookmarkDrag {
  kind: 'bookmark' | 'folder';
  chromeId: string;
  uiFolderId?: string;
  parentId: string;
  index: number;
  title: string;
  sourceEl?: HTMLElement | null;
}

export interface BookmarkDragCallbacks {
  onMoveBookmark: (id: string, parentId: string, index: number) => void;
  onCreateExternalBookmark: (link: { url: string; title?: string }, parentId: string, index?: number) => void;
  onExpandSectionInPlace: (sectionKey: BookmarkSectionKey) => void;
  onExpandFolderInPlace: (uiFolderId: string) => void;
}

interface DropTargetSpec {
  kind: 'leaf' | 'folder' | 'root-section';
  chromeId: string;
  parentId: string;
  index: number;
  childCount?: number;
}

const TMTO_BOOKMARK_MIME = 'application/x-tmto-bookmark';
const DRAGGING_CLASS = 'is-dragging';
const DROP_BEFORE = 'bm-drop-before';
const DROP_AFTER = 'bm-drop-after';
const DROP_INSIDE = 'bm-drop-inside';
const DROP_CLASSES = [DROP_BEFORE, DROP_AFTER, DROP_INSIDE] as const;
const DROP_SELECTOR = '.bm-drop-before, .bm-drop-after, .bm-drop-inside';

let activeDrag: ActiveBookmarkDrag | null = null;
let currentDropEl: HTMLElement | null = null;
let docListenersAttached = false;
let lifecycleCallbacks: { onStart?: () => void; onEnd?: () => void } = {};

// Prevent externalDrop from mistaking active bookmark drags for external links.
registerInternalDragPredicate(() => activeDrag !== null);

const onDocKeyDown = (e: Event): void => {
  const ke = e as KeyboardEvent;
  if (ke.key === 'Escape' && activeDrag !== null) {
    ke.preventDefault?.();
    ke.stopPropagation?.();
    cancelActiveBookmarkDrag();
  }
};

function setDocumentListeners(attach: boolean): void {
  if (docListenersAttached === attach || typeof document === 'undefined') return;
  if (attach) {
    document.addEventListener?.('keydown', onDocKeyDown, true);
    document.addEventListener?.('dragend', clearActiveBookmarkDrag);
  } else {
    document.removeEventListener?.('keydown', onDocKeyDown, true);
    document.removeEventListener?.('dragend', clearActiveBookmarkDrag);
  }
  docListenersAttached = attach;
}

/** Returns the active bookmark/folder drag payload, or `null` when idle. */
export function getActiveBookmarkDrag(): ActiveBookmarkDrag | null { return activeDrag; }

/** Registers optional callbacks fired when a bookmark drag starts or ends. */
export function setBookmarkDragLifecycleCallbacks(cb: { onStart?: () => void; onEnd?: () => void }): void {
  lifecycleCallbacks = cb ?? {};
}

/** Removes drop-indicator classes from the tracked target and optionally within `root`. */
export function clearBookmarkDropIndicators(root?: Document | HTMLElement): void {
  if (currentDropEl) {
    currentDropEl.classList?.remove?.(...DROP_CLASSES);
    currentDropEl = null;
  }
  if (!root) return;
  if ('classList' in root && root.classList) root.classList.remove(...DROP_CLASSES);
  if (typeof root.querySelectorAll === 'function') {
    for (const el of root.querySelectorAll(DROP_SELECTOR)) el.classList?.remove?.(...DROP_CLASSES);
  }
}

/** Clears active bookmark drag state, indicators, spring-load timer, and `.is-dragging`. */
export function clearActiveBookmarkDrag(): void {
  const prev = activeDrag;
  activeDrag = null;
  setDocumentListeners(false);
  clearBookmarkDropIndicators();
  if (prev !== null) {
    cancelActiveSpringExpand();
    prev.sourceEl?.classList?.remove?.(DRAGGING_CLASS);
    lifecycleCallbacks.onEnd?.();
  }
}

/** Cancels the active bookmark drag if one is in progress. Returns `true` if cancelled. */
export function cancelActiveBookmarkDrag(): boolean {
  if (activeDrag === null) return false;
  clearActiveBookmarkDrag();
  return true;
}

/** Computes the drop zone relative to a target bounding rect and target kind. */
export function computeBookmarkDropZone(
  clientY: number,
  rect: { top: number; height: number },
  targetKind: 'leaf' | 'folder' | 'root-section',
): BookmarkDropZone {
  if (targetKind === 'root-section') return 'inside';
  if (rect.height <= 0) return targetKind === 'folder' ? 'inside' : 'before';
  const ratio = (clientY - rect.top) / rect.height;
  if (targetKind === 'leaf') return ratio < 0.5 ? 'before' : 'after';
  return ratio < 0.25 ? 'before' : ratio <= 0.75 ? 'inside' : 'after';
}

/** Returns `true` if `targetChromeId`/`targetEl` is `dragChromeId` or inside its `.bm-folder`. */
export function isFolderDescendantOf(
  dragChromeId: string,
  targetEl: HTMLElement | null | undefined,
  targetChromeId: string,
): boolean {
  if (!dragChromeId) return false;
  if (dragChromeId === targetChromeId) return true;
  let cur: HTMLElement | null = targetEl ?? null;
  const visited = new Set<HTMLElement>();
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const folderId = cur.getAttribute?.('data-chrome-folder-id');
    if (folderId === dragChromeId && (cur.classList?.contains?.('bm-folder') ?? true)) return true;
    const next = cur.parentElement ?? (typeof cur.closest === 'function' ? (cur.closest('.bm-folder') as HTMLElement | null) : null);
    cur = next && next !== cur ? next : null;
  }
  return false;
}

/**
 * Resolves destination `{ parentId, index }` for a drop zone.
 * For `'inside'`, returns `target.childCount ?? -1`, where `-1` is the append-to-end
 * sentinel expected by `bookmarkUndoOps`.
 */
export function resolveDropParentAndIndex(
  zone: BookmarkDropZone,
  target: DropTargetSpec,
): { parentId: string; index: number } {
  if (zone === 'inside') return { parentId: target.chromeId, index: target.childCount ?? -1 };
  return { parentId: target.parentId, index: zone === 'before' ? target.index : target.index + 1 };
}

function isReadOnlyTarget(el: HTMLElement | null | undefined): boolean {
  if (!el || typeof el.closest !== 'function') return false;
  return el.closest('.closed-windows-section') !== null || el.closest('[data-section="saved"]') !== null;
}

function isHeaderCollapsed(el: HTMLElement): boolean {
  return el.getAttribute?.('aria-expanded') === 'false' || el.classList?.contains?.('is-collapsed') === true;
}

function readRect(el: HTMLElement): { top: number; height: number } {
  const r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  return r ? { top: r.top, height: r.height } : { top: 0, height: 0 };
}

function applyDropIndicator(el: HTMLElement, zone: BookmarkDropZone): void {
  if (currentDropEl && currentDropEl !== el) currentDropEl.classList?.remove?.(...DROP_CLASSES);
  const cls = zone === 'before' ? DROP_BEFORE : zone === 'after' ? DROP_AFTER : DROP_INSIDE;
  el.classList?.remove?.(...DROP_CLASSES);
  el.classList?.add?.(cls);
  currentDropEl = el;
}

function shouldClearOnLeave(el: HTMLElement, e: DragEvent): boolean {
  const related = e.relatedTarget as Node | null | undefined;
  return !related || typeof el.contains !== 'function' || !el.contains(related);
}

function canAcceptItemDrop(e: DragEvent, el: HTMLElement, targetChromeId: string): boolean {
  if (isReadOnlyTarget(el)) return false;
  if (activeDrag !== null) {
    return !(activeDrag.kind === 'folder' && isFolderDescendantOf(activeDrag.chromeId, el, targetChromeId));
  }
  return isPotentialExternalDrag(e.dataTransfer);
}

function beginBookmarkDrag(e: DragEvent, payload: ActiveBookmarkDrag): void {
  e.stopPropagation?.();
  clearActiveBookmarkDrag();
  activeDrag = payload;
  payload.sourceEl?.classList?.add?.(DRAGGING_CLASS);
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    const { kind, chromeId, uiFolderId, parentId, index, title } = payload;
    e.dataTransfer.setData?.(TMTO_BOOKMARK_MIME, JSON.stringify({ kind, chromeId, uiFolderId, parentId, index, title }));
  }
  setDocumentListeners(true);
  lifecycleCallbacks.onStart?.();
}

function attachListeners(el: HTMLElement, pairs: ReadonlyArray<readonly [string, (e: DragEvent) => void]>): () => void {
  for (const [ev, fn] of pairs) el.addEventListener?.(ev, fn as EventListener);
  return () => { for (const [ev, fn] of pairs) el.removeEventListener?.(ev, fn as EventListener); };
}

function bindDragSource(handleEl: HTMLElement, buildPayload: () => ActiveBookmarkDrag): () => void {
  handleEl.draggable = true;
  handleEl.setAttribute?.('draggable', 'true');
  return attachListeners(handleEl, [
    ['dragstart', (e) => beginBookmarkDrag(e, buildPayload())],
    ['dragend', () => clearActiveBookmarkDrag()],
  ]);
}

function bindDropListeners(
  el: HTMLElement,
  target: DropTargetSpec,
  canAccept: (e: DragEvent) => boolean,
  callbacks: BookmarkDragCallbacks,
): () => void {
  const destAt = (e: DragEvent) => resolveDropParentAndIndex(computeBookmarkDropZone(e.clientY, readRect(el), target.kind), target);
  const onHover = (e: DragEvent): void => {
    if (!canAccept(e)) {
      if (currentDropEl === el) clearBookmarkDropIndicators();
      return;
    }
    e.preventDefault();
    e.stopPropagation?.();
    if (e.dataTransfer) e.dataTransfer.dropEffect = activeDrag ? 'move' : 'copy';
    applyDropIndicator(el, computeBookmarkDropZone(e.clientY, readRect(el), target.kind));
  };
  const onDragLeave = (e: DragEvent): void => {
    if (currentDropEl === el && shouldClearOnLeave(el, e)) clearBookmarkDropIndicators();
  };
  const onDrop = (e: DragEvent): void => {
    const drag = activeDrag;
    if (isReadOnlyTarget(el)) {
      if (currentDropEl === el) clearBookmarkDropIndicators();
      return;
    }
    if (drag !== null) {
      e.preventDefault();
      e.stopPropagation?.();
      const isCycle = drag.kind === 'folder' && isFolderDescendantOf(drag.chromeId, el, target.chromeId);
      const dest = destAt(e);
      if (!isCycle && drag.chromeId !== target.chromeId) callbacks.onMoveBookmark(drag.chromeId, dest.parentId, dest.index);
      clearActiveBookmarkDrag();
      return;
    }
    clearBookmarkDropIndicators();
    cancelActiveSpringExpand();
    const link = parseExternalDropData(e.dataTransfer);
    if (!link) {
      if (getActiveTreeDrag() === null && Array.from(e.dataTransfer?.types ?? []).includes('text/uri-list')) {
        e.preventDefault();
        e.stopPropagation?.();
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation?.();
    const dest = destAt(e);
    callbacks.onCreateExternalBookmark(link, dest.parentId, dest.index);
  };
  const detach = attachListeners(el, [
    ['dragenter', onHover], ['dragover', onHover], ['dragleave', onDragLeave], ['drop', onDrop],
  ]);
  return () => { detach(); if (currentDropEl === el) clearBookmarkDropIndicators(); };
}

/** Binds drag source and before/after drop handlers on a bookmark leaf row. */
export function bindDraggableBookmarkLeaf(
  rowEl: HTMLElement,
  meta: { chromeId: string; parentId: string; index: number; title: string },
  callbacks: BookmarkDragCallbacks,
): () => void {
  const unbindDrag = bindDragSource(rowEl, () => ({ kind: 'bookmark', ...meta, sourceEl: rowEl }));
  const target: DropTargetSpec = { kind: 'leaf', chromeId: meta.chromeId, parentId: meta.parentId, index: meta.index };
  const unbindDrop = bindDropListeners(rowEl, target, (e) => canAcceptItemDrop(e, rowEl, meta.chromeId), callbacks);
  return () => { unbindDrag(); unbindDrop(); };
}

/** Binds folder drag on `headerEl` (not `folderEl`), 3-zone drops, and spring-load expand. */
export function bindDraggableBookmarkFolder(
  headerEl: HTMLElement,
  folderEl: HTMLElement,
  meta: { chromeId: string; uiFolderId: string; parentId: string; index: number; title: string; childCount?: number },
  callbacks: BookmarkDragCallbacks,
): () => void {
  const { childCount, ...dragMeta } = meta;
  const unbindDrag = bindDragSource(headerEl, () => ({ kind: 'folder', ...dragMeta, sourceEl: folderEl }));
  const unbindSpring = bindSpringLoadExpand(headerEl, {
    isCollapsed: () => isHeaderCollapsed(headerEl),
    canAcceptDrag: (e) => canAcceptItemDrop(e, headerEl, meta.chromeId),
    onExpand: () => callbacks.onExpandFolderInPlace(meta.uiFolderId),
  });
  const target: DropTargetSpec = { kind: 'folder', chromeId: meta.chromeId, parentId: meta.parentId, index: meta.index, childCount };
  const unbindDrop = bindDropListeners(headerEl, target, (e) => canAcceptItemDrop(e, headerEl, meta.chromeId), callbacks);
  return () => { unbindDrag(); unbindSpring(); unbindDrop(); };
}

/**
 * Binds spring-load auto-expand on all 4 bookmark section headers (including `'saved'`),
 * and accepts bookmark/folder/external drops only on writable Chrome roots with a `chromeRootId`.
 */
export function bindBookmarkRootSectionDrop(
  sectionHeaderEl: HTMLElement,
  meta: { sectionKey: BookmarkSectionKey; chromeRootId?: string; childCount?: number },
  callbacks: BookmarkDragCallbacks,
): () => void {
  const unbindSpring = bindSpringLoadExpand(sectionHeaderEl, {
    isCollapsed: () => isHeaderCollapsed(sectionHeaderEl),
    canAcceptDrag: (e) => activeDrag !== null || getActiveTreeDrag() !== null || isPotentialExternalDrag(e.dataTransfer),
    onExpand: () => callbacks.onExpandSectionInPlace(meta.sectionKey),
  });
  const rootId = meta.chromeRootId ?? '';
  if (meta.sectionKey === 'saved' || !rootId) return unbindSpring;
  const target: DropTargetSpec = { kind: 'root-section', chromeId: rootId, parentId: rootId, index: meta.childCount ?? -1, childCount: meta.childCount };
  const canAccept = (e: DragEvent) => !isReadOnlyTarget(sectionHeaderEl) && (activeDrag !== null || isPotentialExternalDrag(e.dataTransfer));
  const unbindDrop = bindDropListeners(sectionHeaderEl, target, canAccept, callbacks);
  return () => { unbindSpring(); unbindDrop(); };
}

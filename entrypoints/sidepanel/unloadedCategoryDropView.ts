import type { TabGroupColor } from '../../src/models/types';

export interface UnloadedDropCategory {
  categoryKey: string;
  label: string;
  color: TabGroupColor;
}

export interface UnloadedDropShelfCallbacks {
  onDropTab: (tabId: number, categoryKey: string) => void;
  onDropSubgroup: (subgroupId: string, categoryKey: string) => void;
}

export interface UnloadedDropShelfController {
  setCategories(cats: UnloadedDropCategory[]): void;
  showForDrag(kind: 'tab' | 'subgroup' | 'category'): void;
  hide(): void;
  isVisible(): boolean;
  dispose(): void;
}

export type ActiveDragSnapshot = {
  kind: 'tab' | 'subgroup' | 'category';
  tabId?: number;
  subgroupId?: string;
} | null;

interface DropShelfState {
  shelfEl: HTMLElement;
  callbacks: UnloadedDropShelfCallbacks;
  getActiveDrag: () => ActiveDragSnapshot;
  categories: UnloadedDropCategory[];
  pillCleanups: Array<() => void>;
  disposed: boolean;
}

function parsePositiveTabId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function isValidTabId(tabId: number | undefined): tabId is number {
  return typeof tabId === 'number' && Number.isSafeInteger(tabId) && tabId > 0;
}

function resolveDropPayload(
  drag: ActiveDragSnapshot,
  rawTransfer: string,
  dragKindHint: string | undefined,
): { kind: 'tab'; tabId: number } | { kind: 'subgroup'; subgroupId: string } | null {
  if (drag?.kind === 'category') return null;

  if (drag?.kind === 'tab') {
    const tabId = drag.tabId !== undefined
      ? (isValidTabId(drag.tabId) ? drag.tabId : null)
      : parsePositiveTabId(rawTransfer);
    return tabId !== null ? { kind: 'tab', tabId } : null;
  }

  if (drag?.kind === 'subgroup') {
    const subgroupId = (drag.subgroupId ?? rawTransfer).trim();
    return subgroupId.length > 0 ? { kind: 'subgroup', subgroupId } : null;
  }

  if (!rawTransfer) return null;
  if (dragKindHint === 'subgroup') {
    return { kind: 'subgroup', subgroupId: rawTransfer };
  }
  const tabId = parsePositiveTabId(rawTransfer);
  if (tabId !== null) {
    return { kind: 'tab', tabId };
  }
  return dragKindHint === 'tab' ? null : { kind: 'subgroup', subgroupId: rawTransfer };
}

function clearShelfPillListeners(state: DropShelfState): void {
  for (const cleanup of state.pillCleanups) cleanup();
  state.pillCleanups = [];
}

function hideDropShelf(state: DropShelfState): void {
  state.shelfEl.hidden = true;
  delete state.shelfEl.dataset.dragKind;
  for (const pill of state.shelfEl.querySelectorAll('.unloaded-drop-pill.is-drag-over')) {
    pill.classList.remove('is-drag-over');
  }
}

function buildUnloadedPill(state: DropShelfState, cat: UnloadedDropCategory): HTMLButtonElement {
  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'unloaded-drop-pill';
  pill.dataset.groupColor = cat.color;
  pill.dataset.categoryKey = cat.categoryKey;
  pill.setAttribute('role', 'listitem');
  pill.tabIndex = -1;
  pill.textContent = cat.label;

  const onDragOver = (event: DragEvent): void => {
    if (state.disposed) return;
    if (state.getActiveDrag()?.kind === 'category') return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    pill.classList.add('is-drag-over');
  };

  const onDragLeave = (event: DragEvent): void => {
    const related = event.relatedTarget;
    if (!(related instanceof Node) || !pill.contains(related)) {
      pill.classList.remove('is-drag-over');
    }
  };

  const onDrop = (event: DragEvent): void => {
    if (state.disposed) return;
    event.preventDefault();
    event.stopPropagation();
    const dragKindHint = state.shelfEl.dataset.dragKind;
    hideDropShelf(state);

    const rawTransfer = event.dataTransfer?.getData('text/plain')?.trim() ?? '';
    const resolved = resolveDropPayload(state.getActiveDrag(), rawTransfer, dragKindHint);
    if (!resolved) return;

    if (resolved.kind === 'tab') {
      state.callbacks.onDropTab(resolved.tabId, cat.categoryKey);
    } else {
      state.callbacks.onDropSubgroup(resolved.subgroupId, cat.categoryKey);
    }
  };

  pill.addEventListener('dragover', onDragOver);
  pill.addEventListener('dragleave', onDragLeave);
  pill.addEventListener('drop', onDrop);
  state.pillCleanups.push(() => {
    pill.removeEventListener('dragover', onDragOver);
    pill.removeEventListener('dragleave', onDragLeave);
    pill.removeEventListener('drop', onDrop);
  });

  return pill;
}

function renderShelfContents(state: DropShelfState): void {
  clearShelfPillListeners(state);
  const labelEl = document.createElement('div');
  labelEl.className = 'unloaded-drop-shelf-label';
  labelEl.textContent = 'Drop into';

  const listEl = document.createElement('div');
  listEl.className = 'unloaded-drop-pills';
  listEl.setAttribute('role', 'list');

  for (const cat of state.categories) {
    listEl.appendChild(buildUnloadedPill(state, cat));
  }

  state.shelfEl.replaceChildren(labelEl, listEl);
}

/**
 * Creates a controller for the bottom drop-shelf of unloaded categories shown
 * during tab or subgroup drag operations.
 */
export function createUnloadedDropShelfController(
  shelfEl: HTMLElement,
  callbacks: UnloadedDropShelfCallbacks,
  getActiveDrag: () => ActiveDragSnapshot,
): UnloadedDropShelfController {
  const state: DropShelfState = {
    shelfEl,
    callbacks,
    getActiveDrag,
    categories: [],
    pillCleanups: [],
    disposed: false,
  };

  shelfEl.hidden = true;
  delete shelfEl.dataset.dragKind;

  return {
    setCategories(cats): void {
      if (state.disposed) return;
      state.categories = [...cats];
      if (!state.shelfEl.hidden) {
        if (state.categories.length === 0) {
          hideDropShelf(state);
        } else {
          renderShelfContents(state);
        }
      }
    },
    showForDrag(kind): void {
      if (state.disposed) return;
      if (kind === 'category' || state.categories.length === 0) {
        hideDropShelf(state);
        return;
      }
      renderShelfContents(state);
      state.shelfEl.dataset.dragKind = kind;
      state.shelfEl.hidden = false;
    },
    hide(): void {
      hideDropShelf(state);
    },
    isVisible(): boolean {
      return !state.disposed && !state.shelfEl.hidden;
    },
    dispose(): void {
      if (state.disposed) return;
      state.disposed = true;
      hideDropShelf(state);
      clearShelfPillListeners(state);
      state.shelfEl.replaceChildren();
    },
  };
}

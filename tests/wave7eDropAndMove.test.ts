import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultTaxonomy, DEFAULT_PREFERENCES, STORAGE_KEYS, UNDO_STACK_MAX,
} from '../src/config/constants';
import { handleBackgroundMessage } from '../src/grouping/backgroundRunner';
import type { PanelTabItem, TabGroupColor, VirtualTreeState } from '../src/models/types';
import { peekUndoStack } from '../src/storage/localStore';
import { getVirtualTree, replaceVirtualTree } from '../src/storage/virtualTreeStore';
import type { PanelData, TreeCallbacks } from '../entrypoints/sidepanel/panelState';
import { createTabMovePopoverController } from '../entrypoints/sidepanel/tabMovePopover';
import {
  cancelActiveTreeDrag, clearActiveTreeDrag, getActiveTreeDrag,
  setTreeDragEndCallback, setTreeDragStartCallback, wireCategoryDrag, wireSubgroupDrag, wireTabDragEvents,
} from '../entrypoints/sidepanel/treeDragDrop';
import { renderMainTree, type RenderTreeOptions } from '../entrypoints/sidepanel/treeView';
import { createUnloadedDropShelfController, type ActiveDragSnapshot } from '../entrypoints/sidepanel/unloadedCategoryDropView';

class FakeClassList {
  private readonly items = new Set<string>();
  add(...t: string[]): void { for (const x of t) if (x) this.items.add(x); }
  remove(...t: string[]): void { for (const x of t) this.items.delete(x); }
  contains(t: string): boolean { return this.items.has(t); }
  toggle(t: string, force?: boolean): boolean { const n = force ?? !this.items.has(t); if (n) this.items.add(t); else this.items.delete(t); return n; }
  toString(): string { return Array.from(this.items).join(' '); }
}

class FakeEvent {
  defaultPrevented = false;
  propagationStopped = false;
  target: FakeElement | null = null;
  relatedTarget: FakeElement | null = null;
  key = ''; shiftKey = false; button = 0; clientY = 0;
  readonly data = new Map<string, string>();
  readonly dataTransfer = {
    effectAllowed: 'none', dropEffect: 'none',
    setData: (type: string, val: string): void => { this.data.set(type, val); },
    getData: (type: string): string => this.data.get(type) ?? '',
  };
  constructor(
    readonly type: string,
    init: { target?: FakeElement; relatedTarget?: FakeElement | null; key?: string; data?: Record<string, string> } = {},
  ) {
    if (init.target) this.target = init.target;
    if (init.relatedTarget !== undefined) this.relatedTarget = init.relatedTarget;
    if (init.key !== undefined) this.key = init.key;
    if (init.data) for (const [k, v] of Object.entries(init.data)) this.data.set(k, v);
  }
  preventDefault(): void { this.defaultPrevented = true; }
  stopPropagation(): void { this.propagationStopped = true; }
}

type Listener = (e: FakeEvent) => void;

class FakeElement {
  readonly classList = new FakeClassList();
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly tagName: string;
  id = ''; type = ''; title = ''; textContent = ''; src = ''; alt = ''; width = 0; height = 0;
  tabIndex = 0; hidden = false; disabled = false; checked = false; draggable = false;
  parent: FakeElement | null = null;
  rect = { top: 100, bottom: 132, left: 16, right: 120, width: 104, height: 32 };
  private readonly listeners = new Map<string, Listener[]>();

  constructor(tag: string, private readonly ownerDoc: FakeDocument) { this.tagName = tag.toUpperCase(); }
  get className(): string { return this.classList.toString(); }
  set className(v: string) { for (const p of this.classList.toString().split(' ')) if (p) this.classList.remove(p); for (const t of v.split(/\s+/)) if (t) this.classList.add(t); }
  get lastElementChild(): FakeElement | null { return this.children[this.children.length - 1] ?? null; }
  get isConnected(): boolean { for (let c: FakeElement | null = this; c; c = c.parent) if (c === this.ownerDoc.body) return true; return false; }
  setAttribute(k: string, v: string): void { this.attributes.set(k, v); if (k === 'id') this.id = v; }
  getAttribute(k: string): string | null { return this.attributes.get(k) ?? null; }
  hasAttribute(k: string): boolean { return k === 'hidden' ? this.hidden : this.attributes.has(k); }
  removeAttribute(k: string): void { this.attributes.delete(k); if (k === 'id') this.id = ''; }
  append(...nodes: FakeElement[]): void { for (const n of nodes) { n.remove(); n.parent = this; this.children.push(n); } }
  appendChild(node: FakeElement): FakeElement { this.append(node); return node; }
  insertBefore(node: FakeElement, ref: FakeElement | null): FakeElement {
    node.remove(); node.parent = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, node); else this.children.push(node);
    return node;
  }
  prepend(...nodes: FakeElement[]): void { for (const n of nodes) { n.remove(); n.parent = this; } this.children.unshift(...nodes); }
  replaceChildren(...nodes: FakeElement[]): void { for (const c of this.children) c.parent = null; this.children.length = 0; this.append(...nodes); }
  remove(): void { if (!this.parent) return; const i = this.parent.children.indexOf(this); if (i >= 0) this.parent.children.splice(i, 1); this.parent = null; }
  getBoundingClientRect() { return this.rect; }
  focus(): void { this.ownerDoc.activeElement = this; }
  click(): void { this.dispatchEvent(new FakeEvent('click', { target: this })); }
  contains(other: unknown): boolean { for (let c = other instanceof FakeElement ? other : null; c; c = c.parent) if (c === this) return true; return false; }
  matches(selector: string): boolean { return selector.split(',').some((p) => this.matchesSingle(p.trim())); }
  private matchesSingle(sel: string): boolean {
    if (!sel) return false;
    let rest = sel;
    if (rest.endsWith(':not([hidden])')) { if (this.hidden) return false; rest = rest.slice(0, -14); }
    for (const m of rest.matchAll(/\[([^\]=]+)\]/g)) {
      const a = m[1] ?? '';
      if (a.startsWith('data-')) { if (!(a.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()) in this.dataset)) return false; }
      else if (!this.hasAttribute(a)) return false;
    }
    rest = rest.replace(/\[[^\]]+\]/g, '');
    if (!rest) return true;
    const classes = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]!);
    rest = rest.replace(/\.[A-Za-z0-9_-]+/g, '');
    const idM = rest.match(/#([A-Za-z0-9_-]+)/);
    rest = rest.replace(/#[A-Za-z0-9_-]+/g, '');
    if ((idM && this.id !== idM[1]) || (rest && this.tagName !== rest.toUpperCase())) return false;
    return classes.every((c) => this.classList.contains(c));
  }
  closest(sel: string): FakeElement | null { for (let c: FakeElement | null = this; c; c = c.parent) if (c.matches(sel)) return c; return null; }
  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeElement): void => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this); return out;
  }
  querySelector(sel: string): FakeElement | null { return this.querySelectorAll(sel)[0] ?? null; }
  addEventListener(type: string, fn: Listener): void { const l = this.listeners.get(type) ?? []; l.push(fn); this.listeners.set(type, l); }
  removeEventListener(type: string, fn: Listener): void { const l = this.listeners.get(type); if (l) this.listeners.set(type, l.filter((x) => x !== fn)); }
  dispatchEvent(ev: FakeEvent): void {
    if (!ev.target) ev.target = this;
    for (let c: FakeElement | null = this; c && !ev.propagationStopped; c = c.parent) for (const fn of [...(c.listeners.get(ev.type) ?? [])]) fn(ev);
    if (!ev.propagationStopped) this.ownerDoc.dispatchDocumentEvent(ev);
  }
}

class FakeDocument {
  readonly documentElement = { clientWidth: 360, clientHeight: 640 };
  readonly body: FakeElement;
  activeElement: FakeElement | null = null;
  private readonly listeners = new Map<string, Listener[]>();
  constructor() { this.body = new FakeElement('body', this); }
  createElement(tag: string): FakeElement { return new FakeElement(tag, this); }
  createElementNS(_ns: string, tag: string): FakeElement { return new FakeElement(tag, this); }
  getElementById(id: string): FakeElement | null { return this.body.querySelector(`#${id}`); }
  querySelector(sel: string): FakeElement | null { return this.body.querySelector(sel); }
  querySelectorAll(sel: string): FakeElement[] { return this.body.querySelectorAll(sel); }
  addEventListener(type: string, fn: Listener): void { const l = this.listeners.get(type) ?? []; l.push(fn); this.listeners.set(type, l); }
  removeEventListener(type: string, fn: Listener): void { const l = this.listeners.get(type); if (l) this.listeners.set(type, l.filter((x) => x !== fn)); }
  dispatchDocumentEvent(ev: FakeEvent): void { for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev); }
  reset(): void { this.body.replaceChildren(); this.activeElement = null; }
}

// Reuse one FakeDocument so treeDragDrop's once-registered document listeners remain bound.
const sharedDoc = new FakeDocument();
function installDomGlobals(): void {
  sharedDoc.reset();
  vi.stubGlobal('document', sharedDoc);
  vi.stubGlobal('window', { innerWidth: 360, innerHeight: 640 });
  vi.stubGlobal('Node', FakeElement);
  vi.stubGlobal('Element', FakeElement);
}
const activeDragSnapshot = (): ActiveDragSnapshot => {
  const d = getActiveTreeDrag();
  return !d ? null : d.kind === 'tab' ? { kind: 'tab', tabId: d.tabId } : d.kind === 'subgroup' ? { kind: 'subgroup', subgroupId: d.subgroupId } : { kind: 'category' };
};
const makeTab = (tabId: number, index: number, overrides: Partial<PanelTabItem> = {}): PanelTabItem => ({
  tabId, windowId: 1, index, title: `Tab ${tabId}`, url: `https://example.com/${tabId}`,
  active: false, audible: false, muted: false, pinned: false, protected: false, ...overrides,
});
const makeTreeCallbacks = (): TreeCallbacks => ({
  onFocusTab: vi.fn(), onCloseTab: vi.fn(), onToggleMute: vi.fn(), onToggleCategory: vi.fn(),
  onToggleSubgroup: vi.fn(), onSplitCategory: vi.fn(), onSaveCloseCategory: vi.fn(), onCloseCategory: vi.fn(),
  onDissolveSubgroup: vi.fn(), onSaveCloseSubgroup: vi.fn(), onCloseSubgroup: vi.fn(), onRenameSubgroup: vi.fn(),
  onMoveTab: vi.fn(), onReorderCategories: vi.fn(), onReorderSubgroup: vi.fn(),
  onTogglePinDomain: vi.fn(), onToggleMobileGroup: vi.fn(),
});
const noopCsCb = () => ({ onPullTabs: vi.fn(), onFocusWindowTab: vi.fn(), onOpenDeviceTabs: vi.fn(), onRestoreItem: vi.fn(), onRestoreAndClear: vi.fn() });

function makePanelData(tabs: PanelTabItem[], assignments: Record<string, { categoryKey: string; subgroupId: string | null }>): PanelData {
  const now = '2026-12-30T00:00:00.000Z';
  return {
    currentWindowId: 1, device: { deviceId: 'dev-1', deviceLabel: 'Test', windowProfile: null },
    taxonomy: createDefaultTaxonomy('dev-1'), secrets: { geminiApiKey: '' }, modelCache: null,
    preferences: { ...DEFAULT_PREFERENCES }, currentTabs: tabs, allTabsCount: tabs.length,
    nativeGroupCount: 0, hasNativeGroups: false, crossSourceByCategory: {}, savedBundlesByCategory: {},
    bookmarkRoots: [], unopenedRollup: [], undoCount: 0, undoTopLabel: null,
    activeRun: { running: false, kind: null, startedAt: null }, activityLog: [], remoteDeviceCount: 0,
    domainRules: null, closedWindows: [], pinnedDomains: new Map(), activeWindowMobileGroups: {},
    bookmarkFolderColors: {}, wave6: null, wave7: null,
    tree: {
      schemaVersion: 1, detachedTabIds: [],
      windows: {
        '1': {
          windowId: 1, subgroups: {}, collapsedCategories: [], updatedAt: now,
          assignments: Object.fromEntries(Object.entries(assignments).map(([id, a]) => [
            id, { tabId: Number(id), windowId: 1, categoryKey: a.categoryKey, subgroupId: a.subgroupId, assignedBy: 'user', updatedAt: now },
          ])),
        },
      },
    },
  };
}

describe('Unloaded Category Drop Shelf visibility, filtering & DnD', () => {
  beforeEach(() => installDomGlobals());
  afterEach(() => { clearActiveTreeDrag(); setTreeDragStartCallback(null); setTreeDragEndCallback(null); vi.unstubAllGlobals(); });

  it('starts hidden at rest and excludes search-filtered populated categories from unloaded pills', () => {
    const [shelfEl, container, emptyEl] = [sharedDoc.createElement('aside'), sharedDoc.createElement('div'), sharedDoc.createElement('div')];
    sharedDoc.body.append(container, emptyEl, shelfEl);
    const shelf = createUnloadedDropShelfController(shelfEl as unknown as HTMLElement, { onDropTab: vi.fn(), onDropSubgroup: vi.fn() }, activeDragSnapshot);
    expect(shelfEl.hidden).toBe(true);
    expect(shelf.isVisible()).toBe(false);

    const data = makePanelData([makeTab(10, 0, { title: 'Sprint Board', url: 'https://linear.app/issue/1' })], { '10': { categoryKey: 'productivity', subgroupId: null } });
    let capturedLoaded = new Set<string>();
    const options: RenderTreeOptions = {
      searchQuery: 'zzznomatch', expandedCrossSource: new Set(), selectedCheckboxes: new Map(), busyCategoryKey: null,
      onCategoryLoadSnapshot: ({ loadedKeys, enabledTabCategories }) => {
        capturedLoaded = loadedKeys;
        shelf.setCategories(enabledTabCategories.filter((c) => !loadedKeys.has(c.categoryKey)));
      },
    };
    renderMainTree(container as unknown as HTMLElement, emptyEl as unknown as HTMLElement, data, options, makeTreeCallbacks(), noopCsCb());
    expect(capturedLoaded.has('productivity')).toBe(true);
    expect(capturedLoaded.has('news')).toBe(false);

    shelf.showForDrag('tab');
    expect(shelfEl.hidden).toBe(false);
    const pills = shelfEl.querySelectorAll('[data-group-color]');
    expect(pills.map((p) => p.dataset.categoryKey)).not.toContain('productivity');
    expect(pills.find((p) => p.dataset.categoryKey === 'news')?.dataset.groupColor).toBe('grey');
  });

  const mountShelfHarness = (cats: Array<{ categoryKey: string; label: string; color: TabGroupColor }>) => {
    const [shelfEl, treeContainer, tabRow, sec, secHeader] = [
      sharedDoc.createElement('aside'), sharedDoc.createElement('div'), sharedDoc.createElement('div'), sharedDoc.createElement('section'), sharedDoc.createElement('div'),
    ];
    treeContainer.className = 'tree-container';
    sec.append(secHeader);
    treeContainer.append(tabRow, sec);
    sharedDoc.body.append(treeContainer, shelfEl);
    const [onDropTab, onDropSubgroup] = [vi.fn(), vi.fn()];
    const shelf = createUnloadedDropShelfController(shelfEl as unknown as HTMLElement, { onDropTab, onDropSubgroup }, activeDragSnapshot);
    shelf.setCategories(cats);
    setTreeDragStartCallback((drag) => shelf.showForDrag(drag.kind));
    setTreeDragEndCallback(() => shelf.hide());
    const cb = makeTreeCallbacks();
    wireTabDragEvents(tabRow as unknown as HTMLDivElement, makeTab(42, 0), 'productivity', null, cb);
    return { shelfEl, tabRow, sec, secHeader, shelf, cb, onDropTab, onDropSubgroup };
  };

  it('reveals solid [data-group-color] pills on tab dragstart and stays hidden for category drag or zero unloaded', () => {
    const { shelfEl, tabRow, sec, secHeader, shelf, cb } = mountShelfHarness([
      { categoryKey: 'research', label: 'Research', color: 'purple' },
      { categoryKey: 'news', label: 'News', color: 'grey' },
    ]);
    wireCategoryDrag(sec as unknown as HTMLElement, secHeader as unknown as HTMLElement, 'productivity', cb);

    tabRow.dispatchEvent(new FakeEvent('dragstart', { target: tabRow }));
    expect(shelfEl.hidden).toBe(false);
    expect(shelf.isVisible()).toBe(true);
    expect(shelfEl.dataset.dragKind).toBe('tab');
    expect(shelfEl.querySelectorAll('.unloaded-drop-pill[data-group-color]').map((p) => `${p.dataset.categoryKey}:${p.dataset.groupColor}`))
      .toEqual(['research:purple', 'news:grey']);

    sharedDoc.dispatchDocumentEvent(new FakeEvent('dragend'));
    expect(shelfEl.hidden).toBe(true);
    secHeader.dispatchEvent(new FakeEvent('dragstart', { target: secHeader }));
    expect(getActiveTreeDrag()?.kind).toBe('category');
    expect(shelfEl.hidden).toBe(true);
    sharedDoc.dispatchDocumentEvent(new FakeEvent('dragend'));

    shelf.setCategories([]);
    shelf.showForDrag('tab');
    expect(shelfEl.hidden).toBe(true);
  });

  it('handles dragover/dragleave, tab & subgroup drops, dragend, and Escape cancellation', () => {
    const { shelfEl, tabRow, sec, secHeader, cb, onDropTab, onDropSubgroup } = mountShelfHarness([{ categoryKey: 'news', label: 'News', color: 'grey' }]);
    wireSubgroupDrag(sec as unknown as HTMLElement, secHeader as unknown as HTMLElement, 'sg-7', 'productivity', cb);
    tabRow.dispatchEvent(new FakeEvent('dragstart', { target: tabRow }));
    const pill = shelfEl.querySelector('.unloaded-drop-pill')!;
    const overEv = new FakeEvent('dragover');
    pill.dispatchEvent(overEv);
    expect(overEv.defaultPrevented).toBe(true);
    expect(overEv.dataTransfer.dropEffect).toBe('move');
    expect(pill.classList.contains('is-drag-over')).toBe(true);
    pill.dispatchEvent(new FakeEvent('dragleave', { relatedTarget: sharedDoc.body }));
    expect(pill.classList.contains('is-drag-over')).toBe(false);
    pill.dispatchEvent(new FakeEvent('drop', { data: { 'text/plain': '42' } }));
    expect(onDropTab).toHaveBeenCalledWith(42, 'news');
    expect(shelfEl.hidden).toBe(true);
    sharedDoc.dispatchDocumentEvent(new FakeEvent('dragend'));
    secHeader.dispatchEvent(new FakeEvent('dragstart', { target: secHeader }));
    expect(shelfEl.hidden).toBe(false);
    shelfEl.querySelector('.unloaded-drop-pill')!.dispatchEvent(new FakeEvent('drop', { data: { 'text/plain': 'sg-7' } }));
    expect(onDropSubgroup).toHaveBeenCalledWith('sg-7', 'news');
    expect(shelfEl.hidden).toBe(true);
    sharedDoc.dispatchDocumentEvent(new FakeEvent('dragend'));
    tabRow.dispatchEvent(new FakeEvent('dragstart', { target: tabRow }));
    sharedDoc.dispatchDocumentEvent(new FakeEvent('keydown', { key: 'Escape' }));
    expect(getActiveTreeDrag()).toBeNull();
    expect(shelfEl.hidden).toBe(true);
    tabRow.dispatchEvent(new FakeEvent('dragstart', { target: tabRow }));
    expect(cancelActiveTreeDrag()).toBe(true);
    expect(shelfEl.hidden).toBe(true);
  });
});

function createMemoryArea() {
  const store = new Map<string, unknown>();
  return {
    store,
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      const out: Record<string, unknown> = {};
      if (keys == null) { for (const [k, v] of store.entries()) out[k] = structuredClone(v); return out; }
      for (const k of (typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys))) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
        else if (!Array.isArray(keys) && typeof keys === 'object') out[k] = structuredClone(keys[k]);
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => { for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v)); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const k of (typeof keys === 'string' ? [keys] : keys)) store.delete(k); }),
  };
}

function installBackendChromeMock(initialTabs: chrome.tabs.Tab[]) {
  const tabsMap = new Map(initialTabs.map((t) => [t.id!, structuredClone(t)]));
  const [local, session, sync] = [createMemoryArea(), createMemoryArea(), createMemoryArea()];
  const tabs = {
    query: vi.fn(async () => Array.from(tabsMap.values()).sort((a, b) => a.index - b.index).map((t) => structuredClone(t))),
    get: vi.fn(async (id: number) => { const t = tabsMap.get(id); if (!t) throw new Error(`Missing tab ${id}`); return structuredClone(t); }),
    move: vi.fn(async (tabIds: number | number[], props: chrome.tabs.MoveProperties) => {
      const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
      const moved = ids.map((id) => tabsMap.get(id)).filter((t): t is chrome.tabs.Tab => Boolean(t));
      const rest = Array.from(tabsMap.values()).filter((t) => !ids.includes(t.id!)).sort((a, b) => a.index - b.index);
      rest.splice(props.index < 0 ? rest.length : Math.min(props.index, rest.length), 0, ...moved);
      rest.forEach((t, i) => { t.index = i; });
      return moved.map((t) => structuredClone(t));
    }),
  };
  vi.stubGlobal('chrome', {
    storage: { local, session, sync }, tabs,
    windows: { get: vi.fn(async () => ({ id: 1, focused: true, incognito: false, alwaysOnTop: false, type: 'normal' })) },
    bookmarks: { getTree: vi.fn(async () => [{ id: '0', title: '', syncing: false, children: [] }]) },
    alarms: { create: vi.fn(async () => undefined) },
    runtime: { id: 'test-ext', getURL: (p: string) => `chrome-extension://test-ext/${p}` },
  });
  return { session };
}

describe('Backend tmto:moveTab materialization, 3-drag rule learner & 5-step Undo', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('materializes unloaded news category, records drag lock, surfaces 3-drag pendingGraduation, and undoes 5 steps', async () => {
    const mkTab = (id: number, index: number, url: string, title: string): chrome.tabs.Tab => ({
      id, windowId: 1, index, url, title, pinned: false, audible: false, highlighted: false, active: false,
      incognito: false, selected: false, discarded: false, autoDiscardable: true, frozen: false, groupId: -1, lastAccessed: Date.now(),
    });
    const { session } = installBackendChromeMock([
      mkTab(101, 0, 'https://apnews.com/article/top-story', 'AP Breaking Story'),
      mkTab(102, 1, 'https://github.com/org/repo', 'GitHub Repo'),
    ]);
    const now = '2026-12-30T00:00:00.000Z';
    const seedTree: VirtualTreeState = {
      schemaVersion: 1, detachedTabIds: [],
      windows: { '1': { windowId: 1, subgroups: {}, collapsedCategories: [], updatedAt: now, assignments: { '102': { tabId: 102, windowId: 1, categoryKey: 'productivity', subgroupId: null, assignedBy: 'user', updatedAt: now } } } },
    };
    await replaceVirtualTree(seedTree);
    const getData = <T>(r: unknown): T => (r as { data: T }).data;

    const move1 = await handleBackgroundMessage({ type: 'tmto:moveTab', windowId: 1, tabId: 101, categoryKey: 'news', subgroupId: null });
    expect(move1.ok).toBe(true);
    expect(getData<{ pendingGraduation?: unknown }>(move1).pendingGraduation).toBeUndefined();
    expect((await getVirtualTree()).windows['1']?.assignments['101']?.categoryKey).toBe('news');
    const provRaw = session.store.get(STORAGE_KEYS.session.dwellProvenance) as { tabs?: Record<string, { sessionDragLock?: { categoryKey: string } | null }> };
    expect(provRaw?.tabs?.['101']?.sessionDragLock?.categoryKey).toBe('news');

    await handleBackgroundMessage({ type: 'tmto:moveTab', windowId: 1, tabId: 101, categoryKey: null, subgroupId: null });
    await handleBackgroundMessage({ type: 'tmto:moveTab', windowId: 1, tabId: 101, categoryKey: 'news', subgroupId: null });
    await handleBackgroundMessage({ type: 'tmto:moveTab', windowId: 1, tabId: 101, categoryKey: null, subgroupId: null });
    const move5 = await handleBackgroundMessage({ type: 'tmto:moveTab', windowId: 1, tabId: 101, categoryKey: 'news', subgroupId: null });
    expect(move5.ok).toBe(true);
    expect(getData<{ pendingGraduation?: { signatureKey: string; toCategoryKey: string; count: number } }>(move5).pendingGraduation)
      .toMatchObject({ signatureKey: 'host::apnews.com::news', toCategoryKey: 'news', count: 3 });
    expect((await peekUndoStack()).length).toBe(UNDO_STACK_MAX);

    const undo1 = await handleBackgroundMessage({ type: 'tmto:undo' });
    expect(undo1.ok).toBe(true);
    expect(getData<{ remainingSteps: number }>(undo1).remainingSteps).toBe(4);
    expect((await getVirtualTree()).windows['1']?.assignments['101']).toBeUndefined();
    for (let step = 3; step >= 0; step -= 1) {
      const res = await handleBackgroundMessage({ type: 'tmto:undo' });
      expect(res.ok).toBe(true);
      expect(getData<{ remainingSteps: number }>(res).remainingSteps).toBe(step);
    }
    expect((await getVirtualTree()).windows['1']?.assignments['101']).toBeUndefined();
    expect((await getVirtualTree()).windows['1']?.assignments['102']?.categoryKey).toBe('productivity');
  });
});

describe('Move to popover & treeView .tab-move-btn', () => {
  beforeEach(() => installDomGlobals());
  afterEach(() => { clearActiveTreeDrag(); vi.unstubAllGlobals(); });
  const sampleCategories = [
    { categoryKey: 'productivity', label: 'Productivity', color: 'blue' as TabGroupColor, isLoaded: true },
    { categoryKey: 'research', label: 'Research', color: 'purple' as TabGroupColor, isLoaded: true },
    { categoryKey: 'news', label: 'News', color: 'grey' as TabGroupColor, isLoaded: false },
  ];

  it('renders .tab-move-btn on both grouped and loose tab rows in treeView', () => {
    const [container, emptyEl] = [sharedDoc.createElement('div'), sharedDoc.createElement('div')];
    sharedDoc.body.append(container, emptyEl);
    const onOpenMoveMenu = vi.fn();
    const looseTab = makeTab(1, 0, { title: 'Loose Tab', url: 'https://example.org/loose' });
    const groupedTab = makeTab(2, 1, { title: 'Work Tab', url: 'https://linear.app/team' });
    const data = makePanelData([looseTab, groupedTab], { '2': { categoryKey: 'productivity', subgroupId: null } });
    renderMainTree(
      container as unknown as HTMLElement, emptyEl as unknown as HTMLElement, data,
      { searchQuery: '', expandedCrossSource: new Set(), selectedCheckboxes: new Map(), busyCategoryKey: null, onOpenMoveMenu },
      makeTreeCallbacks(), noopCsCb(),
    );
    const moveBtns = container.querySelectorAll('.tab-move-btn');
    expect(moveBtns).toHaveLength(2);
    for (const btn of moveBtns) { expect(btn.getAttribute('aria-label')).toBe('Move to category'); expect(btn.title).toBe('Move to category'); }
    moveBtns[0]!.click();
    expect(onOpenMoveMenu).toHaveBeenLastCalledWith(moveBtns[0], looseTab, null);
    moveBtns[1]!.click();
    expect(onOpenMoveMenu).toHaveBeenLastCalledWith(moveBtns[1], groupedTab, 'productivity');
  });

  it('lists all categories with Current/Empty, supports keyboard nav & Escape focus restore', () => {
    const anchor = sharedDoc.createElement('button');
    sharedDoc.body.append(anchor);
    const ctrl = createTabMovePopoverController({ onMove: vi.fn() });
    ctrl.open({
      anchorEl: anchor as unknown as HTMLButtonElement,
      tab: { id: 9, url: 'https://apnews.com/story', title: 'AP Story' },
      currentCategoryKey: 'productivity', categories: sampleCategories, canPin: true,
    });
    const pop = sharedDoc.getElementById('tab-move-popover')!;
    expect(ctrl.isOpen()).toBe(true);
    expect(pop.hidden).toBe(false);
    const options = pop.querySelectorAll('.tab-move-option');
    expect(options.map((o) => o.dataset.categoryKey)).toEqual(['productivity', 'research', 'news']);
    expect(options[0]!.getAttribute('aria-checked')).toBe('true');
    expect(options[0]!.querySelector('.tab-move-meta')?.textContent).toBe('Current');
    expect(options[1]!.getAttribute('aria-checked')).toBe('false');
    expect(options[1]!.querySelector('.tab-move-meta')).toBeNull();
    expect(options[2]!.querySelector('.tab-move-meta')?.textContent).toBe('Empty');
    expect(sharedDoc.activeElement).toBe(options[0]);

    pop.dispatchEvent(new FakeEvent('keydown', { key: 'ArrowDown' }));
    expect(sharedDoc.activeElement).toBe(options[1]);
    expect([options[0]!.tabIndex, options[1]!.tabIndex]).toEqual([-1, 0]);
    pop.dispatchEvent(new FakeEvent('keydown', { key: 'End' }));
    expect(sharedDoc.activeElement).toBe(options[2]);
    pop.dispatchEvent(new FakeEvent('keydown', { key: 'ArrowUp' }));
    expect(sharedDoc.activeElement).toBe(options[1]);
    pop.dispatchEvent(new FakeEvent('keydown', { key: 'Home' }));
    expect(sharedDoc.activeElement).toBe(options[0]);
    pop.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
    expect(ctrl.isOpen()).toBe(false);
    expect(pop.hidden).toBe(true);
    expect(sharedDoc.activeElement).toBe(anchor);
    ctrl.dispose();
  });

  it('passes alsoPin=false/true, disables checkbox when !canPin, and handles toggle & outside-click', () => {
    const [anchor, outside] = [sharedDoc.createElement('button'), sharedDoc.createElement('div')];
    sharedDoc.body.append(anchor, outside);
    const onMove = vi.fn();
    const ctrl = createTabMovePopoverController({ onMove });
    const tab = { id: 12, url: 'https://apnews.com/world', title: 'World' };
    const openFor = (t = tab, cur: string | null = 'productivity', canPin = true) =>
      ctrl.open({ anchorEl: anchor as unknown as HTMLButtonElement, tab: t, currentCategoryKey: cur, categories: sampleCategories, canPin });

    openFor();
    sharedDoc.getElementById('tab-move-popover')!.querySelectorAll('.tab-move-option')[2]!.click();
    expect(onMove).toHaveBeenLastCalledWith(12, 'news', false, tab);

    openFor();
    const pop = sharedDoc.getElementById('tab-move-popover')!;
    const pinBox = pop.querySelector('.tab-move-pin-checkbox')!;
    expect(pinBox.disabled).toBe(false);
    pinBox.checked = true;
    pop.querySelectorAll('.tab-move-option')[2]!.click();
    expect(onMove).toHaveBeenLastCalledWith(12, 'news', true, tab);

    const protectedTab = { id: 13, url: 'chrome://settings', title: 'Settings' };
    openFor(protectedTab, null, false);
    const disabledBox = pop.querySelector('.tab-move-pin-checkbox')!;
    expect(disabledBox.disabled).toBe(true);
    expect(disabledBox.getAttribute('aria-disabled')).toBe('true');
    openFor(protectedTab, null, false);
    expect(ctrl.isOpen()).toBe(false);
    expect(sharedDoc.activeElement).toBe(anchor);

    openFor();
    expect(ctrl.isOpen()).toBe(true);
    outside.dispatchEvent(new FakeEvent('pointerdown', { target: outside }));
    expect(ctrl.isOpen()).toBe(false);
    expect(pop.hidden).toBe(true);
    ctrl.dispose();
  });
});

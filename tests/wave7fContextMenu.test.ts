import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildBookmarkFolderMenuEntries, buildBookmarkItemMenuEntries, buildLiveGroupMenuEntries,
  buildLiveTabMenuEntries, buildSavedBundleMenuEntries, type ContextMenuHostDeps,
} from '../entrypoints/sidepanel/contextMenuActions';
import { computeClampedMenuPosition, createContextMenuController, type ContextMenuEntry } from '../entrypoints/sidepanel/contextMenuView';
import { createWave7fController, type Wave7fWiringHost } from '../entrypoints/sidepanel/wave7fWiring';
import { saveTabsAsBundle } from '../src/bookmarks/bookmarkStore';
import { deleteBookmarkFolderWithUndo, deleteBookmarkWithUndo, deleteSavedBundleWithUndo, moveBookmarkWithUndo, updateBookmarkWithUndo } from '../src/bookmarks/bookmarkUndoOps';
import { DEFAULT_CATEGORIES, TAB_GROUP_COLORS } from '../src/config/constants';
import { indexLiveBookmarks } from '../src/grouping/bookmarkReorgExecutor';
import { collectCandidatesFromRoots } from '../src/grouping/bookmarkReorgPlanner';
import { undoLastAction } from '../src/grouping/undoReopen';
import { handleWave7fMessage } from '../src/grouping/wave7fMessageHandler';
import type { BookmarkReorgScopeOptions, CategoryEntry, ChromeBookmarkRoot } from '../src/models/types';
import { toggleProtectedFolderKey } from '../src/storage/wave7Store';

type BNode = chrome.bookmarks.BookmarkTreeNode;
type DomEv = { type: string; target: unknown; key?: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; clientX?: number; clientY?: number; defaultPrevented: boolean; propagationStopped: boolean; preventDefault: () => void; stopPropagation: () => void };

class DomNode {
  readonly children: DomNode[] = []; readonly dataset: Record<string, string> = {}; readonly style: Record<string, string> = {};
  readonly attrs = new Map<string, string>(); readonly listeners = new Map<string, Array<(e: DomEv) => void>>();
  private classes = new Set<string>(); private ownText = '';
  parentNode: DomNode | null = null; type = ''; name = ''; value = ''; placeholder = ''; title = '';
  hidden = false; disabled = false; noValidate = false; offsetWidth = 200; offsetHeight = 160; scrollHeight = 160;
  rect = { left: 10, top: 20, width: 200, height: 160 }; focusCount = 0;

  constructor(readonly tagName: string, private readonly onFocus?: (n: DomNode) => void) {}
  get parentElement(): DomNode | null { return this.parentNode; }
  get isConnected(): boolean { return this.tagName === 'BODY' || Boolean(this.parentNode?.isConnected); }
  get isContentEditable(): boolean { return this.attrs.has('contenteditable') && this.attrs.get('contenteditable') !== 'false'; }
  get className(): string { return Array.from(this.classes).join(' '); }
  set className(val: string) { this.classes = new Set(val.split(/\s+/).filter(Boolean)); }
  get textContent(): string { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  set textContent(val: string) { this.ownText = val; this.children.length = 0; }
  readonly classList = {
    add: (...names: string[]) => { for (const n of names) for (const t of n.split(/\s+/)) if (t) this.classes.add(t); },
    remove: (...names: string[]) => { for (const n of names) this.classes.delete(n); },
    contains: (name: string) => this.classes.has(name),
  };
  append(...nodes: DomNode[]): void { for (const n of nodes) { n.parentNode = this; this.children.push(n); } }
  appendChild(node: DomNode): DomNode { node.parentNode = this; this.children.push(node); return node; }
  remove(): void { const p = this.parentNode; if (!p) return; const i = p.children.indexOf(this); if (i >= 0) p.children.splice(i, 1); this.parentNode = null; }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k === 'class') this.className = v;
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
  }
  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  contains(other: unknown): boolean { for (let c = other instanceof DomNode ? other : null; c; c = c.parentNode) if (c === this) return true; return false; }
  getBoundingClientRect() { return this.rect; }
  focus(): void { this.focusCount += 1; this.onFocus?.(this); }
  addEventListener(type: string, fn: (e: DomEv) => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener(type: string, fn: (e: DomEv) => void): void { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn)); }
  dispatchEvent(ev: DomEv): void { if (!ev.target) ev.target = this; for (let c: DomNode | null = this; c && !ev.propagationStopped; c = c.parentNode) for (const fn of [...(c.listeners.get(ev.type) ?? [])]) fn(ev); }
  click(): void { this.dispatchEvent(makeEv('click', this)); if (this.tagName === 'BUTTON' && this.type === 'submit') this.closest('form')?.dispatchEvent(makeEv('submit', this)); }
  matches(selector: string): boolean {
    return selector.split(',').some((raw) => {
      const s = raw.trim();
      if (!s) return false;
      if (s.startsWith('#')) return this.attrs.get('id') === s.slice(1);
      if (s.startsWith('.')) return this.classes.has(s.slice(1));
      if (s.startsWith('[') && s.endsWith(']')) return this.attrs.has(s.slice(1, -1));
      return this.tagName === s.toUpperCase();
    });
  }
  closest(selector: string): DomNode | null { for (let c: DomNode | null = this; c; c = c.parentNode) if (c.matches(selector)) return c; return null; }
  querySelectorAll(selector: string): DomNode[] {
    const out: DomNode[] = [];
    const walk = (n: DomNode) => { for (const c of n.children) { if (c.matches(selector)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(selector: string): DomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

const makeEv = (type: string, target: unknown, extra: Partial<DomEv> = {}): DomEv => {
  const ev: DomEv = { type, target, defaultPrevented: false, propagationStopped: false, preventDefault: () => { ev.defaultPrevented = true; }, stopPropagation: () => { ev.propagationStopped = true; }, ...extra };
  return ev;
};

function setupFakeDom(vp = { width: 390, height: 844 }) {
  const docListeners = new Map<string, Array<(e: DomEv) => void>>();
  let activeEl: DomNode | null = null;
  const setFocus = (n: DomNode) => { activeEl = n; };
  const body = new DomNode('BODY', setFocus);
  const makeNode = (tag: string, cls = '', attrs: Record<string, string> = {}) => {
    const n = new DomNode(tag.toUpperCase(), setFocus);
    if (cls) n.className = cls;
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const doc = {
    body, get activeElement() { return activeEl; }, createElement: (tag: string) => makeNode(tag),
    addEventListener: (t: string, fn: (e: DomEv) => void) => docListeners.set(t, [...(docListeners.get(t) ?? []), fn]),
    removeEventListener: (t: string, fn: (e: DomEv) => void) => docListeners.set(t, (docListeners.get(t) ?? []).filter((f) => f !== fn)),
    dispatchDoc: (ev: DomEv) => { for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev); },
  };
  vi.stubGlobal('Element', DomNode);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { innerWidth: vp.width, innerHeight: vp.height, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  return { doc, body, makeNode };
}

function createMemArea() {
  const store = new Map<string, unknown>();
  return {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (keys == null) return Object.fromEntries(Array.from(store.entries()).map(([k, v]) => [k, structuredClone(v)]));
      const out: Record<string, unknown> = {};
      for (const k of Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys)) {
        if (store.has(k)) out[k] = structuredClone(store.get(k)); else if (keys && typeof keys === 'object' && !Array.isArray(keys) && k in keys) out[k] = keys[k];
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => { for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v)); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k); }),
  };
}

function createBookmarksApi(initialBar: BNode[] = [], initialOther: BNode[] = []) {
  const nodes = new Map<string, BNode>();
  let nextId = 500;
  const clone = (n: BNode, index?: number): BNode => ({ ...n, ...(index !== undefined ? { index } : {}), ...(n.children ? { children: n.children.map((c, i) => clone(c, i)) } : {}) });
  const indexTree = (n: BNode, pid?: string) => { if (pid) n.parentId = pid; nodes.set(n.id, n); n.children?.forEach((c, i) => { c.index = i; indexTree(c, n.id); }); };
  const detach = (n: BNode) => { const p = n.parentId ? nodes.get(n.parentId) : undefined; if (p?.children) { p.children = p.children.filter((c) => c.id !== n.id); p.children.forEach((c, i) => { c.index = i; }); } };
  const delTree = (n: BNode) => { for (const c of [...(n.children ?? [])]) delTree(c); nodes.delete(n.id); };
  indexTree({ id: '0', title: '', syncing: false, children: [
    { id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', children: initialBar, syncing: false },
    { id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other', children: initialOther, syncing: false },
    { id: '3', parentId: '0', title: 'Mobile Bookmarks', folderType: 'mobile', children: [], syncing: false },
  ] });
  const getNode = (id: string) => { const n = nodes.get(id); if (!n) throw new Error(`Missing ${id}`); return n; };
  const findIdx = (n: BNode) => Math.max(0, (n.parentId ? nodes.get(n.parentId)?.children ?? [] : []).indexOf(n));
  const insertAt = (pid: string, node: BNode, rawIdx?: number) => {
    const p = getNode(pid); if (p.url !== undefined) throw new Error(`Invalid parent ${pid}`);
    node.parentId = pid; const list = (p.children ??= []);
    const idx = typeof rawIdx === 'number' ? Math.min(Math.max(0, rawIdx), list.length) : list.length;
    list.splice(idx, 0, node); list.forEach((c, i) => { c.index = i; }); return clone(node, idx);
  };
  return {
    getTree: vi.fn(async () => [clone(getNode('0'))]),
    getSubTree: vi.fn(async (id: string) => { const n = getNode(id); return [clone(n, findIdx(n))]; }),
    getChildren: vi.fn(async (id: string) => (getNode(id).children ?? []).map((c, i) => clone(c, i))),
    get: vi.fn(async (ids: string | string[]) => (Array.isArray(ids) ? ids : [ids]).map((id) => { const n = getNode(id); return clone(n, findIdx(n)); })),
    create: vi.fn(async (d: chrome.bookmarks.CreateDetails) => {
      const node: BNode = { id: String(++nextId), title: d.title ?? '', url: d.url, syncing: false, ...(d.url === undefined ? { children: [] } : {}) };
      nodes.set(node.id, node); return insertAt(d.parentId ?? '2', node, d.index);
    }),
    update: vi.fn(async (id: string, ch: chrome.bookmarks.UpdateChanges) => { const n = getNode(id); if (ch.title !== undefined) n.title = ch.title; if (ch.url !== undefined) n.url = ch.url; return clone(n, findIdx(n)); }),
    move: vi.fn(async (id: string, dest: { parentId?: string; index?: number }) => {
      const n = getNode(id), oldParentId = n.parentId ?? '2', newParentId = dest.parentId ?? oldParentId, oldIdx = findIdx(n);
      const siblings = getNode(newParentId).children ?? [];
      let destIdx = Math.max(0, Math.min(dest.index ?? siblings.length, siblings.length));
      if (oldParentId === newParentId && destIdx > oldIdx) destIdx -= 1;
      detach(n); return insertAt(newParentId, n, destIdx);
    }),
    remove: vi.fn(async (id: string) => { const n = getNode(id); detach(n); nodes.delete(id); }),
    removeTree: vi.fn(async (id: string) => { const n = getNode(id); detach(n); delTree(n); }),
  } as unknown as typeof chrome.bookmarks;
}

function stubChrome(bookmarks: typeof chrome.bookmarks) {
  const tabsApi = { create: vi.fn(async (p: chrome.tabs.CreateProperties) => ({ id: 99, windowId: p.windowId ?? 1, url: p.url, active: Boolean(p.active), index: 0 })), reload: vi.fn(async () => undefined), duplicate: vi.fn(async () => ({ id: 100 })), update: vi.fn(async () => ({})), get: vi.fn(async (id: number) => ({ id, windowId: 1, url: 'https://example.com', title: 'Ex' })) };
  const windowsApi = { create: vi.fn(async () => ({ id: 2 })) };
  vi.stubGlobal('chrome', { storage: { local: createMemArea(), session: createMemArea(), sync: createMemArea() }, bookmarks, tabs: tabsApi, windows: windowsApi, runtime: { sendMessage: vi.fn() } });
  return { tabsApi, windowsApi };
}

function makeDeps(overrides: Partial<ContextMenuHostDeps> = {}): ContextMenuHostDeps {
  return {
    menu: createContextMenuController(), windowId: 1,
    getTabById: () => ({ id: 10, index: 2, windowId: 1, pinned: false, mutedInfo: { muted: false }, url: 'https://github.com/org/repo', title: 'Repo' } as chrome.tabs.Tab),
    getCategories: () => [
      { categoryKey: 'research', label: 'Research', color: 'blue', enabled: true, appliesToTabs: true, appliesToBookmarks: true },
      { categoryKey: 'empty_live', label: 'Empty Live', color: 'green', enabled: true, appliesToTabs: true, appliesToBookmarks: false },
      { categoryKey: 'bm_only', label: 'BM Only', color: 'orange', enabled: true, appliesToTabs: false, appliesToBookmarks: true },
      { categoryKey: 'disabled_cat', label: 'Disabled', color: 'grey', enabled: false, appliesToTabs: true, appliesToBookmarks: true },
    ] as CategoryEntry[],
    getLiveCategoryKeyForTab: () => ({ categoryKey: 'research', subgroupId: null }),
    getDomainRuleForHost: () => null, getMobileGroupId: () => null, getFolderColor: () => 'blue', isFolderProtected: () => false,
    getFolderPickerOptions: () => [{ id: '1', label: 'Bookmarks Bar', depth: 0 }, { id: 'f-2', label: 'Docs', depth: 1 }],
    getActiveTabInWindow: () => ({ id: 10, active: true, windowId: 1, url: 'https://example.org/active', title: 'Active Page' } as chrome.tabs.Tab),
    sendBg: vi.fn(async () => ({ ok: true })), showToast: vi.fn(), openCategorySettings: vi.fn(),
    toggleGroupExpanded: vi.fn(), triggerSubgroupRename: vi.fn(), refreshPanel: vi.fn(async () => undefined),
    ...overrides,
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('Wave 7F Part 1: Viewport clamping, menu engine, keyboard & inline dialogs', () => {
  it('clamps menu coordinates at 320x700 and 390x844 without clipping off-screen', () => {
    expect(computeClampedMenuPosition({ x: 310, y: 40 }, { width: 180, height: 200 }, { width: 320, height: 700 }, 6)).toEqual({ left: 130, top: 40 });
    expect(computeClampedMenuPosition({ x: 20, y: 690 }, { width: 180, height: 200 }, { width: 320, height: 700 }, 6)).toEqual({ left: 20, top: 490 });
    expect(computeClampedMenuPosition({ x: 200, y: 400 }, { width: 400, height: 800 }, { width: 320, height: 700 }, 6)).toEqual({ left: 6, top: 6 });
    const p390 = computeClampedMenuPosition({ x: 385, y: 840 }, { width: 210, height: 260 }, { width: 390, height: 844 }, 6);
    expect(p390).toEqual({ left: 174, top: 578 });
    expect(p390.left >= 6 && p390.top >= 6).toBe(true);
  });

  it('renders ARIA menu roles, expandable Move to category, and 9-dot color row with Grey reset', () => {
    const { body, makeNode } = setupFakeDom();
    const onColor = vi.fn(), ctrl = createContextMenuController({ host: body as unknown as HTMLElement });
    ctrl.open({ x: 20, y: 30 }, [
      { kind: 'action', id: 'a1', label: 'Reload', onSelect: vi.fn() }, { kind: 'divider' },
      { kind: 'checkbox', id: 'c1', label: 'Protect', checked: false, onSelect: vi.fn() },
      { kind: 'expandable', id: 'exp', label: 'Move to category', items: [{ id: 'cat-1', label: 'Research', color: 'blue', onSelect: vi.fn() }] },
      { kind: 'color-row', id: 'col', label: 'Folder color', selectedColor: 'blue', onSelect: onColor },
    ], makeNode('button') as unknown as HTMLElement);
    const menu = body.querySelector('#tmto-context-menu')!;
    expect(menu.getAttribute('role')).toBe('menu');
    expect(menu.querySelectorAll('hr').filter((h) => h.getAttribute('aria-hidden') === 'true')).toHaveLength(1);
    expect(menu.querySelectorAll('button').some((b) => b.getAttribute('role') === 'menuitem')).toBe(true);
    expect(menu.querySelectorAll('button').find((b) => b.getAttribute('role') === 'menuitemcheckbox')?.getAttribute('aria-checked')).toBe('false');
    const toggle = menu.querySelector('.ctx-expand-toggle')!, list = menu.querySelector('.ctx-expand-list')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false'); expect(list.hidden).toBe(true);
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true'); expect(list.hidden).toBe(false);
    expect(menu.querySelectorAll('.ctx-color-dot')).toHaveLength(TAB_GROUP_COLORS.length);
    menu.querySelector('.ctx-color-reset')!.click();
    expect(onColor).toHaveBeenCalledWith(null);
    expect(ctrl.isOpen()).toBe(false);
  });

  it('supports ArrowDown, ArrowUp, Home, End, Enter activation, and Escape focus restoration', () => {
    const { doc, body, makeNode } = setupFakeDom();
    const trigger = makeNode('button'); body.append(trigger);
    const firstFn = vi.fn(), ctrl = createContextMenuController({ host: body as unknown as HTMLElement });
    ctrl.open({ x: 10, y: 10 }, [
      { kind: 'action', id: 'i1', label: 'First', onSelect: firstFn },
      { kind: 'action', id: 'i2', label: 'Second', onSelect: vi.fn() },
      { kind: 'action', id: 'i3', label: 'Third', onSelect: vi.fn() },
    ], trigger as unknown as HTMLElement);
    const items = body.querySelector('#tmto-context-menu')!.querySelectorAll('button');
    expect(doc.activeElement).toBe(items[0]);
    doc.dispatchDoc(makeEv('keydown', doc.activeElement, { key: 'ArrowDown' })); expect(doc.activeElement).toBe(items[1]);
    doc.dispatchDoc(makeEv('keydown', doc.activeElement, { key: 'End' })); expect(doc.activeElement).toBe(items[2]);
    doc.dispatchDoc(makeEv('keydown', doc.activeElement, { key: 'ArrowDown' })); expect(doc.activeElement).toBe(items[0]);
    doc.dispatchDoc(makeEv('keydown', doc.activeElement, { key: 'ArrowUp' })); expect(doc.activeElement).toBe(items[2]);
    doc.dispatchDoc(makeEv('keydown', doc.activeElement, { key: 'Home' })); expect(doc.activeElement).toBe(items[0]);
    doc.dispatchDoc(makeEv('keydown', doc.activeElement, { key: 'Enter' }));
    expect(firstFn).toHaveBeenCalledTimes(1); expect(ctrl.isOpen()).toBe(false);
    ctrl.open({ x: 10, y: 10 }, [{ kind: 'action', id: 'i3', label: 'Third', onSelect: vi.fn() }], trigger as unknown as HTMLElement);
    doc.dispatchDoc(makeEv('keydown', doc.activeElement, { key: 'Escape' }));
    expect(ctrl.isOpen()).toBe(false); expect(doc.activeElement).toBe(trigger); expect(trigger.focusCount).toBeGreaterThanOrEqual(1);
  });

  it('validates Edit bookmark dialog (rejects javascript:, accepts https:) and returns selected Move folderId', async () => {
    const { body } = setupFakeDom();
    const sendBg = vi.fn(async () => ({ ok: true })), deps = makeDeps({ menu: createContextMenuController({ host: body as unknown as HTMLElement }), sendBg });
    const entries = buildBookmarkItemMenuEntries({ chromeId: 'b1', parentId: '1', index: 0, title: 'Old', url: 'https://old.test' }, { x: 10, y: 10 }, null, deps);
    (entries.find((e) => e.kind === 'action' && e.id === 'bm-edit') as Extract<ContextMenuEntry, { kind: 'action' }>).onSelect();
    const inputs = body.querySelectorAll('input');
    inputs[0]!.value = 'Updated Name'; inputs[1]!.value = 'javascript:alert(1)';
    body.querySelector('form')!.dispatchEvent(makeEv('submit', body.querySelector('form')));
    await vi.waitFor(() => expect(body.querySelector('.ctx-error')!.hidden).toBe(false));
    expect(body.querySelector('.ctx-error')!.getAttribute('role')).toBe('alert');
    expect(deps.menu.isOpen()).toBe(true); expect(sendBg).not.toHaveBeenCalled();
    inputs[1]!.value = 'https://new.example/path';
    body.querySelector('form')!.dispatchEvent(makeEv('submit', body.querySelector('form')));
    await vi.waitFor(() => expect(deps.menu.isOpen()).toBe(false));
    expect(sendBg).toHaveBeenCalledWith({ type: 'tmto:updateBookmark', id: 'b1', title: 'Updated Name', url: 'https://new.example/path' });
    (entries.find((e) => e.kind === 'action' && e.id === 'bm-move-folder') as Extract<ContextMenuEntry, { kind: 'action' }>).onSelect();
    const opts = body.querySelectorAll('.ctx-folder-option');
    opts[1]!.click(); expect(opts[1]!.getAttribute('aria-selected')).toBe('true');
    body.querySelector('form')!.dispatchEvent(makeEv('submit', body.querySelector('form')));
    await vi.waitFor(() => expect(deps.menu.isOpen()).toBe(false));
    expect(sendBg).toHaveBeenCalledWith({ type: 'tmto:moveBookmark', id: 'b1', parentId: 'f-2', index: -1 });
  });
});

describe('Wave 7F Part 2: All 5 target type menu builders', () => {
  beforeEach(() => { setupFakeDom(); stubChrome(createBookmarksApi()); });
  const labelsOf = (entries: ContextMenuEntry[]) => entries.filter((e): e is Exclude<ContextMenuEntry, { kind: 'divider' }> => e.kind !== 'divider').map((e) => e.label);

  it('builds Live Tab Row entries with category filter and neutral launchpad guard', () => {
    const regular = buildLiveTabMenuEntries({ tabId: 10, categoryKey: 'research', subgroupId: null, index: 2 }, makeDeps());
    expect(labelsOf(regular)).toEqual([
      'New tab below', 'Reload', 'Duplicate', 'Pin tab', 'Mute tab', 'Move to category',
      'Always open github.com in Research', 'Bookmark tab', 'Close', 'Close other tabs in group',
    ]);
    const moveCat = regular.find((e) => e.kind === 'expandable') as Extract<ContextMenuEntry, { kind: 'expandable' }>;
    expect(moveCat.items.map((i) => i.label)).toEqual(['Research', 'Empty Live']);
    const launchpad = buildLiveTabMenuEntries({ tabId: 11, categoryKey: 'research', subgroupId: null, index: 0 }, makeDeps({
      getTabById: () => ({ id: 11, index: 0, pinned: true, mutedInfo: { muted: true }, url: 'https://mail.google.com/mail/u/0/' } as chrome.tabs.Tab),
    }));
    expect(labelsOf(launchpad)).toEqual(['New tab below', 'Reload', 'Duplicate', 'Unpin tab', 'Unmute tab', 'Move to category', 'Bookmark tab', 'Close', 'Close other tabs in group']);
  });

  it('builds Live Category & Subgroup Pill entries conditionally', () => {
    expect(labelsOf(buildLiveGroupMenuEntries({ kind: 'category', categoryKey: 'research', subgroupId: null, title: 'Research', tabCount: 3, expanded: true }, makeDeps())))
      .toEqual(['New tab in group', 'Collapse', 'Edit category...', 'Sync to Mobile (Chrome Group)', 'Split into Intents', 'Save and close group', 'Move group to new window', 'Close all tabs in group']);
    const synced = makeDeps({ getMobileGroupId: () => 42 });
    expect(labelsOf(buildLiveGroupMenuEntries({ kind: 'category', categoryKey: 'research', subgroupId: null, title: 'Research', tabCount: 2, expanded: false }, synced))).not.toContain('Split into Intents');
    expect(labelsOf(buildLiveGroupMenuEntries({ kind: 'subgroup', categoryKey: 'research', subgroupId: 'sub-1', title: 'PRs', tabCount: 4, expanded: false }, synced)))
      .toEqual(['New tab in group', 'Expand', 'Rename subgroup...', 'Ungroup from Chrome & Mobile', 'Dissolve subgroup up', 'Save and close group', 'Move group to new window', 'Close all tabs in group']);
  });

  it('builds Bookmark Item, Bookmark Folder, and Saved Bundle menu entries', () => {
    const { tabsApi, windowsApi } = stubChrome(createBookmarksApi()), deps = makeDeps();
    const bm = buildBookmarkItemMenuEntries({ chromeId: 'b1', parentId: '1', index: 0, title: 'Spec', url: 'https://example.com/spec' }, { x: 0, y: 0 }, null, deps);
    expect(labelsOf(bm)).toEqual(['Open in new tab', 'Open in background tab', 'Open in new window', 'Edit...', 'Copy URL', 'Move to folder...', 'Delete']);
    (bm[0] as Extract<ContextMenuEntry, { kind: 'action' }>).onSelect();
    expect(tabsApi.create).toHaveBeenCalledWith({ windowId: 1, url: 'https://example.com/spec', active: true });
    (bm[1] as Extract<ContextMenuEntry, { kind: 'action' }>).onSelect();
    expect(tabsApi.create).toHaveBeenCalledWith({ windowId: 1, url: 'https://example.com/spec', active: false });
    (bm[2] as Extract<ContextMenuEntry, { kind: 'action' }>).onSelect();
    expect(windowsApi.create).toHaveBeenCalledWith({ url: 'https://example.com/spec' });

    const folder = buildBookmarkFolderMenuEntries({ chromeFolderId: 'f1', title: 'Reading', pathKey: 'reading', bookmarkCount: 7 }, { x: 0, y: 0 }, null, deps);
    expect(labelsOf(folder)).toEqual(['Open all (7)', 'Open all in new window', 'Open all & Sync to Mobile', 'Rename...', 'New folder...', 'Add current tab here', 'Folder color', 'Protect from Reorganize', 'Delete folder']);
    expect(folder.find((e) => e.kind === 'color-row')).toBeTruthy();
    expect(folder.find((e) => e.kind === 'checkbox')?.checked).toBe(false);
    expect(labelsOf(buildSavedBundleMenuEntries({ folderId: 'sb-1', categoryKey: 'research', title: 'Saved Research' }, deps)))
      .toEqual(['Restore tabs', 'Restore in new window', 'Restore & Sync to Mobile', 'Delete saved group']);
  });
});

describe('Wave 7F Part 3: Native editable passthrough, delegated wiring & Undo toast', () => {
  it('passes through native editable targets, ignores section headers, handles Shift+F10/ContextMenu, and formats Undo toast', () => {
    const { body, makeNode } = setupFakeDom(); stubChrome(createBookmarksApi());
    const treeEl = makeNode('div'), bookmarksEl = makeNode('div');
    const tabRow = makeNode('div', 'tab-row', { 'data-tab-id': '10', 'data-category-key': 'research' });
    const input = makeNode('input'), textarea = makeNode('textarea'), select = makeNode('select');
    const contentEd = makeNode('div', '', { contenteditable: 'true' }), ceSpan = makeNode('span'); contentEd.append(ceSpan);
    const rename = makeNode('input', 'rename-input'); tabRow.append(input, textarea, select, contentEd, rename);
    const bmSec = makeNode('div', 'bm-section-header'), closedSec = makeNode('div', 'closed-windows-section');
    const bmFolder = makeNode('button', 'bm-folder-row', { 'data-chrome-folder-id': 'f1', 'data-folder-path-key': 'reading', 'data-bookmark-count': '2' });
    treeEl.append(tabRow); bookmarksEl.append(bmSec, closedSec, bmFolder); body.append(treeEl, bookmarksEl);
    const ctrl = createWave7fController({
      getData: () => ({ taxonomy: { categories: DEFAULT_CATEGORIES }, tree: { windows: { '1': { assignments: { '10': { categoryKey: 'research', subgroupId: null } } } } }, bookmarkRoots: [] }) as unknown as ReturnType<Wave7fWiringHost['getData']>,
      getWindowId: () => 1, getTabs: () => [{ id: 10, index: 0, windowId: 1, url: 'https://example.com', title: 'Ex' } as chrome.tabs.Tab],
      sendBg: vi.fn(async () => ({ ok: true })), showToast: vi.fn(), refreshPanel: vi.fn(async () => undefined),
      flushPendingBookmarksRender: vi.fn(), openSettingsCategory: vi.fn(), toggleGroupExpanded: vi.fn(),
      treeEl: treeEl as unknown as HTMLElement, bookmarksEl: bookmarksEl as unknown as HTMLElement,
    });
    for (const target of [input, textarea, select, ceSpan, rename, bmSec, closedSec]) {
      const ev = makeEv('contextmenu', target, { clientX: 25, clientY: 35 });
      target.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false); expect(ctrl.hasOpenContextMenu()).toBe(false);
    }
    const shiftF10 = makeEv('keydown', tabRow, { key: 'F10', shiftKey: true });
    tabRow.dispatchEvent(shiftF10);
    expect(shiftF10.defaultPrevented).toBe(true); expect(ctrl.hasOpenContextMenu()).toBe(true); ctrl.closeContextMenu();
    const ctxKey = makeEv('keydown', bmFolder, { key: 'ContextMenu' });
    bmFolder.dispatchEvent(ctxKey);
    expect(ctxKey.defaultPrevented).toBe(true); expect(ctrl.hasOpenContextMenu()).toBe(true);
    expect(ctrl.formatUndoToast({ isBookmarkAction: true, label: 'Deleted "Docs"', restoredCount: 1, restoredTabs: 1 })).toBe('Undid "Deleted "Docs"" (1 item)');
    expect(ctrl.formatUndoToast({ isBookmarkAction: true, label: 'Deleted folder "Sub"', restoredCount: 4, restoredTabs: 4 })).toBe('Undid "Deleted folder "Sub"" (4 items)');
    expect(ctrl.formatUndoToast({ isBookmarkAction: false, label: 'Closed Tab', restoredTabs: 2 })).toBe('Undid "Closed Tab" (2 tabs)');
    ctrl.dispose();
  });
});

describe('Wave 7F Part 4: Backend CRUD, subtree Undo, protected folders & message validation', () => {
  it('restores original title and url after updateBookmarkWithUndo + undoLastAction', async () => {
    const bmApi = createBookmarksApi([{ id: 'b1', title: 'Old Title', url: 'https://old.example.com', syncing: false }]);
    stubChrome(bmApi);
    expect((await updateBookmarkWithUndo('b1', { title: 'New Title', url: 'https://new.example.com' })).ok).toBe(true);
    expect((await bmApi.get('b1'))[0]).toMatchObject({ title: 'New Title', url: 'https://new.example.com' });
    expect((await undoLastAction()).isBookmarkAction).toBe(true);
    expect((await bmApi.get('b1'))[0]).toMatchObject({ title: 'Old Title', url: 'https://old.example.com' });
  });

  it('recreates deleted bookmark at original parentId, index, title, and url on undoLastAction', async () => {
    const bmApi = createBookmarksApi([
      { id: 'b0', title: 'Zero', url: 'https://0.test', syncing: false },
      { id: 'b1', title: 'Middle', url: 'https://middle.test', syncing: false },
      { id: 'b2', title: 'Last', url: 'https://2.test', syncing: false },
    ]);
    stubChrome(bmApi);
    expect((await deleteBookmarkWithUndo('b1')).ok).toBe(true);
    await undoLastAction();
    expect((await bmApi.getChildren('1')).map((c) => ({ title: c.title, url: c.url, parentId: c.parentId, index: c.index }))).toEqual([
      { title: 'Zero', url: 'https://0.test', parentId: '1', index: 0 },
      { title: 'Middle', url: 'https://middle.test', parentId: '1', index: 1 },
      { title: 'Last', url: 'https://2.test', parentId: '1', index: 2 },
    ]);
  });

  it('recreates entire nested bookmark folder subtree at original positions on undoLastAction', async () => {
    const bmApi = createBookmarksApi([
      { id: 'lead', title: 'Lead', url: 'https://lead.test', syncing: false },
      { id: 'f-root', title: 'Projects', syncing: false, children: [
        { id: 'b-top', title: 'Overview', url: 'https://proj.test/overview', syncing: false },
        { id: 'f-sub', title: 'Specs', syncing: false, children: [{ id: 'b-s1', title: 'Spec 1', url: 'https://proj.test/s1', syncing: false }, { id: 'b-s2', title: 'Spec 2', url: 'https://proj.test/s2', syncing: false }] },
      ] },
      { id: 'tail', title: 'Tail', url: 'https://tail.test', syncing: false },
    ]);
    stubChrome(bmApi);
    expect((await deleteBookmarkFolderWithUndo('f-root')).ok).toBe(true);
    await undoLastAction();
    const barKids = await bmApi.getChildren('1');
    expect(barKids.map((c) => c.title)).toEqual(['Lead', 'Projects', 'Tail']);
    const [restoredRoot] = await bmApi.getSubTree(barKids[1]!.id);
    expect(restoredRoot!.children?.map((c) => c.title)).toEqual(['Overview', 'Specs']);
    expect(restoredRoot!.children?.[1]?.children?.map((c) => ({ title: c.title, url: c.url }))).toEqual([
      { title: 'Spec 1', url: 'https://proj.test/s1' }, { title: 'Spec 2', url: 'https://proj.test/s2' },
    ]);
  });

  it('restores deleted Saved & Unloaded bundle items on undoLastAction and guards category folders', async () => {
    const bmApi = createBookmarksApi(); stubChrome(bmApi);
    const saved = await saveTabsAsBundle({ categoryLabel: 'Research', bundleTitle: 'Reading Sprint', tabs: [{ title: 'Paper A', url: 'https://arxiv.org/abs/1' }, { title: 'Paper B', url: 'https://arxiv.org/abs/2' }] });
    const tmtoSaved = (await bmApi.getChildren('2')).find((n) => n.title === 'TMTO Saved')!;
    const [catFolder] = await bmApi.getChildren(tmtoSaved.id);
    expect(await deleteSavedBundleWithUndo(tmtoSaved.id, 'research')).toMatchObject({ ok: false, error: expect.any(String) });
    expect(await deleteSavedBundleWithUndo(catFolder!.id, 'research')).toMatchObject({ ok: false, error: expect.any(String) });
    expect((await deleteSavedBundleWithUndo(saved.folderId, 'research')).ok).toBe(true);
    await expect(bmApi.get(saved.folderId)).rejects.toThrow();
    const undo = await undoLastAction();
    expect(undo.isBookmarkAction).toBe(true); expect(undo.restoredCount).toBe(3);
    const [restoredCat] = await bmApi.getChildren(tmtoSaved.id), [restoredBundle] = await bmApi.getChildren(restoredCat!.id);
    expect((await bmApi.getChildren(restoredBundle!.id)).map((i) => ({ title: i.title, url: i.url }))).toEqual([
      { title: 'Paper A', url: 'https://arxiv.org/abs/1' }, { title: 'Paper B', url: 'https://arxiv.org/abs/2' },
    ]);
  });

  it('skips protected folder subtrees in collectCandidatesFromRoots and indexLiveBookmarks', async () => {
    const bmApi = createBookmarksApi([
      { id: 'f-prot', title: 'Vault', syncing: false, children: [{ id: 'b-p1', title: 'Secret', url: 'https://secret.test', syncing: false }, { id: 'f-prot-sub', title: 'Nested', syncing: false, children: [{ id: 'b-p2', title: 'Deep', url: 'https://deep.test', syncing: false }] }] },
      { id: 'f-open', title: 'Public', syncing: false, children: [{ id: 'b-o1', title: 'Open', url: 'https://open.test', syncing: false }] },
    ]);
    stubChrome(bmApi);
    const keys = await toggleProtectedFolderKey('vault', true);
    expect(keys).toEqual(['vault']);
    const roots: ChromeBookmarkRoot[] = [{ kind: 'bookmarks-bar', id: '1', title: 'Bookmarks Bar', totalBookmarkCount: 3, children: [
      { kind: 'folder', id: 'f-prot', parentId: '1', title: 'Vault', directBookmarkCount: 1, totalBookmarkCount: 2, children: [{ kind: 'bookmark', id: 'b-p1', parentId: 'f-prot', title: 'Secret', url: 'https://secret.test' }, { kind: 'folder', id: 'f-prot-sub', parentId: 'f-prot', title: 'Nested', directBookmarkCount: 1, totalBookmarkCount: 1, children: [{ kind: 'bookmark', id: 'b-p2', parentId: 'f-prot-sub', title: 'Deep', url: 'https://deep.test' }] }] },
      { kind: 'folder', id: 'f-open', parentId: '1', title: 'Public', directBookmarkCount: 1, totalBookmarkCount: 1, children: [{ kind: 'bookmark', id: 'b-o1', parentId: 'f-open', title: 'Open', url: 'https://open.test' }] },
    ] }];
    const scope: BookmarkReorgScopeOptions = { drainLoose: false, mergeDuplicates: true, purposeSubfolders: false, renameExisting: false, includeBookmarksBar: true, includeMobile: false };
    expect(collectCandidatesFromRoots(roots, scope, keys).candidates.map((c) => c.bookmarkId)).toEqual(['b-o1']);
    const indexed = indexLiveBookmarks(await bmApi.getTree(), '2', new Set(['1']), '3', keys);
    expect(Array.from(indexed.liveBookmarks.keys())).toEqual(['b-o1']);
    expect(indexed.protectedFolderIds.has('f-prot') && indexed.protectedFolderIds.has('f-prot-sub')).toBe(true);
  });

  it('rejects malformed or invalid handleWave7fMessage requests cleanly with ok: false', async () => {
    stubChrome(createBookmarksApi());
    expect(await handleWave7fMessage({ type: 'tmto:unknown' })).toBeNull();
    for (const bad of [
      { type: 'tmto:moveBookmark', id: '', parentId: '1', index: 0 },
      { type: 'tmto:createBookmark', parentId: '1', title: 'Bad', url: 'javascript:alert(1)' },
      { type: 'tmto:updateBookmark', id: 'b1' },
      { type: 'tmto:deleteBookmark', id: '' },
      { type: 'tmto:deleteBookmarkFolder', folderId: '   ' },
      { type: 'tmto:deleteSavedBundle', folderId: 'sb-1', categoryKey: '' },
      { type: 'tmto:toggleProtectedFolder', pathKey: '', isProtected: true },
      { type: 'tmto:toggleProtectedFolder', pathKey: 'vault', isProtected: 'yes' },
      { type: 'tmto:openTabInTarget', windowId: 0, categoryKey: 'research', subgroupId: null },
      { type: 'tmto:openBookmarkFolderSyncMobile', folderId: 'f1', windowId: 1, targetCategoryKey: '' },
    ]) expect(await handleWave7fMessage(bad)).toMatchObject({ ok: false, error: expect.any(String) });
  });

  it('rejects moving or renaming a folder to reserved TMTO Saved directly under Other Bookmarks', async () => {
    const bmApi = createBookmarksApi([{ id: 'f-bar', title: 'TMTO Saved', syncing: false, children: [] }], [{ id: 'f-other', title: 'Misc', syncing: false, children: [] }]);
    stubChrome(bmApi);
    expect(await moveBookmarkWithUndo('f-bar', '2', 0)).toMatchObject({ ok: false, error: /reserved/i });
    expect(await updateBookmarkWithUndo('f-other', { title: 'TMTO Saved' })).toMatchObject({ ok: false, error: /reserved/i });
  });
});

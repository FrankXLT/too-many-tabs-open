import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bindBookmarkRootSectionDrop, bindDraggableBookmarkFolder, bindDraggableBookmarkLeaf,
  clearActiveBookmarkDrag, computeBookmarkDropZone, getActiveBookmarkDrag,
  isFolderDescendantOf, resolveDropParentAndIndex, type BookmarkDragCallbacks,
} from '../entrypoints/sidepanel/bookmarkDragDrop';
import {
  bindSpringLoadExpand, cancelActiveSpringExpand, SPRING_ARMING_CLASS, SPRING_EXPAND_DELAY_MS,
} from '../entrypoints/sidepanel/springLoadExpand';
import {
  clearActiveTreeDrag, setActiveTreeDrag, setTreeSpringExpandCallbacks, wireHeaderDropTarget,
} from '../entrypoints/sidepanel/treeDragDrop';
import { computeBookmarkMoveApiIndex, createBookmarkWithUndo, moveBookmarkWithUndo } from '../src/bookmarks/bookmarkUndoOps';
import { undoLastAction } from '../src/grouping/undoReopen';
import type { UndoSnapshot } from '../src/models/types';
import { peekUndoStack } from '../src/storage/localStore';
import { getVirtualTree, replaceVirtualTree, setCategoryCollapsed, setSubgroupCollapsed } from '../src/storage/virtualTreeStore';

type BNode = chrome.bookmarks.BookmarkTreeNode;
type Listener = (e: unknown) => void;

class StubEl {
  readonly classes = new Set<string>();
  readonly attrs: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly children: StubEl[] = [];
  readonly listeners = new Map<string, Listener[]>();
  parentElement: StubEl | null = null;
  nextElementSibling: StubEl | null = null;
  hidden = false; draggable = false; isConnected = true;
  rect = { top: 0, left: 0, right: 200, bottom: 40, width: 200, height: 40 };
  constructor(initClasses: string[] = [], attrs: Record<string, string> = {}) {
    for (const c of initClasses) this.classes.add(c);
    Object.assign(this.attrs, attrs);
  }
  readonly classList = {
    add: (...cs: string[]) => cs.forEach((c) => this.classes.add(c)),
    remove: (...cs: string[]) => cs.forEach((c) => this.classes.delete(c)),
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, force?: boolean) => ((force ?? !this.classes.has(c)) ? (this.classes.add(c), true) : (this.classes.delete(c), false)),
  };
  append(...kids: StubEl[]): void {
    for (const k of kids) { const p = this.children.at(-1); if (p) p.nextElementSibling = k; k.parentElement = this; this.children.push(k); }
  }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  getBoundingClientRect() { return this.rect; }
  contains(node: unknown): boolean { return node === this || this.children.some((c) => c.contains(node)); }
  private matches(sel: string): boolean {
    return sel.split(',').some((raw) => {
      const s = raw.trim();
      if (s.startsWith('.')) return this.classes.has(s.slice(1));
      const eq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(s);
      if (eq) return this.attrs[eq[1]!] === eq[2];
      const has = /^\[([^\]]+)\]$/.exec(s);
      return has ? has[1]! in this.attrs : false;
    });
  }
  closest(sel: string): StubEl | null { for (let c: StubEl | null = this; c; c = c.parentElement) if (c.matches(sel)) return c; return null; }
  querySelector(sel: string): StubEl | null {
    for (const c of this.children) { if (c.matches(sel)) return c; const hit = c.querySelector(sel); if (hit) return hit; }
    return null;
  }
  addEventListener(type: string, fn: Listener): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener(type: string, fn: Listener): void { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn)); }
  dispatch(type: string, ev: Record<string, unknown> = {}): void { for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev); }
}

class StubDocument {
  readonly listeners = new Map<string, Array<{ fn: Listener; capture: boolean }>>();
  addEventListener(type: string, fn: Listener, capture = false): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), { fn, capture: Boolean(capture) }]); }
  removeEventListener(type: string, fn: Listener, capture = false): void { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((e) => e.fn !== fn || e.capture !== Boolean(capture))); }
  dispatch(type: string, ev: Record<string, unknown> = {}): void { for (const e of [...(this.listeners.get(type) ?? [])]) e.fn(ev); }
  getElementById(): null { return null; }
  querySelector(): null { return null; }
  querySelectorAll(): StubEl[] { return []; }
}

function makeDragEvent(opts: { clientY?: number; clientX?: number; data?: Record<string, string>; types?: string[] } = {}) {
  const data = opts.data ?? {};
  return {
    clientX: opts.clientX ?? 10, clientY: opts.clientY ?? 20, relatedTarget: null, defaultPrevented: false,
    preventDefault: vi.fn(function (this: { defaultPrevented: boolean }) { this.defaultPrevented = true; }),
    stopPropagation: vi.fn(),
    dataTransfer: {
      types: opts.types ?? Object.keys(data), dropEffect: 'none', effectAllowed: 'none',
      getData: (k: string) => data[k] ?? '', setData: vi.fn((k: string, v: string) => { data[k] = v; }),
    },
  };
}

function makeMemoryArea() {
  const store = new Map<string, unknown>();
  return {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (keys == null) return Object.fromEntries([...store.entries()].map(([k, v]) => [k, structuredClone(v)]));
      const out: Record<string, unknown> = {};
      for (const k of Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys)) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
        else if (keys && typeof keys === 'object' && !Array.isArray(keys) && k in keys) out[k] = keys[k];
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => { for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v)); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k); }),
  };
}

const bFolder = (id: string, title: string, children: BNode[] = [], folderType?: BNode['folderType']): BNode =>
  ({ id, parentId: '0', title, folderType, children, syncing: false });
const bLeaf = (id: string, title: string, url: string): BNode => ({ id, parentId: '0', title, url, syncing: false });

function setupChromeEnv(topLevel: BNode[] = []) {
  const nodes = new Map<string, BNode>();
  let nextId = 800;
  const reindex = (p: BNode) => (p.children ?? []).forEach((c, i) => { c.parentId = p.id; c.index = i; });
  const indexTree = (n: BNode) => { nodes.set(n.id, n); reindex(n); (n.children ?? []).forEach(indexTree); };
  const clone = (n: BNode): BNode => ({ ...n, children: n.children ? n.children.map(clone) : undefined });
  const detach = (n: BNode) => { const p = n.parentId ? nodes.get(n.parentId) : undefined; if (p?.children) { p.children = p.children.filter((c) => c.id !== n.id); reindex(p); } };
  const getNode = (id: string) => { const n = nodes.get(id); if (!n) throw new Error(`Missing node ${id}`); return n; };
  indexTree({ id: '0', title: '', children: topLevel, syncing: false });

  const bookmarks = {
    getTree: vi.fn(async () => [clone(getNode('0'))]),
    get: vi.fn(async (ids: string | string[]) => (Array.isArray(ids) ? ids : [ids]).map((id) => clone(getNode(id)))),
    getChildren: vi.fn(async (id: string) => (getNode(id).children ?? []).map(clone)),
    create: vi.fn(async (d: chrome.bookmarks.CreateDetails) => {
      const pid = d.parentId ?? '2', p = getNode(pid);
      const node: BNode = { id: String(++nextId), parentId: pid, title: d.title ?? '', url: d.url, syncing: false, ...(d.url === undefined ? { children: [] } : {}) };
      const kids = (p.children ??= []);
      kids.splice(d.index !== undefined ? Math.max(0, Math.min(d.index, kids.length)) : kids.length, 0, node);
      reindex(p); nodes.set(node.id, node); return clone(node);
    }),
    move: vi.fn(async (id: string, dest: { parentId?: string; index?: number }) => {
      const node = getNode(id), oldParentId = node.parentId ?? '0', newParentId = dest.parentId ?? oldParentId;
      const oldIdx = Math.max(0, (getNode(oldParentId).children ?? []).indexOf(node));
      const target = getNode(newParentId), siblings = (target.children ??= []);
      let destIdx = Math.max(0, Math.min(dest.index ?? siblings.length, siblings.length));
      if (oldParentId === newParentId && destIdx > oldIdx) destIdx -= 1;
      detach(node); (target.children ??= []).splice(destIdx, 0, node);
      reindex(target); return clone(node);
    }),
    update: vi.fn(async (id: string, c: { title?: string; url?: string }) => {
      const n = getNode(id);
      if (c.title !== undefined) n.title = c.title;
      if (c.url !== undefined) n.url = c.url;
      return clone(n);
    }),
    remove: vi.fn(async (id: string) => { const n = getNode(id); detach(n); nodes.delete(id); }),
    removeTree: vi.fn(async (id: string) => {
      const walkDel = (n: BNode) => { [...(n.children ?? [])].forEach(walkDel); nodes.delete(n.id); };
      const n = getNode(id); detach(n); walkDel(n);
    }),
  } as unknown as typeof chrome.bookmarks;

  const [local, session, sync] = [makeMemoryArea(), makeMemoryArea(), makeMemoryArea()];
  vi.stubGlobal('chrome', { bookmarks, storage: { local, session, sync } });
  return { bookmarks, local, session };
}

const makeBookmarkCallbacks = (): BookmarkDragCallbacks => ({
  onMoveBookmark: vi.fn(), onCreateExternalBookmark: vi.fn(), onExpandSectionInPlace: vi.fn(), onExpandFolderInPlace: vi.fn(),
});
const makeTreeCallbacks = () => ({
  onToggleCategory: vi.fn(), onToggleSubgroup: vi.fn(), onFocusTab: vi.fn(), onCloseTab: vi.fn(), onMoveTab: vi.fn(),
  onCreateSubgroup: vi.fn(), onDissolveSubgroup: vi.fn(), onRenameSubgroup: vi.fn(), onReorderCategory: vi.fn(),
  onReorderSubgroup: vi.fn(), onCloseCategory: vi.fn(), onCloseSubgroup: vi.fn(), onSaveCloseCategory: vi.fn(),
  onSaveCloseSubgroup: vi.fn(), onSplitCategory: vi.fn(),
});
function makeCollapsedPill(secCls: string, hdrCls: string, togCls: string, bodyCls: string) {
  const sec = new StubEl([secCls, 'is-collapsed']), hdr = new StubEl([hdrCls, 'is-collapsed'], { 'aria-expanded': 'false' });
  const tog = new StubEl([togCls], { 'aria-expanded': 'false' }), body = new StubEl([bodyCls]);
  body.hidden = true; hdr.append(tog); sec.append(hdr, body);
  return { sec, hdr, tog, body };
}

describe('Wave 7F Part 1: Universal 500ms spring-loaded auto-expand', () => {
  let doc: StubDocument;
  beforeEach(() => { vi.useFakeTimers(); doc = new StubDocument(); vi.stubGlobal('document', doc); });
  afterEach(() => {
    cancelActiveSpringExpand(); clearActiveTreeDrag(); clearActiveBookmarkDrag();
    setTreeSpringExpandCallbacks({}); vi.useRealTimers(); vi.unstubAllGlobals();
  });

  it('uses 500ms delay, arms on dragenter/dragover, ignores continuous dragover resets, and expands once at 500ms', () => {
    expect(SPRING_EXPAND_DELAY_MS).toBe(500);
    for (const startEv of ['dragenter', 'dragover'] as const) {
      let collapsed = true;
      const onExpand = vi.fn(() => { collapsed = false; });
      const header = new StubEl(['group-header', 'is-collapsed']);
      const unbind = bindSpringLoadExpand(header as never, { isCollapsed: () => collapsed, canAcceptDrag: () => true, onExpand });
      header.dispatch(startEv, makeDragEvent());
      expect(header.classes.has(SPRING_ARMING_CLASS)).toBe(true);
      vi.advanceTimersByTime(250);
      header.dispatch('dragover', makeDragEvent());
      vi.advanceTimersByTime(249);
      expect(onExpand).not.toHaveBeenCalled();
      expect(header.classes.has(SPRING_ARMING_CLASS)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(onExpand).toHaveBeenCalledTimes(1);
      expect(header.classes.has(SPRING_ARMING_CLASS)).toBe(false);
      unbind();
    }
  });

  it('cancels arming on dragleave, capture-phase Escape, drop, dragend, and disconnected headers', () => {
    const cancelers = [
      (h: StubEl) => h.dispatch('dragleave', makeDragEvent({ clientX: 999, clientY: 999 })),
      () => {
        expect(doc.listeners.get('keydown')?.some((e) => e.capture)).toBe(true);
        const ev = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
        doc.dispatch('keydown', ev);
        expect(ev.preventDefault).toHaveBeenCalledTimes(1);
        expect(ev.stopPropagation).toHaveBeenCalledTimes(1);
      },
      (h: StubEl) => h.dispatch('drop', makeDragEvent()),
      (h: StubEl) => h.dispatch('dragend', makeDragEvent()),
    ];
    for (const cancel of cancelers) {
      const onExpand = vi.fn(), header = new StubEl(['is-collapsed']);
      const unbind = bindSpringLoadExpand(header as never, { isCollapsed: () => true, canAcceptDrag: () => true, onExpand });
      header.dispatch('dragenter', makeDragEvent());
      expect(header.classes.has(SPRING_ARMING_CLASS)).toBe(true);
      vi.advanceTimersByTime(300);
      cancel(header);
      expect(header.classes.has(SPRING_ARMING_CLASS)).toBe(false);
      vi.advanceTimersByTime(500);
      expect(onExpand).not.toHaveBeenCalled();
      unbind();
    }
    const onDiscExpand = vi.fn(), discHeader = new StubEl(['is-collapsed']);
    const unbindDisc = bindSpringLoadExpand(discHeader as never, { isCollapsed: () => true, canAcceptDrag: () => true, onExpand: onDiscExpand });
    discHeader.dispatch('dragenter', makeDragEvent());
    discHeader.isConnected = false;
    vi.advanceTimersByTime(SPRING_EXPAND_DELAY_MS);
    expect(onDiscExpand).not.toHaveBeenCalled();
    unbindDisc();
  });

  it('disarms Header A when switching drag hover to collapsed Header B', () => {
    const expandA = vi.fn(), expandB = vi.fn(), headerA = new StubEl(['is-collapsed']), headerB = new StubEl(['is-collapsed']);
    const uA = bindSpringLoadExpand(headerA as never, { isCollapsed: () => true, canAcceptDrag: () => true, onExpand: expandA });
    const uB = bindSpringLoadExpand(headerB as never, { isCollapsed: () => true, canAcceptDrag: () => true, onExpand: expandB });
    headerA.dispatch('dragenter', makeDragEvent());
    expect(headerA.classes.has(SPRING_ARMING_CLASS)).toBe(true);
    vi.advanceTimersByTime(300);
    headerB.dispatch('dragenter', makeDragEvent());
    expect(headerA.classes.has(SPRING_ARMING_CLASS)).toBe(false);
    expect(headerB.classes.has(SPRING_ARMING_CLASS)).toBe(true);
    vi.advanceTimersByTime(500);
    expect(expandA).not.toHaveBeenCalled();
    expect(expandB).toHaveBeenCalledTimes(1);
    expect(headerB.classes.has(SPRING_ARMING_CLASS)).toBe(false);
    uA(); uB();
  });

  it('spring-expands collapsed Live Tabs Category and Subgroup pills in place and fires callbacks', () => {
    const onExpandCategory = vi.fn(), onExpandSubgroup = vi.fn();
    setTreeSpringExpandCallbacks({ onExpandCategory, onExpandSubgroup });
    setActiveTreeDrag({ kind: 'tab', tabId: 10, index: 0, categoryKey: 'other', subgroupId: null });

    const cat = makeCollapsedPill('group-section', 'group-header', 'group-toggle', 'group-body');
    wireHeaderDropTarget(cat.hdr as never, 'work', null, makeTreeCallbacks() as never);
    cat.hdr.dispatch('dragenter', makeDragEvent());
    vi.advanceTimersByTime(SPRING_EXPAND_DELAY_MS);
    expect([cat.hdr.classes.has('is-collapsed'), cat.sec.classes.has('is-collapsed'), cat.body.hidden]).toEqual([false, false, false]);
    expect([cat.hdr.getAttribute('aria-expanded'), cat.tog.getAttribute('aria-expanded')]).toEqual(['true', 'true']);
    expect(onExpandCategory).toHaveBeenCalledWith('work');

    const sub = makeCollapsedPill('subgroup', 'subgroup-header', 'subgroup-toggle', 'subgroup-body');
    wireHeaderDropTarget(sub.hdr as never, 'work', 'sub-42', makeTreeCallbacks() as never);
    sub.hdr.dispatch('dragover', makeDragEvent());
    vi.advanceTimersByTime(SPRING_EXPAND_DELAY_MS);
    expect([sub.hdr.classes.has('is-collapsed'), sub.sec.classes.has('is-collapsed'), sub.body.hidden]).toEqual([false, false, false]);
    expect(sub.hdr.getAttribute('aria-expanded')).toBe('true');
    expect(onExpandSubgroup).toHaveBeenCalledWith('sub-42');
  });

  it('spring-expands collapsed Bookmarks section headers (mobile & saved) and folders without clearing active drag', () => {
    const cb = makeBookmarkCallbacks(), dragSrc = new StubEl();
    bindDraggableBookmarkLeaf(dragSrc as never, { chromeId: 'b1', parentId: '1', index: 0, title: 'Doc' }, cb);
    dragSrc.dispatch('dragstart', makeDragEvent());

    const mobileHdr = new StubEl(['bm-section-header', 'is-collapsed'], { 'aria-expanded': 'false' });
    const savedHdr = new StubEl(['bm-section-header', 'is-collapsed'], { 'aria-expanded': 'false' });
    const folderEl = new StubEl(['bm-folder']), folderHdr = new StubEl(['bm-folder-row', 'is-collapsed'], { 'aria-expanded': 'false' });
    folderEl.append(folderHdr);

    const u1 = bindBookmarkRootSectionDrop(mobileHdr as never, { sectionKey: 'mobile', chromeRootId: '3', childCount: 1 }, cb);
    const u2 = bindBookmarkRootSectionDrop(savedHdr as never, { sectionKey: 'saved', childCount: 2 }, cb);
    const u3 = bindDraggableBookmarkFolder(folderHdr as never, folderEl as never, { chromeId: 'f9', uiFolderId: 'other:f9', parentId: '2', index: 0, title: 'Reading', childCount: 3 }, cb);

    mobileHdr.dispatch('dragenter', makeDragEvent());
    vi.advanceTimersByTime(SPRING_EXPAND_DELAY_MS);
    expect(cb.onExpandSectionInPlace).toHaveBeenCalledWith('mobile');
    savedHdr.dispatch('dragenter', makeDragEvent());
    vi.advanceTimersByTime(SPRING_EXPAND_DELAY_MS);
    expect(cb.onExpandSectionInPlace).toHaveBeenCalledWith('saved');
    folderHdr.dispatch('dragenter', makeDragEvent());
    vi.advanceTimersByTime(SPRING_EXPAND_DELAY_MS);
    expect(cb.onExpandFolderInPlace).toHaveBeenCalledWith('other:f9');
    expect(getActiveBookmarkDrag()?.chromeId).toBe('b1');
    u1(); u2(); u3();
  });

  it('keeps virtualTreeStore setCategoryCollapsed and setSubgroupCollapsed idempotent without toggling back closed', async () => {
    const { session } = setupChromeEnv();
    await replaceVirtualTree({
      schemaVersion: 1, detachedTabIds: [],
      windows: {
        '1': {
          windowId: 1, collapsedCategories: ['work'], assignments: {}, updatedAt: '2026-01-01T00:00:00.000Z',
          subgroups: { 'sub-1': { subgroupId: 'sub-1', parentCategoryKey: 'work', title: 'Specs', collapsed: true, createdAt: '2026-01-01T00:00:00.000Z', origin: 'user' } },
        },
      },
    });
    session.set.mockClear();
    expect(await setCategoryCollapsed(1, 'work', false)).toBe(false);
    expect(await setCategoryCollapsed(1, 'work', false)).toBe(false);
    expect(await setSubgroupCollapsed(1, 'sub-1', false)).toBe(false);
    expect(await setSubgroupCollapsed(1, 'sub-1', false)).toBe(false);
    const tree = await getVirtualTree();
    expect(tree.windows['1']?.collapsedCategories).toEqual([]);
    expect(tree.windows['1']?.subgroups['sub-1']?.collapsed).toBe(false);
    expect(session.set).toHaveBeenCalledTimes(2);
  });
});

describe('Wave 7F Part 2: Bookmark & Folder Drag-and-Drop + 5-Step Undo', () => {
  beforeEach(() => vi.stubGlobal('document', new StubDocument()));
  afterEach(() => { cancelActiveSpringExpand(); clearActiveTreeDrag(); clearActiveBookmarkDrag(); vi.unstubAllGlobals(); });

  it('computes leaf (50/50), folder (25/50/25), and root-section (inside) drop zones', () => {
    const rect = { top: 100, height: 40 };
    expect(computeBookmarkDropZone(119, rect, 'leaf')).toBe('before');
    expect(computeBookmarkDropZone(120, rect, 'leaf')).toBe('after');
    expect(computeBookmarkDropZone(109, rect, 'folder')).toBe('before');
    expect(computeBookmarkDropZone(110, rect, 'folder')).toBe('inside');
    expect(computeBookmarkDropZone(130, rect, 'folder')).toBe('inside');
    expect(computeBookmarkDropZone(131, rect, 'folder')).toBe('after');
    expect(computeBookmarkDropZone(101, rect, 'root-section')).toBe('inside');
    expect(computeBookmarkDropZone(139, rect, 'root-section')).toBe('inside');
  });

  it('detects folder self/descendant cycles while allowing sibling and ancestor targets', () => {
    const parentF = new StubEl(['bm-folder'], { 'data-chrome-folder-id': 'f1' });
    const childF = new StubEl(['bm-folder'], { 'data-chrome-folder-id': 'f2' }), childHdr = new StubEl(['bm-folder-row']);
    const sibF = new StubEl(['bm-folder'], { 'data-chrome-folder-id': 'f3' }), root = new StubEl(['bm-section'], { 'data-chrome-root-id': '1' });
    childF.append(childHdr); parentF.append(childF); root.append(parentF, sibF);
    expect(isFolderDescendantOf('f1', parentF as never, 'f1')).toBe(true);
    expect(isFolderDescendantOf('f1', childHdr as never, 'f2')).toBe(true);
    expect(isFolderDescendantOf('f1', sibF as never, 'f3')).toBe(false);
    expect(isFolderDescendantOf('f1', root as never, '1')).toBe(false);
  });

  it('resolves drop parentId and index for before, inside (count and -1 sentinel), and after', () => {
    expect(resolveDropParentAndIndex('before', { kind: 'leaf', chromeId: 'b2', parentId: '1', index: 2 })).toEqual({ parentId: '1', index: 2 });
    expect(resolveDropParentAndIndex('after', { kind: 'leaf', chromeId: 'b2', parentId: '1', index: 2 })).toEqual({ parentId: '1', index: 3 });
    expect(resolveDropParentAndIndex('inside', { kind: 'folder', chromeId: 'f1', parentId: '1', index: 0, childCount: 4 })).toEqual({ parentId: 'f1', index: 4 });
    expect(resolveDropParentAndIndex('inside', { kind: 'folder', chromeId: 'f1', parentId: '1', index: 0 })).toEqual({ parentId: 'f1', index: -1 });
  });

  it('rejects drops in .closed-windows-section and [data-section="saved"] and keeps root header non-draggable yet droppable', () => {
    const cb = makeBookmarkCallbacks(), srcLeaf = new StubEl();
    bindDraggableBookmarkLeaf(srcLeaf as never, { chromeId: 'b1', parentId: '1', index: 0, title: 'Src' }, cb);
    srcLeaf.dispatch('dragstart', makeDragEvent());

    const closedWrap = new StubEl(['closed-windows-section']), closedLeaf = new StubEl();
    closedWrap.append(closedLeaf);
    bindDraggableBookmarkLeaf(closedLeaf as never, { chromeId: 'c1', parentId: 's1', index: 0, title: 'Closed' }, cb);
    const closedOver = makeDragEvent({ clientY: 5 });
    closedLeaf.dispatch('dragover', closedOver);
    closedLeaf.dispatch('drop', makeDragEvent({ clientY: 5 }));
    expect(closedOver.defaultPrevented).toBe(false);

    const savedWrap = new StubEl(['bm-section'], { 'data-section': 'saved' }), savedF = new StubEl(['bm-folder']), savedHdr = new StubEl(['bm-folder-row']);
    savedF.append(savedHdr); savedWrap.append(savedF);
    bindDraggableBookmarkFolder(savedHdr as never, savedF as never, { chromeId: 'sf1', uiFolderId: 'saved:sf1', parentId: 's1', index: 0, title: 'Bundle' }, cb);
    savedHdr.dispatch('drop', makeDragEvent({ clientY: 20 }));
    expect(cb.onMoveBookmark).not.toHaveBeenCalled();

    const mobileHdr = new StubEl(['bm-section-header'], { 'aria-expanded': 'true' });
    bindBookmarkRootSectionDrop(mobileHdr as never, { sectionKey: 'mobile', chromeRootId: '3', childCount: 2 }, cb);
    expect(mobileHdr.draggable).toBe(false);
    expect(mobileHdr.getAttribute('draggable')).toBeNull();
    mobileHdr.dispatch('drop', makeDragEvent({ clientY: 15 }));
    expect(cb.onMoveBookmark).toHaveBeenCalledWith('b1', '3', 2);
    srcLeaf.dispatch('dragstart', makeDragEvent());
    const doc = document as unknown as StubDocument, esc = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(doc.listeners.get('keydown')?.some((e) => e.capture)).toBe(true);
    doc.dispatch('keydown', esc);
    expect([esc.preventDefault.mock.calls.length, esc.stopPropagation.mock.calls.length, getActiveBookmarkDrag()]).toEqual([1, 1, null]);
  });

  it('handles external HTTP(S) drops (text/uri-list & text/plain) at drop slot and rejects javascript: URLs', () => {
    const cb = makeBookmarkCallbacks(), row = new StubEl();
    row.rect = { top: 100, left: 0, right: 200, bottom: 140, width: 200, height: 40 };
    bindDraggableBookmarkLeaf(row as never, { chromeId: 'b2', parentId: '1', index: 1, title: 'Target' }, cb);

    row.dispatch('drop', makeDragEvent({ clientY: 135, data: { 'text/uri-list': 'https://docs.example.com/guide' } }));
    expect(cb.onCreateExternalBookmark).toHaveBeenNthCalledWith(1, { url: 'https://docs.example.com/guide' }, '1', 2);
    row.dispatch('drop', makeDragEvent({ clientY: 105, data: { 'text/plain': 'http://localhost:3000/app' } }));
    expect(cb.onCreateExternalBookmark).toHaveBeenNthCalledWith(2, { url: 'http://localhost:3000/app' }, '1', 1);

    const jsDrop = makeDragEvent({ clientY: 105, data: { 'text/uri-list': 'javascript:alert(1)' } });
    row.dispatch('drop', jsDrop);
    expect(jsDrop.defaultPrevented).toBe(true);
    expect(cb.onCreateExternalBookmark).toHaveBeenCalledTimes(2);
  });

  it('adjusts same-parent downward moves accurately, records moveMeta, and restores exact parent/index on Undo', async () => {
    expect([computeBookmarkMoveApiIndex(0, 3, true, 4), computeBookmarkMoveApiIndex(0, 2, true, 3, true), computeBookmarkMoveApiIndex(2, 0, true, 4), computeBookmarkMoveApiIndex(0, 2, false, 4)]).toEqual([2, 2, 0, 2]);
    const { bookmarks } = setupChromeEnv([
      bFolder('1', 'Bookmarks Bar', [bLeaf('b1', 'One', 'https://1.test'), bLeaf('b2', 'Two', 'https://2.test'), bLeaf('b3', 'Three', 'https://3.test'), bLeaf('b4', 'Four', 'https://4.test')], 'bookmarks-bar'),
      bFolder('2', 'Other Bookmarks', [], 'other'),
      bFolder('3', 'Mobile Bookmarks', [bLeaf('a', 'A', 'https://a.test'), bLeaf('b', 'B', 'https://b.test'), bLeaf('c', 'C', 'https://c.test')], 'mobile'),
    ]);
    const ids = async (rootIdx: number) => (await bookmarks.getTree())[0]!.children![rootIdx]!.children!.map((c) => c.id);
    const res = await moveBookmarkWithUndo('b1', '1', 3);
    expect(res).toMatchObject({ ok: true, bookmarkId: 'b1', folderId: '1', index: 2, undoAvailable: true });
    expect(await ids(0)).toEqual(['b2', 'b3', 'b1', 'b4']);
    expect(((await peekUndoStack()).at(-1) as UndoSnapshot).bookmarkUndo?.moveMeta).toEqual({
      bookmarkId: 'b1', previousParentId: '1', previousIndex: 0, newParentId: '1', newIndex: 2, title: 'One',
    });
    await undoLastAction(); expect(await ids(0)).toEqual(['b1', 'b2', 'b3', 'b4']);

    expect(await moveBookmarkWithUndo('a', '3', 2)).toMatchObject({ ok: true, index: 1 });
    expect(bookmarks.move).toHaveBeenLastCalledWith('a', { parentId: '3', index: 2 });
    expect(await ids(2)).toEqual(['b', 'a', 'c']);
    await undoLastAction(); expect(await ids(2)).toEqual(['a', 'b', 'c']);

    await moveBookmarkWithUndo('c', '3', 0); expect(await ids(2)).toEqual(['c', 'a', 'b']);
    await undoLastAction();
    expect(bookmarks.move).toHaveBeenLastCalledWith('c', { parentId: '3', index: 3 });
    expect(await ids(2)).toEqual(['a', 'b', 'c']);

    await moveBookmarkWithUndo('b2', '2', 0); expect(await ids(1)).toEqual(['b2']);
    await undoLastAction(); expect(await ids(0)).toEqual(['b1', 'b2', 'b3', 'b4']);
  });

  it('removes newly created external/tab bookmark via createdBookmarkIds on Undo and blocks folder cycles', async () => {
    const { bookmarks } = setupChromeEnv([
      bFolder('1', 'Bookmarks Bar', [bFolder('f1', 'Parent', [bFolder('f2', 'Child', [bLeaf('b1', 'Item', 'https://item.test')])])], 'bookmarks-bar'),
      bFolder('2', 'Other Bookmarks', [], 'other'), bFolder('3', 'Mobile Bookmarks', [], 'mobile'),
    ]);
    const created = await createBookmarkWithUndo('1', 'Dropped Link', 'https://dropped.test/page', 1);
    expect(created).toMatchObject({ ok: true, folderId: '1', index: 1, undoAvailable: true });
    expect((await peekUndoStack()).at(-1)?.bookmarkUndo?.createdBookmarkIds).toEqual([created.bookmarkId]);

    await undoLastAction();
    expect((await bookmarks.getTree())[0]!.children![0]!.children!.map((c) => c.id)).toEqual(['f1']);

    expect((await moveBookmarkWithUndo('f1', 'f1', 0)).ok).toBe(false);
    const cycleRes = await moveBookmarkWithUndo('f1', 'f2', 0);
    expect(cycleRes.ok).toBe(false);
    expect(cycleRes.error).toMatch(/descendant|itself/i);
    expect(await peekUndoStack()).toEqual([]);
  });
});

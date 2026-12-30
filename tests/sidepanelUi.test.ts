import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatRelativeTime, splitActivityMessage, type TreeCallbacks } from '../entrypoints/sidepanel/panelState';
import {
  clearActiveTreeDrag, computeReorderedKeys, computeSubgroupDropIndex, getActiveTreeDrag,
  isPointerBeforeMidpoint, setActiveTreeDrag, wireCategoryDrag, wireHeaderDropTarget,
  wireSubgroupDrag, wireTabDragEvents,
} from '../entrypoints/sidepanel/treeDragDrop';
import { bindExpandingSearch } from '../entrypoints/sidepanel/main';
import type { PanelTabItem } from '../src/models/types';

class FakeClassList {
  private readonly items = new Set<string>();
  add(...tokens: string[]): void { for (const t of tokens) this.items.add(t); }
  remove(...tokens: string[]): void { for (const t of tokens) this.items.delete(t); }
  contains(token: string): boolean { return this.items.has(token); }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.items.has(token);
    if (next) this.items.add(token); else this.items.delete(token);
    return next;
  }
}

class FakeElement {
  readonly classList = new FakeClassList();
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly tagName: string;
  parent: FakeElement | null = null;
  draggable = false;
  rect = { top: 0, height: 40 };
  private readonly listeners = new Map<string, Array<(e: FakeDragEvent) => void>>();

  constructor(tag: string, classes: string[] = []) {
    this.tagName = tag.toUpperCase();
    this.classList.add(...classes);
  }

  append(...nodes: FakeElement[]): void {
    for (const n of nodes) { n.parent = this; this.children.push(n); }
  }

  getBoundingClientRect(): { top: number; height: number } { return this.rect; }

  contains(other: unknown): boolean {
    for (let cur = other instanceof FakeElement ? other : null; cur; cur = cur.parent) {
      if (cur === this) return true;
    }
    return false;
  }

  matches(selector: string): boolean {
    return selector.split(',').some((p) => {
      const sel = p.trim();
      if (!sel) return false;
      if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
      if (sel.startsWith('[') && sel.endsWith(']')) {
        const camel = sel.slice(1, -1).replace(/^data-/, '').replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
        return camel in this.dataset;
      }
      const dot = sel.indexOf('.');
      if (dot > 0) return this.tagName === sel.slice(0, dot).toUpperCase() && this.classList.contains(sel.slice(dot + 1));
      return this.tagName === sel.toUpperCase();
    });
  }

  closest(selector: string): FakeElement | null {
    for (let cur: FakeElement | null = this; cur; cur = cur.parent) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeElement): void => {
      for (const c of n.children) { if (c.matches(selector)) out.push(c); walk(c); }
    };
    walk(this);
    return out;
  }

  addEventListener(type: string, fn: (e: FakeDragEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatchEvent(ev: FakeDragEvent): void {
    if (!ev.target) ev.target = this;
    for (let cur: FakeElement | null = this; cur && !ev.propagationStopped; cur = cur.parent) {
      for (const fn of cur.listeners.get(ev.type) ?? []) fn(ev);
    }
  }
}

class FakeDragEvent {
  defaultPrevented = false;
  propagationStopped = false;
  target: FakeElement | null = null;
  relatedTarget: FakeElement | null = null;
  clientY = 0;
  readonly data = new Map<string, string>();
  readonly dataTransfer = {
    effectAllowed: 'none', dropEffect: 'none',
    setData: (type: string, val: string): void => { this.data.set(type, val); },
  };
  constructor(readonly type: string, init: { clientY?: number; target?: FakeElement } = {}) {
    if (init.clientY !== undefined) this.clientY = init.clientY;
    if (init.target) this.target = init.target;
  }
  preventDefault(): void { this.defaultPrevented = true; }
  stopPropagation(): void { this.propagationStopped = true; }
}

const makeTab = (tabId: number, index: number): PanelTabItem => ({
  tabId, windowId: 1, index, title: `Tab ${tabId}`, url: `https://example.com/${tabId}`,
  active: false, audible: false, muted: false, pinned: false, protected: false,
});

const makeTreeCallbacks = (): TreeCallbacks => ({
  onFocusTab: vi.fn(), onCloseTab: vi.fn(), onToggleMute: vi.fn(),
  onToggleCategory: vi.fn(), onToggleSubgroup: vi.fn(), onSplitCategory: vi.fn(),
  onSaveCloseCategory: vi.fn(), onCloseCategory: vi.fn(), onDissolveSubgroup: vi.fn(),
  onSaveCloseSubgroup: vi.fn(), onCloseSubgroup: vi.fn(), onRenameSubgroup: vi.fn(),
  onMoveTab: vi.fn(), onReorderCategories: vi.fn(), onReorderSubgroup: vi.fn(),
  onTogglePinDomain: vi.fn(), onToggleMobileGroup: vi.fn(),
});

describe('treeDragDrop pure helpers', () => {
  afterEach(() => { clearActiveTreeDrag(); });

  it('evaluates isPointerBeforeMidpoint across upper half, midpoint, lower half, and zero height', () => {
    const rect = { top: 100, height: 40 };
    expect(isPointerBeforeMidpoint(100, rect)).toBe(true);
    expect(isPointerBeforeMidpoint(119, rect)).toBe(true);
    expect(isPointerBeforeMidpoint(120, rect)).toBe(false);
    expect(isPointerBeforeMidpoint(135, rect)).toBe(false);
    expect(isPointerBeforeMidpoint(49, { top: 50, height: 0 })).toBe(true);
    expect(isPointerBeforeMidpoint(50, { top: 50, height: 0 })).toBe(false);
    expect(isPointerBeforeMidpoint(51, { top: 50, height: 0 })).toBe(false);
  });

  it('computes reordered keys for move down/up and returns null on no-op, unknown, or identical keys', () => {
    const keys = ['a', 'b', 'c', 'd'];
    expect(computeReorderedKeys(keys, 'a', 'c', true)).toEqual(['b', 'a', 'c', 'd']);
    expect(computeReorderedKeys(keys, 'a', 'c', false)).toEqual(['b', 'c', 'a', 'd']);
    expect(computeReorderedKeys(keys, 'd', 'b', true)).toEqual(['a', 'd', 'b', 'c']);
    expect(computeReorderedKeys(keys, 'd', 'b', false)).toEqual(['a', 'b', 'd', 'c']);
    expect(computeReorderedKeys(keys, 'a', 'b', true)).toBeNull();
    expect(computeReorderedKeys(keys, 'b', 'a', false)).toBeNull();
    expect(computeReorderedKeys(keys, 'b', 'b', true)).toBeNull();
    expect(computeReorderedKeys(keys, 'missing', 'b', true)).toBeNull();
    expect(computeReorderedKeys(keys, 'a', 'missing', false)).toBeNull();
    expect(computeReorderedKeys(keys, '', 'b', true)).toBeNull();
  });

  it('computes subgroup drop indices for intra-category, cross-category, clamped bounds, and self-drop', () => {
    expect(computeSubgroupDropIndex(['s1', 's2', 's3'], 's1', 's3', true)).toBe(1);
    expect(computeSubgroupDropIndex(['s1', 's2', 's3'], 's1', 's3', false)).toBe(2);
    expect(computeSubgroupDropIndex(['s1', 's2', 's3'], 's3', 's1', true)).toBe(0);
    expect(computeSubgroupDropIndex(['s1', 's2', 's3'], 's3', 's1', false)).toBe(1);
    expect(computeSubgroupDropIndex(['t1', 't2'], 'other', 't1', true)).toBe(0);
    expect(computeSubgroupDropIndex(['t1', 't2'], 'other', 't2', true)).toBe(1);
    expect(computeSubgroupDropIndex(['t1', 't2'], 'other', 't2', false)).toBe(2);
    expect(computeSubgroupDropIndex(['t1', 't2'], 'other', 'missing', true)).toBe(2);
    expect(computeSubgroupDropIndex([], 'other', 'missing', false)).toBe(0);
    expect(computeSubgroupDropIndex(['s1', 's2', 's3'], 's2', 's2', true)).toBe(1);
    expect(computeSubgroupDropIndex(['s1'], 's1', 's1', false)).toBe(0);
  });

  it('manages active tree drag state via get/set/clear', () => {
    expect(getActiveTreeDrag()).toBeNull();
    const drag = { kind: 'subgroup' as const, subgroupId: 'sg-1', categoryKey: 'work' };
    setActiveTreeDrag(drag);
    expect(getActiveTreeDrag()).toEqual(drag);
    setActiveTreeDrag(null);
    expect(getActiveTreeDrag()).toBeNull();
    setActiveTreeDrag({ kind: 'category', categoryKey: 'work' });
    clearActiveTreeDrag();
    expect(getActiveTreeDrag()).toBeNull();
  });
});

describe('panelState activity & formatting helpers', () => {
  it('formats relative time across invalid, future, seconds, minutes, hours, days, and >= 7d', () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);
    const isoAt = (deltaMs: number): string => new Date(now - deltaMs).toISOString();

    expect(formatRelativeTime('', now)).toBe('');
    expect(formatRelativeTime('not-a-timestamp', now)).toBe('');
    expect(formatRelativeTime(isoAt(-15_000), now)).toBe('Just now');
    expect(formatRelativeTime(isoAt(0), now)).toBe('Just now');
    expect(formatRelativeTime(isoAt(44_000), now)).toBe('Just now');
    expect(formatRelativeTime(isoAt(45_000), now)).toBe('1m ago');
    expect(formatRelativeTime(isoAt(3 * 60_000), now)).toBe('3m ago');
    expect(formatRelativeTime(isoAt(2 * 3_600_000), now)).toBe('2h ago');
    expect(formatRelativeTime(isoAt(4 * 86_400_000), now)).toBe('4d ago');

    const tenDaysIso = isoAt(10 * 86_400_000);
    expect(formatRelativeTime(tenDaysIso, now)).toBe(
      new Date(tenDaysIso).toLocaleDateString([], { month: 'short', day: 'numeric' }),
    );
  });

  it('splits activity messages on em-dash, colon, and paren while stripping legacy timestamps', () => {
    expect(splitActivityMessage('[12:34:56 PM] Organized window — 8 tabs grouped')).toEqual({ summary: 'Organized window', detail: '8 tabs grouped' });
    expect(splitActivityMessage('[9:05] Sync error: Token expired')).toEqual({ summary: 'Sync error', detail: 'Token expired' });
    expect(splitActivityMessage('Saved Work bundle (12 tabs)')).toEqual({ summary: 'Saved Work bundle', detail: '12 tabs' });
    expect(splitActivityMessage('Moved tab: GitHub (Work)')).toEqual({ summary: 'Moved tab', detail: 'GitHub (Work)' });
    expect(splitActivityMessage('[01:02:03] Idle')).toEqual({ summary: 'Idle', detail: '' });
  });
});

describe('Side Panel Variant A1 HTML/CSS structural contracts', () => {
  const rootDir = resolve(__dirname, '..');
  const html = readFileSync(resolve(rootDir, 'entrypoints/sidepanel/index.html'), 'utf8');
  const css = readFileSync(resolve(rootDir, 'entrypoints/sidepanel/styles.css'), 'utf8');
  const bookmarksCss = readFileSync(resolve(rootDir, 'entrypoints/sidepanel/bookmarks.css'), 'utf8');
  it('enforces index.html element IDs, attributes, and removal of legacy controls', () => {
    expect(html).toContain('<title>TMTO - Tab Manager</title>');
    expect(html).toMatch(/id="btn-organize-primary"[^>]*>Organize<\/button>/);
    for (const id of ['btn-search-toggle', 'btn-search-close', 'btn-toggle-key', 'device-saved-badge', 'categories-count-badge', 'tree-live-region']) expect(html).toContain(`id="${id}"`);
    expect(html).toMatch(/id="search-overlay"[^>]*\bhidden\b/);
    expect(html).toMatch(/id="tab-btn-settings"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="tab-btn-activity"[^>]*aria-selected="false"/);
    expect(html).toMatch(/id="tab-panel-activity"[^>]*\bhidden\b/);
    for (const legacy of ['search-row', 'btn-search-clear', 'btn-save-device-label']) expect(html).not.toContain(legacy);
  });
  it('enforces styles.css specificity, color tokens, and hidden overlay rules', () => {
    expect(css).not.toContain('!important');
    expect(css).toMatch(/\.panel-shell:has\(#view-settings:not\(\[hidden\]\)\)\s+\.top-bar[\s\S]*display:\s*none;/);
    for (const color of ['blue', 'cyan', 'orange', 'green', 'purple', 'pink', 'red', 'yellow', 'grey']) expect(css).toContain(`[data-group-color='${color}']`);
    expect(css).not.toContain('.group-swatch');
    expect(css).toMatch(/\.top-search-overlay\[hidden\][^{]*\{\s*display:\s*none;\s*\}/);
  });
  it('enforces Wave 4/5 bookmarks HTML and CSS contracts', () => {
    expect(html).toMatch(/id="btn-new-tab"[\s\S]*?id="btn-bookmarks"[^>]*aria-pressed="false"[\s\S]*?id="btn-settings"/);
    expect(html).not.toContain('data-reserved="wave5"');
    const orgSlotMatch = html.match(/<div class="top-left">\s*<button[^>]*id="btn-bookmarks-back"[^>]*><\/button>\s*<span[^>]*id="bookmarks-org-slot"[^>]*>([\s\S]*?)<\/span>\s*<div class="split-btn">/);
    expect(orgSlotMatch?.[1]).toMatch(/<button[^>]*id="btn-bm-reorg"[^>]*aria-controls="reorg-sheet"/);
    expect(orgSlotMatch?.[1]).not.toMatch(/split-caret|split-main|class="[^"]*divider/);
    expect(html).toMatch(/id="reorg-sheet"[^>]*\bhidden\b/);
    expect(html).toMatch(/id="view-bookmarks"[^>]*\bhidden\b/);
    expect(html).toMatch(/id="proposal-bar"[^>]*\bhidden\b/);
    expect(html).toMatch(/id="rollup-bar"[\s\S]*?<span class="rollup-title">Other Windows and Devices<\/span>[\s\S]*?<\/aside>/);
    expect(bookmarksCss).not.toContain('!important');
    expect(bookmarksCss).not.toContain('@media (hover: none)');
    expect(bookmarksCss).not.toMatch(/\.bm-always-tag[^{]*\{[^}]*max-width:/);
    for (const token of ['.bm-cat-picker', '.bm-cat-dot-slot', '.bm-toolbar-btn', '.bm-folder-actions', ':focus-within', ':has(> .bm-folder-actions:not([hidden]))']) expect(bookmarksCss).toContain(token);
  });
  it('enforces Wave 7 CSS hygiene contracts', () => {
    const wave7Css = readFileSync(resolve(rootDir, 'entrypoints/sidepanel/wave7.css'), 'utf8');
    expect(wave7Css).not.toMatch(/!important|\.group-swatch|<style|\.tuner-consolidation-|\.onboarding-|\.cat-pill-dot|\.scope-chip/);
    for (const token of ['.cat-header-actions', '.category-pill-toggle', '.category-scope-note', '.cat-applies-to', '.subgroup-size-pair']) expect(wave7Css).toContain(token);
  });
});

describe('treeDragDrop DOM wiring, stopPropagation, and cross-category drops', () => {
  afterEach(() => {
    clearActiveTreeDrag();
    vi.unstubAllGlobals();
  });

  const mk = (tag: string, cls: string) => new FakeElement(tag, [cls]);
  const buildTreeFixture = (cb: TreeCallbacks) => {
    vi.stubGlobal('Element', FakeElement);
    const treeContainer = mk('div', 'tree-container');
    const [catWork, catWorkHeader, sg1, sg1Header, sg1ActionBtn, tab1] = [
      mk('section', 'group-section'), mk('div', 'group-header'), mk('div', 'subgroup'),
      mk('div', 'subgroup-header'), mk('button', 'header-action-btn'), mk('div', 'tab-row'),
    ];
    sg1Header.append(sg1ActionBtn);
    sg1.append(sg1Header, tab1);
    catWork.append(catWorkHeader, sg1);

    const [catResearch, catResearchHeader, sg2, sg2Header, sg3, sg3Header, tabTarget] = [
      mk('section', 'group-section'), mk('div', 'group-header'), mk('div', 'subgroup'),
      mk('div', 'subgroup-header'), mk('div', 'subgroup'), mk('div', 'subgroup-header'), mk('div', 'tab-row'),
    ];
    sg2.append(sg2Header, tabTarget);
    sg3.append(sg3Header);
    catResearch.append(catResearchHeader, sg2, sg3);
    treeContainer.append(catWork, catResearch);

    wireCategoryDrag(catWork as unknown as HTMLElement, catWorkHeader as unknown as HTMLElement, 'work', cb);
    wireCategoryDrag(catResearch as unknown as HTMLElement, catResearchHeader as unknown as HTMLElement, 'research', cb);
    wireHeaderDropTarget(catResearchHeader as unknown as HTMLElement, 'research', null, cb);
    wireSubgroupDrag(sg1 as unknown as HTMLElement, sg1Header as unknown as HTMLElement, 'sg-1', 'work', cb);
    wireSubgroupDrag(sg2 as unknown as HTMLElement, sg2Header as unknown as HTMLElement, 'sg-2', 'research', cb);
    wireSubgroupDrag(sg3 as unknown as HTMLElement, sg3Header as unknown as HTMLElement, 'sg-3', 'research', cb);
    wireTabDragEvents(tab1 as unknown as HTMLDivElement, makeTab(11, 1), 'work', 'sg-1', cb);
    wireTabDragEvents(tabTarget as unknown as HTMLDivElement, makeTab(22, 5), 'research', 'sg-2', cb);

    return {
      treeContainer, catWork, catWorkHeader, catResearch, catResearchHeader,
      sg1, sg1Header, sg1ActionBtn, sg2, tab1, tabTarget,
    };
  };

  it('stops propagation on tab dragstart/dragover/drop/dragend and adjusts move index', () => {
    const cb = makeTreeCallbacks();
    const f = buildTreeFixture(cb);
    const parentDragStart = vi.fn();
    f.sg1.addEventListener('dragstart', parentDragStart);

    const startEv = new FakeDragEvent('dragstart', { target: f.tab1 });
    f.tab1.dispatchEvent(startEv);
    expect(startEv.propagationStopped).toBe(true);
    expect(parentDragStart).not.toHaveBeenCalled();
    expect(startEv.data.get('text/plain')).toBe('11');
    expect(getActiveTreeDrag()).toEqual({ kind: 'tab', tabId: 11, index: 1, categoryKey: 'work', subgroupId: 'sg-1' });
    expect(f.tab1.classList.contains('dragging')).toBe(true);
    expect(f.treeContainer.classList.contains('is-dragging')).toBe(true);

    f.tabTarget.rect = { top: 200, height: 40 };
    const overEv = new FakeDragEvent('dragover', { clientY: 230 });
    f.tabTarget.dispatchEvent(overEv);
    expect(overEv.defaultPrevented).toBe(true);
    expect(overEv.propagationStopped).toBe(true);
    expect(f.tabTarget.classList.contains('drop-after')).toBe(true);

    const dropEv = new FakeDragEvent('drop', { clientY: 230 });
    f.tabTarget.dispatchEvent(dropEv);
    expect(dropEv.propagationStopped).toBe(true);
    expect(cb.onMoveTab).toHaveBeenCalledWith(11, 'research', 'sg-2', 5);
    expect(getActiveTreeDrag()).toBeNull();
    expect(f.treeContainer.classList.contains('is-dragging')).toBe(false);

    const endEv = new FakeDragEvent('dragend');
    f.tab1.dispatchEvent(endEv);
    expect(endEv.propagationStopped).toBe(true);
  });

  it('ignores action-button dragstart and handles cross-category subgroup drops with stopPropagation', () => {
    const cb = makeTreeCallbacks();
    const f = buildTreeFixture(cb);
    const catDragStart = vi.fn();
    f.catWork.addEventListener('dragstart', catDragStart);

    const ignoredStart = new FakeDragEvent('dragstart', { target: f.sg1ActionBtn });
    f.sg1Header.dispatchEvent(ignoredStart);
    expect(ignoredStart.defaultPrevented).toBe(true);
    expect(ignoredStart.propagationStopped).toBe(true);
    expect(getActiveTreeDrag()).toBeNull();

    const sgStart = new FakeDragEvent('dragstart', { target: f.sg1Header });
    f.sg1Header.dispatchEvent(sgStart);
    expect(sgStart.propagationStopped).toBe(true);
    expect(catDragStart).not.toHaveBeenCalled();
    expect(getActiveTreeDrag()).toEqual({ kind: 'subgroup', subgroupId: 'sg-1', categoryKey: 'work' });

    const catDropSpy = vi.fn();
    f.catResearch.addEventListener('drop', catDropSpy);
    f.sg2.rect = { top: 100, height: 60 };
    f.sg2.dispatchEvent(new FakeDragEvent('dragover', { clientY: 145 }));
    expect(f.sg2.classList.contains('drop-after')).toBe(true);

    const sgDrop = new FakeDragEvent('drop', { clientY: 145 });
    f.sg2.dispatchEvent(sgDrop);
    expect(sgDrop.propagationStopped).toBe(true);
    expect(catDropSpy).not.toHaveBeenCalled();
    expect(cb.onReorderSubgroup).toHaveBeenCalledWith('sg-1', 'research', 1);

    setActiveTreeDrag({ kind: 'subgroup', subgroupId: 'sg-1', categoryKey: 'work' });
    f.catResearchHeader.dispatchEvent(new FakeDragEvent('drop'));
    expect(cb.onReorderSubgroup).toHaveBeenLastCalledWith('sg-1', 'research', 2);
  });

  it('reorders categories via wireCategoryDrag and clears drag state', () => {
    const cb = makeTreeCallbacks();
    const f = buildTreeFixture(cb);
    const startEv = new FakeDragEvent('dragstart', { target: f.catWorkHeader });
    f.catWorkHeader.dispatchEvent(startEv);
    expect(startEv.propagationStopped).toBe(true);
    expect(getActiveTreeDrag()).toEqual({ kind: 'category', categoryKey: 'work' });

    f.catResearch.rect = { top: 100, height: 100 };
    f.catResearch.dispatchEvent(new FakeDragEvent('dragover', { clientY: 180 }));
    const dropEv = new FakeDragEvent('drop', { clientY: 180 });
    f.catResearch.dispatchEvent(dropEv);
    expect(dropEv.propagationStopped).toBe(true);
    expect(cb.onReorderCategories).toHaveBeenCalledWith(['research', 'work']);
    expect(getActiveTreeDrag()).toBeNull();
  });
});

class MiniTarget {
  hidden = true;
  value = '';
  focused = 0;
  attrs: Record<string, string> = {};
  private readonly handlers = new Map<string, Array<(ev: Record<string, unknown>) => void>>();
  addEventListener(type: string, fn: (ev: Record<string, unknown>) => void): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  dispatch(type: string, ev: Record<string, unknown> = {}): { defaultPrevented: boolean } {
    const event = { preventDefault() { this.defaultPrevented = true; }, defaultPrevented: false, ...ev };
    for (const fn of this.handlers.get(type) ?? []) fn(event);
    return event;
  }
  setAttribute(name: string, val: string): void { this.attrs[name] = val; }
  focus(): void { this.focused += 1; }
}

describe('bindExpandingSearch (single-row full-width overlay)', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function setupSearchFixture() {
    const doc = new MiniTarget() as MiniTarget & { activeElement: unknown };
    doc.activeElement = null;
    vi.stubGlobal('document', doc);
    const searchOverlay = new MiniTarget();
    const btnSearchToggle = new MiniTarget();
    const searchInput = new MiniTarget();
    const btnSearchClose = new MiniTarget();
    const viewSettings = new MiniTarget();
    searchOverlay.hidden = true;
    btnSearchToggle.hidden = false;
    searchInput.hidden = false;
    btnSearchClose.hidden = false;
    viewSettings.hidden = true;
    const renderOptions = { searchQuery: '' };
    const onSearchChange = vi.fn();
    bindExpandingSearch({
      el: { searchOverlay, btnSearchToggle, searchInput, btnSearchClose, viewSettings } as never,
      renderOptions,
      onSearchChange,
    });
    return { doc, searchOverlay, btnSearchToggle, searchInput, btnSearchClose, viewSettings, renderOptions, onSearchChange };
  }

  it('opens on toggle click or Ctrl+F/Cmd+F when Settings is hidden, and ignores Ctrl+F when Settings is open', () => {
    const f = setupSearchFixture();
    f.btnSearchToggle.dispatch('click');
    expect(f.searchOverlay.hidden).toBe(false);
    expect(f.btnSearchToggle.attrs['aria-expanded']).toBe('true');
    expect(f.searchInput.focused).toBe(1);

    f.searchOverlay.hidden = true;
    const ctrlF = f.doc.dispatch('keydown', { ctrlKey: true, key: 'f' });
    expect(ctrlF.defaultPrevented).toBe(true);
    expect(f.searchOverlay.hidden).toBe(false);

    f.searchOverlay.hidden = true;
    f.viewSettings.hidden = false;
    const blocked = f.doc.dispatch('keydown', { metaKey: true, key: 'f' });
    expect(blocked.defaultPrevented).toBe(false);
    expect(f.searchOverlay.hidden).toBe(true);
  });

  it('clears and collapses on Escape or close button click and returns focus to toggle button', () => {
    const f = setupSearchFixture();
    f.btnSearchToggle.dispatch('click');
    f.searchInput.value = 'solar';
    f.searchInput.dispatch('input');
    expect(f.renderOptions.searchQuery).toBe('solar');

    const esc = f.searchInput.dispatch('keydown', { key: 'Escape' });
    expect(esc.defaultPrevented).toBe(true);
    expect(f.searchOverlay.hidden).toBe(true);
    expect(f.searchInput.value).toBe('');
    expect(f.renderOptions.searchQuery).toBe('');
    expect(f.btnSearchToggle.attrs['aria-expanded']).toBe('false');
    expect(f.btnSearchToggle.focused).toBe(1);

    f.btnSearchToggle.dispatch('click');
    f.searchInput.value = 'oled';
    f.searchInput.dispatch('input');
    f.btnSearchClose.dispatch('mousedown');
    f.btnSearchClose.dispatch('click');
    expect(f.searchOverlay.hidden).toBe(true);
    expect(f.renderOptions.searchQuery).toBe('');
    expect(f.btnSearchToggle.focused).toBe(2);
  });

  it('collapses after 140ms blur when empty or whitespace-only, and stays open when non-empty', () => {
    vi.useFakeTimers();
    const f = setupSearchFixture();
    f.btnSearchToggle.dispatch('click');
    f.searchInput.value = '   ';
    f.searchInput.dispatch('input');
    f.searchInput.dispatch('blur');
    vi.advanceTimersByTime(139);
    expect(f.searchOverlay.hidden).toBe(false);
    vi.advanceTimersByTime(1);
    expect(f.searchOverlay.hidden).toBe(true);
    expect(f.renderOptions.searchQuery).toBe('');

    f.btnSearchToggle.dispatch('click');
    f.searchInput.value = 'travel';
    f.searchInput.dispatch('input');
    f.searchInput.dispatch('blur');
    vi.advanceTimersByTime(250);
    expect(f.searchOverlay.hidden).toBe(false);
    expect(f.renderOptions.searchQuery).toBe('travel');
  });
});

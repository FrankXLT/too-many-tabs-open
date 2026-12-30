import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createBookmarksViewState,
  renderBookmarksView,
  type BookmarksViewCallbacks,
} from '../entrypoints/sidepanel/bookmarksView';
import { formatSavedBundleDisplay } from '../entrypoints/sidepanel/savedSectionView';
import { buildFolderColorKey } from '../src/bookmarks/unifiedBookmarkTree';
import { DEFAULT_CATEGORIES, TAB_GROUP_COLORS } from '../src/config/constants';
import type { ChromeBookmarkRoot, SavedBookmarkBundle } from '../src/models/types';

class DomNode {
  readonly children: DomNode[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  private classes = new Set<string>();
  private ownText = '';
  parent: DomNode | null = null;
  type = '';
  title = '';
  hidden = false;
  scrollTop = 0;

  readonly classList = {
    add: (...names: string[]): void => {
      for (const n of names) for (const t of n.split(/\s+/)) if (t) this.classes.add(t);
    },
    remove: (...names: string[]): void => { for (const n of names) this.classes.delete(n); },
    contains: (name: string): boolean => this.classes.has(name),
  };

  constructor(readonly tagName: string) {}
  get className(): string { return Array.from(this.classes).join(' '); }
  set className(val: string) { this.classes = new Set(val.split(/\s+/).filter(Boolean)); }
  get textContent(): string { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  set textContent(val: string) { this.ownText = val; this.children.length = 0; }
  append(...nodes: DomNode[]): void { for (const n of nodes) { n.parent = this; this.children.push(n); } }
  appendChild(node: DomNode): DomNode { node.parent = this; this.children.push(node); return node; }
  replaceChildren(...nodes: DomNode[]): void { this.children.length = 0; this.ownText = ''; this.append(...nodes); }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); if (name === 'class') this.className = value; }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  click(): void {
    const ev = { target: this, stopPropagation() {} };
    for (const fn of this.listeners.get('click') ?? []) fn(ev);
  }
  focus(): void {}
  closest(selector: string): DomNode | null {
    for (let cur: DomNode | null = this; cur; cur = cur.parent) if (cur.matches(selector)) return cur;
    return null;
  }
  matches(selector: string): boolean {
    const sel = selector.trim();
    if (!sel) return false;
    return sel.startsWith('.') ? this.classes.has(sel.slice(1)) : this.tagName === sel.toUpperCase();
  }
  querySelectorAll(selector: string): DomNode[] {
    const out: DomNode[] = [];
    const walk = (node: DomNode): void => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): DomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

const makeCallbacks = (): BookmarksViewCallbacks => ({
  onOpenBundleKeep: vi.fn(),
  onOpenBundleAndClear: vi.fn(),
  onOpenBundleItem: vi.fn(),
  onOpenSingleBookmark: vi.fn(),
  onOpenFolderAsSubgroup: vi.fn(),
  onOpenFolderAutoSort: vi.fn(),
  onReopenClosedWindow: vi.fn(),
  onOpenClosedWindowTab: vi.fn(),
  onDismissClosedWindow: vi.fn(),
  onToggleToolbar: vi.fn(),
  onSetFolderColor: vi.fn(),
});

const makeRoots = (): ChromeBookmarkRoot[] => [
  {
    kind: 'bookmarks-bar',
    id: '1',
    title: 'Bookmarks Bar',
    totalBookmarkCount: 3,
    children: [
      { kind: 'bookmark', id: 'b-1', parentId: '1', title: 'Linear', url: 'https://linear.app' },
      {
        kind: 'folder',
        id: 'f-wrap',
        parentId: '1',
        title: 'Container Only',
        directBookmarkCount: 0,
        totalBookmarkCount: 2,
        children: [{
          kind: 'folder',
          id: 'f-weekend',
          parentId: 'f-wrap',
          title: 'Weekend Reading',
          directBookmarkCount: 2,
          totalBookmarkCount: 2,
          children: [
            { kind: 'bookmark', id: 'b-docs', parentId: 'f-weekend', title: 'Docs', url: 'https://github.com/docs' },
            { kind: 'bookmark', id: 'b-news', parentId: 'f-weekend', title: 'News', url: 'https://news.ycombinator.com' },
          ],
        }],
      },
    ],
  },
  {
    kind: 'other',
    id: '2',
    title: 'Other Bookmarks',
    totalBookmarkCount: 2,
    children: [
      {
        kind: 'folder',
        id: 'f-ref',
        parentId: '2',
        title: 'Reference',
        directBookmarkCount: 1,
        totalBookmarkCount: 1,
        children: [{ kind: 'bookmark', id: 'o-1', parentId: 'f-ref', title: 'Spec', url: 'https://example.org/spec' }],
      },
      { kind: 'bookmark', id: 'o-2', parentId: '2', title: 'Archive', url: 'https://example.com/archive' },
    ],
  },
  {
    kind: 'mobile',
    id: '3',
    title: 'Mobile Bookmarks',
    totalBookmarkCount: 2,
    children: [
      {
        kind: 'folder',
        id: 'm-folder',
        parentId: '3',
        title: 'Mobile Folder',
        directBookmarkCount: 1,
        totalBookmarkCount: 1,
        children: [{ kind: 'bookmark', id: 'm-1', parentId: 'm-folder', title: 'Mobile Read', url: 'https://m.example.com/read' }],
      },
      { kind: 'bookmark', id: 'm-2', parentId: '3', title: 'Pocket Link', url: 'https://getpocket.com/item' },
    ],
  },
];

const makeBundles = (): Record<string, SavedBookmarkBundle[]> => ({
  productivity: [
    {
      folderId: 'saved-direct-1',
      categoryKey: 'productivity',
      categoryLabel: 'Productivity',
      title: 'Productivity (2026-12-29)',
      createdAt: Date.UTC(2026, 11, 29, 9, 0, 0),
      items: [{ bookmarkId: 'sb-1', title: 'Linear', url: 'https://linear.app' }],
    },
    {
      folderId: 'saved-direct-2',
      categoryKey: 'productivity',
      categoryLabel: 'Productivity',
      title: 'Productivity (2026-12-29 #2)',
      createdAt: Date.UTC(2026, 11, 29, 10, 0, 0),
      items: [{ bookmarkId: 'sb-2', title: 'Docs', url: 'https://github.com/docs' }],
    },
    {
      folderId: 'saved-sub-1',
      categoryKey: 'productivity',
      categoryLabel: 'Productivity',
      title: 'Sprint Review',
      createdAt: Date.UTC(2026, 11, 29, 11, 0, 0),
      items: [{ bookmarkId: 'sb-3', title: 'PR #42', url: 'https://github.com/org/repo/pull/42' }],
    },
  ],
});

describe('Wave 6B Bookmarks View contracts', () => {
  beforeEach(() => {
    vi.stubGlobal('Element', DomNode);
    vi.stubGlobal('document', {
      createElement: (tag: string) => new DomNode(tag.toUpperCase()),
      createElementNS: (_ns: string, tag: string) => new DomNode(tag.toUpperCase()),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const findSection = (root: DomNode, key: string): DomNode | undefined =>
    root.querySelectorAll('.bm-section').find((s) => s.dataset.section === key);

  const findFolderWrapper = (root: DomNode, folderId: string): DomNode | undefined =>
    root.querySelectorAll('.bm-folder').find((f) => f.dataset.folderId === folderId);

  const findFolderRow = (root: DomNode, folderId: string): DomNode | undefined =>
    root.querySelectorAll('.bm-folder-row').find((r) => r.dataset.folderId === folderId);

  const renderWith = (
    container: DomNode,
    overrides: Partial<Parameters<typeof renderBookmarksView>[1]> = {},
  ) => {
    const state = overrides.state ?? createBookmarksViewState();
    const callbacks = overrides.callbacks ?? makeCallbacks();
    renderBookmarksView(container as unknown as HTMLElement, {
      categories: DEFAULT_CATEGORIES,
      savedBundlesByCategory: {},
      closedWindows: [],
      bookmarkRoots: makeRoots(),
      domainRules: [],
      searchQuery: '',
      state,
      callbacks,
      ...overrides,
    });
    return { state, callbacks };
  };

  it('renders 4 sections in exact order with count pills and working collapse/expand toggles', () => {
    const container = new DomNode('DIV');
    const { state } = renderWith(container, { savedBundlesByCategory: makeBundles() });

    const sections = container.querySelectorAll('.bm-section');
    expect(sections.map((s) => s.dataset.section)).toEqual(['saved', 'bookmarks-bar', 'other', 'mobile']);
    expect(sections.map((s) => s.querySelector('.bm-section-title')?.textContent)).toEqual([
      'Saved & Unloaded',
      'Bookmarks Toolbar',
      'Other Bookmarks',
      'Mobile Bookmarks',
    ]);
    expect(sections.map((s) => s.querySelector('.bm-section-count')?.textContent)).toEqual(['3', '3', '2', '2']);

    findSection(container, 'bookmarks-bar')?.querySelector('.bm-section-header')?.click();
    expect(state.toolbarSectionCollapsed).toBe(true);
    expect(findSection(container, 'bookmarks-bar')?.classList.contains('is-collapsed')).toBe(true);
    expect(findSection(container, 'bookmarks-bar')?.querySelector('.bm-section-header')?.getAttribute('aria-expanded')).toBe('false');
    expect(findSection(container, 'bookmarks-bar')?.querySelector('.bm-section-body')?.hidden).toBe(true);

    findSection(container, 'bookmarks-bar')?.querySelector('.bm-section-header')?.click();
    expect(state.toolbarSectionCollapsed).toBe(false);
    expect(findSection(container, 'bookmarks-bar')?.querySelector('.bm-section-header')?.getAttribute('aria-expanded')).toBe('true');
    expect(findSection(container, 'bookmarks-bar')?.querySelector('.bm-section-body')?.hidden).toBe(false);

    findSection(container, 'saved')?.querySelector('.bm-section-header')?.click();
    expect(state.savedSectionCollapsed).toBe(true);
    findSection(container, 'other')?.querySelector('.bm-section-header')?.click();
    expect(state.otherSectionCollapsed).toBe(true);
    findSection(container, 'mobile')?.querySelector('.bm-section-header')?.click();
    expect(state.mobileSectionCollapsed).toBe(false);
    expect(findSection(container, 'mobile')?.querySelector('.bm-section-body')?.hidden).toBe(false);
  });

  it('keeps Mobile Bookmarks collapsed by default and auto-expands only while search matches Mobile items', () => {
    const container = new DomNode('DIV');
    const state = createBookmarksViewState();

    renderWith(container, { state, searchQuery: '' });
    const mobileInitial = findSection(container, 'mobile');
    expect(mobileInitial?.querySelector('.bm-section-header')?.getAttribute('aria-expanded')).toBe('false');
    expect(mobileInitial?.querySelector('.bm-section-body')?.hidden).toBe(true);

    renderWith(container, { state, searchQuery: 'getpocket' });
    const mobileMatched = findSection(container, 'mobile');
    expect(mobileMatched?.querySelector('.bm-section-header')?.getAttribute('aria-expanded')).toBe('true');
    expect(mobileMatched?.querySelector('.bm-section-body')?.hidden).toBe(false);
    expect(state.mobileSectionCollapsed).toBe(true);

    renderWith(container, { state, searchQuery: 'linear' });
    const mobileUnmatched = findSection(container, 'mobile');
    expect(mobileUnmatched?.querySelector('.bm-section-header')?.getAttribute('aria-expanded')).toBe('false');
    expect(mobileUnmatched?.querySelector('.bm-section-body')?.hidden).toBe(true);

    renderWith(container, { state, searchQuery: '' });
    const mobileCleared = findSection(container, 'mobile');
    expect(mobileCleared?.querySelector('.bm-section-header')?.getAttribute('aria-expanded')).toBe('false');
    expect(mobileCleared?.querySelector('.bm-section-body')?.hidden).toBe(true);
  });

  it('formats direct-Category bundles cleanly with muted date/sequence and subgroups with category meta', () => {
    const bundles = makeBundles().productivity ?? [];
    const [directOne, directSeq, subgroup] = bundles;
    expect(directOne && directSeq && subgroup).toBeTruthy();
    if (!directOne || !directSeq || !subgroup) return;

    expect(formatSavedBundleDisplay(directOne, 'Productivity')).toEqual({
      title: 'Productivity',
      meta: 'Dec 29',
      tooltip: 'Productivity · Dec 29',
      isDirect: true,
    });
    expect(formatSavedBundleDisplay(directSeq, 'Productivity')).toEqual({
      title: 'Productivity',
      meta: 'Dec 29 #2',
      tooltip: 'Productivity · Dec 29 #2',
      isDirect: true,
    });
    expect(formatSavedBundleDisplay(subgroup, 'Productivity')).toEqual({
      title: 'Sprint Review',
      meta: 'Productivity',
      tooltip: 'Sprint Review · Productivity',
      isDirect: false,
    });

    const container = new DomNode('DIV');
    renderWith(container, { savedBundlesByCategory: makeBundles() });
    const rendered = container.querySelectorAll('.bm-bundle');
    expect(rendered).toHaveLength(3);
    expect(rendered.map((b) => [
      b.querySelector('.bm-bundle-toggle')?.querySelector('.bm-title')?.textContent,
      b.querySelector('.bm-bundle-meta')?.textContent,
    ])).toEqual([
      ['Productivity', 'Dec 29'],
      ['Productivity', 'Dec 29 #2'],
      ['Sprint Review', 'Productivity'],
    ]);
    expect(rendered[0]?.textContent).not.toContain('2026-12-29');
    expect(rendered[0]?.querySelector('.bm-bundle-toggle')?.textContent).toBe('ProductivityDec 29');
  });

  it('renders stepped neutral greyscale pills by default and scopes explicit color overrides to the target folder', () => {
    const container = new DomNode('DIV');
    renderWith(container);

    const wrapRow = findFolderRow(container, 'sec:bar:f-wrap');
    const weekendRow = findFolderRow(container, 'sec:bar:f-weekend');
    expect(wrapRow?.dataset.depth).toBe('1');
    expect(weekendRow?.dataset.depth).toBe('2');
    expect(wrapRow?.dataset.groupColor).toBeUndefined();
    expect(weekendRow?.dataset.groupColor).toBeUndefined();
    expect(wrapRow?.classList.contains('is-color-pinned')).toBe(false);
    expect(weekendRow?.classList.contains('is-color-pinned')).toBe(false);

    const colorKey = buildFolderColorKey(['Container Only']);
    expect(colorKey).toBe('container%20only');
    renderWith(container, {
      bookmarkFolderColors: {
        [colorKey]: 'blue',
        [buildFolderColorKey(['Mobile Folder'], 'mobile')]: 'green',
      },
    });

    const coloredWrapper = findFolderWrapper(container, 'sec:bar:f-wrap');
    const coloredRow = findFolderRow(container, 'sec:bar:f-wrap');
    const immediateTrunk = coloredWrapper?.children.find((c) => c.classList.contains('bm-trunk-children'));
    const nestedRow = findFolderRow(container, 'sec:bar:f-weekend');
    const nestedTrunk = findFolderWrapper(container, 'sec:bar:f-weekend')?.children.find((c) => c.classList.contains('bm-trunk-children'));

    expect(coloredRow?.dataset.groupColor).toBe('blue');
    expect(coloredRow?.classList.contains('is-color-pinned')).toBe(true);
    expect(immediateTrunk?.dataset.groupColor).toBe('blue');
    expect(immediateTrunk?.classList.contains('is-color-pinned')).toBe(true);
    expect(nestedRow?.dataset.groupColor).toBeUndefined();
    expect(nestedRow?.classList.contains('is-color-pinned')).toBe(false);
    expect(nestedTrunk?.dataset.groupColor).toBeUndefined();

    const mobileRow = findFolderRow(container, 'sec:mobile:m-folder');
    expect(mobileRow?.dataset.groupColor).toBe('green');
    expect(mobileRow?.classList.contains('is-color-pinned')).toBe(true);
  });

  it('renders 8 color swatches + Grey (default) inside Open in picker and invokes onSetFolderColor', () => {
    const container = new DomNode('DIV');
    const { state, callbacks } = renderWith(container);

    findFolderRow(container, 'sec:bar:f-weekend')?.querySelector('.bm-chip-open-in')?.click();
    const colorRow = container.querySelector('.bm-folder-color-row');
    expect(colorRow).not.toBeNull();

    const swatches = colorRow?.querySelectorAll('.bm-color-swatch') ?? [];
    const expectedColors = TAB_GROUP_COLORS.filter((c) => c !== 'grey');
    expect(swatches).toHaveLength(8);
    expect(swatches.map((s) => s.dataset.groupColor)).toEqual(expectedColors);

    const resetBtn = colorRow?.querySelector('.bm-color-reset');
    expect(resetBtn?.textContent).toBe('Grey (default)');
    expect(resetBtn?.getAttribute('aria-pressed')).toBe('true');

    const pathKey = buildFolderColorKey(['Container Only', 'Weekend Reading']);
    swatches.find((s) => s.dataset.groupColor === 'purple')?.click();
    expect(callbacks.onSetFolderColor).toHaveBeenNthCalledWith(1, pathKey, 'purple');

    renderWith(container, {
      state,
      callbacks,
      bookmarkFolderColors: { [pathKey]: 'purple' },
    });
    const activeSwatch = container.querySelectorAll('.bm-color-swatch').find((s) => s.dataset.groupColor === 'purple');
    expect(activeSwatch?.getAttribute('aria-pressed')).toBe('true');
    expect(activeSwatch?.classList.contains('is-selected')).toBe(true);
    container.querySelector('.bm-color-reset')?.click();
    expect(callbacks.onSetFolderColor).toHaveBeenNthCalledWith(2, pathKey, null);
  });

  it('satisfies Wave 6B static CSS contracts for styles.css and bookmarks.css', () => {
    const stylesCss = readFileSync(resolve(__dirname, '../entrypoints/sidepanel/styles.css'), 'utf8');
    const bookmarksCss = readFileSync(resolve(__dirname, '../entrypoints/sidepanel/bookmarks.css'), 'utf8');

    expect(stylesCss).toMatch(/\.top-bar\s*\{[^}]*border-bottom:\s*1px solid var\(--border\);/);
    expect(stylesCss).not.toMatch(/\.top-bar\s*\{[^}]*border-bottom:\s*[^;]*transparent/);
    expect(stylesCss).toMatch(/\.group-header\s*\{[^}]*height:\s*26px;/);
    expect(stylesCss).toMatch(/\.subgroup-header\s*\{[^}]*height:\s*26px;/);
    expect(stylesCss).toMatch(/\.tab-row\s*\{[^}]*height:\s*26px;/);
    expect(stylesCss).toMatch(/\.subgroup::before\s*\{[^}]*top:\s*12px;/);

    expect(bookmarksCss).toMatch(/\.bm-section-header\s*\{[^}]*height:\s*26px;/);
    expect(bookmarksCss).toMatch(/\.bm-bundle-header\s*\{[^}]*height:\s*26px;/);
    expect(bookmarksCss).toMatch(/\.bm-folder-row\s*\{[^}]*height:\s*26px;/);
    expect(bookmarksCss).toMatch(/\.bm-leaf-row\s*\{[^}]*height:\s*26px;/);
    expect(bookmarksCss).toMatch(/\.bm-trunk-children\s*>\s*\.bm-leaf-row::before[^}]*top:\s*12px;/);
    expect(bookmarksCss).toMatch(/\.bm-section-count\s*\{[^}]*font-variant-numeric:\s*tabular-nums;/);

    for (const token of ['--bm-section-header-bg', '--bm-section-rule', '--bm-folder-d1-bg', '--bm-folder-d2-bg']) {
      expect(bookmarksCss).toContain(token);
    }

    expect(bookmarksCss).toContain('.bm-section-body[hidden]');
    expect(bookmarksCss).toContain('.bm-trunk-children[hidden]');
    expect(bookmarksCss).toContain('.bm-folder-row.is-color-pinned[data-group-color]');
    expect(bookmarksCss).not.toMatch(/\.bm-folder-row\[data-group-color\]/);
    expect(stylesCss).not.toContain('!important');
    expect(bookmarksCss).not.toContain('!important');
    expect(bookmarksCss).not.toMatch(/@media\s*\(\s*hover\s*:\s*none\s*\)/);
  });
});

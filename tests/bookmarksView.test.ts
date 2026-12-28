import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createBookmarksViewState,
  renderBookmarksView,
  type BookmarksViewCallbacks,
} from '../entrypoints/sidepanel/bookmarksView';
import { DEFAULT_CATEGORIES } from '../src/config/constants';
import type { ChromeBookmarkRoot, DomainRule, SavedBookmarkBundle } from '../src/models/types';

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
      for (const n of names) {
        for (const token of n.split(/\s+/)) if (token) this.classes.add(token);
      }
    },
    remove: (...names: string[]): void => { for (const n of names) this.classes.delete(n); },
    contains: (name: string): boolean => this.classes.has(name),
  };

  constructor(readonly tagName: string) {}

  get className(): string { return Array.from(this.classes).join(' '); }
  set className(val: string) {
    this.classes = new Set(val.split(/\s+/).filter(Boolean));
  }

  get textContent(): string {
    return this.ownText + this.children.map((c) => c.textContent).join('');
  }
  set textContent(val: string) {
    this.ownText = val;
    this.children.length = 0;
  }

  append(...nodes: DomNode[]): void {
    for (const n of nodes) { n.parent = this; this.children.push(n); }
  }
  appendChild(node: DomNode): DomNode {
    node.parent = this;
    this.children.push(node);
    return node;
  }
  replaceChildren(...nodes: DomNode[]): void {
    this.children.length = 0;
    this.ownText = '';
    this.append(...nodes);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this.className = value;
  }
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
    for (let cur: DomNode | null = this; cur; cur = cur.parent) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }
  matches(selector: string): boolean {
    const sel = selector.trim();
    if (!sel) return false;
    if (sel.startsWith('.')) return this.classes.has(sel.slice(1));
    return this.tagName === sel.toUpperCase();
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
  querySelector(selector: string): DomNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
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
});

const makeSampleRoots = (): ChromeBookmarkRoot[] => [
  {
    kind: 'bookmarks-bar',
    id: '1',
    title: 'Bookmarks Bar',
    totalBookmarkCount: 4,
    children: [
      { kind: 'bookmark', id: 'b-root-1', parentId: '1', title: 'Linear', url: 'https://linear.app/inbox' },
      {
        kind: 'folder',
        id: 'f-wrap',
        parentId: '1',
        title: 'Container Only',
        directBookmarkCount: 0,
        totalBookmarkCount: 2,
        children: [
          {
            kind: 'folder',
            id: 'f-weekend',
            parentId: 'f-wrap',
            title: 'Weekend Reading',
            directBookmarkCount: 2,
            totalBookmarkCount: 2,
            children: [
              { kind: 'bookmark', id: 'b-docs', parentId: 'f-weekend', title: 'Docs', url: 'https://github.com/docs' },
              { kind: 'bookmark', id: 'b-mail', parentId: 'f-weekend', title: 'Mail', url: 'https://mail.google.com/mail' },
            ],
          },
        ],
      },
      { kind: 'bookmark', id: 'b-root-2', parentId: '1', title: 'Example', url: 'https://example.org/notes' },
    ],
  },
  {
    kind: 'mobile',
    id: '3',
    title: 'Mobile Bookmarks',
    totalBookmarkCount: 1,
    children: [
      { kind: 'bookmark', id: 'm-1', parentId: '3', title: 'Mobile Item', url: 'https://github.com/mobile' },
    ],
  },
  {
    kind: 'other',
    id: '2',
    title: 'Other Bookmarks',
    totalBookmarkCount: 1,
    children: [
      { kind: 'bookmark', id: 'o-1', parentId: '2', title: 'Archive', url: 'https://example.com/archive' },
    ],
  },
];

const makeRules = (): DomainRule[] => [
  { domain: 'github.com', categoryKey: 'productivity', pinned: true, hitCount: 12, lastUsedEpochMin: 29_974_200 },
  { domain: 'mail.google.com', categoryKey: 'inbox', pinned: true, hitCount: 9, lastUsedEpochMin: 29_974_200 },
  { domain: 'example.com', categoryKey: 'research', pinned: false, hitCount: 3, lastUsedEpochMin: 29_974_200 },
];

const makeBundles = (): Record<string, SavedBookmarkBundle[]> => ({
  productivity: [{
    folderId: 'saved-1',
    categoryKey: 'productivity',
    categoryLabel: 'Productivity',
    title: 'Sprint Review',
    createdAt: Date.UTC(2026, 11, 28, 10, 0, 0),
    items: [{ bookmarkId: 'sb-1', title: 'PR #42', url: 'https://github.com/org/repo/pull/42' }],
  }],
});

describe('renderBookmarksView Wave 4B contracts', () => {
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

  const findFolderRow = (root: DomNode, folderId: string): DomNode | undefined =>
    root.querySelectorAll('.bm-folder-row').find((row) => row.dataset.folderId === folderId);

  it('keeps top-level Chrome system roots free of action chips while rendering chips on user subfolders', () => {
    const container = new DomNode('DIV');
    renderBookmarksView(container as unknown as HTMLElement, {
      categories: DEFAULT_CATEGORIES,
      savedBundlesByCategory: makeBundles(),
      closedWindows: [],
      bookmarkRoots: makeSampleRoots(),
      domainRules: makeRules(),
      searchQuery: '',
      state: createBookmarksViewState(),
      callbacks: makeCallbacks(),
    });

    for (const rootId of ['1', '3', '2']) {
      const row = findFolderRow(container, rootId);
      expect(row).toBeDefined();
      expect(row?.dataset.systemRoot).toBe('true');
      expect(row?.querySelector('.bm-folder-actions')).toBeNull();
      expect(row?.querySelector('.bm-count-badge')).not.toBeNull();
    }

    const containerOnly = findFolderRow(container, 'f-wrap');
    expect(containerOnly?.dataset.systemRoot).toBeUndefined();
    expect(containerOnly?.querySelector('.bm-folder-actions')).toBeNull();
    expect(containerOnly?.querySelector('.bm-count-badge')?.textContent).toBe('2');

    const weekend = findFolderRow(container, 'f-weekend');
    expect(weekend?.dataset.systemRoot).toBeUndefined();
    const chipLabels = weekend?.querySelectorAll('.bm-chip-btn').map((b) => b.textContent);
    expect(chipLabels).toEqual(['Subgroup', 'Open in', 'Auto-Sort']);
  });

  it('renders untruncated arrow-Category rule tags without Always prefix and skips unpinned rules', () => {
    const container = new DomNode('DIV');
    renderBookmarksView(container as unknown as HTMLElement, {
      categories: DEFAULT_CATEGORIES,
      savedBundlesByCategory: {},
      closedWindows: [],
      bookmarkRoots: makeSampleRoots(),
      domainRules: makeRules(),
      searchQuery: '',
      state: createBookmarksViewState(),
      callbacks: makeCallbacks(),
    });

    const tags = container.querySelectorAll('.bm-always-tag');
    expect(tags.map((t) => t.textContent)).toEqual([
      '→ Productivity',
      '→ Inbox',
      '→ Productivity',
    ]);
    expect(tags[0]?.title).toBe('Always opens in Productivity');
    expect(tags[1]?.title).toBe('Always opens in Inbox');
    expect(tags.some((t) => t.textContent.includes('Always'))).toBe(false);
    expect(tags.some((t) => t.textContent.includes('Research'))).toBe(false);
  });

  it('clears expandedPickerFolderId targeting a system root and expands picker on user folders', () => {
    const container = new DomNode('DIV');
    const state = createBookmarksViewState();
    state.expandedPickerFolderId = '1';
    const opts = {
      categories: DEFAULT_CATEGORIES,
      savedBundlesByCategory: {},
      closedWindows: [],
      bookmarkRoots: makeSampleRoots(),
      domainRules: makeRules(),
      searchQuery: '',
      state,
      callbacks: makeCallbacks(),
    };

    renderBookmarksView(container as unknown as HTMLElement, opts);
    expect(state.expandedPickerFolderId).toBeNull();
    expect(container.querySelector('.bm-cat-picker')).toBeNull();
    expect(findFolderRow(container, '1')?.dataset.pickerOpen).toBe('false');

    const weekend = findFolderRow(container, 'f-weekend');
    const openInBtn = weekend?.querySelector('.bm-chip-open-in');
    openInBtn?.click();
    expect(state.expandedPickerFolderId).toBe('f-weekend');
    expect(findFolderRow(container, 'f-weekend')?.dataset.pickerOpen).toBe('true');
    const pickerChips = container.querySelectorAll('.bm-cat-pick-chip').map((c) => c.textContent);
    expect(pickerChips).toHaveLength(DEFAULT_CATEGORIES.filter((c) => c.enabled).length);
  });

  it('keeps system roots clean even during active search filtering', () => {
    const container = new DomNode('DIV');
    renderBookmarksView(container as unknown as HTMLElement, {
      categories: DEFAULT_CATEGORIES,
      savedBundlesByCategory: {},
      closedWindows: [],
      bookmarkRoots: makeSampleRoots(),
      domainRules: makeRules(),
      searchQuery: 'github',
      state: createBookmarksViewState(),
      callbacks: makeCallbacks(),
    });

    for (const rootId of ['1', '3']) {
      const row = findFolderRow(container, rootId);
      expect(row?.dataset.systemRoot).toBe('true');
      expect(row?.querySelector('.bm-folder-actions')).toBeNull();
    }
    const weekend = findFolderRow(container, 'f-weekend');
    expect(weekend?.querySelectorAll('.bm-chip-btn').map((b) => b.textContent)).toEqual([
      'Subgroup', 'Open in', 'Auto-Sort',
    ]);
  });
});

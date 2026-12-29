import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createBookmarksViewState,
  renderBookmarksView,
  type BookmarksViewCallbacks,
} from '../entrypoints/sidepanel/bookmarksView';
import { DEFAULT_CATEGORIES } from '../src/config/constants';
import type { ChromeBookmarkRoot, DomainRule, ReorgProposal, SavedBookmarkBundle } from '../src/models/types';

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
  onToggleViewMode: vi.fn(),
  onToggleToolbar: vi.fn(),
});

const makeSampleRoots = (): ChromeBookmarkRoot[] => [
  {
    kind: 'bookmarks-bar', id: '1', title: 'Bookmarks Bar', totalBookmarkCount: 5,
    children: [
      { kind: 'bookmark', id: 'b-root-1', parentId: '1', title: 'Linear', url: 'https://linear.app/inbox' },
      {
        kind: 'folder', id: 'f-wrap', parentId: '1', title: 'Container Only', directBookmarkCount: 0, totalBookmarkCount: 2,
        children: [{
          kind: 'folder', id: 'f-weekend', parentId: 'f-wrap', title: 'Weekend Reading', directBookmarkCount: 2, totalBookmarkCount: 2,
          children: [
            { kind: 'bookmark', id: 'b-docs', parentId: 'f-weekend', title: 'Docs', url: 'https://github.com/docs' },
            { kind: 'bookmark', id: 'b-mail', parentId: 'f-weekend', title: 'Mail', url: 'https://mail.google.com/mail' },
          ],
        }],
      },
      {
        kind: 'folder', id: 'f-mix-bar', parentId: '1', title: 'Mixed Folder', directBookmarkCount: 1, totalBookmarkCount: 1,
        children: [{ kind: 'bookmark', id: 'b-mix-1', parentId: 'f-mix-bar', title: 'Mix Bar', url: 'https://example.org/mix-bar' }],
      },
      { kind: 'bookmark', id: 'b-root-2', parentId: '1', title: 'Example', url: 'https://example.org/notes' },
    ],
  },
  {
    kind: 'mobile', id: '3', title: 'Mobile Bookmarks', totalBookmarkCount: 1,
    children: [{ kind: 'bookmark', id: 'm-1', parentId: '3', title: 'Mobile Item', url: 'https://github.com/mobile' }],
  },
  {
    kind: 'other', id: '2', title: 'Other Bookmarks', totalBookmarkCount: 3,
    children: [
      {
        kind: 'folder', id: 'f-mix-other', parentId: '2', title: 'Mixed Folder', directBookmarkCount: 1, totalBookmarkCount: 1,
        children: [{ kind: 'bookmark', id: 'o-mix-1', parentId: 'f-mix-other', title: 'Mix Other', url: 'https://example.org/mix-other' }],
      },
      {
        kind: 'folder', id: 'f-other-only', parentId: '2', title: 'Other Only', directBookmarkCount: 1, totalBookmarkCount: 1,
        children: [{ kind: 'bookmark', id: 'o-other-1', parentId: 'f-other-only', title: 'Other Link', url: 'https://example.org/other-only' }],
      },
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
    folderId: 'saved-1', categoryKey: 'productivity', categoryLabel: 'Productivity', title: 'Sprint Review',
    createdAt: Date.UTC(2026, 11, 28, 10, 0, 0),
    items: [{ bookmarkId: 'sb-1', title: 'PR #42', url: 'https://github.com/org/repo/pull/42' }],
  }],
});

const makeProposal = (): ReorgProposal => ({
  proposalId: 'prop-1', mode: 'category', guidance: '', engine: 'local', modelId: 'local-rules', tweaked: false,
  scope: {
    drainLoose: false, mergeDuplicates: true, purposeSubfolders: false,
    renameExisting: false, includeBookmarksBar: true, includeMobile: false,
  },
  stats: { movedCount: 2, createdFolders: 1, dedupedCount: 0, promotedCount: 1, renamedFolders: 0 },
  rootFolders: [], removedDuplicateIds: [], excludedCount: 0, elapsedMs: 12, createdAt: '2026-12-29T12:00:00.000Z',
});

describe('renderBookmarksView Wave 5 contracts', () => {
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

  const findBookmarksSection = (root: DomNode): DomNode | undefined =>
    root.querySelectorAll('.bm-section').find((s) => s.dataset.section === 'bookmarks');

  const renderWith = (
    container: DomNode,
    overrides: Partial<Parameters<typeof renderBookmarksView>[1]> = {},
  ): { state: ReturnType<typeof createBookmarksViewState>; callbacks: BookmarksViewCallbacks } => {
    const state = overrides.state ?? createBookmarksViewState();
    const callbacks = overrides.callbacks ?? makeCallbacks();
    renderBookmarksView(container as unknown as HTMLElement, {
      categories: DEFAULT_CATEGORIES, savedBundlesByCategory: {}, closedWindows: [],
      bookmarkRoots: makeSampleRoots(), domainRules: makeRules(), searchQuery: '',
      state, callbacks, ...overrides,
    });
    return { state, callbacks };
  };

  it('defaults to unified viewMode with Unified | Roots toggle inside .bm-section-header and switches to physical roots', () => {
    const container = new DomNode('DIV');
    const { state, callbacks } = renderWith(container, { savedBundlesByCategory: makeBundles() });
    expect(state.viewMode).toBe('unified');

    const header = findBookmarksSection(container)?.querySelector('.bm-section-header');
    const toggleBtns = header?.querySelectorAll('.bm-view-toggle-btn') ?? [];
    expect(toggleBtns.map((b) => [b.textContent, b.dataset.viewMode, b.getAttribute('aria-pressed')])).toEqual([
      ['Unified', 'unified', 'true'],
      ['Roots', 'roots', 'false'],
    ]);

    expect(findFolderRow(container, '1')).toBeUndefined();
    expect(findFolderRow(container, '2')).toBeUndefined();
    const mobileUnified = findFolderRow(container, 'unified:mobile:mobile%20bookmarks');
    expect(mobileUnified?.dataset.systemRoot).toBe('true');
    expect(mobileUnified?.querySelector('.bm-folder-actions')).toBeNull();
    expect(mobileUnified?.querySelector('.bm-toolbar-btn')).toBeNull();
    expect(mobileUnified?.querySelector('.bm-count-badge')?.textContent).toBe('1');

    const containerOnly = findFolderRow(container, 'unified:container%20only');
    expect(containerOnly?.dataset.systemRoot).toBeUndefined();
    expect(containerOnly?.querySelector('.bm-folder-actions')).toBeNull();
    expect(containerOnly?.querySelector('.bm-count-badge')?.textContent).toBe('2');

    const weekend = findFolderRow(container, 'unified:container%20only/weekend%20reading');
    expect(weekend?.querySelectorAll('.bm-chip-btn').map((b) => b.textContent)).toEqual(['Subgroup', 'Open in', 'Auto-Sort']);

    const slashContainer = new DomNode('DIV');
    renderWith(slashContainer, {
      bookmarkRoots: [{
        kind: 'bookmarks-bar',
        id: '1',
        title: 'Bookmarks Bar',
        totalBookmarkCount: 2,
        children: [
          {
            kind: 'folder',
            id: 'f-slash',
            parentId: '1',
            title: 'A/B',
            directBookmarkCount: 1,
            totalBookmarkCount: 1,
            children: [{ kind: 'bookmark', id: 'b-slash', parentId: 'f-slash', title: 'Slash', url: 'https://example.com/1' }],
          },
          {
            kind: 'folder',
            id: 'f-a',
            parentId: '1',
            title: 'A',
            directBookmarkCount: 0,
            totalBookmarkCount: 1,
            children: [{
              kind: 'folder',
              id: 'f-b',
              parentId: 'f-a',
              title: 'B',
              directBookmarkCount: 1,
              totalBookmarkCount: 1,
              children: [{ kind: 'bookmark', id: 'b-nested', parentId: 'f-b', title: 'Nested', url: 'https://example.com/2' }],
            }],
          },
        ],
      }],
    });
    const slashRow = findFolderRow(slashContainer, 'unified:a%2Fb');
    const nestedRow = findFolderRow(slashContainer, 'unified:a/b');
    expect(slashRow).toBeDefined();
    expect(nestedRow).toBeDefined();
    expect(slashRow?.dataset.folderId).not.toBe(nestedRow?.dataset.folderId);

    toggleBtns[1]?.click();
    expect(state.viewMode).toBe('roots');
    expect(callbacks.onToggleViewMode).toHaveBeenCalledWith('roots');

    const updatedBtns = findBookmarksSection(container)?.querySelectorAll('.bm-view-toggle-btn') ?? [];
    expect(updatedBtns.map((b) => [b.dataset.viewMode, b.getAttribute('aria-pressed')])).toEqual([
      ['unified', 'false'],
      ['roots', 'true'],
    ]);

    for (const rootId of ['1', '3', '2']) {
      const row = findFolderRow(container, rootId);
      expect(row).toBeDefined();
      expect(row?.dataset.systemRoot).toBe('true');
      expect(row?.querySelector('.bm-folder-actions')).toBeNull();
      expect(row?.querySelector('.bm-toolbar-btn')).toBeNull();
      expect(row?.querySelector('.bm-count-badge')).not.toBeNull();
    }
  });

  it('renders category dot slots with exact data-group-color, tooltip, and zero visible text at rest while skipping unpinned rules', () => {
    const container = new DomNode('DIV');
    renderWith(container);

    expect(container.querySelectorAll('.bm-always-tag')).toHaveLength(0);

    const slots = container.querySelectorAll('.bm-cat-dot-slot');
    expect(slots).toHaveLength(3);
    expect(slots.map((s) => s.dataset.groupColor)).toEqual(['blue', 'cyan', 'blue']);
    expect(slots.map((s) => s.title)).toEqual([
      'Always opens in Productivity',
      'Always opens in Inbox',
      'Always opens in Productivity',
    ]);

    for (const slot of slots) {
      const pill = slot.querySelector('.bm-cat-pill');
      const dot = pill?.querySelector('.bm-cat-dot');
      const label = pill?.querySelector('.bm-cat-label');
      expect(pill?.dataset.groupColor).toBe(slot.dataset.groupColor);
      expect(dot?.getAttribute('aria-hidden')).toBe('true');
      expect(dot?.textContent).toBe('');
      expect(label?.textContent).not.toContain('Always');
    }
    expect(slots.map((s) => s.querySelector('.bm-cat-label')?.textContent)).toEqual([
      'Productivity', 'Inbox', 'Productivity',
    ]);

    const bookmarksCss = readFileSync(resolve(__dirname, '../entrypoints/sidepanel/bookmarks.css'), 'utf8');
    expect(bookmarksCss).toMatch(/\.bm-cat-pill\s*\{[^}]*max-width:\s*7px;/);
    expect(bookmarksCss).toMatch(/\.bm-cat-label\s*\{[^}]*max-width:\s*0;[^}]*opacity:\s*0;/);
  });

  it('renders rightmost browser-window .bm-toolbar-btn (full/partial/none) on user folders and leaves with zero nested buttons', () => {
    const container = new DomNode('DIV');
    renderWith(container);

    expect(findFolderRow(container, 'unified:container%20only/weekend%20reading')?.querySelector('.bm-toolbar-btn')?.dataset.toolbar).toBe('full');
    expect(findFolderRow(container, 'unified:mixed%20folder')?.querySelector('.bm-toolbar-btn')?.dataset.toolbar).toBe('partial');
    expect(findFolderRow(container, 'unified:other%20only')?.querySelector('.bm-toolbar-btn')?.dataset.toolbar).toBe('none');
    expect(findFolderRow(container, 'unified:mobile:mobile%20bookmarks')?.querySelector('.bm-toolbar-btn')).toBeNull();

    const leafRows = container.querySelectorAll('.bm-leaf-row');
    expect(leafRows.length).toBeGreaterThanOrEqual(8);
    const leafById = new Map(leafRows.map((r) => [r.dataset.bookmarkId, r]));
    expect(leafById.get('b-root-1')?.querySelector('.bm-toolbar-btn')?.dataset.toolbar).toBe('full');
    expect(leafById.get('o-1')?.querySelector('.bm-toolbar-btn')?.dataset.toolbar).toBe('none');
    expect(leafById.get('m-1')?.querySelector('.bm-toolbar-btn')).toBeNull();

    for (const row of leafRows) {
      expect(row.tagName).toBe('DIV');
      const main = row.querySelector('.bm-leaf-main');
      const toolbarBtn = row.querySelector('.bm-toolbar-btn');
      expect(main?.tagName).toBe('BUTTON');
      expect(row.children[0]).toBe(main);
      expect(main?.querySelectorAll('button')).toHaveLength(0);
      if (row.dataset.bookmarkId === 'm-1') {
        expect(toolbarBtn).toBeNull();
        expect(row.children[row.children.length - 1]).toBe(main);
        expect(row.querySelectorAll('button')).toHaveLength(1);
      } else {
        expect(toolbarBtn?.tagName).toBe('BUTTON');
        expect(row.children[row.children.length - 1]).toBe(toolbarBtn);
        expect(toolbarBtn?.querySelectorAll('button')).toHaveLength(0);
        expect(row.querySelectorAll('button')).toHaveLength(2);
      }
    }

    const mobileSubContainer = new DomNode('DIV');
    renderWith(mobileSubContainer, {
      bookmarkRoots: [{
        kind: 'mobile',
        id: '3',
        title: 'Mobile Bookmarks',
        totalBookmarkCount: 1,
        children: [{
          kind: 'folder',
          id: 'm-sub',
          parentId: '3',
          title: 'Mobile Subfolder',
          directBookmarkCount: 1,
          totalBookmarkCount: 1,
          children: [{ kind: 'bookmark', id: 'm-sub-1', parentId: 'm-sub', title: 'Sub Item', url: 'https://github.com/sub' }],
        }],
      }],
    });
    const mobileSubFolder = mobileSubContainer
      .querySelectorAll('.bm-folder-row')
      .find((r) => r.dataset.folderId !== 'unified:mobile:mobile%20bookmarks');
    expect(mobileSubFolder).toBeDefined();
    expect(mobileSubFolder?.querySelector('.bm-toolbar-btn')).toBeNull();
    expect(mobileSubContainer.querySelectorAll('.bm-toolbar-btn')).toHaveLength(0);

    const toolbarBtns = container.querySelectorAll('.bm-toolbar-btn');
    expect(toolbarBtns.length).toBeGreaterThan(0);
    for (const btn of toolbarBtns) {
      const svg = btn.querySelector('svg');
      expect(svg).not.toBeNull();
      expect((svg?.querySelectorAll('rect') ?? []).length).toBeGreaterThanOrEqual(1);
      const pathDs = (svg?.querySelectorAll('path') ?? []).map((p) => p.getAttribute('d'));
      expect(pathDs.every((d) => d === 'M1.75 6.5h12.5')).toBe(true);
    }
  });

  it('invokes onToggleToolbar with expected payload when clicking folder and leaf .bm-toolbar-btn', () => {
    const container = new DomNode('DIV');
    const { callbacks } = renderWith(container);

    findFolderRow(container, 'unified:container%20only/weekend%20reading')?.querySelector('.bm-toolbar-btn')?.click();
    expect(callbacks.onToggleToolbar).toHaveBeenNthCalledWith(1, {
      targetKind: 'folder',
      barBookmarkIds: ['b-docs', 'b-mail'],
      otherBookmarkIds: [],
      barFolderIds: ['f-weekend'],
      otherFolderIds: [],
      path: ['Container Only', 'Weekend Reading'],
      title: 'Weekend Reading',
      promote: false,
    });

    findFolderRow(container, 'unified:mixed%20folder')?.querySelector('.bm-toolbar-btn')?.click();
    expect(callbacks.onToggleToolbar).toHaveBeenNthCalledWith(2, {
      targetKind: 'folder',
      barBookmarkIds: ['b-mix-1'],
      otherBookmarkIds: ['o-mix-1'],
      barFolderIds: ['f-mix-bar'],
      otherFolderIds: ['f-mix-other'],
      path: ['Mixed Folder'],
      title: 'Mixed Folder',
      promote: true,
    });

    container.querySelectorAll('.bm-leaf-row').find((r) => r.dataset.bookmarkId === 'o-1')?.querySelector('.bm-toolbar-btn')?.click();
    expect(callbacks.onToggleToolbar).toHaveBeenNthCalledWith(3, {
      targetKind: 'bookmark',
      bookmarkId: 'o-1',
      promote: true,
      title: 'Archive',
    });
  });

  it('clears expandedPickerFolderId targeting a system root and expands picker on user folders', () => {
    const container = new DomNode('DIV');
    const state = createBookmarksViewState();
    state.expandedPickerFolderId = 'unified:mobile:mobile%20bookmarks';
    renderWith(container, { state });

    expect(state.expandedPickerFolderId).toBeNull();
    expect(container.querySelector('.bm-cat-picker')).toBeNull();
    expect(findFolderRow(container, 'unified:mobile:mobile%20bookmarks')?.dataset.pickerOpen).toBe('false');

    const weekend = findFolderRow(container, 'unified:container%20only/weekend%20reading');
    weekend?.querySelector('.bm-chip-open-in')?.click();
    expect(state.expandedPickerFolderId).toBe('unified:container%20only/weekend%20reading');
    expect(findFolderRow(container, 'unified:container%20only/weekend%20reading')?.dataset.pickerOpen).toBe('true');
    const pickerChips = container.querySelectorAll('.bm-cat-pick-chip').map((c) => c.textContent);
    expect(pickerChips).toHaveLength(DEFAULT_CATEGORIES.filter((c) => c.enabled).length);
  });

  it('keeps system roots clean during search and renders active proposal via proposalRenderer', () => {
    const container = new DomNode('DIV');
    const state = createBookmarksViewState();
    state.viewMode = 'roots';
    renderWith(container, { state, searchQuery: 'github' });

    for (const rootId of ['1', '3']) {
      const row = findFolderRow(container, rootId);
      expect(row?.dataset.systemRoot).toBe('true');
      expect(row?.querySelector('.bm-folder-actions')).toBeNull();
      expect(row?.querySelector('.bm-toolbar-btn')).toBeNull();
    }
    const weekend = findFolderRow(container, 'f-weekend');
    expect(weekend?.querySelectorAll('.bm-chip-btn').map((b) => b.textContent)).toEqual(['Subgroup', 'Open in', 'Auto-Sort']);
    expect(weekend?.querySelector('.bm-toolbar-btn')?.dataset.toolbar).toBe('full');

    const proposal = makeProposal();
    const proposalRenderer = vi.fn((el: HTMLElement) => {
      const marker = document.createElement('div');
      marker.className = 'bm-proposal-preview';
      marker.textContent = 'Rendered proposal';
      el.appendChild(marker);
    });
    renderWith(container, { savedBundlesByCategory: makeBundles(), state, proposal, proposalRenderer });

    expect(proposalRenderer).toHaveBeenCalledTimes(1);
    expect(proposalRenderer).toHaveBeenCalledWith(container, proposal, DEFAULT_CATEGORIES);
    expect(container.querySelector('.bm-proposal-preview')?.textContent).toBe('Rendered proposal');
    expect(container.querySelectorAll('.bm-section')).toHaveLength(0);
  });
});

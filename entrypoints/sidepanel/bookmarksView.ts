/**
 * Pure DOM renderer for the Side Panel Bookmarks tab: orchestrates 4 top-level
 * collapsible sections (Saved & Unloaded, Bookmarks Toolbar, Other Bookmarks,
 * and Mobile Bookmarks) plus the dry-run Reorganization proposal preview.
 */
import {
  buildSplitBookmarkSections,
  filterSplitBookmarkSections,
} from '../../src/bookmarks/unifiedBookmarkTree';
import type {
  BookmarksViewMode,
  CategoryEntry,
  ChromeBookmarkRoot,
  ClosedWindowSnapshot,
  DomainRule,
  ReorgProposal,
  SavedBookmarkBundle,
  TabGroupColor,
  ToolbarSliceRequest,
  UnifiedBookmarkFolderNode,
  UnifiedBookmarkTreeItem,
} from '../../src/models/types';
import { isTabCategoryEnabled, resolveCategoryKeyAlias } from '../../src/storage/taxonomyMigration';
import { createCaretDownIcon } from '../../src/ui/icons';
import {
  type BookmarkFolderRenderContext,
  type BookmarkFolderSection,
  findActionableFolder,
  renderBookmarkFolderNode,
  renderBookmarkLeaf,
} from './bookmarkFolderView';
import { createEl } from './panelState';
import {
  collectSavedSectionData,
  renderSavedSectionContent,
  type SavedSectionCallbacks,
} from './savedSectionView';

export interface BookmarksViewCallbacks {
  onOpenBundleKeep: (folderId: string, categoryKey: string) => void;
  onOpenBundleAndClear: (folderId: string, categoryKey: string) => void;
  onOpenBundleItem: (folderId: string, bookmarkId: string, categoryKey: string) => void;
  onOpenSingleBookmark: (bookmarkId: string) => void;
  onOpenFolderAsSubgroup: (folderId: string, targetCategoryKey?: string | null) => void;
  onOpenFolderAutoSort: (folderId: string) => void;
  onReopenClosedWindow: (snapshotId: string) => void;
  onOpenClosedWindowTab: (snapshotId: string, url: string, categoryKey: string | null) => void;
  onDismissClosedWindow: (snapshotId: string) => void;
  onToggleViewMode?: (mode: BookmarksViewMode) => void;
  onToggleToolbar?: (req: ToolbarSliceRequest) => void;
  onSetFolderColor?: (pathKey: string, color: TabGroupColor | null) => void;
}

export interface BookmarksViewState {
  savedSectionCollapsed: boolean;
  bookmarksSectionCollapsed: boolean;
  toolbarSectionCollapsed?: boolean;
  otherSectionCollapsed?: boolean;
  mobileSectionCollapsed?: boolean;
  collapsedFolderIds: Set<string>;
  expandedPickerFolderId: string | null;
  viewMode?: BookmarksViewMode;
}

export interface BookmarksViewOptions {
  categories: readonly CategoryEntry[];
  savedBundlesByCategory: Record<string, SavedBookmarkBundle[]>;
  closedWindows: readonly ClosedWindowSnapshot[];
  bookmarkRoots: readonly ChromeBookmarkRoot[];
  domainRules: readonly DomainRule[];
  searchQuery: string;
  state: BookmarksViewState;
  callbacks: BookmarksViewCallbacks;
  proposal?: ReorgProposal | null;
  proposalRenderer?: (container: HTMLElement, proposal: ReorgProposal, categories: readonly CategoryEntry[]) => void;
  bookmarkFolderColors?: Record<string, TabGroupColor>;
}

type SectionKey = 'saved' | 'bookmarks-bar' | 'other' | 'mobile';

interface CategoryLookup {
  byKey: Map<string, CategoryEntry>;
  openInCategories: CategoryEntry[];
  tabEnabledKeys: Set<string>;
}

interface RenderContext {
  container: HTMLElement;
  options: BookmarksViewOptions;
  categories: CategoryLookup;
  isSearching: boolean;
}

/** Creates default UI state for the Bookmarks view (Mobile collapsed by default). */
export function createBookmarksViewState(): BookmarksViewState {
  return {
    savedSectionCollapsed: false,
    bookmarksSectionCollapsed: false,
    toolbarSectionCollapsed: false,
    otherSectionCollapsed: false,
    mobileSectionCollapsed: true,
    collapsedFolderIds: new Set<string>(),
    expandedPickerFolderId: null,
    viewMode: 'unified',
  };
}

/** Returns `true` when an inline "Open in" category picker strip is currently open. */
export function hasOpenBookmarkPicker(state: BookmarksViewState): boolean {
  return state.expandedPickerFolderId !== null;
}

/** Closes any open inline "Open in" category picker strip; returns `true` if state changed. */
export function closeBookmarkPicker(state: BookmarksViewState): boolean {
  if (state.expandedPickerFolderId === null) return false;
  state.expandedPickerFolderId = null;
  return true;
}

function buildCategoryLookup(categories: readonly CategoryEntry[]): CategoryLookup {
  const byKey = new Map<string, CategoryEntry>();
  const openInCategories: CategoryEntry[] = [];
  const tabEnabledKeys = new Set<string>();
  for (const cat of categories) {
    const canonicalKey = resolveCategoryKeyAlias(cat.categoryKey);
    if (canonicalKey === cat.categoryKey || !byKey.has(canonicalKey)) {
      byKey.set(canonicalKey, cat);
    }
    if (canonicalKey !== cat.categoryKey) {
      byKey.set(cat.categoryKey, cat);
    }
    if (isTabCategoryEnabled(cat)) {
      openInCategories.push(cat);
      tabEnabledKeys.add(canonicalKey);
      if (canonicalKey !== cat.categoryKey) tabEnabledKeys.add(cat.categoryKey);
    }
  }
  return { byKey, openInCategories, tabEnabledKeys };
}

function focusByDataAttr(
  container: HTMLElement,
  rowSelector: string,
  attr: 'section' | 'folderId',
  value: string,
  innerSelector?: string,
): void {
  for (const el of container.querySelectorAll<HTMLElement>(rowSelector)) {
    if (el.dataset[attr] !== value) continue;
    (innerSelector ? el.querySelector<HTMLElement>(innerSelector) : el)?.focus();
    return;
  }
}

function rerenderPreservingScroll(ctx: RenderContext, focusTarget?: () => void): void {
  const prevTop = ctx.container.scrollTop;
  renderBookmarksView(ctx.container, ctx.options);
  ctx.container.scrollTop = prevTop;
  focusTarget?.();
}

function createCaretSpan(rotated = false): HTMLSpanElement {
  const caret = createEl('span', 'bm-section-caret');
  caret.setAttribute('aria-hidden', 'true');
  if (rotated) caret.style.transform = 'rotate(-90deg)';
  caret.appendChild(createCaretDownIcon());
  return caret;
}

function createSectionShell(
  sectionKey: SectionKey,
  label: string,
  count: number,
  expanded: boolean,
  onToggle: () => void,
): { section: HTMLElement; body: HTMLDivElement } {
  const section = createEl('section', expanded ? 'bm-section' : 'bm-section is-collapsed');
  section.dataset.section = sectionKey;

  const header = createEl('button', expanded ? 'bm-section-header' : 'bm-section-header is-collapsed');
  header.type = 'button';
  header.setAttribute('aria-expanded', String(expanded));
  header.append(
    createCaretSpan(!expanded),
    createEl('span', 'bm-section-label bm-section-title', label),
    createEl('span', 'bm-section-count', String(count)),
  );
  header.addEventListener('click', onToggle);

  const body = createEl('div', 'bm-section-body');
  body.hidden = !expanded;
  section.append(header, body);
  return { section, body };
}

function renderSavedSection(ctx: RenderContext): HTMLElement {
  const { options, isSearching } = ctx;
  const { state, callbacks } = options;
  const data = collectSavedSectionData({
    categories: options.categories,
    savedBundlesByCategory: options.savedBundlesByCategory,
    closedWindows: options.closedWindows,
    searchQuery: options.searchQuery,
    collapsedBundleIds: state.collapsedFolderIds,
  });
  const expanded = isSearching || !state.savedSectionCollapsed;
  const { section, body } = createSectionShell('saved', 'Saved & Unloaded', data.totalCount, expanded, () => {
    state.savedSectionCollapsed = !state.savedSectionCollapsed;
    rerenderPreservingScroll(ctx, () => focusByDataAttr(ctx.container, '.bm-section', 'section', 'saved', '.bm-section-header'));
  });

  const savedCallbacks: SavedSectionCallbacks = {
    onOpenBundleKeep: callbacks.onOpenBundleKeep,
    onOpenBundleAndClear: callbacks.onOpenBundleAndClear,
    onOpenBundleItem: callbacks.onOpenBundleItem,
    onReopenClosedWindow: callbacks.onReopenClosedWindow,
    onOpenClosedWindowTab: callbacks.onOpenClosedWindowTab,
    onDismissClosedWindow: callbacks.onDismissClosedWindow,
    onToggleBundle: (folderId) => {
      if (state.collapsedFolderIds.has(folderId)) state.collapsedFolderIds.delete(folderId);
      else state.collapsedFolderIds.add(folderId);
      rerenderPreservingScroll(ctx, () => focusByDataAttr(ctx.container, '.bm-bundle', 'folderId', folderId, '.bm-bundle-toggle'));
    },
  };
  renderSavedSectionContent(body, data, savedCallbacks);
  return section;
}

function buildFolderContext(ctx: RenderContext, section: BookmarkFolderSection): BookmarkFolderRenderContext {
  const { options, categories, isSearching } = ctx;
  const { state, callbacks } = options;
  return {
    section,
    isSearching,
    collapsedFolderIds: state.collapsedFolderIds,
    expandedPickerFolderId: state.expandedPickerFolderId,
    onSetExpandedPickerFolderId: (folderId) => {
      state.expandedPickerFolderId = folderId;
    },
    onRerender: (focusFolderId, focusSelector) => {
      rerenderPreservingScroll(ctx, () => {
        if (focusFolderId && focusSelector) focusByDataAttr(ctx.container, '.bm-folder-row', 'folderId', focusFolderId, focusSelector);
      });
    },
    categoriesByKey: categories.byKey,
    enabledCategories: categories.openInCategories,
    enabledCategoryKeys: categories.tabEnabledKeys,
    domainRules: options.domainRules,
    bookmarkFolderColors: options.bookmarkFolderColors,
    onSetFolderColor: callbacks.onSetFolderColor,
    callbacks,
  };
}

function renderSplitBookmarkSection(
  ctx: RenderContext,
  spec: {
    sectionKey: Exclude<SectionKey, 'saved'>;
    folderSection: BookmarkFolderSection;
    label: string;
    items: readonly UnifiedBookmarkTreeItem[];
    totalCount: number;
    expanded: boolean;
    isMobileSubtree: boolean;
    emptyText: string;
    onToggle: () => void;
  },
): HTMLElement {
  const { section, body } = createSectionShell(spec.sectionKey, spec.label, spec.totalCount, spec.expanded, spec.onToggle);
  if (spec.items.length === 0) {
    body.appendChild(createEl('p', 'bm-empty', ctx.isSearching ? 'No bookmarks match your search.' : spec.emptyText));
    return section;
  }

  const folderCtx = buildFolderContext(ctx, spec.folderSection);
  for (const item of spec.items) {
    body.appendChild(
      item.kind === 'folder'
        ? renderBookmarkFolderNode(item, folderCtx, false, spec.isMobileSubtree, 1)
        : renderBookmarkLeaf(item, folderCtx, spec.isMobileSubtree),
    );
  }
  return section;
}

/**
 * Renders the proposal preview when `options.proposal` is active; otherwise renders
 * the 4 top-level collapsible sections: Saved & Unloaded, Bookmarks Toolbar,
 * Other Bookmarks, and Mobile Bookmarks.
 */
export function renderBookmarksView(container: HTMLElement, options: BookmarksViewOptions): void {
  if (options.proposal) {
    container.replaceChildren();
    if (options.proposalRenderer) options.proposalRenderer(container, options.proposal, options.categories);
    else container.appendChild(createEl('p', 'bm-empty', 'Proposed structure ready.'));
    return;
  }

  const isSearching = options.searchQuery.trim().length > 0;
  const ctx: RenderContext = { container, options, categories: buildCategoryLookup(options.categories), isSearching };
  const rawSections = buildSplitBookmarkSections(options.bookmarkRoots);
  const filtered = filterSplitBookmarkSections(rawSections, options.searchQuery);

  const { state } = options;
  const barExpanded = isSearching || !(state.toolbarSectionCollapsed ?? false);
  const otherExpanded = isSearching || !(state.otherSectionCollapsed ?? false);
  const mobileExpanded = isSearching ? filtered.mobileItems.length > 0 : !(state.mobileSectionCollapsed ?? true);

  const visibleFolders = [
    ...(barExpanded ? filtered.barItems : []),
    ...(otherExpanded ? filtered.otherItems : []),
    ...(mobileExpanded ? filtered.mobileItems : []),
  ].filter((item): item is UnifiedBookmarkFolderNode => item.kind === 'folder');
  if (state.expandedPickerFolderId !== null && !findActionableFolder(visibleFolders, state.expandedPickerFolderId)) {
    state.expandedPickerFolderId = null;
  }

  const toggleSection = (key: SectionKey, flip: () => void) => {
    flip();
    rerenderPreservingScroll(ctx, () => focusByDataAttr(container, '.bm-section', 'section', key, '.bm-section-header'));
  };

  const sections: HTMLElement[] = [
    renderSavedSection(ctx),
    renderSplitBookmarkSection(ctx, {
      sectionKey: 'bookmarks-bar',
      folderSection: 'bar',
      label: 'Bookmarks Toolbar',
      items: filtered.barItems,
      totalCount: filtered.barTotalCount,
      expanded: barExpanded,
      isMobileSubtree: false,
      emptyText: 'No bookmarks on Bookmarks Toolbar yet.',
      onToggle: () => toggleSection('bookmarks-bar', () => { state.toolbarSectionCollapsed = !(state.toolbarSectionCollapsed ?? false); }),
    }),
    renderSplitBookmarkSection(ctx, {
      sectionKey: 'other',
      folderSection: 'other',
      label: 'Other Bookmarks',
      items: filtered.otherItems,
      totalCount: filtered.otherTotalCount,
      expanded: otherExpanded,
      isMobileSubtree: false,
      emptyText: 'No bookmarks in Other Bookmarks yet.',
      onToggle: () => toggleSection('other', () => { state.otherSectionCollapsed = !(state.otherSectionCollapsed ?? false); }),
    }),
  ];

  const showMobile = options.bookmarkRoots.some((root) => root.kind === 'mobile') || rawSections.mobileItems.length > 0;
  if (showMobile) {
    sections.push(renderSplitBookmarkSection(ctx, {
      sectionKey: 'mobile',
      folderSection: 'mobile',
      label: 'Mobile Bookmarks',
      items: filtered.mobileItems,
      totalCount: filtered.mobileTotalCount,
      expanded: mobileExpanded,
      isMobileSubtree: true,
      emptyText: 'No mobile bookmarks yet.',
      onToggle: () => toggleSection('mobile', () => { state.mobileSectionCollapsed = !(state.mobileSectionCollapsed ?? true); }),
    }));
  }

  container.replaceChildren(...sections);
}

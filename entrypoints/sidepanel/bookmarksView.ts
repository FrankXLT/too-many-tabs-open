/**
 * Pure DOM renderer for the Side Panel Bookmarks tab: Saved and Unloaded Groups
 * (TMTO Saved Bundles + Recently Closed Windows), unified/roots Chrome Bookmarks
 * with CR2023 right-edge toolbar controls, pinned category dots, and reorg preview.
 */
import { filterBookmarkRoots } from '../../src/bookmarks/bookmarkTree';
import { buildUnifiedBookmarkTree, filterUnifiedBookmarkTree } from '../../src/bookmarks/unifiedBookmarkTree';
import { CLOSED_WINDOWS_MAX } from '../../src/config/constants';
import type {
  BookmarksViewMode, CategoryEntry, ChromeBookmarkLeafNode, ChromeBookmarkRoot,
  ClosedWindowSnapshot, DomainRule, ReorgProposal, SavedBookmarkBundle, SavedBookmarkItem,
  TabGroupColor, TaxonomyEnvelope, ToolbarPresence, ToolbarSliceRequest,
  UnifiedBookmarkFolderNode, UnifiedBookmarkLeafNode, UnifiedBookmarkTreeItem,
} from '../../src/models/types';
import { matchDomainRuleSync } from '../../src/storage/domainRuleStore';
import { createFaviconElement } from '../../src/ui/favicon';
import { createCaretDownIcon, createFolderIcon, createToolbarWindowIcon } from '../../src/ui/icons';
import { renderRecentlyClosedSection } from './closedWindowsView';
import { createEl } from './panelState';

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
}

export interface BookmarksViewState {
  savedSectionCollapsed: boolean;
  bookmarksSectionCollapsed: boolean;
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
}

interface CategoryLookup { byKey: Map<string, CategoryEntry>; enabledCategories: CategoryEntry[]; enabledKeys: Set<string>; }
interface RenderContext { container: HTMLElement; options: BookmarksViewOptions; categories: CategoryLookup; lowerQuery: string; isSearching: boolean; }

/** Creates default expanded UI state for the Bookmarks view. */
export function createBookmarksViewState(): BookmarksViewState {
  return {
    savedSectionCollapsed: false, bookmarksSectionCollapsed: false,
    collapsedFolderIds: new Set<string>(), expandedPickerFolderId: null, viewMode: 'unified',
  };
}

/** Returns `true` when an inline "Open in" category picker strip is currently open. */
export function hasOpenBookmarkPicker(state: BookmarksViewState): boolean { return state.expandedPickerFolderId !== null; }

/** Closes any open inline "Open in" category picker strip; returns `true` if state changed. */
export function closeBookmarkPicker(state: BookmarksViewState): boolean {
  if (state.expandedPickerFolderId === null) return false;
  state.expandedPickerFolderId = null;
  return true;
}

const getViewMode = (state: BookmarksViewState): BookmarksViewMode => state.viewMode ?? 'unified';
const getSafeHostname = (rawUrl: string): string => { try { return new URL(rawUrl).hostname.replace(/^www\./i, ''); } catch { return ''; } };
const matchesUrlQuery = (title: string, url: string, q: string): boolean =>
  title.toLowerCase().includes(q) || url.toLowerCase().includes(q) || getSafeHostname(url).toLowerCase().includes(q);

function buildCategoryLookup(categories: readonly CategoryEntry[]): CategoryLookup {
  const byKey = new Map<string, CategoryEntry>();
  const enabledCategories: CategoryEntry[] = [];
  const enabledKeys = new Set<string>();
  for (const cat of categories) {
    byKey.set(cat.categoryKey, cat);
    if (cat.enabled) { enabledCategories.push(cat); enabledKeys.add(cat.categoryKey); }
  }
  return { byKey, enabledCategories, enabledKeys };
}

const buildTaxonomyShim = (categories: readonly CategoryEntry[]): TaxonomyEnvelope => ({
  schemaVersion: 1, revision: 0, updatedAt: '', originDeviceId: '',
  protectedTabs: { ignorePinned: true, ignoreAudible: true, protectedDomains: [] },
  categories: [...categories],
});

function createChipBtn(label: string, title: string, ariaLabel: string, onClick: () => void): HTMLButtonElement {
  const btn = createEl('button', 'bm-chip-btn', label);
  btn.type = 'button'; btn.title = title; btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
  return btn;
}

function createCaretSpan(rotated = false): HTMLSpanElement {
  const caret = createEl('span', 'bm-section-caret');
  caret.setAttribute('aria-hidden', 'true');
  if (rotated) caret.style.transform = 'rotate(-90deg)';
  caret.appendChild(createCaretDownIcon());
  return caret;
}

function createBookmarkFavicon(url: string): HTMLElement {
  const el = createFaviconElement(url, undefined, 16);
  el.classList.add('bm-favicon');
  return el;
}

function createToolbarBtn(state: ToolbarPresence, onClick: () => void): HTMLButtonElement {
  const label = state === 'full' ? 'Remove from Bookmarks Bar' : 'Show on Bookmarks Bar';
  const btn = createEl('button', 'bm-toolbar-btn');
  btn.type = 'button'; btn.dataset.toolbar = state; btn.title = label; btn.setAttribute('aria-label', label);
  btn.appendChild(createToolbarWindowIcon(state));
  btn.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
  return btn;
}

function createCategoryDotSlot(label: string, color: TabGroupColor): HTMLSpanElement {
  const slot = createEl('span', 'bm-cat-dot-slot');
  slot.dataset.groupColor = color; slot.title = `Always opens in ${label}`;
  const pill = createEl('span', 'bm-cat-pill'); pill.dataset.groupColor = color;
  const dot = createEl('span', 'bm-cat-dot'); dot.setAttribute('aria-hidden', 'true');
  pill.append(dot, createEl('span', 'bm-cat-label', label));
  slot.appendChild(pill);
  return slot;
}

function createViewModeToggle(ctx: RenderContext): HTMLDivElement {
  const { state, callbacks } = ctx.options;
  const current = getViewMode(state);
  const group = createEl('div', 'bm-view-toggle');
  group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'Bookmark view mode');
  for (const [mode, label] of [['unified', 'Unified'], ['roots', 'Roots']] as const) {
    const active = current === mode;
    const btn = createEl('button', active ? 'bm-view-toggle-btn is-active' : 'bm-view-toggle-btn', label);
    btn.type = 'button'; btn.dataset.viewMode = mode; btn.setAttribute('aria-pressed', String(active));
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (getViewMode(state) === mode) return;
      state.viewMode = mode; state.expandedPickerFolderId = null;
      rerenderPreservingScroll(ctx, () => ctx.container.querySelector<HTMLElement>(`.bm-view-toggle-btn[data-view-mode="${mode}"]`)?.focus());
      callbacks.onToggleViewMode?.(mode);
    });
    group.appendChild(btn);
  }
  return group;
}

function createCollapsibleSection(
  sectionKey: 'saved' | 'bookmarks', title: string, count: number, expanded: boolean, onToggle: () => void, controls?: HTMLElement,
): { section: HTMLElement; body: HTMLDivElement } {
  const section = createEl('section', expanded ? 'bm-section' : 'bm-section is-collapsed');
  section.dataset.section = sectionKey;
  const countEl = createEl('span', 'bm-section-count', String(count));
  const titleEl = createEl('span', 'bm-section-title', title);
  const header = createEl(controls ? 'div' : 'button', 'bm-section-header');
  if (controls) {
    const toggle = createEl('button', 'bm-section-header-toggle');
    toggle.type = 'button'; toggle.setAttribute('aria-expanded', String(expanded));
    toggle.append(createCaretSpan(), titleEl);
    toggle.addEventListener('click', onToggle);
    header.append(toggle, controls, countEl);
  } else {
    (header as HTMLButtonElement).type = 'button';
    header.setAttribute('aria-expanded', String(expanded));
    header.append(createCaretSpan(), titleEl, countEl);
    header.addEventListener('click', onToggle);
  }
  const body = createEl('div', 'bm-section-body'); body.hidden = !expanded;
  section.append(header, body);
  return { section, body };
}

function collectFilteredBundles(options: BookmarksViewOptions, categories: CategoryLookup, lowerQuery: string): SavedBookmarkBundle[] {
  const seen = new Set<string>();
  const orderedKeys: string[] = [];
  for (const cat of options.categories) if (!seen.has(cat.categoryKey)) { seen.add(cat.categoryKey); orderedKeys.push(cat.categoryKey); }
  for (const key of Object.keys(options.savedBundlesByCategory)) if (!seen.has(key)) orderedKeys.push(key);
  const result: SavedBookmarkBundle[] = [];
  for (const key of orderedKeys) {
    const bundles = options.savedBundlesByCategory[key];
    if (!bundles?.length) continue;
    const catLabel = categories.byKey.get(key)?.label ?? '';
    for (const bundle of bundles) {
      if (!lowerQuery || bundle.title.toLowerCase().includes(lowerQuery) || bundle.categoryLabel.toLowerCase().includes(lowerQuery) || catLabel.toLowerCase().includes(lowerQuery)) {
        result.push(bundle); continue;
      }
      const items = bundle.items.filter((item) => matchesUrlQuery(item.title, item.url, lowerQuery));
      if (items.length > 0) result.push({ ...bundle, items });
    }
  }
  return result;
}

function filterClosedWindows(closedWindows: readonly ClosedWindowSnapshot[], categories: CategoryLookup, lowerQuery: string): ClosedWindowSnapshot[] {
  if (!lowerQuery) return [...closedWindows];
  const result: ClosedWindowSnapshot[] = [];
  for (const snap of closedWindows) {
    const catHit = snap.categoryKeys.some((k) => k.toLowerCase().includes(lowerQuery) || (categories.byKey.get(k)?.label ?? '').toLowerCase().includes(lowerQuery));
    if (catHit) { result.push(snap); continue; }
    const tabs = snap.tabs.filter((t) => matchesUrlQuery(t.title, t.reopenUrl, lowerQuery)
      || (t.categoryKey ? (categories.byKey.get(t.categoryKey)?.label ?? '') : '').toLowerCase().includes(lowerQuery));
    if (tabs.length > 0) result.push({ ...snap, tabs, tabCount: tabs.length });
  }
  return result;
}

function rerenderPreservingScroll(ctx: RenderContext, focusTarget?: () => void): void {
  const prevTop = ctx.container.scrollTop;
  renderBookmarksView(ctx.container, ctx.options);
  ctx.container.scrollTop = prevTop;
  focusTarget?.();
}

function focusFolderAction(container: HTMLElement, folderId: string, selector: string): void {
  for (const el of container.querySelectorAll<HTMLElement>('.bm-folder-row')) {
    if (el.dataset.folderId === folderId) { el.querySelector<HTMLElement>(selector)?.focus(); return; }
  }
}

const getPrimaryFolderId = (folder: UnifiedBookmarkFolderNode): string => {
  const directLeaf = folder.children.find((c): c is UnifiedBookmarkLeafNode => c.kind === 'bookmark');
  return directLeaf?.parentId ?? folder.barFolderIds[0] ?? folder.otherFolderIds[0] ?? folder.id;
};

const folderSubtreeContainsId = (folder: UnifiedBookmarkFolderNode, targetId: string): boolean =>
  folder.id === targetId || folder.children.some((c) => c.kind === 'folder' && folderSubtreeContainsId(c, targetId));

function findActionableFolder(nodes: readonly UnifiedBookmarkFolderNode[], folderId: string): UnifiedBookmarkFolderNode | null {
  for (const folder of nodes) {
    if (folder.id === folderId) return folder.directBookmarkCount > 0 ? folder : null;
    const nested = findActionableFolder(folder.children.filter((c): c is UnifiedBookmarkFolderNode => c.kind === 'folder'), folderId);
    if (nested) return nested;
  }
  return null;
}

const toDisplayLeaf = (leaf: ChromeBookmarkLeafNode, sourceRoot: ChromeBookmarkRoot['kind'], folderPath: string[]): UnifiedBookmarkLeafNode => ({
  kind: 'bookmark', id: leaf.id, parentId: leaf.parentId, title: leaf.title, url: leaf.url,
  ...(leaf.dateAdded !== undefined ? { dateAdded: leaf.dateAdded } : {}),
  sourceRoot, toolbarState: sourceRoot === 'bookmarks-bar' ? 'full' : 'none', folderPath,
});

function buildDisplayFolder(
  id: string, parentId: string, title: string, rawChildren: readonly ChromeBookmarkRoot['children'][number][],
  sourceRoot: ChromeBookmarkRoot['kind'], parentPath: string[], totalBookmarkCount: number, isRoot: boolean, dateAdded?: number,
): UnifiedBookmarkFolderNode {
  const path = isRoot ? [] : [...parentPath, title];
  const isBar = sourceRoot === 'bookmarks-bar';
  const children: UnifiedBookmarkTreeItem[] = rawChildren.map((c) =>
    c.kind === 'folder' ? buildDisplayFolder(c.id, c.parentId, c.title, c.children, sourceRoot, path, c.totalBookmarkCount, false, c.dateAdded) : toDisplayLeaf(c, sourceRoot, path),
  );
  const directIds = children.filter((c): c is UnifiedBookmarkLeafNode => c.kind === 'bookmark').map((c) => c.id);
  const subs = children.filter((c): c is UnifiedBookmarkFolderNode => c.kind === 'folder');
  const bookmarkIds = [...directIds, ...subs.flatMap((f) => (isBar ? f.barBookmarkIds : f.otherBookmarkIds))];
  const folderIds = [...(isRoot ? [] : [id]), ...subs.flatMap((f) => (isBar ? f.barFolderIds : f.otherFolderIds))];
  return {
    kind: 'folder', id, parentId, title, path, ...(dateAdded !== undefined ? { dateAdded } : {}),
    directBookmarkCount: directIds.length, totalBookmarkCount, toolbarState: isBar ? 'full' : 'none',
    barBookmarkIds: isBar ? bookmarkIds : [], otherBookmarkIds: isBar ? [] : bookmarkIds,
    barFolderIds: isBar ? folderIds : [], otherFolderIds: isBar ? [] : folderIds, children,
  };
}

const rootToDisplayFolder = (root: ChromeBookmarkRoot): UnifiedBookmarkFolderNode =>
  buildDisplayFolder(root.id, '', root.title, root.children, root.kind, [], root.totalBookmarkCount, true);

function renderBundleItemRow(bundle: SavedBookmarkBundle, item: SavedBookmarkItem, ctx: RenderContext): HTMLDivElement {
  const row = createEl('div', 'bm-leaf-row');
  row.dataset.bookmarkId = item.bookmarkId;
  const host = getSafeHostname(item.url);
  const label = item.title || host || item.url;
  const titleEl = createEl('span', 'bm-title', label);
  titleEl.title = host ? `${label} — ${host}` : label;
  const openItem = () => ctx.options.callbacks.onOpenBundleItem(bundle.folderId, item.bookmarkId, bundle.categoryKey);
  const actions = createEl('div', 'bm-leaf-actions bm-row-actions');
  actions.appendChild(createChipBtn('Open', `Open ${label}`, `Open ${label}`, openItem));
  row.append(createBookmarkFavicon(item.url), titleEl);
  if (host) row.appendChild(createEl('span', 'bm-domain', host));
  row.appendChild(actions);
  row.addEventListener('click', (e) => { if (!(e.target instanceof Element && e.target.closest('button'))) openItem(); });
  return row;
}

function renderSavedBundle(bundle: SavedBookmarkBundle, ctx: RenderContext): HTMLDivElement {
  const cat = ctx.categories.byKey.get(bundle.categoryKey);
  const color: TabGroupColor = cat?.color ?? 'grey';
  const catLabel = cat?.label || bundle.categoryLabel;
  const displayTitle = bundle.title || catLabel || 'Saved group';
  const group = createEl('div', 'bm-bundle');
  group.dataset.groupColor = color;
  const header = createEl('div', 'bm-bundle-header');
  header.dataset.groupColor = color;
  const titleEl = createEl('span', 'bm-bundle-title', catLabel && catLabel !== displayTitle ? `${displayTitle} · ${catLabel}` : displayTitle);
  titleEl.title = catLabel && catLabel !== displayTitle ? `${displayTitle} (${catLabel})` : displayTitle;
  const actions = createEl('div', 'bm-bundle-actions bm-row-actions');
  actions.append(
    createChipBtn('Open (Keep)', `Open tabs from ${displayTitle} and keep saved bundle`, `Open ${displayTitle} and keep saved`,
      () => ctx.options.callbacks.onOpenBundleKeep(bundle.folderId, bundle.categoryKey)),
    createChipBtn('Open & Clear', `Open tabs from ${displayTitle} and remove saved bundle`, `Open ${displayTitle} and clear saved bundle`,
      () => ctx.options.callbacks.onOpenBundleAndClear(bundle.folderId, bundle.categoryKey)),
  );
  header.append(titleEl, createEl('span', 'bm-bundle-count', String(bundle.items.length)), actions);
  const trunk = createEl('div', 'bm-trunk-children');
  trunk.dataset.groupColor = color;
  for (const item of bundle.items) trunk.appendChild(renderBundleItemRow(bundle, item, ctx));
  group.append(header, trunk);
  return group;
}

function renderSavedSection(ctx: RenderContext): HTMLElement {
  const { options, categories, lowerQuery, isSearching } = ctx;
  const bundles = collectFilteredBundles(options, categories, lowerQuery);
  const closedWindows = filterClosedWindows(options.closedWindows, categories, lowerQuery);
  const totalCount = bundles.length + Math.min(closedWindows.length, CLOSED_WINDOWS_MAX);
  const expanded = isSearching || !options.state.savedSectionCollapsed;
  const { section, body } = createCollapsibleSection('saved', 'Saved and Unloaded Groups', totalCount, expanded, () => {
    options.state.savedSectionCollapsed = !options.state.savedSectionCollapsed;
    rerenderPreservingScroll(ctx, () => ctx.container.querySelector<HTMLElement>('[data-section="saved"] > .bm-section-header')?.focus());
  });
  if (bundles.length === 0 && closedWindows.length === 0) {
    body.appendChild(createEl('p', 'bm-empty', isSearching ? 'No saved groups or closed windows match your search.' : 'No saved groups or recently closed windows yet.'));
    return section;
  }
  for (const bundle of bundles) body.appendChild(renderSavedBundle(bundle, ctx));
  if (closedWindows.length > 0) {
    renderRecentlyClosedSection(body, closedWindows, buildTaxonomyShim(options.categories), {
      onReopenWindow: (id) => options.callbacks.onReopenClosedWindow(id),
      onOpenClosedTab: (id, idx) => {
        const tab = closedWindows.find((item) => item.snapshotId === id)?.tabs[idx];
        if (tab) options.callbacks.onOpenClosedWindowTab(id, tab.reopenUrl, tab.categoryKey);
      },
      onDismissWindow: (id) => options.callbacks.onDismissClosedWindow(id),
    });
  }
  return section;
}

function renderCategoryPicker(folder: UnifiedBookmarkFolderNode, ctx: RenderContext): HTMLDivElement {
  const folderTitle = folder.title || 'Untitled folder';
  const strip = createEl('div', 'bm-cat-picker');
  strip.setAttribute('role', 'group'); strip.setAttribute('aria-label', `Open ${folderTitle} bookmarks in category`);
  if (ctx.categories.enabledCategories.length === 0) { strip.appendChild(createEl('span', 'bm-empty', 'No enabled categories')); return strip; }
  for (const cat of ctx.categories.enabledCategories) {
    const chip = createEl('button', 'bm-cat-pick-chip', cat.label);
    chip.type = 'button'; chip.dataset.groupColor = cat.color;
    chip.title = `Open ${folderTitle} in ${cat.label}`; chip.setAttribute('aria-label', `Open ${folderTitle} in ${cat.label}`);
    chip.addEventListener('click', (e) => {
      e.stopPropagation(); ctx.options.state.expandedPickerFolderId = null; rerenderPreservingScroll(ctx);
      ctx.options.callbacks.onOpenFolderAsSubgroup(getPrimaryFolderId(folder), cat.categoryKey);
    });
    strip.appendChild(chip);
  }
  return strip;
}

function renderBookmarkLeaf(leaf: UnifiedBookmarkLeafNode, ctx: RenderContext, isMobileSubtree = false): HTMLDivElement {
  const row = createEl('div', 'bm-leaf-row'); row.dataset.bookmarkId = leaf.id;
  const host = getSafeHostname(leaf.url);
  const label = leaf.title || host || leaf.url;
  const main = createEl('button', 'bm-leaf-main'); main.type = 'button';
  main.setAttribute('aria-label', host ? `Open bookmark ${label} (${host})` : `Open bookmark ${label}`);
  const titleEl = createEl('span', 'bm-title', label); titleEl.title = host ? `${label} — ${host}` : label;
  main.append(createBookmarkFavicon(leaf.url), titleEl);
  if (host) main.appendChild(createEl('span', 'bm-domain', host));
  const match = matchDomainRuleSync(leaf.url, ctx.options.domainRules, ctx.categories.enabledKeys);
  const targetCat = match?.rule.pinned ? ctx.categories.byKey.get(match.rule.categoryKey) : undefined;
  if (targetCat) main.appendChild(createCategoryDotSlot(targetCat.label, targetCat.color));
  main.addEventListener('click', () => ctx.options.callbacks.onOpenSingleBookmark(leaf.id));
  row.appendChild(main);
  if (!isMobileSubtree) row.appendChild(createToolbarBtn(leaf.toolbarState, () => ctx.options.callbacks.onToggleToolbar?.({
    targetKind: 'bookmark', bookmarkId: leaf.id, promote: leaf.toolbarState !== 'full', title: leaf.title,
  })));
  return row;
}

function buildFolderActions(folder: UnifiedBookmarkFolderNode, pickerOpen: boolean, ctx: RenderContext): HTMLDivElement {
  const { state, callbacks } = ctx.options;
  const folderTitle = folder.title || 'Untitled folder';
  const primaryId = getPrimaryFolderId(folder);
  const actions = createEl('div', 'bm-folder-actions');
  const openInBtn = createChipBtn('Open in', `Choose a category for ${folderTitle}`, `Open ${folderTitle} in a category`, () => {
    state.expandedPickerFolderId = pickerOpen ? null : folder.id;
    rerenderPreservingScroll(ctx, () => focusFolderAction(ctx.container, folder.id, '.bm-chip-open-in'));
  });
  openInBtn.classList.add('bm-chip-open-in'); openInBtn.setAttribute('aria-expanded', String(pickerOpen));
  actions.append(
    createChipBtn('Subgroup', `Open ${folderTitle} as a subgroup`, `Open ${folderTitle} as a subgroup`, () => callbacks.onOpenFolderAsSubgroup(primaryId, null)),
    openInBtn,
    createChipBtn('Auto-Sort', `Open and auto-sort ${folderTitle}`, `Open and auto-sort ${folderTitle}`, () => callbacks.onOpenFolderAutoSort(primaryId)),
  );
  return actions;
}

function renderFolderNode(folder: UnifiedBookmarkFolderNode, ctx: RenderContext, isSystemRoot = false, isMobileSubtree = false): HTMLDivElement {
  const { state, callbacks } = ctx.options;
  const folderTitle = folder.title || 'Untitled folder';
  const expanded = ctx.isSearching || !state.collapsedFolderIds.has(folder.id);
  const isActionable = !isSystemRoot && folder.directBookmarkCount > 0;
  const pickerOpen = isActionable && state.expandedPickerFolderId === folder.id;
  const wrapper = createEl('div', 'bm-folder'); wrapper.dataset.folderId = folder.id;
  const row = createEl('div', 'bm-folder-row'); row.dataset.folderId = folder.id; row.dataset.pickerOpen = String(pickerOpen);
  if (isSystemRoot) row.dataset.systemRoot = 'true';
  const toggle = createEl('button', 'bm-folder-toggle'); toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(expanded)); toggle.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${folderTitle}`);
  const folderIcon = createFolderIcon(); folderIcon.setAttribute('aria-hidden', 'true');
  const titleEl = createEl('span', 'bm-title', folderTitle); titleEl.title = folderTitle;
  toggle.append(createCaretSpan(!expanded), folderIcon, titleEl);
  const toggleCollapse = () => {
    if (state.collapsedFolderIds.has(folder.id)) state.collapsedFolderIds.delete(folder.id);
    else {
      state.collapsedFolderIds.add(folder.id);
      if (state.expandedPickerFolderId !== null && folderSubtreeContainsId(folder, state.expandedPickerFolderId)) state.expandedPickerFolderId = null;
    }
    rerenderPreservingScroll(ctx, () => focusFolderAction(ctx.container, folder.id, '.bm-folder-toggle'));
  };
  toggle.addEventListener('click', (e) => { e.stopPropagation(); toggleCollapse(); });
  row.addEventListener('click', (e) => { if (!(e.target instanceof Element && e.target.closest('.bm-folder-actions, .bm-toolbar-btn'))) toggleCollapse(); });
  row.append(toggle, createEl('span', 'bm-count-badge', String(folder.totalBookmarkCount)));
  if (isActionable) row.appendChild(buildFolderActions(folder, pickerOpen, ctx));
  if (!isSystemRoot && !isMobileSubtree && folder.totalBookmarkCount > 0) row.appendChild(createToolbarBtn(folder.toolbarState, () => callbacks.onToggleToolbar?.({
    targetKind: 'folder', barBookmarkIds: folder.barBookmarkIds, otherBookmarkIds: folder.otherBookmarkIds,
    barFolderIds: folder.barFolderIds, otherFolderIds: folder.otherFolderIds, path: folder.path, title: folder.title,
    promote: folder.toolbarState !== 'full',
  })));
  wrapper.appendChild(row);
  if (pickerOpen) wrapper.appendChild(renderCategoryPicker(folder, ctx));
  if (expanded && folder.children.length > 0) {
    const childrenWrap = createEl('div', 'bm-trunk-children');
    for (const child of folder.children) childrenWrap.appendChild(child.kind === 'folder' ? renderFolderNode(child, ctx, false, isMobileSubtree) : renderBookmarkLeaf(child, ctx, isMobileSubtree));
    wrapper.appendChild(childrenWrap);
  }
  return wrapper;
}

function renderBookmarksSection(ctx: RenderContext): HTMLElement {
  const { options, isSearching } = ctx;
  const mode = getViewMode(options.state);
  const expanded = isSearching || !options.state.bookmarksSectionCollapsed;
  const unified = mode === 'unified' ? filterUnifiedBookmarkTree(buildUnifiedBookmarkTree(options.bookmarkRoots), options.searchQuery) : null;
  const filteredRoots = mode === 'roots' ? filterBookmarkRoots(options.bookmarkRoots, options.searchQuery) : [];
  const rootFolders = filteredRoots.map(rootToDisplayFolder);
  const totalCount = unified ? unified.totalBookmarkCount : rootFolders.reduce((sum, r) => sum + r.totalBookmarkCount, 0);
  const userFolders = (unified ? [...unified.items, ...(unified.mobileRoot?.children ?? [])] : rootFolders.flatMap((r) => r.children))
    .filter((c): c is UnifiedBookmarkFolderNode => c.kind === 'folder');
  if (options.state.expandedPickerFolderId !== null && (!expanded || !findActionableFolder(userFolders, options.state.expandedPickerFolderId))) {
    options.state.expandedPickerFolderId = null;
  }
  const { section, body } = createCollapsibleSection('bookmarks', 'Chrome Bookmarks', totalCount, expanded, () => {
    options.state.bookmarksSectionCollapsed = !options.state.bookmarksSectionCollapsed;
    if (options.state.bookmarksSectionCollapsed) options.state.expandedPickerFolderId = null;
    rerenderPreservingScroll(ctx, () => ctx.container.querySelector<HTMLElement>('[data-section="bookmarks"] .bm-section-header-toggle')?.focus());
  }, createViewModeToggle(ctx));
  if (!(unified ? unified.items.length > 0 || unified.mobileRoot !== null : rootFolders.length > 0)) {
    body.appendChild(createEl('p', 'bm-empty', isSearching ? 'No bookmarks match your search.' : 'No Chrome bookmarks found.'));
    return section;
  }
  if (unified) {
    for (const item of unified.items) body.appendChild(item.kind === 'folder' ? renderFolderNode(item, ctx) : renderBookmarkLeaf(item, ctx));
    if (unified.mobileRoot) { const w = createEl('div', 'bm-root'); w.appendChild(renderFolderNode(unified.mobileRoot, ctx, true, true)); body.appendChild(w); }
  } else {
    for (const [i, rf] of rootFolders.entries()) { const w = createEl('div', 'bm-root'); w.appendChild(renderFolderNode(rf, ctx, true, filteredRoots[i]?.kind === 'mobile')); body.appendChild(w); }
  }
  return section;
}

/**
 * Renders the proposal preview when `options.proposal` is active, otherwise renders
 * Saved and Unloaded Groups plus the Unified/Roots Chrome Bookmarks section.
 */
export function renderBookmarksView(container: HTMLElement, options: BookmarksViewOptions): void {
  if (options.proposal) {
    container.replaceChildren();
    if (options.proposalRenderer) options.proposalRenderer(container, options.proposal, options.categories);
    else container.appendChild(createEl('p', 'bm-empty', 'Proposed structure ready.'));
    return;
  }
  const lowerQuery = options.searchQuery.trim().toLowerCase();
  const ctx: RenderContext = { container, options, categories: buildCategoryLookup(options.categories), lowerQuery, isSearching: lowerQuery.length > 0 };
  container.replaceChildren(renderSavedSection(ctx), renderBookmarksSection(ctx));
}

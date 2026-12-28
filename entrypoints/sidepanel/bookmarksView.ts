/**
 * Pure DOM renderer for the Side Panel Bookmarks tab: Saved and Unloaded Groups
 * (TMTO Saved Bundles + Recently Closed Windows) and the Chrome Bookmarks Tree
 * with inline folder actions and pinned "→ Category" tags.
 */
import { filterBookmarkRoots } from '../../src/bookmarks/bookmarkTree';
import { CLOSED_WINDOWS_MAX } from '../../src/config/constants';
import type {
  CategoryEntry, ChromeBookmarkFolderNode, ChromeBookmarkLeafNode, ChromeBookmarkRoot,
  ClosedWindowSnapshot, DomainRule, SavedBookmarkBundle, SavedBookmarkItem,
  TabGroupColor, TaxonomyEnvelope,
} from '../../src/models/types';
import { matchDomainRuleSync } from '../../src/storage/domainRuleStore';
import { createFaviconElement } from '../../src/ui/favicon';
import { createCaretDownIcon, createFolderIcon } from '../../src/ui/icons';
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
}

export interface BookmarksViewState {
  savedSectionCollapsed: boolean;
  bookmarksSectionCollapsed: boolean;
  collapsedFolderIds: Set<string>;
  expandedPickerFolderId: string | null;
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
}

interface CategoryLookup { byKey: Map<string, CategoryEntry>; enabledCategories: CategoryEntry[]; enabledKeys: Set<string>; }
interface RenderContext { container: HTMLElement; options: BookmarksViewOptions; categories: CategoryLookup; lowerQuery: string; isSearching: boolean; }

/** Creates default expanded UI state for the Bookmarks view. */
export function createBookmarksViewState(): BookmarksViewState {
  return { savedSectionCollapsed: false, bookmarksSectionCollapsed: false, collapsedFolderIds: new Set<string>(), expandedPickerFolderId: null };
}

/** Returns `true` when an inline "Open in" category picker strip is currently open. */
export function hasOpenBookmarkPicker(state: BookmarksViewState): boolean { return state.expandedPickerFolderId !== null; }

/** Closes any open inline "Open in" category picker strip; returns `true` if state changed. */
export function closeBookmarkPicker(state: BookmarksViewState): boolean {
  if (state.expandedPickerFolderId === null) return false;
  state.expandedPickerFolderId = null;
  return true;
}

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

function createCollapsibleSection(
  sectionKey: 'saved' | 'bookmarks', title: string, count: number, expanded: boolean, onToggle: () => void,
): { section: HTMLElement; body: HTMLDivElement } {
  const section = createEl('section', expanded ? 'bm-section' : 'bm-section is-collapsed');
  section.dataset.section = sectionKey;
  const header = createEl('button', 'bm-section-header');
  header.type = 'button'; header.setAttribute('aria-expanded', String(expanded));
  header.append(createCaretSpan(), createEl('span', 'bm-section-title', title), createEl('span', 'bm-section-count', String(count)));
  header.addEventListener('click', onToggle);
  const body = createEl('div', 'bm-section-body');
  body.hidden = !expanded;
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

const folderSubtreeContainsId = (folder: ChromeBookmarkFolderNode, targetId: string): boolean =>
  folder.id === targetId || folder.children.some((c) => c.kind === 'folder' && folderSubtreeContainsId(c, targetId));

function findActionableFolder(nodes: readonly ChromeBookmarkFolderNode[], folderId: string): ChromeBookmarkFolderNode | null {
  for (const folder of nodes) {
    if (folder.id === folderId) return folder.directBookmarkCount > 0 ? folder : null;
    const nested = findActionableFolder(folder.children.filter((c): c is { kind: 'folder' } & ChromeBookmarkFolderNode => c.kind === 'folder'), folderId);
    if (nested) return nested;
  }
  return null;
}

const rootToFolderNode = (root: ChromeBookmarkRoot): ChromeBookmarkFolderNode => ({
  id: root.id, parentId: '', title: root.title,
  directBookmarkCount: root.children.reduce((n, c) => n + (c.kind === 'bookmark' ? 1 : 0), 0),
  totalBookmarkCount: root.totalBookmarkCount, children: root.children,
});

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

function renderCategoryPicker(folder: ChromeBookmarkFolderNode, ctx: RenderContext): HTMLDivElement {
  const folderTitle = folder.title || 'Untitled folder';
  const strip = createEl('div', 'bm-cat-picker');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', `Open ${folderTitle} bookmarks in category`);
  if (ctx.categories.enabledCategories.length === 0) { strip.appendChild(createEl('span', 'bm-empty', 'No enabled categories')); return strip; }
  for (const cat of ctx.categories.enabledCategories) {
    const chip = createEl('button', 'bm-cat-pick-chip', cat.label);
    chip.type = 'button'; chip.dataset.groupColor = cat.color;
    chip.title = `Open ${folderTitle} in ${cat.label}`; chip.setAttribute('aria-label', `Open ${folderTitle} in ${cat.label}`);
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.options.state.expandedPickerFolderId = null;
      rerenderPreservingScroll(ctx);
      ctx.options.callbacks.onOpenFolderAsSubgroup(folder.id, cat.categoryKey);
    });
    strip.appendChild(chip);
  }
  return strip;
}

function renderBookmarkLeaf(leaf: ChromeBookmarkLeafNode, ctx: RenderContext): HTMLButtonElement {
  const btn = createEl('button', 'bm-leaf-row');
  btn.type = 'button'; btn.dataset.bookmarkId = leaf.id;
  const host = getSafeHostname(leaf.url);
  const label = leaf.title || host || leaf.url;
  const titleEl = createEl('span', 'bm-title', label);
  titleEl.title = host ? `${label} — ${host}` : label;
  btn.setAttribute('aria-label', host ? `Open bookmark ${label} (${host})` : `Open bookmark ${label}`);
  btn.append(createBookmarkFavicon(leaf.url), titleEl);
  if (host) btn.appendChild(createEl('span', 'bm-domain', host));
  const match = matchDomainRuleSync(leaf.url, ctx.options.domainRules, ctx.categories.enabledKeys);
  if (match?.rule.pinned) {
    const targetCat = ctx.categories.byKey.get(match.rule.categoryKey);
    if (targetCat) {
      const tag = createEl('span', 'bm-always-tag', `→ ${targetCat.label}`);
      tag.dataset.groupColor = targetCat.color; tag.title = `Always opens in ${targetCat.label}`;
      btn.appendChild(tag);
    }
  }
  btn.addEventListener('click', () => ctx.options.callbacks.onOpenSingleBookmark(leaf.id));
  return btn;
}

function buildFolderActions(folder: ChromeBookmarkFolderNode, pickerOpen: boolean, ctx: RenderContext): HTMLDivElement {
  const { state, callbacks } = ctx.options;
  const folderTitle = folder.title || 'Untitled folder';
  const actions = createEl('div', 'bm-folder-actions');
  const openInBtn = createChipBtn('Open in', `Choose a category for ${folderTitle}`, `Open ${folderTitle} in a category`, () => {
    state.expandedPickerFolderId = pickerOpen ? null : folder.id;
    rerenderPreservingScroll(ctx, () => focusFolderAction(ctx.container, folder.id, '.bm-chip-open-in'));
  });
  openInBtn.classList.add('bm-chip-open-in');
  openInBtn.setAttribute('aria-expanded', String(pickerOpen));
  actions.append(
    createChipBtn('Subgroup', `Open ${folderTitle} as a subgroup`, `Open ${folderTitle} as a subgroup`, () => callbacks.onOpenFolderAsSubgroup(folder.id, null)),
    openInBtn,
    createChipBtn('Auto-Sort', `Open and auto-sort ${folderTitle}`, `Open and auto-sort ${folderTitle}`, () => callbacks.onOpenFolderAutoSort(folder.id)),
  );
  return actions;
}

function renderFolderNode(folder: ChromeBookmarkFolderNode, ctx: RenderContext, isSystemRoot = false): HTMLDivElement {
  const { state } = ctx.options;
  const folderTitle = folder.title || 'Untitled folder';
  const expanded = ctx.isSearching || !state.collapsedFolderIds.has(folder.id);
  const isActionable = !isSystemRoot && folder.directBookmarkCount > 0;
  const pickerOpen = isActionable && state.expandedPickerFolderId === folder.id;

  const wrapper = createEl('div', 'bm-folder');
  wrapper.dataset.folderId = folder.id;
  const row = createEl('div', 'bm-folder-row');
  row.dataset.folderId = folder.id; row.dataset.pickerOpen = String(pickerOpen);
  if (isSystemRoot) row.dataset.systemRoot = 'true';

  const toggle = createEl('button', 'bm-folder-toggle');
  toggle.type = 'button'; toggle.setAttribute('aria-expanded', String(expanded));
  toggle.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${folderTitle}`);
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
  row.addEventListener('click', (e) => { if (!(e.target instanceof Element && e.target.closest('.bm-folder-actions'))) toggleCollapse(); });
  row.append(toggle, createEl('span', 'bm-count-badge', String(folder.totalBookmarkCount)));
  if (isActionable) row.appendChild(buildFolderActions(folder, pickerOpen, ctx));
  wrapper.appendChild(row);
  if (pickerOpen) wrapper.appendChild(renderCategoryPicker(folder, ctx));
  if (expanded && folder.children.length > 0) {
    const childrenWrap = createEl('div', 'bm-trunk-children');
    for (const child of folder.children) childrenWrap.appendChild(child.kind === 'folder' ? renderFolderNode(child, ctx) : renderBookmarkLeaf(child, ctx));
    wrapper.appendChild(childrenWrap);
  }
  return wrapper;
}

function renderBookmarksSection(ctx: RenderContext): HTMLElement {
  const { options, isSearching } = ctx;
  const filteredRoots = filterBookmarkRoots(options.bookmarkRoots, options.searchQuery);
  const rootFolders = filteredRoots.map(rootToFolderNode);
  const totalCount = filteredRoots.reduce((sum, root) => sum + root.totalBookmarkCount, 0);
  const expanded = isSearching || !options.state.bookmarksSectionCollapsed;
  const userFolders = rootFolders.flatMap((root) => root.children.filter((c): c is { kind: 'folder' } & ChromeBookmarkFolderNode => c.kind === 'folder'));
  if (options.state.expandedPickerFolderId !== null && (!expanded || !findActionableFolder(userFolders, options.state.expandedPickerFolderId))) {
    options.state.expandedPickerFolderId = null;
  }
  const { section, body } = createCollapsibleSection('bookmarks', 'Chrome Bookmarks Tree', totalCount, expanded, () => {
    options.state.bookmarksSectionCollapsed = !options.state.bookmarksSectionCollapsed;
    if (options.state.bookmarksSectionCollapsed) options.state.expandedPickerFolderId = null;
    rerenderPreservingScroll(ctx, () => ctx.container.querySelector<HTMLElement>('[data-section="bookmarks"] > .bm-section-header')?.focus());
  });
  if (rootFolders.length === 0) {
    body.appendChild(createEl('p', 'bm-empty', isSearching ? 'No bookmarks match your search.' : 'No Chrome bookmarks found.'));
    return section;
  }
  for (const rootFolder of rootFolders) {
    const rootWrap = createEl('div', 'bm-root');
    rootWrap.appendChild(renderFolderNode(rootFolder, ctx, true));
    body.appendChild(rootWrap);
  }
  return section;
}

/**
 * Renders both the Saved and Unloaded Groups section and the Chrome Bookmarks Tree
 * section into `container`. Re-renders preserve scroll position on in-place toggles.
 */
export function renderBookmarksView(container: HTMLElement, options: BookmarksViewOptions): void {
  const lowerQuery = options.searchQuery.trim().toLowerCase();
  const ctx: RenderContext = { container, options, categories: buildCategoryLookup(options.categories), lowerQuery, isSearching: lowerQuery.length > 0 };
  container.replaceChildren(renderSavedSection(ctx), renderBookmarksSection(ctx));
}

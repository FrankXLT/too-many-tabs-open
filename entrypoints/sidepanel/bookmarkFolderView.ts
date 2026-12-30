/**
 * Pure DOM renderer for Chrome Bookmarks Tree folders and leaf bookmark rows,
 * including stepped greyscale folder pills, explicit user color overrides,
 * inline "Open in" + "Folder color" pickers, pinned domain category dots,
 * and CR2023 right-edge toolbar promotion buttons.
 */
import { buildFolderColorKey } from '../../src/bookmarks/unifiedBookmarkTree';
import { TAB_GROUP_COLORS } from '../../src/config/constants';
import type {
  CategoryEntry,
  DomainRule,
  TabGroupColor,
  ToolbarPresence,
  ToolbarSliceRequest,
  UnifiedBookmarkFolderNode,
  UnifiedBookmarkLeafNode,
} from '../../src/models/types';
import { matchDomainRuleSync } from '../../src/storage/domainRuleStore';
import { createFaviconElement } from '../../src/ui/favicon';
import { createCaretDownIcon, createFolderIcon, createToolbarWindowIcon } from '../../src/ui/icons';
import {
  bindDraggableBookmarkFolder,
  bindDraggableBookmarkLeaf,
  type BookmarkDragCallbacks,
} from './bookmarkDragDrop';
import { createEl } from './panelState';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CHROMATIC_GROUP_COLORS = TAB_GROUP_COLORS.filter(
  (color): color is Exclude<TabGroupColor, 'grey'> => color !== 'grey',
);

export type BookmarkFolderSection = 'unified' | 'bar' | 'other' | 'mobile';

export interface BookmarkFolderCallbacks {
  onOpenSingleBookmark: (bookmarkId: string) => void;
  onOpenFolderAsSubgroup: (folderId: string, targetCategoryKey?: string | null) => void;
  onOpenFolderAutoSort: (folderId: string) => void;
  onToggleToolbar?: (req: ToolbarSliceRequest) => void;
  onSetFolderColor?: (pathKey: string, color: TabGroupColor | null) => void;
}

export interface BookmarkFolderRenderContext {
  section?: BookmarkFolderSection;
  isSearching: boolean;
  collapsedFolderIds: Set<string>;
  expandedPickerFolderId: string | null;
  onSetExpandedPickerFolderId?: (folderId: string | null) => void;
  onRerender?: (focusFolderId?: string, focusSelector?: string) => void;
  categoriesByKey: ReadonlyMap<string, CategoryEntry>;
  enabledCategories: readonly CategoryEntry[];
  enabledCategoryKeys: ReadonlySet<string>;
  domainRules: readonly DomainRule[];
  bookmarkFolderColors?: Readonly<Record<string, TabGroupColor>>;
  onSetFolderColor?: (pathKey: string, color: TabGroupColor | null) => void;
  protectedFolderKeys?: ReadonlySet<string>;
  dragCallbacks?: BookmarkDragCallbacks;
  dragCleanups?: Array<() => void>;
  callbacks: BookmarkFolderCallbacks;
}

function setDataAttrs(el: HTMLElement, pairs: ReadonlyArray<readonly [string, string, string]>): void {
  for (const [camelKey, kebabAttr, value] of pairs) {
    el.dataset[camelKey] = value;
    el.setAttribute(kebabAttr, value);
  }
}

function createSvgNode(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function createProtectedLockIcon(): HTMLSpanElement {
  const badge = createEl('span', 'bm-protected-lock');
  badge.setAttribute('aria-label', 'Protected from Reorganize');
  badge.title = 'Protected from Reorganize';
  const svg = createSvgNode('svg', {
    viewBox: '0 0 12 12', width: '12', height: '12', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false',
  });
  svg.append(
    createSvgNode('rect', { x: '2.25', y: '5.5', width: '7.5', height: '5', rx: '1.25' }),
    createSvgNode('path', { d: 'M4 5.5V3.75a2 2 0 0 1 4 0V5.5' }),
  );
  badge.appendChild(svg);
  return badge;
}

function getSafeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function getPrimaryFolderId(folder: UnifiedBookmarkFolderNode): string {
  const directLeaf = folder.children.find((c): c is UnifiedBookmarkLeafNode => c.kind === 'bookmark');
  return directLeaf?.parentId ?? folder.barFolderIds[0] ?? folder.otherFolderIds[0] ?? folder.id;
}

function resolveNodeIndex(node: UnifiedBookmarkLeafNode | UnifiedBookmarkFolderNode, fallbackIndex: number): number {
  const rawIndex = (node as (UnifiedBookmarkLeafNode | UnifiedBookmarkFolderNode) & { index?: unknown }).index;
  return typeof rawIndex === 'number' && Number.isFinite(rawIndex) ? rawIndex : fallbackIndex;
}

/** Returns `true` when `targetId` matches `folder` or any nested descendant folder. */
export const folderSubtreeContainsId = (folder: UnifiedBookmarkFolderNode, targetId: string): boolean =>
  folder.id === targetId || folder.children.some((c) => c.kind === 'folder' && folderSubtreeContainsId(c, targetId));

/** Finds an actionable folder (with direct bookmarks) matching `folderId` within `nodes`. */
export function findActionableFolder(
  nodes: readonly UnifiedBookmarkFolderNode[],
  folderId: string,
): UnifiedBookmarkFolderNode | null {
  for (const folder of nodes) {
    if (folder.id === folderId) return folder.directBookmarkCount > 0 ? folder : null;
    const nested = findActionableFolder(
      folder.children.filter((c): c is UnifiedBookmarkFolderNode => c.kind === 'folder'),
      folderId,
    );
    if (nested) return nested;
  }
  return null;
}

function createChipBtn(label: string, title: string, ariaLabel: string, onClick: () => void): HTMLButtonElement {
  const btn = createEl('button', 'bm-chip-btn', label);
  btn.type = 'button';
  btn.title = title;
  btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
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
  btn.type = 'button';
  btn.dataset.toolbar = state;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.appendChild(createToolbarWindowIcon(state));
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return btn;
}

function createCategoryDotSlot(label: string, color: TabGroupColor): HTMLSpanElement {
  const slot = createEl('span', 'bm-cat-dot-slot');
  slot.dataset.groupColor = color;
  slot.title = `Always opens in ${label}`;
  const pill = createEl('span', 'bm-cat-pill');
  pill.dataset.groupColor = color;
  const dot = createEl('span', 'bm-cat-dot');
  dot.setAttribute('aria-hidden', 'true');
  pill.append(dot, createEl('span', 'bm-cat-label', label));
  slot.appendChild(pill);
  return slot;
}

function setPickerFolderId(ctx: BookmarkFolderRenderContext, nextId: string | null): void {
  ctx.expandedPickerFolderId = nextId;
  ctx.onSetExpandedPickerFolderId?.(nextId);
}

function renderFolderColorRow(
  colorKey: string,
  pinnedColor: TabGroupColor | undefined,
  onSetFolderColor: (pathKey: string, color: TabGroupColor | null) => void,
): HTMLDivElement {
  const row = createEl('div', 'bm-folder-color-row');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Folder color');

  row.appendChild(createEl('span', 'bm-folder-color-label', 'Folder color'));

  for (const color of CHROMATIC_GROUP_COLORS) {
    const selected = pinnedColor === color;
    const swatch = createEl('button', selected ? 'bm-color-swatch is-selected' : 'bm-color-swatch');
    swatch.type = 'button';
    swatch.dataset.groupColor = color;
    swatch.title = `Folder color ${color}`;
    swatch.setAttribute('aria-label', `Folder color ${color}`);
    swatch.setAttribute('aria-pressed', String(selected));
    swatch.addEventListener('click', (e) => {
      e.stopPropagation();
      onSetFolderColor(colorKey, color);
    });
    row.appendChild(swatch);
  }

  const isDefault = !pinnedColor || pinnedColor === 'grey';
  const resetBtn = createEl('button', isDefault ? 'bm-color-reset is-selected' : 'bm-color-reset', 'Grey (default)');
  resetBtn.type = 'button';
  resetBtn.setAttribute('aria-pressed', String(isDefault));
  resetBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onSetFolderColor(colorKey, null);
  });
  row.appendChild(resetBtn);

  return row;
}

function renderCategoryPicker(
  folder: UnifiedBookmarkFolderNode,
  colorKey: string,
  pinnedColor: TabGroupColor | undefined,
  ctx: BookmarkFolderRenderContext,
): HTMLDivElement {
  const folderTitle = folder.title || 'Untitled folder';
  const strip = createEl('div', 'bm-cat-picker');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', `Open ${folderTitle} bookmarks in category`);

  if (ctx.enabledCategories.length === 0) {
    strip.appendChild(createEl('span', 'bm-empty', 'No enabled categories'));
  } else {
    for (const cat of ctx.enabledCategories) {
      const chip = createEl('button', 'bm-cat-pick-chip', cat.label);
      chip.type = 'button';
      chip.dataset.groupColor = cat.color;
      chip.title = `Open ${folderTitle} in ${cat.label}`;
      chip.setAttribute('aria-label', `Open ${folderTitle} in ${cat.label}`);
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        setPickerFolderId(ctx, null);
        ctx.onRerender?.();
        ctx.callbacks.onOpenFolderAsSubgroup(getPrimaryFolderId(folder), cat.categoryKey);
      });
      strip.appendChild(chip);
    }
  }

  const setFolderColor = ctx.onSetFolderColor ?? ctx.callbacks.onSetFolderColor;
  if (setFolderColor && colorKey) {
    strip.appendChild(renderFolderColorRow(colorKey, pinnedColor, setFolderColor));
  }

  return strip;
}

function buildFolderActions(
  folder: UnifiedBookmarkFolderNode,
  pickerOpen: boolean,
  ctx: BookmarkFolderRenderContext,
): HTMLDivElement {
  const folderTitle = folder.title || 'Untitled folder';
  const primaryId = getPrimaryFolderId(folder);
  const actions = createEl('div', 'bm-folder-actions');
  const openInBtn = createChipBtn(
    'Open in',
    `Choose a category for ${folderTitle}`,
    `Open ${folderTitle} in a category`,
    () => {
      setPickerFolderId(ctx, pickerOpen ? null : folder.id);
      ctx.onRerender?.(folder.id, '.bm-chip-open-in');
    },
  );
  openInBtn.classList.add('bm-chip-open-in');
  openInBtn.setAttribute('aria-expanded', String(pickerOpen));
  actions.append(
    createChipBtn(
      'Subgroup',
      `Open ${folderTitle} as a subgroup`,
      `Open ${folderTitle} as a subgroup`,
      () => ctx.callbacks.onOpenFolderAsSubgroup(primaryId, null),
    ),
    openInBtn,
    createChipBtn(
      'Auto-Sort',
      `Open and auto-sort ${folderTitle}`,
      `Open and auto-sort ${folderTitle}`,
      () => ctx.callbacks.onOpenFolderAutoSort(primaryId),
    ),
  );
  return actions;
}

/** Renders a single Chrome bookmark leaf row with optional category dot and toolbar pin button. */
export function renderBookmarkLeaf(
  leaf: UnifiedBookmarkLeafNode,
  ctx: BookmarkFolderRenderContext,
  isMobileSubtree = false,
  siblingIndex = 0,
): HTMLDivElement {
  const row = createEl('div', 'bm-leaf-row');
  const leafIndex = resolveNodeIndex(leaf, siblingIndex);
  setDataAttrs(row, [
    ['bookmarkId', 'data-bookmark-id', leaf.id], ['parentId', 'data-parent-id', leaf.parentId],
    ['bookmarkIndex', 'data-bookmark-index', String(leafIndex)],
    ['bookmarkTitle', 'data-bookmark-title', leaf.title], ['bookmarkUrl', 'data-bookmark-url', leaf.url],
  ]);

  const host = getSafeHostname(leaf.url);
  const label = leaf.title || host || leaf.url;
  const main = createEl('button', 'bm-leaf-main');
  main.type = 'button';
  main.setAttribute('aria-label', host ? `Open bookmark ${label} (${host})` : `Open bookmark ${label}`);
  const titleEl = createEl('span', 'bm-title', label);
  titleEl.title = host ? `${label} — ${host}` : label;
  main.append(createBookmarkFavicon(leaf.url), titleEl);
  if (host) main.appendChild(createEl('span', 'bm-domain', host));

  const match = matchDomainRuleSync(leaf.url, ctx.domainRules, ctx.enabledCategoryKeys);
  const targetCat = match?.rule.pinned ? ctx.categoriesByKey.get(match.rule.categoryKey) : undefined;
  if (targetCat) main.appendChild(createCategoryDotSlot(targetCat.label, targetCat.color));

  main.addEventListener('click', () => ctx.callbacks.onOpenSingleBookmark(leaf.id));
  row.appendChild(main);

  if (!isMobileSubtree) {
    row.appendChild(createToolbarBtn(leaf.toolbarState, () => ctx.callbacks.onToggleToolbar?.({
      targetKind: 'bookmark', bookmarkId: leaf.id, promote: leaf.toolbarState !== 'full', title: leaf.title,
    })));
  }
  if (ctx.dragCallbacks && leaf.parentId) {
    ctx.dragCleanups?.push(bindDraggableBookmarkLeaf(
      row, { chromeId: leaf.id, parentId: leaf.parentId, index: leafIndex, title: leaf.title }, ctx.dragCallbacks,
    ));
  }
  return row;
}

function createFolderToggleButton(
  folderTitle: string,
  expanded: boolean,
  onToggle: () => void,
  isProtected = false,
): HTMLButtonElement {
  const toggle = createEl('button', 'bm-folder-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${folderTitle}`);
  const folderIcon = createFolderIcon();
  folderIcon.setAttribute('aria-hidden', 'true');
  const titleEl = createEl('span', 'bm-title', folderTitle);
  titleEl.title = folderTitle;
  toggle.append(createCaretSpan(!expanded), folderIcon, titleEl);
  if (isProtected) toggle.appendChild(createProtectedLockIcon());
  toggle.addEventListener('click', (e) => { e.stopPropagation(); onToggle(); });
  return toggle;
}

function appendFolderToolbarSlot(row: HTMLDivElement, folder: UnifiedBookmarkFolderNode, ctx: BookmarkFolderRenderContext): void {
  if (folder.totalBookmarkCount > 0) {
    row.appendChild(createToolbarBtn(folder.toolbarState, () => ctx.callbacks.onToggleToolbar?.({
      targetKind: 'folder', barBookmarkIds: folder.barBookmarkIds, otherBookmarkIds: folder.otherBookmarkIds,
      barFolderIds: folder.barFolderIds, otherFolderIds: folder.otherFolderIds,
      path: folder.path, title: folder.title, promote: folder.toolbarState !== 'full',
    })));
    return;
  }
  const spacer = createEl('span', 'bm-toolbar-spacer');
  spacer.setAttribute('aria-hidden', 'true');
  row.appendChild(spacer);
}

function countFolderLeaves(folder: UnifiedBookmarkFolderNode): number {
  let count = 0;
  for (const child of folder.children) count += child.kind === 'bookmark' ? 1 : countFolderLeaves(child);
  return count;
}

function applyFolderMetadataAttrs(
  el: HTMLElement,
  folder: UnifiedBookmarkFolderNode,
  colorKey: string,
  bookmarkCount: number,
  depthAttr: string,
): void {
  setDataAttrs(el, [
    ['folderId', 'data-folder-id', folder.id],
    ['chromeFolderId', 'data-chrome-folder-id', folder.chromeFolderId ?? ''],
    ['chromeParentId', 'data-chrome-parent-id', folder.chromeParentId ?? ''],
    ['folderPathKey', 'data-folder-path-key', colorKey],
    ['folderTitle', 'data-folder-title', folder.title],
    ['bookmarkCount', 'data-bookmark-count', String(bookmarkCount)],
  ]);
  el.dataset.depth = depthAttr;
}

function resolveActivePinnedColor(ctx: BookmarkFolderRenderContext, colorKey: string): Exclude<TabGroupColor, 'grey'> | undefined {
  const folderColors = ctx.bookmarkFolderColors;
  const raw: unknown = colorKey && folderColors && Object.prototype.hasOwnProperty.call(folderColors, colorKey) ? folderColors[colorKey] : undefined;
  return typeof raw === 'string' && CHROMATIC_GROUP_COLORS.includes(raw as Exclude<TabGroupColor, 'grey'>)
    ? (raw as Exclude<TabGroupColor, 'grey'>)
    : undefined;
}

/** Renders a Chrome bookmark folder node, its inline picker/color swatches, and nested children. */
export function renderBookmarkFolderNode(
  folder: UnifiedBookmarkFolderNode,
  ctx: BookmarkFolderRenderContext,
  isSystemRoot = false,
  isMobileSubtree = false,
  depth = 1,
  siblingIndex = 0,
): HTMLDivElement {
  const folderTitle = folder.title || 'Untitled folder';
  const expanded = ctx.isSearching || !ctx.collapsedFolderIds.has(folder.id);
  const isActionable = !isSystemRoot && folder.directBookmarkCount > 0;
  const pickerOpen = isActionable && ctx.expandedPickerFolderId === folder.id;
  const depthAttr = depth <= 1 ? '1' : '2';
  const colorKey = !isSystemRoot ? buildFolderColorKey(folder.path, ctx.section === 'mobile' || isMobileSubtree ? 'mobile' : undefined) : '';
  const activePinnedColor = resolveActivePinnedColor(ctx, colorKey);
  const bookmarkCount = (folder as UnifiedBookmarkFolderNode & { bookmarkCount?: number }).bookmarkCount ?? folder.totalBookmarkCount ?? countFolderLeaves(folder);

  const wrapper = createEl('div', 'bm-folder');
  applyFolderMetadataAttrs(wrapper, folder, colorKey, bookmarkCount, depthAttr);

  const row = createEl('div', expanded ? 'bm-folder-row' : 'bm-folder-row is-collapsed');
  applyFolderMetadataAttrs(row, folder, colorKey, bookmarkCount, depthAttr);
  row.dataset.pickerOpen = String(pickerOpen);
  row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  if (isSystemRoot) row.dataset.systemRoot = 'true';
  if (activePinnedColor) {
    row.dataset.groupColor = activePinnedColor;
    row.classList.add('is-color-pinned');
  }

  const toggleCollapse = (): void => {
    if (ctx.collapsedFolderIds.has(folder.id)) ctx.collapsedFolderIds.delete(folder.id);
    else {
      ctx.collapsedFolderIds.add(folder.id);
      if (ctx.expandedPickerFolderId !== null && folderSubtreeContainsId(folder, ctx.expandedPickerFolderId)) setPickerFolderId(ctx, null);
    }
    ctx.onRerender?.(folder.id, '.bm-folder-toggle');
  };
  row.addEventListener('click', (e) => {
    if (e.target instanceof Element && (e.target.closest('.bm-folder-actions') || e.target.closest('.bm-toolbar-btn'))) return;
    toggleCollapse();
  });

  const isProtected = Boolean(colorKey && ctx.protectedFolderKeys?.has(colorKey));
  row.append(createFolderToggleButton(folderTitle, expanded, toggleCollapse, isProtected), createEl('span', 'bm-count-badge', String(folder.totalBookmarkCount)));
  if (isActionable) row.appendChild(buildFolderActions(folder, pickerOpen, ctx));
  if (!isSystemRoot && !isMobileSubtree) appendFolderToolbarSlot(row, folder, ctx);

  if (!isSystemRoot && ctx.dragCallbacks && folder.chromeFolderId && folder.chromeParentId) {
    const folderIndex = resolveNodeIndex(folder, siblingIndex);
    ctx.dragCleanups?.push(bindDraggableBookmarkFolder(row, wrapper, {
      chromeId: folder.chromeFolderId, uiFolderId: folder.id, parentId: folder.chromeParentId,
      index: folderIndex, title: folder.title, childCount: -1,
    }, ctx.dragCallbacks));
  }

  wrapper.appendChild(row);
  if (pickerOpen) wrapper.appendChild(renderCategoryPicker(folder, colorKey, activePinnedColor, ctx));

  if (folder.children.length > 0) {
    const childrenEl = createEl('div', 'bm-trunk-children');
    childrenEl.hidden = !expanded;
    if (activePinnedColor) { childrenEl.dataset.groupColor = activePinnedColor; childrenEl.classList.add('is-color-pinned'); }
    for (const [idx, child] of folder.children.entries()) {
      const childIndex = resolveNodeIndex(child, idx);
      childrenEl.appendChild(child.kind === 'folder' ? renderBookmarkFolderNode(child, ctx, false, isMobileSubtree, depth + 1, childIndex) : renderBookmarkLeaf(child, ctx, isMobileSubtree, childIndex));
    }
    wrapper.appendChild(childrenEl);
  }
  return wrapper;
}

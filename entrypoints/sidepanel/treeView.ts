/**
 * Pure DOM renderer for the Side Panel's two-level virtual tab tree, inline
 * cross-source drawers, HTML5 drag-and-drop, and unopened-category rollup bar.
 */
import { GROUP_TITLE_MIN_LEN, TAB_GROUP_COLOR_HEX } from '../../src/config/constants';
import { filterCrossSourceMatches, matchesSearchQuery } from '../../src/grouping/crossSourceMatcher';
import type {
  CategoryEntry, CrossSourceCategoryMatches,
  PanelTabItem, SavedBookmarkBundle, TabGroupColor, VirtualSubgroup,
} from '../../src/models/types';
import { resolveFaviconCandidates } from '../../src/ui/favicon';
import {
  createAudioIcon, createChevronIcon, createCloseXIcon,
  createDissolveUpIcon, createGlobeIcon, createMutedAudioIcon,
  createSaveCloseBookmarkIcon, createSplitForkIcon,
} from '../../src/ui/icons';
import {
  createEl,
  type CrossSourceCallbacks, type PanelData, type TreeCallbacks,
} from './panelState';

export interface RenderTreeOptions {
  searchQuery: string;
  expandedCrossSource: Set<string>;
  selectedCheckboxes: Map<string, Set<string>>;
  busyCategoryKey: string | null;
}

interface DragPayload { tabId: number; index: number; categoryKey: string | null; subgroupId: string | null }
interface CategoryRenderBucket {
  category: CategoryEntry; directTabs: PanelTabItem[];
  subgroups: Array<{ subgroup: VirtualSubgroup; tabs: PanelTabItem[] }>;
  visibleCount: number; totalOpenCount: number;
}
interface CsRowItem {
  key: string; title: string; url: string; favIconUrl?: string;
  subtitle: string | null; tooltip: string; actionLabel: string; onAction: () => void;
}

let activeDrag: DragPayload | null = null;

const getSafeHost = (url: string): string => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

function getSelectionSet(map: Map<string, Set<string>>, scopeKey: string): Set<string> {
  let set = map.get(scopeKey);
  if (!set) { set = new Set<string>(); map.set(scopeKey, set); }
  return set;
}

function makeActionBtn(label: string, onClick: () => void): HTMLButtonElement {
  const btn = createEl('button', 'btn-item-action', label);
  btn.type = 'button';
  btn.addEventListener('click', onClick);
  return btn;
}

function createIconBtn(
  icon: SVGSVGElement, className: string, title: string, ariaLabel: string, onClick: () => void, disabled = false,
): HTMLButtonElement {
  const btn = createEl('button', className);
  btn.type = 'button';
  btn.title = title;
  btn.setAttribute('aria-label', ariaLabel);
  btn.disabled = disabled;
  if (disabled) btn.style.opacity = '0.45';
  btn.appendChild(icon);
  btn.addEventListener('click', (e) => { e.stopPropagation(); if (!btn.disabled) onClick(); });
  return btn;
}

function buildToggleButton(
  toggleClass: string, titleClass: string, expanded: boolean, titleText: string, count: number, swatchColor?: TabGroupColor,
): { toggle: HTMLButtonElement; titleEl: HTMLSpanElement } {
  const toggle = createEl('button', toggleClass);
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(expanded));
  Object.assign(toggle.style, {
    display: 'flex', alignItems: 'center', gap: '6px', flex: '1 1 auto', minWidth: '0',
    padding: '0', border: '0', background: 'transparent', textAlign: 'left', cursor: 'pointer',
  });
  const chevron = createEl('span', 'chevron');
  chevron.appendChild(createChevronIcon());
  toggle.appendChild(chevron);
  if (swatchColor) {
    const swatch = createEl('span', 'group-swatch');
    swatch.style.backgroundColor = TAB_GROUP_COLOR_HEX[swatchColor];
    toggle.appendChild(swatch);
  }
  const titleEl = createEl('span', titleClass, titleText);
  toggle.append(titleEl, createEl('span', 'group-count', String(count)));
  return { toggle, titleEl };
}

function clearDragClasses(root: ParentNode | null): void {
  if (!root) return;
  for (const el of root.querySelectorAll('.dragging, .drag-over, .drop-before, .drop-after')) {
    el.classList.remove('dragging', 'drag-over', 'drop-before', 'drop-after');
  }
}

function wireHeaderDropTarget(el: HTMLElement, categoryKey: string | null, subgroupId: string | null, treeCb: TreeCallbacks): void {
  el.addEventListener('dragover', (e) => {
    if (!activeDrag) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    el.classList.add('drag-over');
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove('drag-over'); });
  el.addEventListener('drop', (e) => {
    if (!activeDrag) return;
    e.preventDefault(); e.stopPropagation();
    const dragged = activeDrag;
    activeDrag = null;
    clearDragClasses(el.closest('.tree-container'));
    treeCb.onMoveTab(dragged.tabId, categoryKey, subgroupId);
  });
}

function createFaviconElement(
  pageUrl: string, fallbackFavIconUrl: string | undefined, size: 14 | 16,
): HTMLElement | SVGSVGElement {
  const globeClass = size === 14 ? 'favicon-globe cs-favicon' : 'favicon-globe';
  const candidates = resolveFaviconCandidates(pageUrl, fallbackFavIconUrl, 32);
  let idx = 0;
  const firstSrc = candidates[idx++];
  if (!firstSrc) return createGlobeIcon(globeClass);
  const img = createEl('img', size === 14 ? 'tab-favicon cs-favicon' : 'tab-favicon');
  img.alt = '';
  img.width = size;
  img.height = size;
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.src = firstSrc;
  img.addEventListener('error', () => {
    const nextSrc = candidates[idx++];
    if (nextSrc) img.src = nextSrc;
    else img.replaceWith(createGlobeIcon(globeClass));
  });
  return img;
}

function wireTabDragEvents(
  row: HTMLDivElement, tab: PanelTabItem, categoryKey: string | null, subgroupId: string | null, treeCb: TreeCallbacks,
): void {
  row.addEventListener('dragstart', (e) => {
    activeDrag = { tabId: tab.tabId, index: tab.index, categoryKey, subgroupId };
    row.classList.add('dragging');
    if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(tab.tabId)); }
  });
  row.addEventListener('dragend', () => { activeDrag = null; clearDragClasses(row.closest('.tree-container')); });
  row.addEventListener('dragover', (e) => {
    if (!activeDrag || activeDrag.tabId === tab.tabId) return;
    e.preventDefault();
    const rect = row.getBoundingClientRect();
    const before = e.clientY < rect.top + rect.height / 2;
    row.classList.toggle('drop-before', before);
    row.classList.toggle('drop-after', !before);
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-after'));
  row.addEventListener('drop', (e) => {
    if (!activeDrag || activeDrag.tabId === tab.tabId) return;
    e.preventDefault(); e.stopPropagation();
    const dragged = activeDrag;
    const before = row.classList.contains('drop-before');
    activeDrag = null;
    clearDragClasses(row.closest('.tree-container'));
    const rawIdx = before ? tab.index : tab.index + 1;
    treeCb.onMoveTab(dragged.tabId, categoryKey, subgroupId, dragged.index < tab.index ? Math.max(0, rawIdx - 1) : rawIdx);
  });
}

function renderTabRow(tab: PanelTabItem, categoryKey: string | null, subgroupId: string | null, treeCb: TreeCallbacks): HTMLDivElement {
  const row = createEl('div', tab.active ? 'tab-row is-active' : 'tab-row');
  row.draggable = true;
  row.dataset.tabId = String(tab.tabId);
  const label = tab.title || tab.url;
  const host = getSafeHost(tab.url);
  const titleEl = createEl('span', 'tab-title', label);
  titleEl.title = host ? `${label} — ${host}` : label;
  row.append(createFaviconElement(tab.url, tab.favIconUrl, 16), titleEl);
  if (tab.audible || tab.muted) {
    const audioLabel = tab.muted ? 'Unmute tab' : 'Mute tab';
    row.appendChild(createIconBtn(
      tab.muted ? createMutedAudioIcon() : createAudioIcon(),
      tab.muted ? 'audio-btn is-muted' : 'audio-btn',
      audioLabel, audioLabel,
      () => treeCb.onToggleMute(tab.tabId, !tab.muted),
    ));
  }
  row.appendChild(createIconBtn(createCloseXIcon(), 'tab-close-btn', 'Close tab', `Close ${label}`, () => treeCb.onCloseTab(tab.tabId)));
  row.addEventListener('click', () => treeCb.onFocusTab(tab.tabId, tab.windowId));
  row.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  row.addEventListener('auxclick', (e) => {
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); treeCb.onCloseTab(tab.tabId); }
  });
  wireTabDragEvents(row, tab, categoryKey, subgroupId, treeCb);
  return row;
}

function startSubgroupRename(header: HTMLElement, toggleBtn: HTMLButtonElement, sub: VirtualSubgroup, treeCb: TreeCallbacks): void {
  const input = createEl('input', 'rename-input');
  input.type = 'text';
  input.value = sub.title;
  input.setAttribute('aria-label', `Rename ${sub.title}`);
  toggleBtn.hidden = true;
  header.insertBefore(input, toggleBtn.nextSibling);
  input.focus();
  input.select();

  let settled = false;
  const finish = (commit: boolean): void => {
    if (settled) return;
    settled = true;
    const next = input.value.trim();
    input.remove();
    toggleBtn.hidden = false;
    if (commit && next.length >= GROUP_TITLE_MIN_LEN && next !== sub.title) treeCb.onRenameSubgroup(sub.subgroupId, next);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => {
    if (!input.isConnected) {
      settled = true;
      return;
    }
    finish(true);
  });
}

function renderSubgroupSection(
  cat: CategoryEntry, sub: VirtualSubgroup, tabs: PanelTabItem[], isCollapsed: boolean, treeCb: TreeCallbacks,
): HTMLDivElement {
  const wrap = createEl('div', isCollapsed ? 'subgroup is-collapsed' : 'subgroup');
  wrap.style.setProperty('--group-color', TAB_GROUP_COLOR_HEX[cat.color]);
  const header = createEl('div', isCollapsed ? 'subgroup-header is-collapsed' : 'subgroup-header');
  header.dataset.subgroupId = sub.subgroupId;
  const { toggle, titleEl } = buildToggleButton('subgroup-toggle', 'subgroup-title', !isCollapsed, sub.title, tabs.length);
  toggle.addEventListener('click', () => treeCb.onToggleSubgroup(sub.subgroupId));
  titleEl.addEventListener('dblclick', (e) => { e.stopPropagation(); e.preventDefault(); startSubgroupRename(header, toggle, sub, treeCb); });

  const actions = createEl('div', 'header-actions');
  actions.append(
    createIconBtn(createDissolveUpIcon(), 'header-action-btn', 'Dissolve Subgroup Up', `Dissolve ${sub.title} into ${cat.label}`, () => treeCb.onDissolveSubgroup(sub.subgroupId)),
    createIconBtn(createSaveCloseBookmarkIcon(), 'header-action-btn', 'Save and Close subgroup', `Save and Close ${sub.title}`, () => treeCb.onSaveCloseSubgroup(cat.categoryKey, sub.subgroupId)),
    createIconBtn(createCloseXIcon(), 'header-action-btn', 'Close subgroup', `Close ${sub.title} and its tabs`, () => treeCb.onCloseSubgroup(cat.categoryKey, sub.subgroupId)),
  );
  header.append(toggle, actions);
  wireHeaderDropTarget(header, cat.categoryKey, sub.subgroupId, treeCb);

  const body = createEl('div', 'subgroup-body');
  body.hidden = isCollapsed;
  for (const tab of tabs) body.appendChild(renderTabRow(tab, cat.categoryKey, sub.subgroupId, treeCb));
  wrap.append(header, body);
  return wrap;
}

function renderCsGroup(
  container: HTMLElement, label: string, sel: Set<string>, rows: CsRowItem[],
  actionBtns: HTMLButtonElement[], onSelectionChange: (selectedCount: number) => void,
): void {
  const section = createEl('div', 'cs-section');
  const header = createEl('div', 'cs-header');
  const actions = createEl('div', 'cs-actions');
  actions.append(...actionBtns);
  header.append(createEl('span', 'cs-source-label', label), actions);
  section.appendChild(header);

  const sync = (): void => onSelectionChange(rows.filter((r) => sel.has(r.key)).length);
  for (const item of rows) {
    const row = createEl('div', 'cs-item');
    const chk = createEl('input', 'check-input');
    chk.type = 'checkbox';
    chk.checked = sel.has(item.key);
    chk.setAttribute('aria-label', `Select ${item.title}`);
    chk.addEventListener('change', () => { if (chk.checked) sel.add(item.key); else sel.delete(item.key); sync(); });

    const titleBtn = createEl('button', 'cs-item-title');
    titleBtn.type = 'button';
    titleBtn.title = item.tooltip;
    titleBtn.appendChild(document.createTextNode(item.title));
    if (item.subtitle) {
      const subSpan = createEl('span', '', ` · ${item.subtitle}`);
      Object.assign(subSpan.style, { color: 'var(--text-muted)', fontSize: '11px' });
      titleBtn.appendChild(subSpan);
    }
    titleBtn.addEventListener('click', item.onAction);
    row.append(
      chk,
      createFaviconElement(item.url, item.favIconUrl, 14),
      titleBtn,
      makeActionBtn(item.actionLabel, item.onAction),
    );
    section.appendChild(row);
  }
  sync();
  container.appendChild(section);
}

function csRow(
  key: string, title: string, url: string, favIconUrl: string | undefined,
  subtitle: string | null, actionLabel: string, onAction: () => void,
): CsRowItem {
  const host = getSafeHost(url);
  return { key, title, url, favIconUrl, subtitle, tooltip: host ? `${title} — ${host}` : title, actionLabel, onAction };
}

function groupByKey<T>(items: readonly T[], getKey: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = getKey(item);
    const list = map.get(k) ?? [];
    list.push(item);
    map.set(k, list);
  }
  return map;
}

function renderCrossSourceSections(
  container: HTMLElement, matches: CrossSourceCategoryMatches, options: RenderTreeOptions, csCb: CrossSourceCallbacks,
): void {
  const catKey = matches.categoryKey;
  for (const [winLabel, tabs] of groupByKey(matches.otherWindowTabs, (t) => t.windowLabel)) {
    const sel = getSelectionSet(options.selectedCheckboxes, `win:${catKey}:${winLabel}`);
    const bulkBtn = makeActionBtn('Pull all', () => {
      const ids = tabs.filter((t) => sel.has(String(t.tabId))).map((t) => t.tabId);
      csCb.onPullTabs(ids.length > 0 ? ids : tabs.map((t) => t.tabId), catKey);
    });
    const rows = tabs.map((t) => csRow(String(t.tabId), t.title, t.url, t.favIconUrl, getSafeHost(t.url) || null, 'Pull here', () => csCb.onPullTabs([t.tabId], catKey)));
    renderCsGroup(container, winLabel, sel, rows, [bulkBtn], (n) => { bulkBtn.textContent = n > 0 ? `Pull selected (${n})` : 'Pull all'; });
  }
  for (const [, tabs] of groupByKey(matches.otherDeviceTabs, (t) => `${t.deviceId}\0${t.deviceLabel}`)) {
    const first = tabs[0];
    if (!first) continue;
    const sel = getSelectionSet(options.selectedCheckboxes, `dev:${catKey}:${first.deviceId}`);
    const urlCounts = new Map<string, number>();
    const rowKeys = tabs.map((t) => {
      const occ = urlCounts.get(t.url) ?? 0;
      urlCounts.set(t.url, occ + 1);
      return `${t.url}#${occ}`;
    });
    const bulkBtn = makeActionBtn('Open all', () => {
      const picked = tabs.filter((_, i) => sel.has(rowKeys[i]!)).map(({ title, url, subgroupTitle }) => ({ title, url, subgroupTitle }));
      csCb.onOpenDeviceTabs(picked.length > 0 ? picked : tabs.map(({ title, url, subgroupTitle }) => ({ title, url, subgroupTitle })), catKey);
    });
    const rows = tabs.map((t, i) => csRow(rowKeys[i]!, t.title, t.url, undefined, t.subgroupTitle, 'Open here', () => csCb.onOpenDeviceTabs([{ title: t.title, url: t.url, subgroupTitle: t.subgroupTitle }], catKey)));
    renderCsGroup(container, first.deviceLabel, sel, rows, [bulkBtn], (n) => { bulkBtn.textContent = n > 0 ? `Open selected (${n})` : 'Open all'; });
  }
  for (const bundle of matches.savedBundles as SavedBookmarkBundle[]) {
    const sel = getSelectionSet(options.selectedCheckboxes, `bm:${catKey}:${bundle.folderId}`);
    const bulkBtn = makeActionBtn('Restore and clear', () => {
      const ids = bundle.items.filter((i) => sel.has(i.bookmarkId)).map((i) => i.bookmarkId);
      csCb.onRestoreAndClear(bundle.folderId, catKey, ids.length > 0 ? ids : bundle.items.map((i) => i.bookmarkId));
    });
    const rows = bundle.items.map((item) => csRow(item.bookmarkId, item.title, item.url, undefined, null, 'Restore', () => csCb.onRestoreItem(item.bookmarkId, catKey, null)));
    renderCsGroup(container, `Saved · ${bundle.title}`, sel, rows, [bulkBtn], (n) => { bulkBtn.textContent = n > 0 ? `Restore selected (${n})` : 'Restore and clear'; });
  }
}

function renderCategorySection(
  bucket: CategoryRenderBucket, matches: CrossSourceCategoryMatches, isCollapsed: boolean,
  options: RenderTreeOptions, treeCb: TreeCallbacks, csCb: CrossSourceCallbacks,
): HTMLDivElement {
  const { category: cat, directTabs, subgroups, totalOpenCount } = bucket;
  const section = createEl('div', isCollapsed ? 'group-section is-collapsed' : 'group-section');
  const header = createEl('div', isCollapsed ? 'group-header is-collapsed' : 'group-header');
  header.dataset.categoryKey = cat.categoryKey;
  const { toggle } = buildToggleButton('group-toggle', 'group-title', !isCollapsed, cat.label, totalOpenCount, cat.color);
  toggle.addEventListener('click', () => treeCb.onToggleCategory(cat.categoryKey));

  const actions = createEl('div', 'header-actions');
  actions.append(
    createIconBtn(createSplitForkIcon(), 'header-action-btn', 'Split into Intents', `Split ${cat.label} into Intents`, () => treeCb.onSplitCategory(cat.categoryKey), options.busyCategoryKey === cat.categoryKey),
    createIconBtn(createSaveCloseBookmarkIcon(), 'header-action-btn', 'Save and Close', `Save and Close ${cat.label}`, () => treeCb.onSaveCloseCategory(cat.categoryKey)),
    createIconBtn(createCloseXIcon(), 'header-action-btn', 'Close category', `Close ${cat.label} and its tabs`, () => treeCb.onCloseCategory(cat.categoryKey)),
  );
  header.append(toggle, actions);
  wireHeaderDropTarget(header, cat.categoryKey, null, treeCb);

  const body = createEl('div', 'group-body');
  body.hidden = isCollapsed;
  for (const tab of directTabs) body.appendChild(renderTabRow(tab, cat.categoryKey, null, treeCb));
  for (const subBucket of subgroups) {
    body.appendChild(renderSubgroupSection(cat, subBucket.subgroup, subBucket.tabs, options.searchQuery.trim().length === 0 && subBucket.subgroup.collapsed, treeCb));
  }
  if (matches.totalCount > 0) {
    const details = createEl('details', 'cross-source-details');
    details.open = options.expandedCrossSource.has(cat.categoryKey);
    details.addEventListener('toggle', () => {
      if (details.open) options.expandedCrossSource.add(cat.categoryKey); else options.expandedCrossSource.delete(cat.categoryKey);
    });
    const summary = createEl('summary');
    summary.append(createEl('span', '', 'Other windows and devices'), createEl('span', 'count-pill', String(matches.totalCount)));
    details.appendChild(summary);
    renderCrossSourceSections(details, matches, options, csCb);
    body.appendChild(details);
  }
  section.append(header, body);
  return section;
}

function renderLooseTabsZone(tabs: PanelTabItem[], treeCb: TreeCallbacks): HTMLDivElement {
  const zone = createEl('div', 'loose-tabs-zone');
  zone.dataset.dropZone = 'loose';
  wireHeaderDropTarget(zone, null, null, treeCb);
  for (const tab of tabs) zone.appendChild(renderTabRow(tab, null, null, treeCb));
  return zone;
}

export function renderMainTree(
  container: HTMLElement, emptyEl: HTMLElement, data: PanelData,
  options: RenderTreeOptions, treeCb: TreeCallbacks, csCb: CrossSourceCallbacks,
): number {
  container.replaceChildren();
  const query = options.searchQuery.trim();
  const winState = data.tree.windows[String(data.currentWindowId)];
  const buckets = new Map<string, CategoryRenderBucket>();
  const subMaps = new Map<string, Map<string, PanelTabItem[]>>();
  for (const cat of data.taxonomy.categories) {
    buckets.set(cat.categoryKey, { category: cat, directTabs: [], subgroups: [], visibleCount: 0, totalOpenCount: 0 });
    subMaps.set(cat.categoryKey, new Map());
  }

  const ungroupedTabs: PanelTabItem[] = [];
  for (const tab of [...data.currentTabs].sort((a, b) => a.index - b.index)) {
    const assign = winState?.assignments[String(tab.tabId)];
    const bucket = assign ? buckets.get(assign.categoryKey) : undefined;
    if (!assign || !bucket) {
      if (matchesSearchQuery(query, [tab.title, tab.url])) ungroupedTabs.push(tab);
      continue;
    }
    bucket.totalOpenCount += 1;
    const sub = assign.subgroupId ? winState?.subgroups[assign.subgroupId] : undefined;
    const validSub = sub && sub.parentCategoryKey === bucket.category.categoryKey ? sub : undefined;
    if (!matchesSearchQuery(query, [tab.title, tab.url, bucket.category.label, validSub?.title])) continue;
    bucket.visibleCount += 1;
    if (validSub) {
      const catSubs = subMaps.get(bucket.category.categoryKey);
      const list = catSubs?.get(validSub.subgroupId) ?? [];
      list.push(tab);
      catSubs?.set(validSub.subgroupId, list);
    } else bucket.directTabs.push(tab);
  }

  let visibleOpenTabs = ungroupedTabs.length;
  const looseZone = renderLooseTabsZone(ungroupedTabs, treeCb);
  if (ungroupedTabs.length > 0) container.appendChild(looseZone);

  const collapsedSet = new Set(winState?.collapsedCategories ?? []);
  for (const cat of data.taxonomy.categories) {
    const bucket = buckets.get(cat.categoryKey);
    if (!bucket || (!cat.enabled && bucket.totalOpenCount === 0) || bucket.visibleCount === 0) continue;
    for (const [subId, tabs] of subMaps.get(cat.categoryKey) ?? []) {
      const sub = winState?.subgroups[subId];
      if (sub && tabs.length > 0) bucket.subgroups.push({ subgroup: sub, tabs });
    }
    visibleOpenTabs += bucket.visibleCount;
    const raw = data.crossSourceByCategory[cat.categoryKey] ?? {
      categoryKey: cat.categoryKey, otherWindowTabs: [], otherDeviceTabs: [], savedBundles: [], totalCount: 0,
    };
    container.appendChild(renderCategorySection(bucket, filterCrossSourceMatches(raw, query, cat.label), query.length === 0 && collapsedSet.has(cat.categoryKey), options, treeCb, csCb));
  }
  if (ungroupedTabs.length === 0 && visibleOpenTabs > 0) container.prepend(looseZone);
  emptyEl.hidden = visibleOpenTabs > 0;
  return visibleOpenTabs;
}

export function renderRollupBar(
  barEl: HTMLElement, countEl: HTMLElement, container: HTMLElement,
  data: PanelData, options: RenderTreeOptions, csCb: CrossSourceCallbacks,
): void {
  container.replaceChildren();
  let totalItems = 0;
  for (const cat of data.unopenedRollup) {
    const raw = data.crossSourceByCategory[cat.categoryKey];
    if (!raw) continue;
    const filtered = filterCrossSourceMatches(raw, options.searchQuery, cat.label);
    if (filtered.totalCount === 0) continue;
    totalItems += filtered.totalCount;
    const block = createEl('div', 'group-section');
    const head = createEl('div', 'group-header');
    const dot = createEl('span', 'swatch-dot');
    dot.style.backgroundColor = TAB_GROUP_COLOR_HEX[cat.color];
    head.append(dot, createEl('span', 'group-title', cat.label), createEl('span', 'count-pill', String(filtered.totalCount)));
    block.appendChild(head);
    renderCrossSourceSections(block, filtered, options, csCb);
    container.appendChild(block);
  }
  countEl.textContent = String(totalItems);
  barEl.hidden = totalItems === 0;
}

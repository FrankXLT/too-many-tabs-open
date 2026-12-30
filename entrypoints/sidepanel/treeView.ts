/**
 * Pure DOM renderer for the Side Panel's two-level virtual tab tree, inline
 * cross-source drawers, HTML5 drag-and-drop, and unopened-category rollup bar.
 */
import { GROUP_TITLE_MIN_LEN, TAB_GROUP_COLOR_HEX } from '../../src/config/constants';
import { classifyChameleonHub } from '../../src/grouping/chameleonHubs';
import { filterCrossSourceMatches, matchesSearchQuery } from '../../src/grouping/crossSourceMatcher';
import { mobileScopeKey } from '../../src/grouping/mobileGroupBridge';
import type {
  CategoryEntry, CrossSourceCategoryMatches,
  PanelTabItem, TabGroupColor, VirtualSubgroup,
} from '../../src/models/types';
import { normalizeRuleDomain } from '../../src/storage/domainRuleStore';
import { isTabCategoryEnabled } from '../../src/storage/taxonomyMigration';
import { compareSubgroups } from '../../src/storage/virtualTreeStore';
import { createFaviconElement } from '../../src/ui/favicon';
import {
  createAudioIcon, createCaretDownIcon, createCloseXIcon,
  createDissolveUpIcon, createDragGripIcon, createMobilePhoneIcon,
  createMoveToCategoryIcon, createMutedAudioIcon, createPinIcon,
  createSaveCloseBookmarkIcon, createSplitForkIcon,
} from '../../src/ui/icons';
import { bindExternalLinkDropZone, type ExternalDropTarget, type ParsedExternalLink } from './externalDrop';
import { createEl, type CrossSourceCallbacks, type PanelData, type TreeCallbacks } from './panelState';
import { wireCategoryDrag, wireHeaderDropTarget, wireSubgroupDrag, wireTabDragEvents } from './treeDragDrop';

export interface RenderTreeOptions {
  searchQuery: string;
  expandedCrossSource: Set<string>;
  selectedCheckboxes: Map<string, Set<string>>;
  busyCategoryKey: string | null;
  pinnedDomains?: ReadonlyMap<string, string>;
  mobileGroups?: Readonly<Record<string, number>>;
  onExternalDrop?: (link: ParsedExternalLink, target: ExternalDropTarget) => void;
  onOpenMoveMenu?: (anchorEl: HTMLButtonElement, tab: PanelTabItem, currentCategoryKey: string | null) => void;
  onCategoryLoadSnapshot?: (snapshot: { loadedKeys: Set<string>; enabledTabCategories: Array<{ categoryKey: string; label: string; color: TabGroupColor }> }) => void;
}

interface CategoryRenderBucket {
  category: CategoryEntry; directTabs: PanelTabItem[];
  subgroups: Array<{ subgroup: VirtualSubgroup; tabs: PanelTabItem[] }>;
  visibleCount: number; totalOpenCount: number;
}
interface CsRowItem {
  key: string; title: string; url: string; favIconUrl?: string;
  subtitle: string | null; tooltip: string; actionLabel: string; onAction: () => void;
  titleClass?: string; onTitleClick?: () => void;
}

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

function createDragGrip(): HTMLSpanElement {
  const grip = createEl('span', 'drag-grip');
  grip.setAttribute('aria-hidden', 'true');
  grip.appendChild(createDragGripIcon());
  return grip;
}

function buildToggleButton(
  toggleClass: string, titleClass: string, expanded: boolean, titleText: string, count: number,
): { toggle: HTMLButtonElement; titleEl: HTMLSpanElement } {
  const toggle = createEl('button', toggleClass);
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(expanded));
  const caret = createEl('span', 'caret-tab-icon');
  caret.appendChild(createCaretDownIcon());
  const titleEl = createEl('span', titleClass, titleText);
  toggle.append(caret, titleEl, createEl('span', 'group-count', String(count)));
  return { toggle, titleEl };
}

function renderTabRow(
  tab: PanelTabItem, categoryKey: string | null, subgroupId: string | null,
  options: RenderTreeOptions, treeCb: TreeCallbacks,
): HTMLDivElement {
  const row = createEl('div', tab.active ? 'tab-row is-active' : 'tab-row');
  row.dataset.tabId = String(tab.tabId);
  const label = tab.title || tab.url;
  const host = getSafeHost(tab.url);
  const titleEl = createEl('span', 'tab-title', label);
  titleEl.title = host ? `${label} — ${host}` : label;
  row.append(createFaviconElement(tab.url, tab.favIconUrl, 32), titleEl, createDragGrip());
  if (tab.audible || tab.muted) {
    const audioLabel = tab.muted ? 'Unmute tab' : 'Mute tab';
    row.appendChild(createIconBtn(
      tab.muted ? createMutedAudioIcon() : createAudioIcon(),
      tab.muted ? 'audio-btn is-muted' : 'audio-btn',
      audioLabel, audioLabel,
      () => treeCb.onToggleMute(tab.tabId, !tab.muted),
    ));
  }
  if (categoryKey !== null) {
    const domain = normalizeRuleDomain(tab.url);
    if (domain !== null) {
      const isPinnedHere = options.pinnedDomains?.get(domain) === categoryKey;
      const hub = classifyChameleonHub(tab.url);
      const pinLabel = isPinnedHere
        ? `Remove Always Open Here for ${domain}`
        : hub !== null
          ? `Pin scoped rule for ${hub.shortLabel}`
          : `Always open ${domain} in this category`;
      const pinBtn = createIconBtn(
        createPinIcon(), isPinnedHere ? 'tab-pin-btn is-pinned' : 'tab-pin-btn',
        pinLabel, pinLabel, () => treeCb.onTogglePinDomain?.(tab.url, categoryKey, isPinnedHere),
      );
      pinBtn.setAttribute('aria-pressed', String(isPinnedHere));
      row.appendChild(pinBtn);
    }
  }
  if (options.onOpenMoveMenu) {
    const moveBtn = createIconBtn(createMoveToCategoryIcon(), 'tab-move-btn', 'Move to category', 'Move to category', () => options.onOpenMoveMenu?.(moveBtn, tab, categoryKey));
    moveBtn.setAttribute('aria-haspopup', 'menu');
    moveBtn.setAttribute('aria-expanded', 'false');
    row.appendChild(moveBtn);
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

function hasLiveMobileGroup(
  scopeKey: string, scopedTabs: PanelTabItem[], options: RenderTreeOptions,
): boolean {
  return options.mobileGroups?.[scopeKey] !== undefined
    || scopedTabs.some((t) => !t.protected && typeof t.nativeGroupId === 'number' && t.nativeGroupId >= 0);
}

function appendMobileControl(
  actions: HTMLElement, catKey: string, subgroupId: string | null,
  scopedTabs: PanelTabItem[], options: RenderTreeOptions, treeCb: TreeCallbacks,
): void {
  const scopeKey = mobileScopeKey(catKey, subgroupId);
  if (hasLiveMobileGroup(scopeKey, scopedTabs, options)) {
    const pill = createEl('button', 'mobile-pill-btn is-mobile-active');
    pill.type = 'button';
    pill.title = 'Ungroup from Chrome & Mobile';
    pill.setAttribute('aria-label', 'Ungroup from Chrome & Mobile');
    pill.setAttribute('aria-pressed', 'true');
    const closeGlyph = createEl('span', 'mobile-pill-x', '×');
    closeGlyph.setAttribute('aria-hidden', 'true');
    pill.append(createMobilePhoneIcon(), 'Mobile', closeGlyph);
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      treeCb.onToggleMobileGroup?.(catKey, subgroupId, true);
    });
    actions.appendChild(pill);
  } else {
    const btn = createIconBtn(
      createMobilePhoneIcon(), 'header-action-btn', 'Sync to Mobile (Chrome Group)', 'Sync to Mobile (Chrome Group)',
      () => treeCb.onToggleMobileGroup?.(catKey, subgroupId, false),
    );
    btn.setAttribute('aria-pressed', 'false');
    actions.insertBefore(btn, actions.lastElementChild);
  }
}

function startSubgroupRename(header: HTMLElement, toggleBtn: HTMLButtonElement, sub: VirtualSubgroup, treeCb: TreeCallbacks): void {
  const prevDraggable = header.draggable;
  header.draggable = false;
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
    header.draggable = prevDraggable;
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
  cat: CategoryEntry, sub: VirtualSubgroup, tabs: PanelTabItem[], isCollapsed: boolean,
  options: RenderTreeOptions, treeCb: TreeCallbacks,
): HTMLDivElement {
  const wrap = createEl('div', isCollapsed ? 'subgroup is-collapsed' : 'subgroup');
  wrap.dataset.groupColor = cat.color;
  const header = createEl('div', isCollapsed ? 'subgroup-header is-collapsed' : 'subgroup-header');
  header.dataset.subgroupId = sub.subgroupId;
  const { toggle, titleEl } = buildToggleButton('subgroup-toggle', 'subgroup-title', !isCollapsed, sub.title, tabs.length);
  toggle.addEventListener('click', () => treeCb.onToggleSubgroup(sub.subgroupId));
  titleEl.addEventListener('dblclick', (e) => { e.stopPropagation(); e.preventDefault(); startSubgroupRename(header, toggle, sub, treeCb); });

  const actions = createEl('div', 'header-actions');
  actions.append(
    createDragGrip(),
    createIconBtn(createDissolveUpIcon(), 'header-action-btn', 'Dissolve Subgroup Up', `Dissolve ${sub.title} into ${cat.label}`, () => treeCb.onDissolveSubgroup(sub.subgroupId)),
    createIconBtn(createSaveCloseBookmarkIcon(), 'header-action-btn', 'Save and Close subgroup', `Save and Close ${sub.title}`, () => treeCb.onSaveCloseSubgroup(cat.categoryKey, sub.subgroupId)),
    createIconBtn(createCloseXIcon(), 'header-action-btn', 'Close subgroup', `Close ${sub.title} and its tabs`, () => treeCb.onCloseSubgroup(cat.categoryKey, sub.subgroupId)),
  );
  header.append(toggle, actions);
  appendMobileControl(actions, cat.categoryKey, sub.subgroupId, tabs, options, treeCb);
  wireHeaderDropTarget(header, cat.categoryKey, sub.subgroupId, treeCb);
  if (options.onExternalDrop) bindExternalLinkDropZone(header, { categoryKey: cat.categoryKey, subgroupId: sub.subgroupId }, options.onExternalDrop);
  wireSubgroupDrag(wrap, header, sub.subgroupId, cat.categoryKey, treeCb);

  const body = createEl('div', 'subgroup-body');
  body.hidden = isCollapsed;
  for (const tab of tabs) body.appendChild(renderTabRow(tab, cat.categoryKey, sub.subgroupId, options, treeCb));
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

    const titleBtn = createEl('button', item.titleClass ? `cs-item-title ${item.titleClass}` : 'cs-item-title');
    titleBtn.type = 'button';
    titleBtn.title = item.tooltip;
    titleBtn.appendChild(document.createTextNode(item.title));
    if (item.subtitle) {
      const subSpan = createEl('span', '', ` · ${item.subtitle}`);
      Object.assign(subSpan.style, { color: 'var(--text-muted)', fontSize: '11px' });
      titleBtn.appendChild(subSpan);
    }
    titleBtn.addEventListener('click', item.onTitleClick ?? item.onAction);
    row.append(chk, createFaviconElement(item.url, item.favIconUrl, 14), titleBtn, makeActionBtn(item.actionLabel, item.onAction));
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
    const rows = tabs.map((t) => ({
      ...csRow(String(t.tabId), t.title, t.url, t.favIconUrl, getSafeHost(t.url) || null, 'Pull here', () => csCb.onPullTabs([t.tabId], catKey)),
      tooltip: `Switch to ${t.windowLabel}`,
      titleClass: 'is-local-window',
      onTitleClick: () => csCb.onFocusWindowTab?.(t.windowId, t.tabId),
    }));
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
}

function renderCategorySection(
  bucket: CategoryRenderBucket, matches: CrossSourceCategoryMatches, isCollapsed: boolean,
  options: RenderTreeOptions, treeCb: TreeCallbacks, csCb: CrossSourceCallbacks,
): HTMLDivElement {
  const { category: cat, directTabs, subgroups, totalOpenCount } = bucket;
  const section = createEl('div', isCollapsed ? 'group-section is-collapsed' : 'group-section');
  section.dataset.groupColor = cat.color;
  const header = createEl('div', isCollapsed ? 'group-header is-collapsed' : 'group-header');
  header.dataset.categoryKey = cat.categoryKey;
  const { toggle } = buildToggleButton('group-toggle', 'group-title', !isCollapsed, cat.label, totalOpenCount);
  toggle.addEventListener('click', () => treeCb.onToggleCategory(cat.categoryKey));

  const actions = createEl('div', 'header-actions');
  actions.append(
    createDragGrip(),
    createIconBtn(createSplitForkIcon(), 'header-action-btn', 'Split into Intents', `Split ${cat.label} into Intents`, () => treeCb.onSplitCategory(cat.categoryKey), options.busyCategoryKey === cat.categoryKey),
    createIconBtn(createSaveCloseBookmarkIcon(), 'header-action-btn', 'Save and Close', `Save and Close ${cat.label}`, () => treeCb.onSaveCloseCategory(cat.categoryKey)),
    createIconBtn(createCloseXIcon(), 'header-action-btn', 'Close category', `Close ${cat.label} and its tabs`, () => treeCb.onCloseCategory(cat.categoryKey)),
  );
  header.append(toggle, actions);
  appendMobileControl(actions, cat.categoryKey, null, directTabs, options, treeCb);
  wireHeaderDropTarget(header, cat.categoryKey, null, treeCb);
  if (options.onExternalDrop) bindExternalLinkDropZone(header, { categoryKey: cat.categoryKey }, options.onExternalDrop);
  wireCategoryDrag(section, header, cat.categoryKey, treeCb);

  const body = createEl('div', 'group-body');
  body.hidden = isCollapsed;
  for (const tab of directTabs) body.appendChild(renderTabRow(tab, cat.categoryKey, null, options, treeCb));
  for (const subBucket of subgroups) {
    body.appendChild(renderSubgroupSection(cat, subBucket.subgroup, subBucket.tabs, options.searchQuery.trim().length === 0 && subBucket.subgroup.collapsed, options, treeCb));
  }
  const liveCount = matches.otherWindowTabs.length + matches.otherDeviceTabs.length;
  if (liveCount > 0) {
    const details = createEl('details', 'cross-source-details');
    details.open = options.expandedCrossSource.has(cat.categoryKey);
    details.addEventListener('toggle', () => {
      if (details.open) options.expandedCrossSource.add(cat.categoryKey); else options.expandedCrossSource.delete(cat.categoryKey);
    });
    const summary = createEl('summary');
    summary.append(createEl('span', '', 'Other windows and devices'), createEl('span', 'count-pill', String(liveCount)));
    details.appendChild(summary);
    renderCrossSourceSections(details, matches, options, csCb);
    body.appendChild(details);
  }
  section.append(header, body);
  return section;
}

function renderLooseTabsZone(tabs: PanelTabItem[], options: RenderTreeOptions, treeCb: TreeCallbacks): HTMLDivElement {
  const zone = createEl('div', 'loose-tabs-zone');
  zone.dataset.dropZone = 'loose';
  wireHeaderDropTarget(zone, null, null, treeCb);
  for (const tab of tabs) zone.appendChild(renderTabRow(tab, null, null, options, treeCb));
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

  if (options.onCategoryLoadSnapshot) {
    const loadedKeys = new Set<string>();
    const enabledTabCategories: Array<{ categoryKey: string; label: string; color: TabGroupColor }> = [];
    for (const cat of data.taxonomy.categories) {
      if ((buckets.get(cat.categoryKey)?.totalOpenCount ?? 0) > 0) loadedKeys.add(cat.categoryKey);
      if (isTabCategoryEnabled(cat)) enabledTabCategories.push({ categoryKey: cat.categoryKey, label: cat.label, color: cat.color });
    }
    options.onCategoryLoadSnapshot({ loadedKeys, enabledTabCategories });
  }

  let visibleOpenTabs = ungroupedTabs.length;
  const looseZone = renderLooseTabsZone(ungroupedTabs, options, treeCb);
  if (ungroupedTabs.length > 0) container.appendChild(looseZone);

  const collapsedSet = new Set(winState?.collapsedCategories ?? []);
  for (const cat of data.taxonomy.categories) {
    const bucket = buckets.get(cat.categoryKey);
    if (!bucket || (!isTabCategoryEnabled(cat) && bucket.totalOpenCount === 0) || bucket.visibleCount === 0) continue;
    for (const [subId, tabs] of subMaps.get(cat.categoryKey) ?? []) {
      const sub = winState?.subgroups[subId];
      if (sub && tabs.length > 0) bucket.subgroups.push({ subgroup: sub, tabs });
    }
    bucket.subgroups.sort((a, b) => compareSubgroups(a.subgroup, b.subgroup));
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
    const liveCount = filtered.otherWindowTabs.length + filtered.otherDeviceTabs.length;
    if (liveCount === 0) continue;
    totalItems += liveCount;
    const block = createEl('div', 'group-section');
    const head = createEl('div', 'group-header');
    const dot = createEl('span', 'swatch-dot');
    dot.style.backgroundColor = TAB_GROUP_COLOR_HEX[cat.color];
    head.append(dot, createEl('span', 'group-title', cat.label), createEl('span', 'count-pill', String(liveCount)));
    block.appendChild(head);
    renderCrossSourceSections(block, filtered, options, csCb);
    container.appendChild(block);
  }
  countEl.textContent = String(totalItems);
  barEl.hidden = totalItems === 0;
}

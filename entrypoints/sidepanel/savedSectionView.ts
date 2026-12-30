/**
 * Pure DOM renderer for the "Saved and Unloaded Groups" section inside the Side Panel
 * Bookmarks tab (TMTO Saved bundles + Recently Closed Windows).
 */
import { isValidCalendarDate, parseSavedBundleMeta } from '../../src/bookmarks/bookmarkStore';
import { CLOSED_WINDOWS_MAX } from '../../src/config/constants';
import type {
  CategoryEntry,
  ClosedWindowSnapshot,
  SavedBookmarkBundle,
  SavedBookmarkItem,
  TabGroupColor,
  TaxonomyEnvelope,
} from '../../src/models/types';
import { createFaviconElement } from '../../src/ui/favicon';
import { createCaretDownIcon } from '../../src/ui/icons';
import { renderRecentlyClosedSection } from './closedWindowsView';
import { createEl } from './panelState';

const SAVED_MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export interface SavedSectionOptions {
  categories: readonly CategoryEntry[];
  savedBundlesByCategory: Record<string, SavedBookmarkBundle[]>;
  closedWindows: readonly ClosedWindowSnapshot[];
  searchQuery: string;
  collapsedBundleIds?: ReadonlySet<string>;
}

export interface SavedSectionCallbacks {
  onOpenBundleKeep: (folderId: string, categoryKey: string) => void;
  onOpenBundleAndClear: (folderId: string, categoryKey: string) => void;
  onOpenBundleItem: (folderId: string, bookmarkId: string, categoryKey: string) => void;
  onReopenClosedWindow: (snapshotId: string) => void;
  onOpenClosedWindowTab: (snapshotId: string, url: string, categoryKey: string | null) => void;
  onDismissClosedWindow: (snapshotId: string) => void;
  onToggleBundle?: (folderId: string) => void;
}

export interface SavedSectionData {
  bundles: SavedBookmarkBundle[];
  closedWindows: ClosedWindowSnapshot[];
  categories: readonly CategoryEntry[];
  categoryByKey: Map<string, CategoryEntry>;
  totalCount: number;
  query: string;
  isSearching: boolean;
  collapsedBundleIds?: ReadonlySet<string>;
}

export interface SavedBundleDisplay {
  title: string;
  meta: string;
  tooltip: string;
  isDirect: boolean;
}

function getSafeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function matchesUrlQuery(title: string, url: string, lowerQuery: string): boolean {
  return (
    title.toLowerCase().includes(lowerQuery) ||
    url.toLowerCase().includes(lowerQuery) ||
    getSafeHostname(url).toLowerCase().includes(lowerQuery)
  );
}

function formatSavedDateLocal(savedDate: string | null | undefined, sequence: number | null): string {
  const seqSuffix = sequence && sequence > 1 ? `#${sequence}` : '';
  if (!savedDate) return seqSuffix;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(savedDate);
  if (!match) return seqSuffix;
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthName = SAVED_MONTH_NAMES[monthIdx];
  if (!monthName || !isValidCalendarDate(savedDate)) return seqSuffix;
  const base = `${monthName} ${day}`;
  return seqSuffix ? `${base} ${seqSuffix}` : base;
}

/** Formats a saved bundle's primary title, quiet metadata label, and hover tooltip. */
export function formatSavedBundleDisplay(
  bundle: SavedBookmarkBundle,
  categoryLabel: string,
): SavedBundleDisplay {
  const parsed = parseSavedBundleMeta(bundle.title, categoryLabel);
  const isDirect = bundle.isDirectCategory ?? parsed.isDirectCategory;
  const savedDate = bundle.savedDate ?? parsed.savedDate;

  if (isDirect) {
    const title = categoryLabel || bundle.title || 'Saved group';
    const dateStr = formatSavedDateLocal(savedDate, parsed.sequence);
    return {
      title,
      meta: dateStr,
      tooltip: dateStr ? `${title} · ${dateStr}` : title,
      isDirect: true,
    };
  }

  const title = bundle.title || categoryLabel || 'Saved group';
  return {
    title,
    meta: categoryLabel,
    tooltip: categoryLabel ? `${title} · ${categoryLabel}` : title,
    isDirect: false,
  };
}

function collectFilteredBundles(
  categories: readonly CategoryEntry[],
  savedBundlesByCategory: Record<string, SavedBookmarkBundle[]>,
  categoryByKey: ReadonlyMap<string, CategoryEntry>,
  lowerQuery: string,
): SavedBookmarkBundle[] {
  const seen = new Set<string>();
  const orderedKeys: string[] = [];
  for (const cat of categories) {
    if (!seen.has(cat.categoryKey)) {
      seen.add(cat.categoryKey);
      orderedKeys.push(cat.categoryKey);
    }
  }
  for (const key of Object.keys(savedBundlesByCategory)) {
    if (!seen.has(key)) orderedKeys.push(key);
  }

  const result: SavedBookmarkBundle[] = [];
  for (const key of orderedKeys) {
    const bundles = savedBundlesByCategory[key];
    if (!bundles?.length) continue;
    const catLabel = categoryByKey.get(key)?.label ?? '';
    for (const bundle of bundles) {
      if (
        !lowerQuery ||
        bundle.title.toLowerCase().includes(lowerQuery) ||
        bundle.categoryLabel.toLowerCase().includes(lowerQuery) ||
        catLabel.toLowerCase().includes(lowerQuery)
      ) {
        result.push(bundle);
        continue;
      }
      const items = bundle.items.filter((item) => matchesUrlQuery(item.title, item.url, lowerQuery));
      if (items.length > 0) result.push({ ...bundle, items });
    }
  }
  return result;
}

function filterClosedWindows(
  closedWindows: readonly ClosedWindowSnapshot[],
  categoryByKey: ReadonlyMap<string, CategoryEntry>,
  lowerQuery: string,
): ClosedWindowSnapshot[] {
  if (!lowerQuery) return [...closedWindows];
  const result: ClosedWindowSnapshot[] = [];
  for (const snap of closedWindows) {
    const catHit = snap.categoryKeys.some(
      (k) => k.toLowerCase().includes(lowerQuery) || (categoryByKey.get(k)?.label ?? '').toLowerCase().includes(lowerQuery),
    );
    if (catHit) {
      result.push(snap);
      continue;
    }
    const tabs = snap.tabs.filter(
      (t) =>
        matchesUrlQuery(t.title, t.reopenUrl, lowerQuery) ||
        (t.categoryKey ? (categoryByKey.get(t.categoryKey)?.label ?? '') : '').toLowerCase().includes(lowerQuery),
    );
    if (tabs.length > 0) result.push({ ...snap, tabs, tabCount: tabs.length });
  }
  return result;
}

/** Collects and filters saved bundles and closed windows for the Saved section. */
export function collectSavedSectionData(options: SavedSectionOptions): SavedSectionData {
  const categoryByKey = new Map<string, CategoryEntry>();
  for (const cat of options.categories) categoryByKey.set(cat.categoryKey, cat);

  const query = options.searchQuery.trim();
  const lowerQuery = query.toLowerCase();
  const isSearching = lowerQuery.length > 0;
  const bundles = collectFilteredBundles(options.categories, options.savedBundlesByCategory, categoryByKey, lowerQuery);
  const closedWindows = filterClosedWindows(options.closedWindows, categoryByKey, lowerQuery);
  const totalCount = bundles.length + Math.min(closedWindows.length, CLOSED_WINDOWS_MAX);

  return {
    bundles,
    closedWindows,
    categories: options.categories,
    categoryByKey,
    totalCount,
    query,
    isSearching,
    collapsedBundleIds: options.collapsedBundleIds,
  };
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

function renderBundleItemRow(
  bundle: SavedBookmarkBundle,
  item: SavedBookmarkItem,
  onOpenBundleItem: SavedSectionCallbacks['onOpenBundleItem'],
): HTMLDivElement {
  const row = createEl('div', 'bm-leaf-row');
  row.dataset.bookmarkId = item.bookmarkId;
  const host = getSafeHostname(item.url);
  const label = item.title || host || item.url;
  const titleEl = createEl('span', 'bm-title', label);
  titleEl.title = host ? `${label} — ${host}` : label;
  const openItem = () => onOpenBundleItem(bundle.folderId, item.bookmarkId, bundle.categoryKey);
  const actions = createEl('div', 'bm-leaf-actions bm-row-actions');
  actions.appendChild(createChipBtn('Open', `Open ${label}`, `Open ${label}`, openItem));
  const favicon = createFaviconElement(item.url, undefined, 16);
  favicon.classList.add('bm-favicon');
  row.append(favicon, titleEl);
  if (host) row.appendChild(createEl('span', 'bm-domain', host));
  row.appendChild(actions);
  row.addEventListener('click', (e) => {
    if (!(e.target instanceof Element && e.target.closest('button'))) openItem();
  });
  return row;
}

function renderSavedBundle(
  bundle: SavedBookmarkBundle,
  data: SavedSectionData,
  callbacks: SavedSectionCallbacks,
): HTMLDivElement {
  const cat = data.categoryByKey.get(bundle.categoryKey);
  const color: TabGroupColor = cat?.color ?? 'grey';
  const catLabel = cat?.label || bundle.categoryLabel || '';
  const display = formatSavedBundleDisplay(bundle, catLabel);
  const expanded = data.isSearching || !(data.collapsedBundleIds?.has(bundle.folderId) ?? false);

  const group = createEl('div', 'bm-bundle');
  group.dataset.groupColor = color;
  group.dataset.folderId = bundle.folderId;
  group.dataset.categoryKey = bundle.categoryKey;
  group.dataset.bundleFolderId = bundle.folderId;
  group.dataset.bundleTitle = display.title;

  const header = createEl('div', 'bm-bundle-header');
  header.dataset.groupColor = color;
  header.dataset.categoryKey = bundle.categoryKey;
  header.dataset.bundleFolderId = bundle.folderId;
  header.dataset.bundleTitle = display.title;

  const toggle = createEl('button', 'bm-bundle-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${display.title}`);
  toggle.title = display.tooltip;

  const caret = createCaretSpan(!expanded);
  const titleEl = createEl('span', 'bm-title', display.title);
  titleEl.title = display.tooltip;
  toggle.append(caret, titleEl);
  if (display.meta) {
    toggle.appendChild(createEl('span', 'bm-bundle-meta', display.meta));
  }

  const actions = createEl('div', 'bm-bundle-actions bm-row-actions');
  actions.append(
    createChipBtn(
      'Open (Keep)',
      `Open tabs from ${display.title} and keep saved bundle`,
      `Open ${display.title} and keep saved`,
      () => callbacks.onOpenBundleKeep(bundle.folderId, bundle.categoryKey),
    ),
    createChipBtn(
      'Open & Clear',
      `Open tabs from ${display.title} and remove saved bundle`,
      `Open ${display.title} and clear saved bundle`,
      () => callbacks.onOpenBundleAndClear(bundle.folderId, bundle.categoryKey),
    ),
  );

  header.append(toggle, createEl('span', 'bm-bundle-count', String(bundle.items.length)), actions);

  const trunk = createEl('div', 'bm-trunk-children');
  trunk.dataset.groupColor = color;
  trunk.hidden = !expanded;
  for (const item of bundle.items) {
    trunk.appendChild(renderBundleItemRow(bundle, item, callbacks.onOpenBundleItem));
  }

  const toggleCollapse = (): void => {
    if (callbacks.onToggleBundle) {
      callbacks.onToggleBundle(bundle.folderId);
      return;
    }
    const nextExpanded = trunk.hidden;
    trunk.hidden = !nextExpanded;
    toggle.setAttribute('aria-expanded', String(nextExpanded));
    toggle.setAttribute('aria-label', `${nextExpanded ? 'Collapse' : 'Expand'} ${display.title}`);
    caret.style.transform = nextExpanded ? '' : 'rotate(-90deg)';
  };

  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleCollapse();
  });
  header.addEventListener('click', (e) => {
    if (!(e.target instanceof Element && e.target.closest('.bm-bundle-actions'))) toggleCollapse();
  });

  group.append(header, trunk);
  return group;
}

const buildTaxonomyShim = (categories: readonly CategoryEntry[]): TaxonomyEnvelope => ({
  schemaVersion: 1,
  revision: 0,
  updatedAt: '',
  originDeviceId: '',
  protectedTabs: { ignorePinned: true, ignoreAudible: true, protectedDomains: [] },
  categories: [...categories],
});

/** Renders TMTO Saved bundles and Recently Closed Windows into the section body element. */
export function renderSavedSectionContent(
  body: HTMLElement,
  data: SavedSectionData,
  callbacks: SavedSectionCallbacks,
): void {
  body.replaceChildren();
  if (data.bundles.length === 0 && data.closedWindows.length === 0) {
    body.appendChild(
      createEl(
        'p',
        'bm-empty',
        data.isSearching
          ? 'No saved groups or closed windows match your search.'
          : 'No saved groups or recently closed windows yet.',
      ),
    );
    return;
  }

  for (const bundle of data.bundles) {
    body.appendChild(renderSavedBundle(bundle, data, callbacks));
  }

  if (data.closedWindows.length > 0) {
    renderRecentlyClosedSection(body, data.closedWindows, buildTaxonomyShim(data.categories), {
      onReopenWindow: (id) => callbacks.onReopenClosedWindow(id),
      onOpenClosedTab: (id, idx) => {
        const tab = data.closedWindows.find((item) => item.snapshotId === id)?.tabs[idx];
        if (tab) callbacks.onOpenClosedWindowTab(id, tab.reopenUrl, tab.categoryKey);
      },
      onDismissWindow: (id) => callbacks.onDismissClosedWindow(id),
    });
  }
}

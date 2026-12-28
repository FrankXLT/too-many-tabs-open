/**
 * Pure DOM renderer for the Recently Closed Windows drawer inside the bottom
 * Saved and Other Devices rollup container.
 */
import { CLOSED_WINDOWS_MAX } from '../../src/config/constants';
import type { CategoryEntry, TabGroupColor, TaxonomyEnvelope } from '../../src/models/types';
import type { ClosedWindowSnapshot, WindowFingerprintTab } from '../../src/models/wave3Types';
import { createCloseXIcon } from '../../src/ui/icons';
import { createEl, formatRelativeTime } from './panelState';

const MAX_SUMMARY_DOTS = 4;

/** UI interaction callbacks for reopening or dismissing recently closed windows. */
export interface ClosedWindowsCallbacks {
  onReopenWindow: (snapshotId: string) => void;
  onOpenClosedTab: (snapshotId: string, tabIndex: number) => void;
  onDismissWindow: (snapshotId: string) => void;
}

function buildCategoryMap(taxonomy: TaxonomyEnvelope | null): Map<string, CategoryEntry> {
  const map = new Map<string, CategoryEntry>();
  if (!taxonomy) return map;
  for (const cat of taxonomy.categories) {
    map.set(cat.categoryKey, cat);
  }
  return map;
}

function getSafeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function createCategoryDot(color: TabGroupColor | undefined, title?: string): HTMLSpanElement {
  const dot = createEl('span', 'swatch-dot');
  dot.dataset.groupColor = color ?? 'grey';
  dot.setAttribute('aria-hidden', 'true');
  if (title) dot.title = title;
  return dot;
}

function collectSummaryCategoryKeys(snap: ClosedWindowSnapshot): string[] {
  const unique = new Set<string>();
  for (const key of snap.categoryKeys) {
    if (key) unique.add(key);
  }
  if (unique.size === 0) {
    for (const tab of snap.tabs) {
      if (tab.categoryKey) unique.add(tab.categoryKey);
    }
  }
  return Array.from(unique).slice(0, MAX_SUMMARY_DOTS);
}

function buildSummaryElement(
  snap: ClosedWindowSnapshot,
  catMap: Map<string, CategoryEntry>,
): HTMLElement {
  const summary = createEl('summary', 'closed-win-summary');
  const dotsWrap = createEl('span', 'closed-win-dots');
  dotsWrap.setAttribute('aria-hidden', 'true');
  const dotKeys = collectSummaryCategoryKeys(snap);
  if (dotKeys.length === 0) {
    dotsWrap.appendChild(createCategoryDot('grey'));
  } else {
    for (const key of dotKeys) {
      const cat = catMap.get(key);
      dotsWrap.appendChild(createCategoryDot(cat?.color, cat?.label ?? key));
    }
  }

  const count = snap.tabs.length > 0 ? snap.tabs.length : snap.tabCount;
  const tabWord = count === 1 ? 'tab' : 'tabs';
  const relTime = formatRelativeTime(snap.closedAt);
  const metaText = relTime ? `${count} ${tabWord} · ${relTime}` : `${count} ${tabWord}`;
  const metaEl = createEl('span', 'closed-win-meta', metaText);
  if (snap.closedAt) metaEl.title = snap.closedAt;

  summary.append(dotsWrap, metaEl);
  return summary;
}

function buildTabRow(
  snap: ClosedWindowSnapshot,
  tab: WindowFingerprintTab,
  tabIndex: number,
  catMap: Map<string, CategoryEntry>,
  onOpenClosedTab: (snapshotId: string, tabIndex: number) => void,
): HTMLLIElement {
  const li = createEl('li', 'closed-win-tab-row');
  const cat = tab.categoryKey ? catMap.get(tab.categoryKey) : undefined;
  const dot = createCategoryDot(cat?.color, cat?.label);

  const host = getSafeHostname(tab.reopenUrl);
  const titleText = tab.title || host || tab.reopenUrl;
  const titleEl = createEl('span', 'closed-win-tab-title', titleText);
  titleEl.title = host ? `${titleText} — ${host}` : titleText;

  const openBtn = createEl('button', 'btn-item-action closed-win-open-tab', 'Open here');
  openBtn.type = 'button';
  openBtn.addEventListener('click', () => onOpenClosedTab(snap.snapshotId, tabIndex));

  li.append(dot, titleEl);
  if (host) {
    li.appendChild(createEl('span', 'closed-win-tab-host', host));
  }
  li.appendChild(openBtn);
  return li;
}

function buildClosedWindowCard(
  snap: ClosedWindowSnapshot,
  catMap: Map<string, CategoryEntry>,
  callbacks: ClosedWindowsCallbacks,
): HTMLDivElement {
  const card = createEl('div', 'closed-win-card');
  card.dataset.snapshotId = snap.snapshotId;

  const head = createEl('div', 'closed-win-head');
  const details = createEl('details', 'closed-win-details');
  details.appendChild(buildSummaryElement(snap, catMap));

  const tabsList = createEl('ul', 'closed-win-tabs');
  snap.tabs.forEach((tab, idx) => {
    tabsList.appendChild(buildTabRow(snap, tab, idx, catMap, callbacks.onOpenClosedTab));
  });
  details.appendChild(tabsList);

  const actions = createEl('div', 'closed-win-actions');
  const reopenBtn = createEl('button', 'btn-item-action closed-win-reopen', 'Reopen window');
  reopenBtn.type = 'button';
  reopenBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (reopenBtn.disabled) return;
    reopenBtn.disabled = true;
    window.setTimeout(() => {
      reopenBtn.disabled = false;
    }, 2500);
    callbacks.onReopenWindow(snap.snapshotId);
  });

  const dismissBtn = createEl('button', 'tab-close-btn closed-win-dismiss');
  dismissBtn.type = 'button';
  dismissBtn.title = 'Dismiss closed window';
  dismissBtn.setAttribute('aria-label', 'Dismiss closed window');
  dismissBtn.appendChild(createCloseXIcon());
  dismissBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    callbacks.onDismissWindow(snap.snapshotId);
  });

  actions.append(reopenBtn, dismissBtn);
  head.append(details, actions);
  card.appendChild(head);
  return card;
}

/**
 * Renders the Recently Closed Windows drawer block into `container` (up to 3
 * snapshots). Returns `null` when `closedWindows` is empty.
 */
export function renderRecentlyClosedSection(
  container: HTMLElement,
  closedWindows: ClosedWindowSnapshot[],
  taxonomy: TaxonomyEnvelope | null,
  callbacks: ClosedWindowsCallbacks,
): HTMLElement | null {
  for (const existing of container.querySelectorAll(':scope > .closed-windows-section')) {
    existing.remove();
  }
  const visible = closedWindows.slice(0, CLOSED_WINDOWS_MAX);
  if (visible.length === 0) return null;

  const catMap = buildCategoryMap(taxonomy);
  const section = createEl('section', 'closed-windows-section');
  const header = createEl('div', 'closed-windows-header');
  header.append(
    createEl('span', 'closed-windows-title', 'Recently Closed Windows'),
    createEl('span', 'count-pill', String(visible.length)),
  );
  section.appendChild(header);

  for (const snap of visible) {
    section.appendChild(buildClosedWindowCard(snap, catMap, callbacks));
  }

  container.appendChild(section);
  return section;
}

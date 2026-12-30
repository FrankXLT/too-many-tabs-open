/**
 * Pure DOM renderers for Wave 7 category surface scope chips, Live Tabs hierarchy
 * preferences, the first-run onboarding banner, and the onboarding tuner card.
 */

import type { CategoryEntry, TabGroupColor } from '../../src/models/types';
import type {
  CategorySplitSuggestion, HierarchyPrefs, OnboardingApplySelection,
  OnboardingProposedCategory, OnboardingProposedRule, OnboardingScanResult,
} from '../../src/models/wave7Types';
import {
  getDefaultCategoryScopes, isBookmarkCategoryEnabled, isTabCategoryEnabled,
} from '../../src/storage/taxonomyMigration';
import { createEl } from './panelState';

const MIN_SUBGROUP_OPTIONS = [3, 4, 5, 6, 7, 8] as const;
const DISABLED_SCOPE_TOOLTIP = 'Disabled (hidden from Tabs and Bookmarks)';

/** Callbacks for toggling per-category Tabs/Bookmarks surface scopes. */
export type ScopeChipCallbacks = {
  onToggle(categoryKey: string, appliesToTabs: boolean, appliesToBookmarks: boolean): void;
};

/** Callbacks for scanning browser signals, applying selections, or closing the tuner. */
export type OnboardingTunerCallbacks = {
  onScan(includeHistory: boolean): void;
  onApply(selection: OnboardingApplySelection): void;
  onCancel(): void;
};

/** Render state for the onboarding category tuner card. */
export type OnboardingTunerState = {
  open: boolean;
  scanning: boolean;
  includeHistory: boolean;
  scanResult: OnboardingScanResult | null;
  error?: string | null;
  selectedCategoryKeys?: Set<string>;
};

type CategoryDraft = { selected: boolean; cat: OnboardingProposedCategory };
type SplitDraft = { selected: boolean; split: CategorySplitSuggestion };
type RuleDraft = { selected: boolean; rule: OnboardingProposedRule };

/** Creates a typed `<button type="button">` with an accessible label and click handler. */
function createButton(label: string, className: string, ariaLabel: string, onClick: () => void): HTMLButtonElement {
  const btn = createEl('button', className, label);
  btn.type = 'button';
  btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', onClick);
  return btn;
}

/** Creates a color swatch dot bound to `data-group-color` tokens. */
function createColorDot(color: TabGroupColor): HTMLSpanElement {
  const dot = createEl('span', 'swatch-dot');
  dot.dataset.groupColor = color || 'grey';
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

/** Builds a shared pair of `Tabs` / `Bookmarks` toggle chips with `aria-pressed` state. */
function buildScopeChipPair(
  initialTabs: boolean,
  initialBookmarks: boolean,
  label: string,
  onChange: (appliesToTabs: boolean, appliesToBookmarks: boolean) => void,
): HTMLElement {
  let tabsOn = initialTabs;
  let bookmarksOn = initialBookmarks;
  const wrap = createEl('div', 'cat-scope-chips');
  const tabsBtn = createEl('button', 'scope-chip', 'Tabs');
  tabsBtn.type = 'button';
  tabsBtn.setAttribute('aria-label', `${label} Tabs scope`);
  const bookmarksBtn = createEl('button', 'scope-chip', 'Bookmarks');
  bookmarksBtn.type = 'button';
  bookmarksBtn.setAttribute('aria-label', `${label} Bookmarks scope`);

  const sync = (): void => {
    tabsBtn.setAttribute('aria-pressed', String(tabsOn));
    bookmarksBtn.setAttribute('aria-pressed', String(bookmarksOn));
    const bothOff = !tabsOn && !bookmarksOn;
    wrap.classList.toggle('is-scope-disabled', bothOff);
    if (bothOff) wrap.title = DISABLED_SCOPE_TOOLTIP;
    else wrap.removeAttribute('title');
  };

  tabsBtn.addEventListener('click', () => { tabsOn = !tabsOn; sync(); onChange(tabsOn, bookmarksOn); });
  bookmarksBtn.addEventListener('click', () => { bookmarksOn = !bookmarksOn; sync(); onChange(tabsOn, bookmarksOn); });
  sync();
  wrap.append(tabsBtn, bookmarksBtn);
  return wrap;
}

/** Creates per-category `Tabs` / `Bookmarks` scope chips using `getDefaultCategoryScopes` for `inbox`. */
export function createCategoryScopeChips(cat: CategoryEntry, cb: ScopeChipCallbacks): HTMLElement {
  const defaults = getDefaultCategoryScopes(cat.categoryKey);
  const initialTabs = cat.enabled ? (cat.appliesToTabs ?? defaults.appliesToTabs) : isTabCategoryEnabled(cat);
  const initialBookmarks = cat.enabled
    ? (cat.appliesToBookmarks ?? defaults.appliesToBookmarks)
    : isBookmarkCategoryEnabled(cat);
  return buildScopeChipPair(initialTabs, initialBookmarks, cat.label, (tabs, bookmarks) => {
    cb.onToggle(cat.categoryKey, tabs, bookmarks);
  });
}

/** Creates a compact single-row bar for Live Tabs `Max Depth` (`1` | `2`) and `Min items` (`3..8`). */
export function createHierarchyPrefsBar(
  prefs: HierarchyPrefs,
  onChange: (patch: Partial<HierarchyPrefs>) => void,
): HTMLElement {
  const bar = createEl('div', 'reorg-hierarchy-row hierarchy-prefs-bar');
  const depthPair = createEl('div', 'reorg-control-pair');
  depthPair.append(createEl('span', 'hierarchy-pref-label', 'Max Depth'));

  const depthGroup = createEl('div', 'reorg-depth-group');
  depthGroup.setAttribute('role', 'group');
  depthGroup.setAttribute('aria-label', 'Live Tabs Max Depth');

  const depthButtons: Array<{ depth: 1 | 2; btn: HTMLButtonElement }> = [];
  const syncDepth = (activeDepth: 1 | 2): void => {
    for (const item of depthButtons) {
      const active = item.depth === activeDepth;
      item.btn.setAttribute('aria-pressed', String(active));
      item.btn.classList.toggle('is-active', active);
    }
  };

  for (const depth of [1, 2] as const) {
    const btn = createButton(String(depth), 'reorg-depth-btn', `Live Tabs Max Depth ${depth}`, () => {
      syncDepth(depth);
      onChange({ liveTabsMaxDepth: depth });
    });
    depthButtons.push({ depth, btn });
    depthGroup.append(btn);
  }
  syncDepth(prefs.liveTabsMaxDepth === 1 ? 1 : 2);
  depthPair.append(depthGroup);

  const minPair = createEl('div', 'reorg-control-pair');
  const minLabel = createEl('label', 'hierarchy-pref-label', 'Min items');
  minLabel.htmlFor = 'hierarchy-min-items';
  const select = createEl('select', 'reorg-min-items-select');
  select.id = 'hierarchy-min-items';
  select.setAttribute('aria-label', 'Min items for subgroup');
  for (const count of MIN_SUBGROUP_OPTIONS) {
    const opt = createEl('option', undefined, String(count));
    opt.value = String(count);
    select.append(opt);
  }
  select.value = String(Math.min(8, Math.max(3, Math.round(prefs.minSubgroupItems))));
  select.addEventListener('change', () => onChange({ minSubgroupItems: Number(select.value) }));
  minPair.append(minLabel, select);

  bar.append(depthPair, minPair);
  return bar;
}

/** Renders or hides the quiet first-run onboarding prompt banner inside `el`. */
export function renderOnboardingFirstRunBanner(
  el: HTMLElement,
  show: boolean,
  cb: { onOpenTuner(): void; onDismiss(): void },
): void {
  if (!show) { el.hidden = true; el.replaceChildren(); return; }
  el.hidden = false;
  el.replaceChildren();
  const text = createEl(
    'span',
    'onboarding-banner-text',
    'New profile detected \u2014 tune categories from your bookmarks, tabs, and tab groups.',
  );
  const actions = createEl('div', 'onboarding-banner-actions');
  actions.append(
    createButton('Tune', 'onboarding-btn onboarding-btn-primary', 'Open category tuner', cb.onOpenTuner),
    createButton('Dismiss', 'onboarding-btn onboarding-btn-ghost', 'Dismiss onboarding prompt', cb.onDismiss),
  );
  el.append(text, actions);
}

/** Builds a shared list row with a paired `<input type="checkbox">` and `<label>`. */
function createTunerCheckRow(
  id: string,
  checked: boolean,
  onToggle: (nextChecked: boolean) => void,
  titleChildren: Node[],
  reason: string,
): HTMLLIElement {
  const row = createEl('li', 'onboarding-tuner-row');
  const checkbox = createEl('input', 'onboarding-tuner-checkbox');
  checkbox.type = 'checkbox';
  checkbox.id = id;
  checkbox.checked = checked;
  checkbox.addEventListener('change', () => onToggle(checkbox.checked));

  const body = createEl('span', 'onboarding-tuner-item-body');
  const main = createEl('span', 'onboarding-tuner-item-main');
  main.append(...titleChildren);
  body.append(main, createEl('span', 'onboarding-tuner-item-reason', reason));

  const label = createEl('label', 'onboarding-tuner-row-label');
  label.htmlFor = id;
  label.append(body);
  row.append(checkbox, label);
  return row;
}

/** Builds a titled tuner result section wrapping a populated checklist. */
function buildTunerSection(heading: string, rows: HTMLLIElement[], note?: string): HTMLElement {
  const section = createEl('div', 'onboarding-tuner-section');
  const head = createEl('div', 'onboarding-tuner-section-head');
  head.append(createEl('h4', 'onboarding-tuner-section-title', heading), createEl('span', 'count-pill', String(rows.length)));
  section.append(head);
  const cleanNote = note?.trim();
  if (cleanNote) {
    section.append(createEl('p', 'tuner-consolidation-note', cleanNote));
  }
  const list = createEl('ul', 'onboarding-tuner-list');
  list.append(...rows);
  section.append(list);
  return section;
}

/** Renders the summary count chips for scanned browser sources. */
function buildScanSummaryChips(scanResult: OnboardingScanResult): HTMLElement {
  const { summary } = scanResult;
  const chips = createEl('div', 'onboarding-summary-chips');
  chips.setAttribute('role', 'status');
  const items = [
    `${summary.bookmarkFolderCount} folders`,
    `${summary.openTabCount} tabs`,
    `${summary.tabGroupCount} tab groups`,
  ];
  if (summary.historyScanned) items.push(`${summary.historyDomainCount} domains \u00b7 access revoked`);
  for (const label of items) chips.append(createEl('span', 'onboarding-summary-chip', label));
  return chips;
}

/** Renders the scan results panel and Apply/Cancel footer actions. */
function buildScanResultView(
  scanResult: OnboardingScanResult,
  scanning: boolean,
  cb: OnboardingTunerCallbacks,
  selectedCategoryKeys?: Set<string>,
): HTMLElement {
  const container = createEl('div', 'onboarding-tuner-results');
  container.append(buildScanSummaryChips(scanResult));

  const catDrafts: CategoryDraft[] = scanResult.proposedCategories.map((cat) => ({
    selected: selectedCategoryKeys ? selectedCategoryKeys.has(cat.key) : Boolean(cat.selected),
    cat: { ...cat },
  }));
  const splitDrafts: SplitDraft[] = scanResult.splitSuggestions.map((split) => ({ selected: true, split }));
  const ruleDrafts: RuleDraft[] = scanResult.proposedRules.map((rule) => ({ selected: !rule.isMultiTopic, rule }));

  const consolidationNote = scanResult.consolidatedSummaryNote?.trim();
  if (catDrafts.length > 0) {
    const rows = catDrafts.map((draft, idx) => {
      const row = createTunerCheckRow(`tuner-cat-${idx}`, draft.selected, (c) => {
        draft.selected = c;
        if (selectedCategoryKeys) {
          if (c) selectedCategoryKeys.add(draft.cat.key);
          else selectedCategoryKeys.delete(draft.cat.key);
        }
      }, [
        createColorDot(draft.cat.color),
        createEl('span', 'onboarding-tuner-item-name', draft.cat.label),
        createEl('span', 'onboarding-tuner-item-meta', `${draft.cat.itemCount} items`),
      ], draft.cat.reason);
      row.append(buildScopeChipPair(draft.cat.appliesToTabs, draft.cat.appliesToBookmarks, draft.cat.label, (t, b) => {
        draft.cat.appliesToTabs = t;
        draft.cat.appliesToBookmarks = b;
      }));
      return row;
    });
    container.append(buildTunerSection('Proposed Categories', rows, consolidationNote));
  } else if (consolidationNote) {
    container.append(createEl('p', 'tuner-consolidation-note', consolidationNote));
  }

  if (splitDrafts.length > 0) {
    const rows = splitDrafts.map((draft, idx) =>
      createTunerCheckRow(`tuner-split-${idx}`, draft.selected, (c) => { draft.selected = c; }, [
        createColorDot(draft.split.proposedColor),
        createEl('span', 'onboarding-tuner-item-name', `${draft.split.parentCategoryLabel} \u2192 ${draft.split.subcategoryLabel}`),
        createEl('span', 'onboarding-tuner-item-meta', String(draft.split.itemCount)),
      ], draft.split.reason));
    container.append(buildTunerSection('Category Split Suggestions', rows));
  }

  if (ruleDrafts.length > 0) {
    const rows = ruleDrafts.map((draft, idx) => {
      const nodes: Node[] = [createEl('span', 'onboarding-tuner-item-name', `${draft.rule.domain} \u2192 ${draft.rule.categoryLabel}`)];
      if (draft.rule.isMultiTopic) nodes.push(createEl('span', 'multi-topic-badge', 'Multi-topic'));
      return createTunerCheckRow(`tuner-rule-${idx}`, draft.selected, (c) => { draft.selected = c; }, nodes, draft.rule.reason);
    });
    container.append(buildTunerSection('Starter Rules', rows));
  }

  if (scanResult.warnings.length > 0) {
    const warningsList = createEl('ul', 'onboarding-tuner-warnings');
    warningsList.setAttribute('role', 'status');
    for (const warning of scanResult.warnings) warningsList.append(createEl('li', 'onboarding-tuner-warning', warning));
    container.append(warningsList);
  }

  const footer = createEl('div', 'onboarding-tuner-footer');
  const applyBtn = createButton('Apply Selected', 'onboarding-btn onboarding-btn-primary', 'Apply selected changes', () => {
    cb.onApply({
      categories: catDrafts.filter((d) => d.selected).map((d) => d.cat),
      rules: ruleDrafts.filter((d) => d.selected).map((d) => d.rule),
      promoteSplits: splitDrafts.filter((d) => d.selected).map((d) => d.split),
    });
  });
  applyBtn.disabled = scanning;
  footer.append(applyBtn, createButton('Cancel', 'onboarding-btn onboarding-btn-ghost', 'Close category tuner', cb.onCancel));
  container.append(footer);
  return container;
}

/** Renders or hides the "Tune Categories from My Browser" onboarding wizard card inside `el`. */
export function renderOnboardingTunerCard(
  el: HTMLElement,
  state: OnboardingTunerState,
  cb: OnboardingTunerCallbacks,
): void {
  if (!state.open) { el.hidden = true; el.replaceChildren(); return; }
  el.hidden = false;
  el.replaceChildren();

  const card = createEl('section', 'onboarding-tuner-card');
  card.setAttribute('aria-label', 'Tune Categories from My Browser');
  card.append(
    createEl('h3', 'onboarding-tuner-title', 'Tune Categories from My Browser'),
    createEl('p', 'onboarding-tuner-subtitle', 'Zero-permission local scan of your Bookmark folders, open tabs, and Chrome Tab Groups.'),
  );

  const historyRow = createEl('div', 'onboarding-tuner-history-row');
  const historyCheck = createEl('input', 'onboarding-tuner-checkbox');
  historyCheck.type = 'checkbox';
  historyCheck.id = 'tuner-include-history';
  historyCheck.checked = state.includeHistory;
  historyCheck.disabled = state.scanning;
  const historyLabel = createEl(
    'label',
    'onboarding-tuner-check-label',
    'Include last 30 days of top visited domains (temporary access, revoked immediately after scan)',
  );
  historyLabel.htmlFor = 'tuner-include-history';
  historyRow.append(historyCheck, historyLabel);
  card.append(historyRow);

  const actions = createEl('div', 'onboarding-tuner-actions');
  const scanBtn = createButton(
    state.scanning ? 'Scanning\u2026' : 'Scan Browser',
    'onboarding-btn onboarding-btn-primary',
    'Scan browser bookmarks, tabs, and tab groups',
    () => cb.onScan(historyCheck.checked),
  );
  scanBtn.disabled = state.scanning;
  actions.append(scanBtn, createButton('Cancel', 'onboarding-btn onboarding-btn-ghost', 'Cancel category tuner', cb.onCancel));
  card.append(actions);

  if (state.scanning) {
    const status = createEl('p', 'onboarding-tuner-status', 'Scanning bookmark folders, tabs, and tab groups\u2026');
    status.setAttribute('role', 'status');
    card.append(status);
  }
  if (state.error) {
    const err = createEl('p', 'onboarding-tuner-error', state.error);
    err.setAttribute('role', 'status');
    card.append(err);
  }
  if (state.scanResult) card.append(buildScanResultView(state.scanResult, state.scanning, cb, state.selectedCategoryKeys));
  el.append(card);
}

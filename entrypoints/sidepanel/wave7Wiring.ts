/**
 * Side Panel Wave 7 controller: split banner, category scopes, and hierarchy depth/subgroup prefs.
 */
import { WAVE7_HIERARCHY } from '../../src/config/constants';
import { SOFT_MAX_SUBGROUP_OPTIONS, normalizeSubgroupBounds } from '../../src/grouping/hierarchyPolicy';
import type {
  CategorySplitSuggestion, HierarchyPrefs,
  Wave7MessageRequest, Wave7PanelSnapshot, Wave7Response,
} from '../../src/models/wave7Types';
import { createEl } from './panelState';

/** DOM hosts wired into the Wave 7 Side Panel controller. */
export interface Wave7WiringElements {
  splitBannerEl: HTMLElement;
  hierarchySlotEl: HTMLElement;
}

/** Host callbacks notified when Wave 7 mutations change panel state. */
export interface Wave7WiringCallbacks {
  onChanged(): Promise<void>;
  showStatus(msg: string, tone?: 'info' | 'success' | 'error'): void;
}

/** Public Side Panel API for Wave 7 split banners, category scopes, and hierarchy prefs. */
export interface Wave7Controller {
  refresh(): Promise<void>;
  renderFromSnapshot(snap: Wave7PanelSnapshot | null): void;
  handleCategoryScopeToggle(categoryKey: string, appliesToTabs: boolean, appliesToBookmarks: boolean): Promise<boolean>;
  promoteSplit(s: CategorySplitSuggestion): Promise<boolean>;
  dismissSplit(splitId: string, keepAsSubgroup?: boolean): Promise<boolean>;
  renderHierarchyPrefs(): void;
}

const DEFAULT_PREFS: HierarchyPrefs = {
  liveTabsMaxDepth: WAVE7_HIERARCHY.DEFAULT_LIVE_MAX_DEPTH,
  minSubgroupItems: WAVE7_HIERARCHY.DEFAULT_MIN_SUBGROUP_ITEMS,
  softMaxSubgroupItems: WAVE7_HIERARCHY.DEFAULT_SOFT_MAX_SUBGROUP_ITEMS,
  bookmarksMaxDepth: WAVE7_HIERARCHY.DEFAULT_BOOKMARKS_MAX_DEPTH,
};

const MIN_SUBGROUP_OPTIONS: readonly number[] = Array.from(
  { length: WAVE7_HIERARCHY.MIN_SUBGROUP_MAX - WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR + 1 },
  (_, i) => WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR + i,
);

const isControlDisabled = (el: HTMLElement): boolean => 'disabled' in el && Boolean((el as HTMLButtonElement).disabled);
const findFocusKey = (root: HTMLElement, key?: string): HTMLElement | undefined =>
  (key ? Array.from(root.querySelectorAll<HTMLElement>('[data-focus-key]')).find((el) => el.dataset.focusKey === key) : undefined);

function isLiveTabsHost(el: HTMLElement): boolean {
  if (el.closest('.panel-shell[data-view="bookmarks"]')) return false;
  const settings = el.closest('.panel-shell')?.querySelector('#view-settings');
  return !(settings instanceof HTMLElement && !settings.hidden);
}

function mkBtn(cls: string, label: string, onClick: () => void, ariaLabel?: string): HTMLButtonElement {
  const btn = createEl('button', cls, label);
  btn.type = 'button';
  if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', onClick);
  return btn;
}

async function sendWave7(req: Wave7MessageRequest): Promise<Wave7Response> {
  try {
    const res = await chrome.runtime.sendMessage<Wave7MessageRequest, Wave7Response>(req);
    return res && typeof res.ok === 'boolean' ? res : { ok: false, error: 'No response from background service worker.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Request failed.' };
  }
}

async function notifyChanged(cb: Wave7WiringCallbacks): Promise<void> {
  try {
    await cb.onChanged();
  } catch (err) {
    cb.showStatus(err instanceof Error ? err.message : 'Failed to refresh view.', 'error');
  }
}

function renderSplitBanner(
  el: HTMLElement,
  s: CategorySplitSuggestion | null,
  busyId: string | null,
  onPromote: (s: CategorySplitSuggestion) => void,
  onDismiss: (id: string, keep?: boolean) => void,
): void {
  el.replaceChildren();
  if (!s) {
    el.hidden = true;
    delete el.dataset.splitId;
    return;
  }
  el.hidden = false;
  el.dataset.splitId = s.id;
  const text = createEl('span', 'split-banner-text');
  text.append(
    document.createTextNode('Split '),
    createEl('strong', 'split-banner-name', s.subcategoryLabel),
    document.createTextNode(` from ${s.parentCategoryLabel}? (${s.itemCount} items)`),
  );
  const busy = busyId === s.id;
  const actions = createEl('div', 'split-banner-actions');
  const btns = [
    mkBtn('grad-btn grad-btn-primary', busy ? 'Promoting…' : 'Promote', () => onPromote(s), `Promote ${s.subcategoryLabel} to a top-level category`),
    mkBtn('grad-btn grad-btn-secondary', 'Keep as subgroup', () => onDismiss(s.id, true), `Keep ${s.subcategoryLabel} as a subgroup`),
    mkBtn('grad-btn grad-btn-ghost', 'Dismiss', () => onDismiss(s.id, false), `Dismiss split suggestion for ${s.subcategoryLabel}`),
  ];
  for (const b of btns) b.disabled = busy;
  actions.append(...btns);
  el.append(text, actions);
}

function buildDepthGroup(
  labelText: string,
  ariaLabel: string,
  focusPrefix: string,
  options: ReadonlyArray<readonly [number, string]>,
  current: number,
  disabled: boolean,
  onPick: (v: number) => void,
): HTMLElement {
  const row = createEl('div', 'hierarchy-pref-row');
  const seg = createEl('div', 'depth-seg-group');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', ariaLabel);
  for (const [val, text] of options) {
    const btn = mkBtn('depth-seg-btn', text, () => { if (current !== val) onPick(val); });
    btn.dataset.focusKey = `${focusPrefix}-${val}`;
    btn.setAttribute('aria-pressed', String(current === val));
    btn.disabled = disabled;
    seg.appendChild(btn);
  }
  row.append(createEl('span', 'hierarchy-pref-label', labelText), seg);
  return row;
}

/** Disables soft-max subgroup options that violate `softMax >= 2 * minVal`. */
function syncSoftMaxDisabledOptions(softMaxSel: HTMLSelectElement, minVal: number): void {
  const minRequired = 2 * minVal;
  for (const opt of Array.from(softMaxSel.options)) {
    opt.disabled = Number(opt.value) < minRequired;
  }
}

function createSubgroupSelect(
  focusKey: string,
  ariaLabel: string,
  options: readonly number[],
  selectedValue: number,
  disabled: boolean,
): HTMLSelectElement {
  const sel = createEl('select', 'hierarchy-min-select');
  sel.dataset.focusKey = focusKey;
  sel.setAttribute('aria-label', ariaLabel);
  sel.disabled = disabled;
  for (const n of options) {
    const opt = createEl('option', undefined, String(n));
    opt.value = String(n);
    opt.selected = selectedValue === n;
    sel.appendChild(opt);
  }
  sel.value = String(selectedValue);
  return sel;
}

function buildSubgroupSizeRow(
  prefs: HierarchyPrefs,
  disabled: boolean,
  onPatch: (p: Partial<HierarchyPrefs>) => void,
): HTMLElement {
  const bounds = normalizeSubgroupBounds(prefs.minSubgroupItems, prefs.softMaxSubgroupItems);
  const row = createEl('div', 'hierarchy-pref-row subgroup-size-row');
  const pair = createEl('div', 'subgroup-size-pair');
  const minSel = createSubgroupSelect('min-subgroup-items', 'Minimum subgroup items', MIN_SUBGROUP_OPTIONS, bounds.minSubgroupItems, disabled);
  const softMaxSel = createSubgroupSelect('soft-max-subgroup-items', 'Soft max subgroup items', SOFT_MAX_SUBGROUP_OPTIONS, bounds.softMaxSubgroupItems, disabled);
  syncSoftMaxDisabledOptions(softMaxSel, bounds.minSubgroupItems);

  const handleChange = (): void => {
    const next = normalizeSubgroupBounds(Number(minSel.value), Number(softMaxSel.value));
    minSel.value = String(next.minSubgroupItems);
    softMaxSel.value = String(next.softMaxSubgroupItems);
    syncSoftMaxDisabledOptions(softMaxSel, next.minSubgroupItems);
    onPatch({
      minSubgroupItems: next.minSubgroupItems,
      softMaxSubgroupItems: next.softMaxSubgroupItems,
    });
  };
  minSel.addEventListener('change', handleChange);
  softMaxSel.addEventListener('change', handleChange);

  const minField = createEl('label', 'subgroup-size-field');
  minField.append(createEl('span', undefined, 'Min'), minSel);
  const softMaxField = createEl('label', 'subgroup-size-field');
  softMaxField.append(createEl('span', undefined, 'Soft max'), softMaxSel);

  pair.append(minField, softMaxField);
  row.append(createEl('span', 'hierarchy-pref-label', 'Subgroup size'), pair);
  return row;
}

function renderHierarchyPrefsBar(
  slot: HTMLElement,
  prefs: HierarchyPrefs,
  saving: boolean,
  onPatch: (p: Partial<HierarchyPrefs>) => void,
): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement && slot.contains(active) && active.dataset.focusKey) {
    slot.dataset.pendingFocusKey = active.dataset.focusKey;
  } else if (active instanceof HTMLElement && active !== document.body && !slot.contains(active)) {
    delete slot.dataset.pendingFocusKey;
  }
  slot.replaceChildren();
  const bar = createEl('div', 'hierarchy-prefs-bar');
  const liveRow = buildDepthGroup('Live Tabs depth', 'Live Tabs nesting depth', 'live-depth', [[1, 'Flat'], [2, 'Subgroups']], prefs.liveTabsMaxDepth, saving, (v) => onPatch({ liveTabsMaxDepth: v === 1 ? 1 : 2 }));
  const bmRow = buildDepthGroup('Bookmarks depth', 'Bookmarks nesting depth', 'bm-depth', [[1, '1'], [2, '2'], [3, '3']], prefs.bookmarksMaxDepth, saving, (v) => onPatch({ bookmarksMaxDepth: v === 1 || v === 3 ? v : 2 }));
  const subgroupRow = buildSubgroupSizeRow(prefs, saving, onPatch);
  bar.append(liveRow, bmRow, subgroupRow);
  slot.appendChild(bar);
  const match = findFocusKey(bar, slot.dataset.pendingFocusKey);
  if (!match) delete slot.dataset.pendingFocusKey;
  else if (!isControlDisabled(match)) {
    delete slot.dataset.pendingFocusKey;
    match.focus();
  }
}

async function runBusy<T>(flag: () => void, fn: () => Promise<T>, done: () => void): Promise<T> {
  flag();
  try {
    return await fn();
  } finally {
    done();
  }
}

const fallbackSnapshot = (hierarchyPrefs: HierarchyPrefs): Wave7PanelSnapshot => ({
  hierarchyPrefs,
  splitSuggestions: [],
  liveTabsCategoryCount: 0,
  liveTabsCategoryCap: WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP,
  activeTabCount: 0,
});

/** Creates the Side Panel Wave 7 controller managing split banners, category scopes, and hierarchy prefs. */
export function createWave7Controller(els: Wave7WiringElements, cb: Wave7WiringCallbacks): Wave7Controller {
  let snapshot: Wave7PanelSnapshot | null = null;
  let snapSeq = 0;
  let pendingPrefs: HierarchyPrefs | null = null;
  let busySplitId: string | null = null;
  let savingPrefs = false;

  const applySnapshot = (next: Wave7PanelSnapshot | null): void => {
    snapSeq += 1;
    snapshot = next;
    renderBanners();
    renderPrefs();
  };

  const mutate = async (req: Wave7MessageRequest, errMsg: string, okMsg?: string, tone: 'info' | 'success' = 'info'): Promise<boolean> => {
    const seq = ++snapSeq;
    const res = await sendWave7(req);
    if (!res.ok) {
      cb.showStatus(res.error || errMsg, 'error');
      return false;
    }
    if (res.snapshot && seq === snapSeq) applySnapshot(res.snapshot);
    await notifyChanged(cb);
    if (okMsg) cb.showStatus(okMsg, tone);
    return true;
  };

  const savePrefsPatch = (patch: Partial<HierarchyPrefs>): void => {
    if (savingPrefs) return;
    const merged: HierarchyPrefs = { ...(snapshot?.hierarchyPrefs ?? DEFAULT_PREFS), ...patch };
    void runBusy(
      () => { savingPrefs = true; pendingPrefs = merged; renderPrefs(); },
      async () => {
        const prevSnap = snapshot;
        const ok = await mutate({ type: 'tmto:setHierarchyPrefs', ...patch }, 'Could not update hierarchy settings.');
        if (ok && snapshot === prevSnap) applySnapshot(prevSnap ? { ...prevSnap, hierarchyPrefs: merged } : fallbackSnapshot(merged));
        return ok;
      },
      () => { savingPrefs = false; pendingPrefs = null; renderPrefs(); },
    );
  };

  const renderPrefs = (): void => {
    renderHierarchyPrefsBar(els.hierarchySlotEl, pendingPrefs ?? snapshot?.hierarchyPrefs ?? DEFAULT_PREFS, savingPrefs, savePrefsPatch);
  };

  const renderBanners = (): void => {
    renderSplitBanner(
      els.splitBannerEl,
      isLiveTabsHost(els.splitBannerEl) ? (snapshot?.splitSuggestions[0] ?? null) : null,
      busySplitId,
      (s) => { void promoteSplit(s); },
      (id, k) => { void dismissSplit(id, k); },
    );
  };

  const promoteSplit = (s: CategorySplitSuggestion): Promise<boolean> => (
    busySplitId
      ? Promise.resolve(false)
      : runBusy(
          () => { busySplitId = s.id; renderBanners(); },
          () => mutate({ type: 'tmto:promoteSplit', suggestion: s }, 'Could not promote category split.', `Promoted "${s.subcategoryLabel}" to a category.`, 'success'),
          () => { busySplitId = null; renderBanners(); },
        )
  );

  const dismissSplit = (splitId: string, keep = false): Promise<boolean> => (
    busySplitId
      ? Promise.resolve(false)
      : runBusy(
          () => { busySplitId = splitId; renderBanners(); },
          () => mutate({ type: 'tmto:dismissSplit', splitId, keepAsSubgroup: keep }, 'Could not dismiss split suggestion.', keep ? 'Kept as subgroup.' : 'Split suggestion dismissed.'),
          () => { busySplitId = null; renderBanners(); },
        )
  );

  return {
    refresh: async () => {
      const seq = ++snapSeq;
      const res = await sendWave7({ type: 'tmto:getWave7State' });
      if (!res.ok) {
        cb.showStatus(res.error || 'Could not load Wave 7 state.', 'error');
        return;
      }
      if (res.snapshot && seq === snapSeq) applySnapshot(res.snapshot);
    },
    renderFromSnapshot: applySnapshot,
    handleCategoryScopeToggle: (categoryKey, appliesToTabs, appliesToBookmarks) =>
      mutate({ type: 'tmto:setCategoryScopes', categoryKey, appliesToTabs, appliesToBookmarks }, 'Could not update category scope.'),
    promoteSplit,
    dismissSplit,
    renderHierarchyPrefs: renderPrefs,
  };
}

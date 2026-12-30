/**
 * Side Panel Wave 7 controller: split banner, first-run onboarding banner,
 * browser onboarding tuner card, category scopes, and hierarchy depth prefs.
 */
import { WAVE7_HIERARCHY } from '../../src/config/constants';
import { scanHistoryDomainsWithTempPermission } from '../../src/grouping/onboardingAnalyzer';
import type { CategoryEntry } from '../../src/models/types';
import type {
  CategorySplitSuggestion, HierarchyPrefs, OnboardingProposedRule, OnboardingScanResult,
  Wave7MessageRequest, Wave7PanelSnapshot, Wave7Response,
} from '../../src/models/wave7Types';
import { createCategoryScopeChips } from './onboardingTunerView';
import { createEl } from './panelState';

/** DOM hosts wired into the Wave 7 Side Panel controller. */
export interface Wave7WiringElements {
  splitBannerEl: HTMLElement; firstRunBannerEl: HTMLElement;
  tunerSlotEl: HTMLElement; tuneBtnEl: HTMLButtonElement; hierarchySlotEl: HTMLElement;
}

/** Host callbacks notified when Wave 7 mutations change panel state. */
export interface Wave7WiringCallbacks {
  onChanged(): Promise<void>;
  showStatus(msg: string, tone?: 'info' | 'success' | 'error'): void;
  openSettingsToCategories(): void;
}

/** Public Side Panel API for Wave 7 banners, tuner wizard, scopes, and hierarchy prefs. */
export interface Wave7Controller {
  refresh(): Promise<void>; renderFromSnapshot(snap: Wave7PanelSnapshot | null): void;
  handleCategoryScopeToggle(categoryKey: string, appliesToTabs: boolean, appliesToBookmarks: boolean): Promise<boolean>;
  promoteSplit(s: CategorySplitSuggestion): Promise<boolean>; dismissSplit(splitId: string, keepAsSubgroup?: boolean): Promise<boolean>;
  openTuner(): void; closeTuner(): void; isTunerOpen(): boolean; handleEscape(): boolean; renderHierarchyPrefs(): void;
}

interface TunerState {
  open: boolean; includeHistory: boolean; scanning: boolean; applying: boolean;
  scanResult: OnboardingScanResult | null; historyWarning: string | null;
  selectedCats: Set<string>; selectedRules: Set<string>; selectedSplits: Set<string>;
  scanSeq: number; applySeq: number; restoreFocusEl: HTMLElement | null;
}
interface ControllerCtx {
  els: Wave7WiringElements; cb: Wave7WiringCallbacks; tuner: TunerState;
  applySnapshot: (s: Wave7PanelSnapshot | null) => void;
  renderTuner: () => HTMLElement | null; closeTuner: () => void;
}

const DEFAULT_PREFS: HierarchyPrefs = {
  liveTabsMaxDepth: WAVE7_HIERARCHY.DEFAULT_LIVE_MAX_DEPTH,
  minSubgroupItems: WAVE7_HIERARCHY.DEFAULT_MIN_SUBGROUP_ITEMS,
  bookmarksMaxDepth: WAVE7_HIERARCHY.DEFAULT_BOOKMARKS_MAX_DEPTH,
};
const ruleKey = (r: OnboardingProposedRule): string => `${r.domain}::${r.categoryKey}`;
const isControlDisabled = (el: HTMLElement): boolean => 'disabled' in el && Boolean((el as HTMLButtonElement).disabled);
const isVisibleFocusable = (el: HTMLElement | null): el is HTMLElement => Boolean(el?.isConnected && !el.closest('[hidden]'));
const findFocusKey = (root: HTMLElement, key?: string): HTMLElement | undefined =>
  (key ? Array.from(root.querySelectorAll<HTMLElement>('[data-focus-key]')).find((el) => el.dataset.focusKey === key) : undefined);

function isLiveTabsHost(el: HTMLElement): boolean {
  if (el.closest('.panel-shell[data-view="bookmarks"]')) return false;
  const settings = el.closest('.panel-shell')?.querySelector('#view-settings');
  return !(settings instanceof HTMLElement && !settings.hidden);
}

function mkBtn(cls: string, label: string, onClick: () => void, ariaLabel?: string): HTMLButtonElement {
  const btn = createEl('button', cls, label); btn.type = 'button';
  if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', onClick); return btn;
}

async function sendWave7(req: Wave7MessageRequest): Promise<Wave7Response> {
  try {
    const res = await chrome.runtime.sendMessage<Wave7MessageRequest, Wave7Response>(req);
    return res && typeof res.ok === 'boolean' ? res : { ok: false, error: 'No response from background service worker.' };
  } catch (err) { return { ok: false, error: err instanceof Error ? err.message : 'Request failed.' }; }
}

async function notifyChanged(cb: Wave7WiringCallbacks): Promise<void> {
  try { await cb.onChanged(); } catch (err) { cb.showStatus(err instanceof Error ? err.message : 'Failed to refresh view.', 'error'); }
}

function renderSplitBanner(el: HTMLElement, s: CategorySplitSuggestion | null, busyId: string | null, onPromote: (s: CategorySplitSuggestion) => void, onDismiss: (id: string, keep?: boolean) => void): void {
  el.replaceChildren();
  if (!s) { el.hidden = true; delete el.dataset.splitId; return; }
  el.hidden = false; el.dataset.splitId = s.id;
  const text = createEl('span', 'split-banner-text');
  text.append(document.createTextNode('Split '), createEl('strong', 'split-banner-name', s.subcategoryLabel), document.createTextNode(` from ${s.parentCategoryLabel}? (${s.itemCount} items)`));
  const busy = busyId === s.id; const actions = createEl('div', 'split-banner-actions');
  const btns = [
    mkBtn('grad-btn grad-btn-primary', busy ? 'Promoting…' : 'Promote', () => onPromote(s), `Promote ${s.subcategoryLabel} to a top-level category`),
    mkBtn('grad-btn grad-btn-secondary', 'Keep as subgroup', () => onDismiss(s.id, true), `Keep ${s.subcategoryLabel} as a subgroup`),
    mkBtn('grad-btn grad-btn-ghost', 'Dismiss', () => onDismiss(s.id, false), `Dismiss split suggestion for ${s.subcategoryLabel}`),
  ];
  for (const b of btns) b.disabled = busy;
  actions.append(...btns); el.append(text, actions);
}

function renderFirstRunBanner(el: HTMLElement, visible: boolean, dismissing: boolean, onTune: () => void, onDismiss: () => void): void {
  el.replaceChildren();
  if (!visible) { el.hidden = true; return; }
  el.hidden = false;
  const actions = createEl('div', 'onboarding-banner-actions');
  const tuneBtn = mkBtn('grad-btn grad-btn-primary', 'Tune', onTune, 'Open browser category tuner');
  const dismissBtn = mkBtn('grad-btn grad-btn-ghost', 'Dismiss', onDismiss, 'Dismiss category tuning suggestion');
  tuneBtn.disabled = dismissing; dismissBtn.disabled = dismissing;
  actions.append(tuneBtn, dismissBtn);
  el.append(createEl('span', 'onboarding-banner-text', 'Using starter categories. Tune them to match your bookmarks and open tabs.'), actions);
}

function buildDepthGroup(labelText: string, ariaLabel: string, focusPrefix: string, options: ReadonlyArray<readonly [number, string]>, current: number, disabled: boolean, onPick: (v: number) => void): HTMLElement {
  const row = createEl('div', 'hierarchy-pref-row');
  const seg = createEl('div', 'depth-seg-group');
  seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', ariaLabel);
  for (const [val, text] of options) {
    const btn = mkBtn('depth-seg-btn', text, () => { if (current !== val) onPick(val); });
    btn.dataset.focusKey = `${focusPrefix}-${val}`; btn.setAttribute('aria-pressed', String(current === val)); btn.disabled = disabled;
    seg.appendChild(btn);
  }
  row.append(createEl('span', 'hierarchy-pref-label', labelText), seg);
  return row;
}

function renderHierarchyPrefsBar(slot: HTMLElement, prefs: HierarchyPrefs, saving: boolean, onPatch: (p: Partial<HierarchyPrefs>) => void): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement && slot.contains(active) && active.dataset.focusKey) slot.dataset.pendingFocusKey = active.dataset.focusKey;
  else if (active instanceof HTMLElement && active !== document.body && !slot.contains(active)) delete slot.dataset.pendingFocusKey;
  slot.replaceChildren();
  const bar = createEl('div', 'hierarchy-prefs-bar');
  const liveRow = buildDepthGroup('Live Tabs depth', 'Live Tabs nesting depth', 'live-depth', [[1, 'Flat'], [2, 'Subgroups']], prefs.liveTabsMaxDepth, saving, (v) => onPatch({ liveTabsMaxDepth: v === 1 ? 1 : 2 }));
  const bmRow = buildDepthGroup('Bookmarks depth', 'Bookmarks nesting depth', 'bm-depth', [[1, '1'], [2, '2'], [3, '3']], prefs.bookmarksMaxDepth, saving, (v) => onPatch({ bookmarksMaxDepth: v === 1 || v === 3 ? v : 2 }));
  const minRow = createEl('label', 'hierarchy-pref-row');
  const sel = createEl('select', 'hierarchy-min-select');
  sel.dataset.focusKey = 'min-subgroup-items'; sel.setAttribute('aria-label', 'Minimum items per subgroup'); sel.disabled = saving;
  for (let n = WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR; n <= WAVE7_HIERARCHY.MIN_SUBGROUP_MAX; n += 1) {
    const opt = createEl('option', undefined, String(n)); opt.value = String(n); opt.selected = prefs.minSubgroupItems === n; sel.appendChild(opt);
  }
  sel.addEventListener('change', () => { const n = Number(sel.value); if (Number.isInteger(n)) onPatch({ minSubgroupItems: n }); });
  minRow.append(createEl('span', 'hierarchy-pref-label', 'Min subgroup items'), sel);
  bar.append(liveRow, bmRow, minRow); slot.appendChild(bar);
  const match = findFocusKey(bar, slot.dataset.pendingFocusKey);
  if (!match) delete slot.dataset.pendingFocusKey;
  else if (!isControlDisabled(match)) { delete slot.dataset.pendingFocusKey; match.focus(); }
}

function appendTunerSection<T>(
  card: HTMLElement, sectionId: string, title: string, items: readonly T[], selected: Set<string>, applying: boolean,
  getKey: (item: T) => string, getHead: (item: T) => Node[], getReason: (item: T) => string, onChange: () => void,
  getExtra?: (item: T) => HTMLElement | null, note?: string,
): void {
  if (items.length === 0) return;
  const sec = createEl('div', 'tuner-section');
  sec.appendChild(createEl('h4', 'tuner-section-title', `${title} (${items.length})`));
  const cleanNote = note?.trim();
  if (cleanNote) sec.appendChild(createEl('p', 'tuner-consolidation-note', cleanNote));
  items.forEach((item, idx) => {
    const key = getKey(item); const chkId = `tuner-${sectionId}-${idx}`;
    const row = createEl('div', 'tuner-item-row');
    const chk = createEl('input', 'check-input');
    chk.type = 'checkbox'; chk.id = chkId; chk.checked = selected.has(key); chk.disabled = applying; chk.dataset.focusKey = `${sectionId}:${key}`;
    chk.addEventListener('change', () => { if (chk.checked) selected.add(key); else selected.delete(key); onChange(); });
    const head = createEl('div', 'tuner-item-head');
    const lbl = createEl('label', 'tuner-item-label'); lbl.htmlFor = chkId; lbl.append(...getHead(item)); head.appendChild(lbl);
    const extra = getExtra?.(item); if (extra) head.appendChild(extra);
    const reason = createEl('label', 'tuner-item-reason', getReason(item)); reason.htmlFor = chkId;
    const body = createEl('div', 'tuner-item-body'); body.append(head, reason);
    row.append(chk, body); sec.appendChild(row);
  });
  card.appendChild(sec);
}

function appendAllTunerSections(card: HTMLElement, st: TunerState, onChange: () => void): void {
  const r = st.scanResult;
  if (!r) return;
  const consolidationNote = r.consolidatedSummaryNote?.trim();
  if (r.proposedCategories.length + r.splitSuggestions.length + r.proposedRules.length === 0) {
    if (consolidationNote) card.appendChild(createEl('p', 'tuner-consolidation-note', consolidationNote));
    card.appendChild(createEl('p', 'tuner-empty-copy', 'Everything already matches your current categories and rules.')); return;
  }
  if (r.proposedCategories.length === 0 && consolidationNote) {
    card.appendChild(createEl('p', 'tuner-consolidation-note', consolidationNote));
  }
  appendTunerSection(card, 'cat', 'Proposed categories', r.proposedCategories, st.selectedCats, st.applying, (c) => c.key, (c) => {
    const dot = createEl('span', 'swatch-dot'); dot.dataset.groupColor = c.color;
    return [dot, createEl('strong', 'tuner-item-name', c.label), createEl('span', 'tuner-item-meta', String(c.itemCount))];
  }, (c) => c.reason, onChange, (c) => {
    const entry: CategoryEntry = {
      categoryKey: c.key, label: c.label, enabled: true, description: c.reason, excludeHints: [], color: c.color,
      bookmarkFolderPath: c.label, matchDomains: c.sampleDomains, keywords: [], lastActiveAt: null, appliesToTabs: c.appliesToTabs, appliesToBookmarks: c.appliesToBookmarks,
    };
    const chips = createCategoryScopeChips(entry, { onToggle: (_k, tabs, bookmarks) => { c.appliesToTabs = tabs; c.appliesToBookmarks = bookmarks; } });
    chips.querySelectorAll('button').forEach((b, i) => { b.dataset.focusKey = `cat-${i === 0 ? 'tabs' : 'bm'}:${c.key}`; b.disabled = st.applying; });
    return chips;
  }, consolidationNote);
  appendTunerSection(card, 'split', 'Suggested splits', r.splitSuggestions, st.selectedSplits, st.applying, (s) => s.id, (s) => [
    createEl('strong', 'tuner-item-name', s.subcategoryLabel), createEl('span', 'tuner-item-meta', `from ${s.parentCategoryLabel}`),
  ], (s) => s.reason, onChange);
  appendTunerSection(card, 'rule', 'Starter domain rules', r.proposedRules, st.selectedRules, st.applying, ruleKey, (x) => [
    createEl('strong', 'tuner-item-name', x.domain), createEl('span', 'tuner-item-meta', `→ ${x.categoryLabel}`), ...(x.isMultiTopic ? [createEl('span', 'multi-topic-badge', 'Multi-topic')] : []),
  ], (x) => x.reason, onChange);
}

function renderTunerCard(slot: HTMLElement, st: TunerState, h: { onScan: (incHist: boolean) => void; onApply: () => void; onClose: () => void }): HTMLElement | null {
  const active = document.activeElement;
  const hadFocus = active instanceof HTMLElement && slot.contains(active);
  const focusKey = hadFocus ? active.dataset.focusKey : undefined;
  slot.replaceChildren();
  if (!st.open) { slot.hidden = true; return null; }
  slot.hidden = false;
  const card = createEl('div', 'onboarding-tuner-card');
  card.tabIndex = -1; card.setAttribute('role', 'region'); card.setAttribute('aria-label', 'Tune categories from your browser');
  const head = createEl('div', 'tuner-header-row');
  const closeBtn = mkBtn('grad-btn grad-btn-ghost', 'Close', h.onClose, 'Close browser tuner');
  closeBtn.dataset.focusKey = 'tuner-close'; closeBtn.disabled = st.applying;
  head.append(createEl('h3', 'tuner-title', 'Tune from My Browser'), closeBtn);
  const histRow = createEl('div', 'tuner-history-row');
  const histLabel = createEl('label', 'tuner-history-label');
  const histChk = createEl('input', 'check-input');
  histChk.type = 'checkbox'; histChk.checked = st.includeHistory; histChk.disabled = st.scanning || st.applying; histChk.dataset.focusKey = 'tuner-history';
  histChk.addEventListener('change', () => { st.includeHistory = histChk.checked; });
  histLabel.append(histChk, createEl('span', undefined, 'Include 30-day history (temporary, auto-revoked)'));
  const scanBtn = mkBtn('grad-btn grad-btn-primary', st.scanning ? 'Scanning…' : (st.scanResult ? 'Rescan' : 'Scan Browser'), () => h.onScan(histChk.checked));
  scanBtn.dataset.focusKey = 'tuner-scan'; scanBtn.disabled = st.scanning || st.applying;
  histRow.append(histLabel, scanBtn); card.append(head, histRow);
  const warnings = [...(st.historyWarning ? [st.historyWarning] : []), ...(st.scanResult?.warnings ?? [])];
  if (warnings.length > 0) {
    const box = createEl('div', 'tuner-warning'); box.setAttribute('role', 'status');
    for (const w of new Set(warnings)) box.appendChild(createEl('p', 'tuner-warning-line', w));
    card.appendChild(box);
  }
  if (st.scanResult) {
    const s = st.scanResult.summary; const row = createEl('div', 'tuner-summary-row');
    const pills = [`${s.bookmarkFolderCount} folders`, `${s.bookmarkCount} bookmarks`, `${s.openTabCount} tabs`, `${s.tabGroupCount} groups`, ...(s.historyScanned ? [`${s.historyDomainCount} history domains${s.historyRevoked ? ' · revoked' : ''}`] : [])];
    for (const label of pills) row.appendChild(createEl('span', 'tuner-summary-pill', label));
    card.appendChild(row);
  } else if (!st.scanning) card.appendChild(createEl('p', 'tuner-empty-copy', 'Scans bookmark folders, open tabs, and tab groups locally to suggest categories and starter rules.'));
  const applyBtn = mkBtn('grad-btn grad-btn-primary', '', h.onApply); applyBtn.dataset.focusKey = 'tuner-apply';
  const syncApply = () => { const n = st.selectedCats.size + st.selectedSplits.size + st.selectedRules.size; applyBtn.textContent = st.applying ? 'Applying…' : `Apply Selected (${n})`; applyBtn.disabled = st.scanning || st.applying || n === 0; };
  appendAllTunerSections(card, st, syncApply);
  if (st.scanResult) {
    syncApply();
    const actions = createEl('div', 'tuner-actions');
    const cancelBtn = mkBtn('grad-btn grad-btn-ghost', 'Cancel', h.onClose);
    cancelBtn.dataset.focusKey = 'tuner-cancel'; cancelBtn.disabled = st.applying;
    actions.append(applyBtn, cancelBtn); card.appendChild(actions);
  }
  slot.appendChild(card);
  if (hadFocus) {
    const match = findFocusKey(card, focusKey);
    if (match && !isControlDisabled(match)) match.focus(); else card.focus();
  }
  return card;
}

function runOnboardingScan(ctx: ControllerCtx, includeHistory: boolean): void {
  // Call synchronously before ANY await so Chrome keeps the user gesture alive for temp history permission.
  const histPromise = includeHistory && !ctx.tuner.scanning && !ctx.tuner.applying ? scanHistoryDomainsWithTempPermission() : null;
  if (ctx.tuner.scanning || ctx.tuner.applying) return;
  const seq = (ctx.tuner.scanSeq += 1);
  ctx.tuner.includeHistory = includeHistory; ctx.tuner.scanning = true; ctx.tuner.historyWarning = null;
  ctx.renderTuner();
  void (async () => {
    try {
      const hist = histPromise ? await histPromise : { counts: [], granted: false, revoked: false };
      if (seq !== ctx.tuner.scanSeq) return;
      const warn = hist.error
        ? `History scan skipped (${hist.error}); bookmarks and tabs were still scanned.`
        : (includeHistory && !hist.granted ? 'History permission was not granted; bookmarks and tabs were still scanned.' : null);
      const res = await sendWave7({ type: 'tmto:runOnboardingScan', historyCounts: hist.counts, historyRevoked: hist.revoked });
      if (seq !== ctx.tuner.scanSeq) return;
      ctx.tuner.historyWarning = warn;
      if (!res.ok || !res.scanResult) { ctx.cb.showStatus(res.error || 'Could not scan browser data.', 'error'); return; }
      if (res.snapshot) ctx.applySnapshot(res.snapshot);
      ctx.tuner.scanResult = res.scanResult;
      ctx.tuner.selectedCats = new Set(res.scanResult.proposedCategories.filter((c) => c.selected === true).map((c) => c.key));
      ctx.tuner.selectedSplits = new Set(res.scanResult.splitSuggestions.map((s) => s.id));
      ctx.tuner.selectedRules = new Set(res.scanResult.proposedRules.filter((r) => !r.isMultiTopic).map(ruleKey));
    } catch (err) {
      if (seq === ctx.tuner.scanSeq) ctx.cb.showStatus(err instanceof Error ? err.message : 'Browser scan failed.', 'error');
    } finally { if (seq === ctx.tuner.scanSeq) { ctx.tuner.scanning = false; ctx.renderTuner(); } }
  })();
}

function applyOnboarding(ctx: ControllerCtx): void {
  const sr = ctx.tuner.scanResult;
  if (!sr || ctx.tuner.applying || ctx.tuner.scanning) return;
  const categories = sr.proposedCategories.filter((c) => ctx.tuner.selectedCats.has(c.key));
  const promoteSplits = sr.splitSuggestions.filter((s) => ctx.tuner.selectedSplits.has(s.id));
  const rules = sr.proposedRules.filter((r) => ctx.tuner.selectedRules.has(ruleKey(r)));
  if (categories.length + promoteSplits.length + rules.length === 0) return;
  const seq = (ctx.tuner.applySeq += 1);
  ctx.tuner.applying = true; ctx.renderTuner();
  void (async () => {
    try {
      const res = await sendWave7({ type: 'tmto:applyOnboarding', selection: { categories, rules, promoteSplits } });
      if (seq !== ctx.tuner.applySeq) return;
      if (!res.ok) { ctx.cb.showStatus(res.error || 'Could not apply onboarding selection.', 'error'); return; }
      if (res.snapshot) ctx.applySnapshot(res.snapshot);
      const a = res.applied ?? { categoriesAdded: categories.length, rulesAdded: rules.length, splitsPromoted: promoteSplits.length };
      ctx.closeTuner(); await notifyChanged(ctx.cb);
      ctx.cb.showStatus(`Applied ${a.categoriesAdded} category(s), ${a.rulesAdded} rule(s), ${a.splitsPromoted} split(s).`, 'success');
    } finally { if (seq === ctx.tuner.applySeq && ctx.tuner.applying) { ctx.tuner.applying = false; ctx.renderTuner(); } }
  })();
}

/** Creates the Side Panel Wave 7 controller managing banners, onboarding tuner, scopes, and hierarchy prefs. */
export function createWave7Controller(els: Wave7WiringElements, cb: Wave7WiringCallbacks): Wave7Controller {
  let snapshot: Wave7PanelSnapshot | null = null; let busySplitId: string | null = null;
  let dismissingBanner = false; let savingPrefs = false;
  const tuner: TunerState = {
    open: false, includeHistory: false, scanning: false, applying: false, scanResult: null,
    historyWarning: null, selectedCats: new Set(), selectedRules: new Set(), selectedSplits: new Set(),
    scanSeq: 0, applySeq: 0, restoreFocusEl: null,
  };
  if (els.tunerSlotEl.id) els.tuneBtnEl.setAttribute('aria-controls', els.tunerSlotEl.id);
  els.tuneBtnEl.setAttribute('aria-expanded', 'false');

  const applySnapshot = (next: Wave7PanelSnapshot | null): void => { snapshot = next; renderBanners(); renderPrefs(); };
  const mutate = async (req: Wave7MessageRequest, errMsg: string, okMsg?: string, tone: 'info' | 'success' = 'info'): Promise<boolean> => {
    const res = await sendWave7(req);
    if (!res.ok) { cb.showStatus(res.error || errMsg, 'error'); return false; }
    if (res.snapshot) applySnapshot(res.snapshot);
    await notifyChanged(cb);
    if (okMsg) cb.showStatus(okMsg, tone);
    return true;
  };
  const runBusy = async <T>(flag: () => void, fn: () => Promise<T>, done: () => void): Promise<T> => { flag(); try { return await fn(); } finally { done(); } };
  const renderPrefs = (): void => renderHierarchyPrefsBar(els.hierarchySlotEl, snapshot?.hierarchyPrefs ?? DEFAULT_PREFS, savingPrefs, (patch) => {
    if (!savingPrefs) void runBusy(() => { savingPrefs = true; renderPrefs(); }, () => mutate({ type: 'tmto:setHierarchyPrefs', ...patch }, 'Could not update hierarchy settings.'), () => { savingPrefs = false; renderPrefs(); });
  });
  const renderBanners = (): void => {
    renderSplitBanner(els.splitBannerEl, isLiveTabsHost(els.splitBannerEl) ? (snapshot?.splitSuggestions[0] ?? null) : null, busySplitId, (s) => { void promoteSplit(s); }, (id, k) => { void dismissSplit(id, k); });
    const show = isLiveTabsHost(els.firstRunBannerEl) && Boolean(snapshot && !snapshot.onboardingBannerDismissed && snapshot.isUncustomizedDefault);
    renderFirstRunBanner(els.firstRunBannerEl, show, dismissingBanner, () => { cb.openSettingsToCategories(); openTuner(); }, () => {
      if (!dismissingBanner) void runBusy(() => { dismissingBanner = true; renderBanners(); }, () => mutate({ type: 'tmto:dismissOnboardingBanner' }, 'Could not dismiss onboarding banner.'), () => { dismissingBanner = false; renderBanners(); });
    });
  };
  const closeTuner = (): void => {
    const active = document.activeElement;
    const hadFocus = active instanceof HTMLElement && els.tunerSlotEl.contains(active);
    const restore = isVisibleFocusable(tuner.restoreFocusEl) ? tuner.restoreFocusEl : els.tuneBtnEl;
    const target = hadFocus || (tuner.open && (!active || active === document.body)) ? restore : null;
    tuner.open = false; tuner.scanning = false; tuner.applying = false; tuner.scanSeq += 1; tuner.applySeq += 1; tuner.restoreFocusEl = null;
    els.tunerSlotEl.hidden = true; els.tunerSlotEl.replaceChildren(); els.tuneBtnEl.setAttribute('aria-expanded', 'false');
    if (isVisibleFocusable(target)) target.focus();
  };
  const ctx: ControllerCtx = { els, cb, tuner, applySnapshot, closeTuner, renderTuner: () => renderTunerCard(els.tunerSlotEl, tuner, { onScan: (h) => runOnboardingScan(ctx, h), onApply: () => applyOnboarding(ctx), onClose: closeTuner }) };
  const promoteSplit = (s: CategorySplitSuggestion): Promise<boolean> => (busySplitId ? Promise.resolve(false) : runBusy(() => { busySplitId = s.id; renderBanners(); }, () => mutate({ type: 'tmto:promoteSplit', suggestion: s }, 'Could not promote category split.', `Promoted "${s.subcategoryLabel}" to a category.`, 'success'), () => { busySplitId = null; renderBanners(); }));
  const dismissSplit = (splitId: string, keep = false): Promise<boolean> => (busySplitId ? Promise.resolve(false) : runBusy(() => { busySplitId = splitId; renderBanners(); }, () => mutate({ type: 'tmto:dismissSplit', splitId, keepAsSubgroup: keep }, 'Could not dismiss split suggestion.', keep ? 'Kept as subgroup.' : 'Split suggestion dismissed.'), () => { busySplitId = null; renderBanners(); }));
  const openTuner = (): void => {
    if (!tuner.open && document.activeElement instanceof HTMLElement && !els.tunerSlotEl.contains(document.activeElement)) tuner.restoreFocusEl = document.activeElement;
    tuner.open = true; els.tuneBtnEl.setAttribute('aria-expanded', 'true'); ctx.renderTuner()?.focus();
  };
  const isTunerVisible = (): boolean => tuner.open && !els.tunerSlotEl.hidden && !els.tunerSlotEl.closest('[hidden]');
  els.tuneBtnEl.addEventListener('click', openTuner);
  return {
    refresh: async () => { const res = await sendWave7({ type: 'tmto:getWave7State' }); if (!res.ok) { cb.showStatus(res.error || 'Could not load Wave 7 state.', 'error'); return; } applySnapshot(res.snapshot ?? null); },
    renderFromSnapshot: applySnapshot,
    handleCategoryScopeToggle: (categoryKey, appliesToTabs, appliesToBookmarks) => mutate({ type: 'tmto:setCategoryScopes', categoryKey, appliesToTabs, appliesToBookmarks }, 'Could not update category scope.'),
    promoteSplit, dismissSplit, openTuner, closeTuner, isTunerOpen: isTunerVisible,
    handleEscape: () => (isTunerVisible() ? (closeTuner(), true) : false), renderHierarchyPrefs: renderPrefs,
  };
}

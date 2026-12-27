import { STORAGE_KEYS } from '../../src/config/constants';
import type { ActiveRunKind, ActiveRunState, ActivityEntry, BackgroundRequest, BackgroundResponse, CategoryEntry, FreedomMode, ModelCache, OrganizeRunResult, Preferences, ProtectedConfig, ScopeMode, SecretsStore, TaxonomyEnvelope } from '../../src/models/types';
import { redactSecret } from '../../src/ai/geminiAdapter';
import { clearGeminiApiKey, clearModelCache, getModelCache, getPreferences, getSecrets, getTaxonomy, peekUndoStack, resetDefaultCategories, savePreferences, saveSecrets, saveTaxonomy } from '../../src/storage/localStore';
import { appendActivity, clearActivityLog, getActiveRun, getActivityLog } from '../../src/storage/activityLog';
import { collectOrganizeContext } from '../../src/grouping/groupExecutor';
import { parseProtectedPattern, slugifyCategoryKey } from '../../src/utils/urlUtils';
import { SCOPE_LABELS, bindResetDefaultsControls, renderActivityLog, renderAddCategoryForm, renderCategoryList, renderModelOptions, renderProtectedDomains, setStatusMessage, updateActivityIndicator, type CategoryPatch } from './popupView';

interface VerifyModelsResult { cache: ModelCache; geminiModel: string; modelsCount: number; }
interface UndoResult { restoredTabs: number; remainingSteps: number; skippedClosedTabs: number; }

interface PopupState {
  taxonomy: TaxonomyEnvelope; secrets: SecretsStore; modelCache: ModelCache | null; preferences: Preferences;
  undoCount: number; editingKey: string | null; isRunning: boolean; localRunKind: ActiveRunKind | null;
  isVerifying: boolean; isClearingKey: boolean; activeRun: ActiveRunState; eligibleCount: number;
  skippedProtectedCount: number; secretVersion: number; taxonomyQueue: Promise<void>; sessionQueue: Promise<void>;
}

const byId = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing popup element #${id}`);
  return el as T;
};

function getDomRefs() {
  const scopeMenu = byId<HTMLElement>('scope-menu');
  return {
    headerSummary: byId('header-summary'), freedomSelect: byId<HTMLSelectElement>('freedom-select'),
    organizeBtn: byId<HTMLButtonElement>('organize-btn'), scopeCaretBtn: byId<HTMLButtonElement>('scope-caret-btn'),
    scopeMenu, scopeOptions: Array.from(scopeMenu.querySelectorAll<HTMLButtonElement>('.scope-option')),
    undoBtn: byId<HTMLButtonElement>('undo-btn'), statusRegion: byId('status-region'), actionHint: byId('action-hint'),
    categoryCount: byId('category-count'), categoryList: byId('category-list'),
    apiKeyInput: byId<HTMLInputElement>('api-key-input'), toggleKeyBtn: byId<HTMLButtonElement>('toggle-key-btn'),
    verifyModelsBtn: byId<HTMLButtonElement>('verify-models-btn'), clearKeyBtn: byId<HTMLButtonElement>('clear-key-btn'),
    keyStatus: byId('key-status'), modelSelect: byId<HTMLSelectElement>('model-select'),
    protectedDomainList: byId('protected-domain-list'), domainStatus: byId('domain-status'),
    tabOrganize: byId<HTMLButtonElement>('tab-organize'), tabSettings: byId<HTMLButtonElement>('tab-settings'),
    tabActivity: byId<HTMLButtonElement>('tab-activity'), panelOrganize: byId('panel-organize'),
    panelSettings: byId('panel-settings'), panelActivity: byId('panel-activity'),
    activityDot: byId('activity-dot'), activityState: byId('activity-state'),
    activityList: byId('activity-list'), clearActivityBtn: byId<HTMLButtonElement>('clear-activity-btn'),
    popupMain: document.querySelector<HTMLElement>('.popup-main'),
  };
}

type DomRefs = ReturnType<typeof getDomRefs>;
const NO_KEY_HINT = 'Add a Gemini API key to enable AI grouping, or run local rules.';
const isScopeMode = (v: string | undefined): v is ScopeMode => v === 'organize_ungrouped' || v === 'clean_window' || v === 'clean_all_windows';
const isFreedomMode = (v: string): v is FreedomMode => v === 'strict' || v === 'balanced' || v === 'flexible';
const isBusy = (s: PopupState): boolean => s.isRunning || s.isVerifying || s.isClearingKey || s.activeRun.running;
const sanitizeError = (err: unknown, fallback: string, apiKey?: string): string => {
  const msg = err instanceof Error ? err.message : fallback;
  return redactSecret(msg, apiKey?.trim()).trim() || fallback;
};
const reportError = (el: HTMLElement, fallback: string, err: unknown, apiKey?: string): void =>
  setStatusMessage(el, sanitizeError(err, fallback, apiKey), 'error');

async function guardUi(el: HTMLElement, fallback: string, state: PopupState, fn: () => Promise<void>): Promise<void> {
  try { await fn(); } catch (err) { reportError(el, fallback, err, state.secrets.geminiApiKey); }
}

async function sendBg<T>(req: BackgroundRequest): Promise<BackgroundResponse<T>> {
  try {
    const res: unknown = await chrome.runtime.sendMessage(req);
    return res && typeof res === 'object' && 'ok' in res && typeof res.ok === 'boolean'
      ? (res as BackgroundResponse<T>)
      : { ok: false, error: 'Background service did not respond.' };
  } catch (err) {
    return { ok: false, error: sanitizeError(err, 'Background request failed.') };
  }
}

function normalizeProtectedDomainInput(raw: string): string | null {
  const parsed = parseProtectedPattern(raw);
  return parsed ? (parsed.wildcard ? `*.${parsed.host}` : parsed.host) : null;
}

function buildUniqueCategoryKey(label: string, existing: CategoryEntry[]): string {
  const base = slugifyCategoryKey(label);
  const used = new Set(existing.map((c) => c.categoryKey));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function syncScopeOptions(dom: DomRefs, scopeMode: ScopeMode): void {
  for (const opt of dom.scopeOptions) {
    if (opt.dataset.scope === scopeMode) opt.setAttribute('aria-current', 'true'); else opt.removeAttribute('aria-current');
  }
}

function positionScopeMenuFallback(menu: HTMLElement, anchorBtn: HTMLElement): void {
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area', 'block-end')) return;
  const rect = anchorBtn.getBoundingClientRect();
  const menuW = menu.offsetWidth || 190;
  const menuH = menu.offsetHeight || 120;
  const pad = 8;
  const left = Math.min(Math.max(pad, rect.right - menuW), Math.max(pad, window.innerWidth - menuW - pad));
  const top = Math.min(Math.max(pad, rect.bottom + 4), Math.max(pad, window.innerHeight - menuH - pad));
  Object.assign(menu.style, { position: 'fixed', margin: '0', left: `${Math.round(left)}px`, top: `${Math.round(top)}px` });
}

function syncBusyControls(dom: DomRefs, state: PopupState): void {
  const busy = isBusy(state);
  const activeKind = state.activeRun.running ? state.activeRun.kind : state.localRunKind;
  dom.freedomSelect.disabled = busy;
  dom.scopeCaretBtn.disabled = busy;
  dom.organizeBtn.textContent = busy && activeKind === 'organize' ? 'Grouping...' : SCOPE_LABELS[state.preferences.scopeMode];
  dom.organizeBtn.disabled = busy || state.eligibleCount === 0;
  dom.undoBtn.disabled = busy || state.undoCount === 0;
  dom.undoBtn.textContent = state.undoCount > 0 ? `Undo (${state.undoCount})` : 'Undo';
  const verifying = state.isVerifying || (state.activeRun.running && state.activeRun.kind === 'verify_models');
  dom.verifyModelsBtn.disabled = busy;
  dom.verifyModelsBtn.textContent = verifying ? 'Verifying...' : 'Verify and Load Models';
  dom.clearKeyBtn.disabled = state.isClearingKey;
}

function updateCountsUi(dom: DomRefs, state: PopupState): void {
  const { scopeMode } = state.preferences;
  const eligible = state.eligibleCount;
  const prot = state.skippedProtectedCount;
  dom.headerSummary.textContent = scopeMode === 'organize_ungrouped'
    ? `${eligible} ungrouped ${eligible === 1 ? 'tab' : 'tabs'} · ${prot} protected`
    : `${eligible} ${eligible === 1 ? 'tab' : 'tabs'} in scope · ${prot} protected`;
  syncBusyControls(dom, state);
  dom.actionHint.textContent = eligible === 0
    ? (scopeMode === 'organize_ungrouped' ? 'No ungrouped tabs to organize.' : 'No eligible tabs to clean.')
    : (prot > 0 ? `${prot} protected ${prot === 1 ? 'tab' : 'tabs'} untouched.` : '');
}

async function refreshCounts(dom: DomRefs, state: PopupState): Promise<void> {
  const enabled = state.taxonomy.categories.filter((c) => c.enabled);
  const [ctx, undoStack] = await Promise.all([
    collectOrganizeContext(state.preferences.scopeMode, state.taxonomy.protectedTabs, enabled), peekUndoStack(),
  ]);
  state.eligibleCount = ctx.eligibleTabs.length;
  state.skippedProtectedCount = ctx.skippedProtectedCount;
  state.undoCount = undoStack.length;
  updateCountsUi(dom, state);
}

function enqueueQueue(state: PopupState, key: 'taxonomyQueue' | 'sessionQueue', run: () => Promise<void>): Promise<void> {
  const previous = state[key];
  let release!: () => void;
  state[key] = new Promise<void>((resolve) => { release = resolve; });
  return (async () => { try { await previous; await run(); } finally { release(); } })();
}

async function updateCategories(dom: DomRefs, state: PopupState, transform: (cats: CategoryEntry[]) => CategoryEntry[]): Promise<void> {
  await enqueueQueue(state, 'taxonomyQueue', async () => {
    state.taxonomy = await saveTaxonomy({ ...state.taxonomy, categories: transform(state.taxonomy.categories) });
    renderCategories(dom, state);
  });
}

function renderCategories(dom: DomRefs, state: PopupState): void {
  const { categories } = state.taxonomy;
  dom.categoryCount.textContent = `${categories.filter((c) => c.enabled).length} of ${categories.length} enabled`;
  renderCategoryList(
    dom.categoryList, categories, state.editingKey,
    (key) => { state.editingKey = key; renderCategories(dom, state); },
    {
      onToggle: (key, enabled) => void guardUi(dom.statusRegion, 'Could not update category.', state,
        () => updateCategories(dom, state, (cs) => cs.map((c) => (c.categoryKey === key ? { ...c, enabled } : c)))),
      onSave: (key, patch: CategoryPatch) => {
        state.editingKey = null;
        void guardUi(dom.statusRegion, 'Could not save category.', state,
          () => updateCategories(dom, state, (cs) => cs.map((c) => (c.categoryKey === key ? { ...c, ...patch } : c))));
      },
      onDelete: (key) => {
        if (state.taxonomy.categories.length <= 1) return;
        state.editingKey = null;
        void guardUi(dom.statusRegion, 'Could not remove category.', state,
          () => updateCategories(dom, state, (cs) => (cs.length <= 1 ? cs : cs.filter((c) => c.categoryKey !== key))));
      },
    },
  );
}

async function updateProtectedTabs(
  dom: DomRefs, state: PopupState, patchOrUpdater: Partial<ProtectedConfig> | ((prev: ProtectedConfig) => ProtectedConfig),
): Promise<void> {
  await enqueueQueue(state, 'taxonomyQueue', async () => {
    const cur = state.taxonomy.protectedTabs;
    const next = typeof patchOrUpdater === 'function' ? patchOrUpdater(cur) : { ...cur, ...patchOrUpdater };
    state.taxonomy = await saveTaxonomy({ ...state.taxonomy, protectedTabs: next });
    renderDomainsUi(dom, state);
    await refreshCounts(dom, state);
  });
}

function renderDomainsUi(dom: DomRefs, state: PopupState): void {
  renderProtectedDomains(dom.protectedDomainList, state.taxonomy.protectedTabs.protectedDomains, (domain) => {
    void guardUi(dom.domainStatus, 'Could not remove protected domain.', state, () =>
      updateProtectedTabs(dom, state, (prev) => ({
        ...prev, protectedDomains: prev.protectedDomains.filter((d) => d !== domain),
      })));
  });
}

function scrollActivityToLatest(dom: DomRefs): void {
  if (dom.panelActivity.hidden) return;
  dom.activityList.scrollTop = dom.activityList.scrollHeight;
  if (dom.popupMain) dom.popupMain.scrollTop = dom.popupMain.scrollHeight;
}

function setupTabs(dom: DomRefs): void {
  const tabs = [dom.tabOrganize, dom.tabSettings, dom.tabActivity] as const;
  const panels = [dom.panelOrganize, dom.panelSettings, dom.panelActivity] as const;
  const activate = (targetIdx: number, moveFocus: boolean): void => {
    tabs.forEach((tab, idx) => {
      const selected = idx === targetIdx;
      tab.setAttribute('aria-selected', String(selected));
      tab.setAttribute('tabindex', selected ? '0' : '-1');
      if (panels[idx]) panels[idx].hidden = !selected;
    });
    if (panels[targetIdx] === dom.panelActivity) scrollActivityToLatest(dom);
    if (moveFocus) tabs[targetIdx]?.focus();
  };
  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => activate(idx, false));
    tab.addEventListener('keydown', (e) => {
      const next = ({ ArrowRight: (idx + 1) % 3, ArrowLeft: (idx + 2) % 3, Home: 0, End: 2 } as Record<string, number>)[e.key];
      if (next !== undefined) { e.preventDefault(); activate(next, true); }
    });
  });
}

async function runBusyAction(
  dom: DomRefs, state: PopupState, kind: ActiveRunKind, fallbackError: string, action: () => Promise<void>,
): Promise<void> {
  state.isRunning = true;
  state.localRunKind = kind;
  syncBusyControls(dom, state);
  try { await action(); } catch (error) { reportError(dom.statusRegion, fallbackError, error, state.secrets.geminiApiKey); } finally {
    state.isRunning = false;
    state.localRunKind = null;
    await guardUi(dom.statusRegion, fallbackError, state, () => refreshCounts(dom, state));
  }
}

function bindOrganizeControls(dom: DomRefs, state: PopupState): void {
  dom.freedomSelect.addEventListener('change', () => {
    const val = dom.freedomSelect.value;
    if (!isFreedomMode(val)) return;
    void guardUi(dom.statusRegion, 'Could not save freedom mode.', state, async () => { state.preferences = await savePreferences({ freedomMode: val }); });
  });
  dom.scopeMenu.addEventListener('toggle', (event) => {
    const isOpen = 'newState' in event ? event.newState === 'open' : dom.scopeMenu.matches(':popover-open');
    dom.scopeCaretBtn.setAttribute('aria-expanded', String(isOpen));
    if (!isOpen) return;
    syncScopeOptions(dom, state.preferences.scopeMode);
    positionScopeMenuFallback(dom.scopeMenu, dom.scopeCaretBtn);
  });
  for (const option of dom.scopeOptions) {
    option.addEventListener('click', () => {
      const nextScope = option.dataset.scope;
      if (!isScopeMode(nextScope)) return;
      void guardUi(dom.statusRegion, 'Could not update organize scope.', state, async () => {
        state.preferences = await savePreferences({ scopeMode: nextScope });
        dom.organizeBtn.textContent = SCOPE_LABELS[nextScope];
        syncScopeOptions(dom, nextScope);
        try { if (typeof dom.scopeMenu.hidePopover === 'function') dom.scopeMenu.hidePopover(); } catch { /* ignore */ }
        dom.organizeBtn.focus();
        await refreshCounts(dom, state);
      });
    });
  }
  dom.organizeBtn.addEventListener('click', () => {
    if (isBusy(state) || state.eligibleCount === 0) return;
    void runBusyAction(dom, state, 'organize', 'Could not organize tabs.', async () => {
      const res = await sendBg<OrganizeRunResult>({ type: 'tmto:organize', scopeMode: state.preferences.scopeMode, freedomMode: state.preferences.freedomMode });
      if (!res.ok) { reportError(dom.statusRegion, 'Could not organize tabs.', new Error(res.error), state.secrets.geminiApiKey); return; }
      const d = res.data;
      if (d.emptyReason) { setStatusMessage(dom.statusRegion, d.emptyReason, 'neutral'); return; }
      const prot = d.skippedProtectedCount > 0 ? ` (${d.skippedProtectedCount} protected untouched)` : '';
      const summary = `Grouped ${d.groupedCount} ${d.groupedCount === 1 ? 'tab' : 'tabs'}${prot}.`;
      setStatusMessage(dom.statusRegion, d.fallbackReason ? `${summary} ${d.fallbackReason}` : summary, d.groupedCount > 0 ? 'success' : 'neutral');
    });
  });
  dom.undoBtn.addEventListener('click', () => {
    if (isBusy(state) || state.undoCount === 0) return;
    void runBusyAction(dom, state, 'undo', 'Could not undo last run.', async () => {
      const res = await sendBg<UndoResult>({ type: 'tmto:undo' });
      if (!res.ok) { reportError(dom.statusRegion, 'Could not undo last run.', new Error(res.error), state.secrets.geminiApiKey); return; }
      const { restoredTabs, skippedClosedTabs } = res.data;
      const closed = skippedClosedTabs > 0 ? ` (${skippedClosedTabs} already closed)` : '';
      const msg = restoredTabs === 0 && skippedClosedTabs === 0 ? 'Nothing to undo.' : `Undid last run: restored ${restoredTabs} ${restoredTabs === 1 ? 'tab' : 'tabs'}${closed}.`;
      setStatusMessage(dom.statusRegion, msg, restoredTabs > 0 ? 'success' : 'neutral');
    });
  });
  const addFormEl = byId('add-category-form');
  const resetBarEl = byId('reset-confirm-bar');
  const resetBtn = byId<HTMLButtonElement>('reset-defaults-btn');
  const closeForm = () => { addFormEl.hidden = true; addFormEl.replaceChildren(); };
  byId('add-category-btn').addEventListener('click', () => {
    resetBarEl.hidden = true;
    renderAddCategoryForm(addFormEl, (draft) => {
      closeForm();
      void guardUi(dom.statusRegion, 'Could not add category.', state, () => updateCategories(dom, state, (cats) => [...cats, {
        categoryKey: buildUniqueCategoryKey(draft.label, cats), label: draft.label, enabled: true, description: draft.description,
        excludeHints: draft.excludeHints, color: draft.color, bookmarkFolderPath: `Bookmarks bar/TMTO/${draft.label}`,
        matchDomains: [], keywords: [], lastActiveAt: null,
      }]));
    }, closeForm);
  });
  resetBtn.addEventListener('click', closeForm);
  bindResetDefaultsControls(resetBtn, resetBarEl, byId<HTMLButtonElement>('reset-cancel-btn'), byId<HTMLButtonElement>('reset-confirm-btn'), () =>
    void guardUi(dom.statusRegion, 'Could not reset categories.', state, () => enqueueQueue(state, 'taxonomyQueue', async () => {
      closeForm(); state.editingKey = null; state.taxonomy = await resetDefaultCategories(); renderCategories(dom, state);
      await appendActivity('Reset categories to the 8 defaults.', 'info'); setStatusMessage(dom.statusRegion, 'Restored the 8 default categories.', 'success');
    })));
}

async function persistTrimmedApiKey(dom: DomRefs, state: PopupState): Promise<string> {
  const trimmed = dom.apiKeyInput.value.trim();
  if ((state.secrets.geminiApiKey ?? '') !== trimmed) {
    const version = (state.secretVersion += 1);
    const nextSecrets = await saveSecrets({ geminiApiKey: trimmed });
    if (state.secretVersion !== version) return trimmed;
    state.secrets = nextSecrets;
    const hasKey = trimmed.length > 0;
    renderModelOptions(dom.modelSelect, state.modelCache?.models ?? [], state.secrets.geminiModel, hasKey);
    if (!hasKey) setStatusMessage(dom.keyStatus, NO_KEY_HINT, 'neutral');
  }
  return trimmed;
}

async function handleVerifyModels(dom: DomRefs, state: PopupState): Promise<void> {
  if (isBusy(state)) return;
  state.isVerifying = true;
  syncBusyControls(dom, state);
  let runVersion: number | undefined;
  try {
    const key = await persistTrimmedApiKey(dom, state);
    runVersion = state.secretVersion;
    if ((state.secrets.geminiApiKey ?? '') !== key) return;
    const res = await sendBg<VerifyModelsResult>({ type: 'tmto:verifyModels' });
    if (state.secretVersion !== runVersion) return;
    if (!res.ok) { reportError(dom.keyStatus, 'Could not verify key.', new Error(res.error), key); return; }
    state.modelCache = res.data.cache;
    state.secrets = { ...state.secrets, geminiApiKey: key, geminiModel: res.data.geminiModel };
    renderModelOptions(dom.modelSelect, res.data.cache.models, state.secrets.geminiModel, true);
    const n = res.data.modelsCount;
    setStatusMessage(dom.keyStatus, `Loaded ${n} usable Gemini 4 ${n === 1 ? 'model' : 'models'} (Helium first).`, 'success');
  } catch (error) {
    if (runVersion !== undefined && state.secretVersion !== runVersion) return;
    reportError(dom.keyStatus, 'Could not verify key.', error, dom.apiKeyInput.value);
  } finally {
    state.isVerifying = false;
    syncBusyControls(dom, state);
  }
}

function bindSettingsControls(dom: DomRefs, state: PopupState): void {
  const ignorePinned = byId<HTMLInputElement>('ignore-pinned-toggle');
  const ignoreAudible = byId<HTMLInputElement>('ignore-audible-toggle');
  const domainInput = byId<HTMLInputElement>('domain-input');
  const setKeyVisibility = (reveal: boolean) => {
    dom.apiKeyInput.type = reveal ? 'text' : 'password';
    dom.toggleKeyBtn.textContent = reveal ? 'Hide' : 'Show';
    dom.toggleKeyBtn.setAttribute('aria-pressed', String(reveal));
  };
  dom.toggleKeyBtn.addEventListener('click', () => setKeyVisibility(dom.apiKeyInput.type === 'password'));
  const saveKeyOnEdit = () => void guardUi(dom.keyStatus, 'Could not save Gemini API key.', state, async () => { await persistTrimmedApiKey(dom, state); });
  dom.apiKeyInput.addEventListener('change', saveKeyOnEdit);
  dom.apiKeyInput.addEventListener('blur', (e) => { if (!(e instanceof FocusEvent && e.relatedTarget === dom.clearKeyBtn)) saveKeyOnEdit(); });
  dom.verifyModelsBtn.addEventListener('click', () => { void handleVerifyModels(dom, state); });
  dom.clearKeyBtn.addEventListener('click', () => {
    if (state.isClearingKey) return;
    const version = (state.secretVersion += 1);
    state.isClearingKey = true;
    syncBusyControls(dom, state);
    void guardUi(dom.keyStatus, 'Could not clear Gemini API key.', state, async () => {
      try {
        const [nextSecrets] = await Promise.all([clearGeminiApiKey(), clearModelCache()]);
        if (state.secretVersion !== version) return;
        state.secrets = nextSecrets;
        state.modelCache = null;
        dom.apiKeyInput.value = '';
        setKeyVisibility(false);
        renderModelOptions(dom.modelSelect, [], state.secrets.geminiModel, false);
        setStatusMessage(dom.keyStatus, 'Local Gemini API key cleared.', 'neutral');
      } finally {
        state.isClearingKey = false;
        syncBusyControls(dom, state);
      }
    });
  });
  dom.modelSelect.addEventListener('change', () => void guardUi(dom.keyStatus, 'Could not save selected model.', state, async () => {
    state.secrets = await saveSecrets({ geminiModel: dom.modelSelect.value });
  }));
  const onProtToggle = () => void guardUi(dom.domainStatus, 'Could not update protection settings.', state, () =>
    updateProtectedTabs(dom, state, { ignorePinned: ignorePinned.checked, ignoreAudible: ignoreAudible.checked }));
  ignorePinned.addEventListener('change', onProtToggle);
  ignoreAudible.addEventListener('change', onProtToggle);
  byId<HTMLFormElement>('add-domain-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const normalized = normalizeProtectedDomainInput(domainInput.value);
    if (!normalized) { setStatusMessage(dom.domainStatus, 'Enter a valid hostname or *.suffix wildcard.', 'error'); return; }
    if (state.taxonomy.protectedTabs.protectedDomains.includes(normalized)) {
      setStatusMessage(dom.domainStatus, `${normalized} is already protected.`, 'neutral');
      return;
    }
    domainInput.value = '';
    setStatusMessage(dom.domainStatus, '');
    void guardUi(dom.domainStatus, 'Could not add protected domain.', state, () => updateProtectedTabs(dom, state, (prev) => (
      prev.protectedDomains.includes(normalized) ? prev : { ...prev, protectedDomains: [...prev.protectedDomains, normalized] }
    )));
  });
}

async function refreshAfterBackgroundRun(dom: DomRefs, state: PopupState): Promise<void> {
  const version = state.secretVersion;
  const [secrets, modelCache] = await Promise.all([getSecrets(), getModelCache()]);
  if (state.secretVersion === version) {
    state.secrets = secrets;
    state.modelCache = modelCache;
    if (document.activeElement !== dom.apiKeyInput) dom.apiKeyInput.value = secrets.geminiApiKey ?? '';
    renderModelOptions(dom.modelSelect, modelCache?.models ?? [], secrets.geminiModel, (secrets.geminiApiKey ?? '').trim().length > 0);
  }
  await refreshCounts(dom, state);
}

async function handleSessionStorageChange(dom: DomRefs, state: PopupState, changes: Record<string, chrome.storage.StorageChange>): Promise<void> {
  await enqueueQueue(state, 'sessionQueue', async () => {
    try {
      if (STORAGE_KEYS.session.activityLog in changes) {
        renderActivityLog(dom.activityList, await getActivityLog());
        scrollActivityToLatest(dom);
      }
      if (STORAGE_KEYS.session.activeRun in changes) {
        const wasRunning = state.activeRun.running;
        const nextRun = await getActiveRun();
        state.activeRun = nextRun;
        updateActivityIndicator(dom.activityDot, dom.activityState, nextRun);
        syncBusyControls(dom, state);
        if (wasRunning && !nextRun.running) await refreshAfterBackgroundRun(dom, state);
      }
    } catch (err) {
      reportError(dom.statusRegion, 'Could not refresh live activity.', err, state.secrets.geminiApiKey);
    }
  });
}

function bindActivityControls(dom: DomRefs, state: PopupState): void {
  dom.clearActivityBtn.addEventListener('click', () => void guardUi(dom.statusRegion, 'Could not clear activity log.', state, () =>
    enqueueQueue(state, 'sessionQueue', async () => {
      await clearActivityLog();
      renderActivityLog(dom.activityList, []);
    })));
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'session') void handleSessionStorageChange(dom, state, changes);
  });
}

async function initPopup(): Promise<void> {
  const dom = getDomRefs();
  setupTabs(dom);
  const [taxonomy, secrets, modelCache, preferences, undoStack, statusRes] = await Promise.all([
    getTaxonomy(), getSecrets(), getModelCache(), getPreferences(), peekUndoStack(),
    sendBg<{ activeRun: ActiveRunState; activityLog: ActivityEntry[] }>({ type: 'tmto:getStatus' }),
  ]);
  const [activityLog, activeRun] = statusRes.ok
    ? [statusRes.data.activityLog, statusRes.data.activeRun]
    : await Promise.all([getActivityLog(), getActiveRun()]);
  const ctx = await collectOrganizeContext(preferences.scopeMode, taxonomy.protectedTabs, taxonomy.categories.filter((c) => c.enabled));
  const state: PopupState = {
    taxonomy, secrets, modelCache, preferences, undoCount: undoStack.length, editingKey: null,
    isRunning: false, localRunKind: null, isVerifying: false, isClearingKey: false, activeRun,
    eligibleCount: ctx.eligibleTabs.length, skippedProtectedCount: ctx.skippedProtectedCount,
    secretVersion: 0, taxonomyQueue: Promise.resolve(), sessionQueue: Promise.resolve(),
  };
  const apiKey = secrets.geminiApiKey ?? '';
  const hasKey = apiKey.trim().length > 0;
  dom.freedomSelect.value = preferences.freedomMode;
  dom.apiKeyInput.value = apiKey;
  byId<HTMLInputElement>('ignore-pinned-toggle').checked = taxonomy.protectedTabs.ignorePinned;
  byId<HTMLInputElement>('ignore-audible-toggle').checked = taxonomy.protectedTabs.ignoreAudible;
  syncScopeOptions(dom, preferences.scopeMode);
  updateCountsUi(dom, state);
  renderCategories(dom, state);
  renderModelOptions(dom.modelSelect, modelCache?.models ?? [], secrets.geminiModel, hasKey);
  setStatusMessage(dom.keyStatus, hasKey ? '' : NO_KEY_HINT, 'neutral');
  renderDomainsUi(dom, state);
  renderActivityLog(dom.activityList, activityLog);
  updateActivityIndicator(dom.activityDot, dom.activityState, activeRun);
  bindOrganizeControls(dom, state);
  bindSettingsControls(dom, state);
  bindActivityControls(dom, state);
}

document.addEventListener('DOMContentLoaded', async () => {
  try { await initPopup(); } catch (err) { const el = document.getElementById('status-region'); if (el) reportError(el, 'Could not load popup.', err); }
});

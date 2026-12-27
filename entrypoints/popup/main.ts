import { DEFAULT_GEMINI_MODEL } from '../../src/config/constants';
import type { CategoryEntry, FreedomMode, ModelCache, Preferences, ProtectedConfig, ScopeMode, SecretsStore, TaxonomyEnvelope } from '../../src/models/types';
import {
  clearGeminiApiKey, clearModelCache, getModelCache, getPreferences, getSecrets, getTaxonomy,
  peekUndoStack, saveModelCache, savePreferences, saveSecrets, saveTaxonomy,
} from '../../src/storage/localStore';
import { collectOrganizeContext, runOrganize, undoLastGrouping } from '../../src/grouping/groupExecutor';
import { GeminiError, verifyAndLoadModels } from '../../src/ai/geminiAdapter';
import { parseProtectedPattern, slugifyCategoryKey } from '../../src/utils/urlUtils';
import { SCOPE_LABELS, renderAddCategoryForm, renderCategoryList, renderModelOptions, renderProtectedDomains, setStatusMessage, type CategoryPatch } from './popupView';

interface PopupState {
  taxonomy: TaxonomyEnvelope; secrets: SecretsStore; modelCache: ModelCache | null; preferences: Preferences;
  undoCount: number; editingKey: string | null; isRunning: boolean; isVerifying: boolean;
  eligibleCount: number; secretVersion: number; taxonomyQueue: Promise<void>;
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
  };
}

type DomRefs = ReturnType<typeof getDomRefs>;
const NO_KEY_HINT = 'Add a Gemini API key to enable AI grouping, or run local rules.';
const isScopeMode = (v: string | undefined): v is ScopeMode => v === 'organize_ungrouped' || v === 'clean_window' || v === 'clean_all_windows';
const isFreedomMode = (v: string): v is FreedomMode => v === 'strict' || v === 'balanced' || v === 'flexible';

function sanitizeError(err: unknown, fallback: string, apiKey: string | undefined): string {
  const msg = err instanceof Error ? err.message : fallback;
  const key = apiKey?.trim();
  return (key ? msg.split(key).join('[redacted]') : msg).trim() || fallback;
}

function reportError(el: HTMLElement, fallback: string, err: unknown, apiKey?: string): void {
  setStatusMessage(el, sanitizeError(err, fallback, apiKey), 'error');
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
  for (const option of dom.scopeOptions) {
    if (option.dataset.scope === scopeMode) option.setAttribute('aria-current', 'true');
    else option.removeAttribute('aria-current');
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

function updateCountsUi(dom: DomRefs, state: PopupState, protectedCount: number): void {
  const { scopeMode } = state.preferences;
  const eligible = state.eligibleCount;
  const tabWord = eligible === 1 ? 'tab' : 'tabs';
  dom.headerSummary.textContent = scopeMode === 'organize_ungrouped'
    ? `${eligible} ungrouped ${tabWord} · ${protectedCount} protected`
    : `${eligible} ${tabWord} in scope · ${protectedCount} protected`;
  dom.freedomSelect.disabled = state.isRunning;
  dom.scopeCaretBtn.disabled = state.isRunning;
  dom.organizeBtn.textContent = state.isRunning ? 'Grouping...' : SCOPE_LABELS[scopeMode];
  dom.organizeBtn.disabled = state.isRunning || eligible === 0;
  dom.undoBtn.disabled = state.isRunning || state.undoCount === 0;
  dom.undoBtn.textContent = state.undoCount > 0 ? `Undo (${state.undoCount})` : 'Undo';
  if (eligible === 0) {
    dom.actionHint.textContent = scopeMode === 'organize_ungrouped' ? 'No ungrouped tabs to organize.' : 'No eligible tabs to clean.';
  } else {
    dom.actionHint.textContent = protectedCount > 0 ? `${protectedCount} protected ${protectedCount === 1 ? 'tab' : 'tabs'} untouched.` : '';
  }
}

async function refreshCounts(dom: DomRefs, state: PopupState): Promise<void> {
  const enabled = state.taxonomy.categories.filter((c) => c.enabled);
  const [ctx, undoStack] = await Promise.all([
    collectOrganizeContext(state.preferences.scopeMode, state.taxonomy.protectedTabs, enabled),
    peekUndoStack(),
  ]);
  state.eligibleCount = ctx.eligibleTabs.length;
  state.undoCount = undoStack.length;
  updateCountsUi(dom, state, ctx.skippedProtectedCount);
}

function enqueueTaxonomyUpdate(state: PopupState, run: () => Promise<void>): Promise<void> {
  const previous = state.taxonomyQueue;
  let releaseQueue!: () => void;
  state.taxonomyQueue = new Promise<void>((resolve) => { releaseQueue = resolve; });
  return (async () => {
    try {
      await previous;
      await run();
    } finally {
      releaseQueue();
    }
  })();
}

async function updateCategories(dom: DomRefs, state: PopupState, transform: (cats: CategoryEntry[]) => CategoryEntry[]): Promise<void> {
  await enqueueTaxonomyUpdate(state, async () => {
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
      onToggle: async (key, enabled) => {
        try {
          await updateCategories(dom, state, (cs) => cs.map((c) => (c.categoryKey === key ? { ...c, enabled } : c)));
        } catch (err) {
          reportError(dom.statusRegion, 'Could not update category.', err, state.secrets.geminiApiKey);
        }
      },
      onSave: async (key, patch: CategoryPatch) => {
        state.editingKey = null;
        try {
          await updateCategories(dom, state, (cs) => cs.map((c) => (c.categoryKey === key ? { ...c, ...patch } : c)));
        } catch (err) {
          reportError(dom.statusRegion, 'Could not save category.', err, state.secrets.geminiApiKey);
        }
      },
      onDelete: async (key) => {
        if (state.taxonomy.categories.length <= 1) return;
        state.editingKey = null;
        try {
          await updateCategories(dom, state, (cs) => (cs.length <= 1 ? cs : cs.filter((c) => c.categoryKey !== key)));
        } catch (err) {
          reportError(dom.statusRegion, 'Could not remove category.', err, state.secrets.geminiApiKey);
        }
      },
    },
  );
}

async function updateProtectedTabs(
  dom: DomRefs,
  state: PopupState,
  patchOrUpdater: Partial<ProtectedConfig> | ((prev: ProtectedConfig) => ProtectedConfig),
): Promise<void> {
  await enqueueTaxonomyUpdate(state, async () => {
    const current = state.taxonomy.protectedTabs;
    const nextProtected = typeof patchOrUpdater === 'function' ? patchOrUpdater(current) : { ...current, ...patchOrUpdater };
    state.taxonomy = await saveTaxonomy({ ...state.taxonomy, protectedTabs: nextProtected });
    renderDomainsUi(dom, state);
    await refreshCounts(dom, state);
  });
}

function renderDomainsUi(dom: DomRefs, state: PopupState): void {
  renderProtectedDomains(dom.protectedDomainList, state.taxonomy.protectedTabs.protectedDomains, async (domain) => {
    try {
      await updateProtectedTabs(dom, state, (prev) => ({
        ...prev,
        protectedDomains: prev.protectedDomains.filter((d) => d !== domain),
      }));
    } catch (err) {
      reportError(dom.domainStatus, 'Could not remove protected domain.', err, state.secrets.geminiApiKey);
    }
  });
}

function setupTabs(): void {
  const tabs = [byId<HTMLButtonElement>('tab-organize'), byId<HTMLButtonElement>('tab-settings')] as const;
  const panels = [byId('panel-organize'), byId('panel-settings')] as const;
  const activate = (targetIdx: number, moveFocus: boolean): void => {
    tabs.forEach((tab, idx) => {
      const selected = idx === targetIdx;
      tab.setAttribute('aria-selected', String(selected));
      tab.setAttribute('tabindex', selected ? '0' : '-1');
      const panel = panels[idx];
      if (panel) panel.hidden = !selected;
    });
    if (moveFocus) tabs[targetIdx]?.focus();
  };
  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => activate(idx, false));
    tab.addEventListener('keydown', (e) => {
      const next = ({ ArrowRight: (idx + 1) % 2, ArrowLeft: (idx + 1) % 2, Home: 0, End: 1 } as Record<string, number>)[e.key];
      if (next !== undefined) { e.preventDefault(); activate(next, true); }
    });
  });
}

async function runBusyAction(dom: DomRefs, state: PopupState, fallbackError: string, action: () => Promise<void>): Promise<void> {
  state.isRunning = true;
  dom.freedomSelect.disabled = true;
  dom.scopeCaretBtn.disabled = true;
  dom.organizeBtn.disabled = true;
  dom.undoBtn.disabled = true;
  try { await action(); } catch (error) {
    reportError(dom.statusRegion, fallbackError, error, state.secrets.geminiApiKey);
  } finally {
    state.isRunning = false;
    try { await refreshCounts(dom, state); } catch (err) {
      reportError(dom.statusRegion, fallbackError, err, state.secrets.geminiApiKey);
    }
  }
}

function bindOrganizeControls(dom: DomRefs, state: PopupState): void {
  dom.freedomSelect.addEventListener('change', async () => {
    if (!isFreedomMode(dom.freedomSelect.value)) return;
    try { state.preferences = await savePreferences({ freedomMode: dom.freedomSelect.value }); } catch (err) {
      reportError(dom.statusRegion, 'Could not save freedom mode.', err, state.secrets.geminiApiKey);
    }
  });
  dom.scopeMenu.addEventListener('toggle', (event) => {
    const isOpen = 'newState' in event ? event.newState === 'open' : dom.scopeMenu.matches(':popover-open');
    dom.scopeCaretBtn.setAttribute('aria-expanded', String(isOpen));
    if (!isOpen) return;
    syncScopeOptions(dom, state.preferences.scopeMode);
    positionScopeMenuFallback(dom.scopeMenu, dom.scopeCaretBtn);
  });
  for (const option of dom.scopeOptions) {
    option.addEventListener('click', async () => {
      const nextScope = option.dataset.scope;
      if (!isScopeMode(nextScope)) return;
      try {
        state.preferences = await savePreferences({ scopeMode: nextScope });
        dom.organizeBtn.textContent = SCOPE_LABELS[nextScope];
        syncScopeOptions(dom, nextScope);
        try { if (typeof dom.scopeMenu.hidePopover === 'function') dom.scopeMenu.hidePopover(); } catch { /* ignore */ }
        dom.organizeBtn.focus();
        await refreshCounts(dom, state);
      } catch (err) {
        reportError(dom.statusRegion, 'Could not update organize scope.', err, state.secrets.geminiApiKey);
      }
    });
  }
  dom.organizeBtn.addEventListener('click', async () => {
    if (state.isRunning || state.eligibleCount === 0) return;
    dom.organizeBtn.textContent = 'Grouping...';
    await runBusyAction(dom, state, 'Could not organize tabs.', async () => {
      const res = await runOrganize({ scopeMode: state.preferences.scopeMode, freedomMode: state.preferences.freedomMode });
      if (res.emptyReason) { setStatusMessage(dom.statusRegion, res.emptyReason, 'neutral'); return; }
      const prot = res.skippedProtectedCount > 0 ? ` (${res.skippedProtectedCount} protected untouched)` : '';
      const summary = `Grouped ${res.groupedCount} ${res.groupedCount === 1 ? 'tab' : 'tabs'}${prot}.`;
      setStatusMessage(dom.statusRegion, res.fallbackReason ? `${summary} ${res.fallbackReason}` : summary, res.groupedCount > 0 ? 'success' : 'neutral');
    });
  });
  dom.undoBtn.addEventListener('click', async () => {
    if (state.isRunning || state.undoCount === 0) return;
    await runBusyAction(dom, state, 'Could not undo last run.', async () => {
      const res = await undoLastGrouping();
      const closed = res.skippedClosedTabs > 0 ? ` (${res.skippedClosedTabs} already closed)` : '';
      const msg = res.restoredTabs === 0 && res.skippedClosedTabs === 0
        ? 'Nothing to undo.' : `Undid last run: restored ${res.restoredTabs} ${res.restoredTabs === 1 ? 'tab' : 'tabs'}${closed}.`;
      setStatusMessage(dom.statusRegion, msg, res.restoredTabs > 0 ? 'success' : 'neutral');
    });
  });
  const addFormEl = byId('add-category-form');
  byId('add-category-btn').addEventListener('click', () => {
    const closeForm = () => { addFormEl.hidden = true; addFormEl.replaceChildren(); };
    renderAddCategoryForm(addFormEl, async (draft) => {
      closeForm();
      try {
        await updateCategories(dom, state, (cats) => [
          ...cats,
          {
            categoryKey: buildUniqueCategoryKey(draft.label, cats), label: draft.label, enabled: true,
            description: draft.description, excludeHints: draft.excludeHints, color: draft.color,
            bookmarkFolderPath: `Bookmarks bar/TMTO/${draft.label}`, matchDomains: [], keywords: [], lastActiveAt: null,
          },
        ]);
      } catch (err) {
        reportError(dom.statusRegion, 'Could not add category.', err, state.secrets.geminiApiKey);
      }
    }, closeForm);
  });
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
  if (state.isVerifying) return;
  state.isVerifying = true;
  dom.verifyModelsBtn.disabled = true;
  dom.verifyModelsBtn.textContent = 'Verifying...';
  let runVersion: number | undefined;
  try {
    const key = await persistTrimmedApiKey(dom, state);
    runVersion = state.secretVersion;
    if ((state.secrets.geminiApiKey ?? '') !== key) return;
    const models = await verifyAndLoadModels(key);
    if (state.secretVersion !== runVersion) return;
    const cache: ModelCache = { verifiedAt: new Date().toISOString(), models };
    await saveModelCache(cache);
    if (state.secretVersion !== runVersion) return;
    state.modelCache = cache;
    const keep = Boolean(state.secrets.geminiModel && models.some((m) => m.id === state.secrets.geminiModel));
    const geminiModel = keep && state.secrets.geminiModel ? state.secrets.geminiModel : (models[0]?.id ?? DEFAULT_GEMINI_MODEL);
    const nextSecrets = await saveSecrets({ geminiApiKey: key, geminiModel });
    if (state.secretVersion !== runVersion) return;
    state.secrets = nextSecrets;
    renderModelOptions(dom.modelSelect, models, state.secrets.geminiModel, true);
    setStatusMessage(dom.keyStatus, `Loaded ${models.length} ${models.length === 1 ? 'model' : 'models'}. Flash-Lite and Flash sorted first.`, 'success');
  } catch (error) {
    if (runVersion !== undefined && state.secretVersion !== runVersion) return;
    const msg = error instanceof GeminiError
      ? `${error.message} Verify your Gemini API key or run local rules.`
      : 'Could not verify key. Verify your Gemini API key or run local rules.';
    setStatusMessage(dom.keyStatus, msg, 'error');
  } finally {
    state.isVerifying = false;
    dom.verifyModelsBtn.disabled = false;
    dom.verifyModelsBtn.textContent = 'Verify and Load Models';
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
  const saveKeyOnEdit = async () => {
    try { await persistTrimmedApiKey(dom, state); } catch (err) {
      reportError(dom.keyStatus, 'Could not save Gemini API key.', err, dom.apiKeyInput.value);
    }
  };
  dom.apiKeyInput.addEventListener('change', () => { void saveKeyOnEdit(); });
  dom.apiKeyInput.addEventListener('blur', (event) => {
    if (event instanceof FocusEvent && event.relatedTarget === dom.clearKeyBtn) return;
    void saveKeyOnEdit();
  });
  dom.verifyModelsBtn.addEventListener('click', () => { void handleVerifyModels(dom, state); });
  dom.clearKeyBtn.addEventListener('click', async () => {
    const version = (state.secretVersion += 1);
    try {
      const [nextSecrets] = await Promise.all([clearGeminiApiKey(), clearModelCache()]);
      if (state.secretVersion !== version) return;
      state.secrets = nextSecrets;
      state.modelCache = null;
      dom.apiKeyInput.value = '';
      setKeyVisibility(false);
      renderModelOptions(dom.modelSelect, [], state.secrets.geminiModel, false);
      setStatusMessage(dom.keyStatus, 'Local Gemini API key cleared.', 'neutral');
    } catch (err) {
      reportError(dom.keyStatus, 'Could not clear Gemini API key.', err, state.secrets.geminiApiKey);
    }
  });
  dom.modelSelect.addEventListener('change', async () => {
    try { state.secrets = await saveSecrets({ geminiModel: dom.modelSelect.value }); } catch (err) {
      reportError(dom.keyStatus, 'Could not save selected model.', err, state.secrets.geminiApiKey);
    }
  });
  const onProtectionToggle = async () => {
    try {
      await updateProtectedTabs(dom, state, { ignorePinned: ignorePinned.checked, ignoreAudible: ignoreAudible.checked });
    } catch (err) {
      reportError(dom.domainStatus, 'Could not update protection settings.', err, state.secrets.geminiApiKey);
    }
  };
  ignorePinned.addEventListener('change', () => { void onProtectionToggle(); });
  ignoreAudible.addEventListener('change', () => { void onProtectionToggle(); });
  byId<HTMLFormElement>('add-domain-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const normalized = normalizeProtectedDomainInput(domainInput.value);
    if (!normalized) { setStatusMessage(dom.domainStatus, 'Enter a valid hostname or *.suffix wildcard.', 'error'); return; }
    if (state.taxonomy.protectedTabs.protectedDomains.includes(normalized)) {
      setStatusMessage(dom.domainStatus, `${normalized} is already protected.`, 'neutral');
      return;
    }
    domainInput.value = '';
    setStatusMessage(dom.domainStatus, '');
    try {
      await updateProtectedTabs(dom, state, (prev) => (
        prev.protectedDomains.includes(normalized)
          ? prev
          : { ...prev, protectedDomains: [...prev.protectedDomains, normalized] }
      ));
    } catch (err) {
      reportError(dom.domainStatus, 'Could not add protected domain.', err, state.secrets.geminiApiKey);
    }
  });
}

async function initPopup(): Promise<void> {
  const dom = getDomRefs();
  setupTabs();
  const [taxonomy, secrets, modelCache, preferences, undoStack] = await Promise.all([
    getTaxonomy(), getSecrets(), getModelCache(), getPreferences(), peekUndoStack(),
  ]);
  const ctx = await collectOrganizeContext(preferences.scopeMode, taxonomy.protectedTabs, taxonomy.categories.filter((c) => c.enabled));
  const state: PopupState = {
    taxonomy, secrets, modelCache, preferences,
    undoCount: undoStack.length, editingKey: null, isRunning: false, isVerifying: false,
    eligibleCount: ctx.eligibleTabs.length, secretVersion: 0, taxonomyQueue: Promise.resolve(),
  };
  const apiKey = secrets.geminiApiKey ?? '';
  const hasKey = apiKey.trim().length > 0;
  dom.freedomSelect.value = preferences.freedomMode;
  dom.apiKeyInput.value = apiKey;
  byId<HTMLInputElement>('ignore-pinned-toggle').checked = taxonomy.protectedTabs.ignorePinned;
  byId<HTMLInputElement>('ignore-audible-toggle').checked = taxonomy.protectedTabs.ignoreAudible;
  syncScopeOptions(dom, preferences.scopeMode);
  updateCountsUi(dom, state, ctx.skippedProtectedCount);
  renderCategories(dom, state);
  renderModelOptions(dom.modelSelect, modelCache?.models ?? [], secrets.geminiModel, hasKey);
  setStatusMessage(dom.keyStatus, hasKey ? '' : NO_KEY_HINT, 'neutral');
  renderDomainsUi(dom, state);
  bindOrganizeControls(dom, state);
  bindSettingsControls(dom, state);
}

document.addEventListener('DOMContentLoaded', async () => {
  try {
    await initPopup();
  } catch (err) {
    const statusEl = document.getElementById('status-region');
    if (statusEl) reportError(statusEl, 'Could not load popup.', err);
  }
});

import { BOOKMARK_SAVED_ROOT_NAME, TAB_GROUP_COLORS, WAVE7_HIERARCHY, createDefaultTaxonomy } from '../../src/config/constants';
import { filterCachedModels } from '../../src/ai/geminiAdapter';
import type { CategoryEntry, TabGroupColor, TaxonomyEnvelope } from '../../src/models/types';
import { clearActivityLog } from '../../src/storage/activityLog';
import { clearGeminiApiKey, clearModelCache, mutateTaxonomy as storeMutateTaxonomy, saveSecrets } from '../../src/storage/localStore';
import { syncTaxonomyToCloud, updateDeviceLabel } from '../../src/storage/syncStore';
import { applyCategoryScopePatch, filterCategoriesByScope, isBookmarkCategoryEnabled, isTabCategoryEnabled } from '../../src/storage/taxonomyMigration';
import { createCloseXIcon, createDragGripIcon, createPencilIcon } from '../../src/ui/icons';
import { slugifyCategoryKey } from '../../src/utils/urlUtils';
import { renderDomainRulesSection } from './domainRulesView';
import { createCategoryScopeChips } from './onboardingTunerView';
import { createEl, formatActivityTime, formatRelativeTime, splitActivityMessage, type PanelData } from './panelState';
import type { ScopedRulesUiCallbacks } from './scopedRulesUi';
import { wireSettingsCategoryListDrag } from './treeDragDrop';

/** Callbacks invoked by the Settings & Activity view to notify the Side Panel shell. */
export interface SettingsCallbacks {
  onReload: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  onVerifyModels: () => Promise<void>;
  onReorderCategories: (orderedCategoryKeys: string[]) => void;
  onToggleCategoryScope?: (categoryKey: string, appliesToTabs: boolean, appliesToBookmarks: boolean) => void | boolean | Promise<void | boolean>;
  onPinRule: (domain: string, categoryKey: string) => void;
  onRemoveRule: (domain: string) => void;
  onClearLearned: () => void;
  onStatus: (msg: string, tone?: 'neutral' | 'success' | 'error') => void;
  wave6?: ScopedRulesUiCallbacks;
}

/** Public controller API for binding and refreshing the Settings & Activity view. */
export interface SettingsController {
  syncFromData(data: PanelData): void;
  bind(callbacks: SettingsCallbacks): void;
  hideApiKey(): void;
}

interface CategoryFormValues {
  label: string; color: TabGroupColor; description: string; excludeHints: string[]; matchDomains: string[];
}

function reqEl<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing settings element #${id}`);
  return el as T;
}

function querySettingsElements() {
  return {
    tabBtnSettings: reqEl<HTMLButtonElement>('tab-btn-settings'), tabBtnActivity: reqEl<HTMLButtonElement>('tab-btn-activity'),
    tabPanelSettings: reqEl('tab-panel-settings'), tabPanelActivity: reqEl('tab-panel-activity'),
    inputDeviceLabel: reqEl<HTMLInputElement>('input-device-label'), deviceSavedBadge: reqEl('device-saved-badge'),
    syncStatusLine: reqEl('sync-status-line'), btnSyncNow: reqEl<HTMLButtonElement>('btn-sync-now'),
    inputApiKey: reqEl<HTMLInputElement>('input-api-key'), btnToggleKey: reqEl<HTMLButtonElement>('btn-toggle-key'),
    btnVerifyModels: reqEl<HTMLButtonElement>('btn-verify-models'), btnClearKey: reqEl<HTMLButtonElement>('btn-clear-key'),
    selectModel: reqEl<HTMLSelectElement>('select-model'), modelStatusLine: reqEl('model-status-line'),
    categoriesCountBadge: reqEl('categories-count-badge'), categoriesList: reqEl('categories-list'),
    btnAddCategory: reqEl<HTMLButtonElement>('btn-add-category'), btnResetDefaults: reqEl<HTMLButtonElement>('btn-reset-defaults'),
    addCategorySlot: reqEl('add-category-slot'), resetConfirmBar: reqEl('reset-confirm-bar'),
    btnResetCancel: reqEl<HTMLButtonElement>('btn-reset-cancel'), btnResetConfirm: reqEl<HTMLButtonElement>('btn-reset-confirm'),
    chkIgnorePinned: reqEl<HTMLInputElement>('chk-ignore-pinned'), chkIgnoreAudible: reqEl<HTMLInputElement>('chk-ignore-audible'),
    inputProtectedDomain: reqEl<HTMLInputElement>('input-protected-domain'), btnAddDomain: reqEl<HTMLButtonElement>('btn-add-domain'),
    protectedDomainsList: reqEl('protected-domains-list'), domainRulesContainer: reqEl<HTMLElement>('domain-rules-container'),
    btnClearActivity: reqEl<HTMLButtonElement>('btn-clear-activity'),
    activityDot: reqEl('activity-dot'), activityState: reqEl('activity-state'), activityList: reqEl('activity-list'),
  };
}

type SettingsElements = ReturnType<typeof querySettingsElements>;
interface SettingsCtx {
  el: SettingsElements; latestData: PanelData | null; callbacks: SettingsCallbacks | null;
  editingCategoryKey: string | null; addingCategory: boolean;
  savedBadgeTimer: ReturnType<typeof setTimeout> | null;
  deviceLabelSeq: number; deviceLabelQueue: Promise<unknown>;
}

const splitCsv = (raw: string): string[] =>
  raw.split(',').map((s) => s.trim()).filter((s, i, a) => s.length > 0 && a.indexOf(s) === i);

const MAX_CATEGORY_KEY_LEN = 40;
const SAVED_BADGE_MS = 1800;

function uniqueCategoryKey(label: string, existing: readonly CategoryEntry[]): string {
  const base = slugifyCategoryKey(label).slice(0, MAX_CATEGORY_KEY_LEN) || 'category';
  const taken = new Set(existing.map((c) => c.categoryKey));
  if (!taken.has(base)) return base;
  let n = 2;
  while (true) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, MAX_CATEGORY_KEY_LEN - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
    n += 1;
  }
}

function runAction(
  ctx: SettingsCtx, task: () => Promise<string | void>, fallbackErr: string, tone: 'neutral' | 'success' = 'success',
): void {
  void task()
    .then(async (msg) => { if (msg) ctx.callbacks?.onStatus(msg, tone); await ctx.callbacks?.onReload(); })
    .catch((err) => ctx.callbacks?.onStatus(err instanceof Error ? err.message : fallbackErr, 'error'));
}

async function mutateTaxonomy(mutator: (current: TaxonomyEnvelope) => TaxonomyEnvelope): Promise<void> {
  let changed = false;
  const saved = await storeMutateTaxonomy((current) => {
    const next = mutator(current);
    changed = next !== current;
    return next;
  });
  if (changed) {
    try { await syncTaxonomyToCloud(saved); } catch { /* local save succeeded */ }
  }
}

function mkBtn(cls: string, text: string, onClick: () => void): HTMLButtonElement {
  const btn = createEl('button', cls, text);
  btn.type = 'button';
  btn.addEventListener('click', onClick);
  return btn;
}

function mkInput(value: string, placeholder: string, ariaLabel: string): HTMLInputElement {
  const input = createEl('input', 'text-input');
  input.type = 'text';
  input.value = value;
  input.placeholder = placeholder;
  input.setAttribute('aria-label', ariaLabel);
  return input;
}

function buildCategoryForm(opts: {
  initial: CategoryFormValues; onSave: (v: CategoryFormValues) => void;
  onCancel: () => void; onDelete?: () => void; onError: (msg: string) => void;
}): HTMLElement {
  const form = createEl('div', 'category-edit-form');
  const labelInput = mkInput(opts.initial.label, 'Category name', 'Category name');
  const colorSelect = createEl('select', 'select-input');
  colorSelect.setAttribute('aria-label', 'Category color');
  for (const c of TAB_GROUP_COLORS) {
    const opt = createEl('option', undefined, c);
    opt.value = c; if (c === opts.initial.color) opt.selected = true;
    colorSelect.appendChild(opt);
  }
  const descInput = createEl('textarea', 'text-input');
  descInput.rows = 2; descInput.value = opts.initial.description;
  descInput.placeholder = 'Description for AI & local grouping'; descInput.setAttribute('aria-label', 'Category description');
  const excludeInput = mkInput(opts.initial.excludeHints.join(', '), 'Exclude hints (comma-separated)', 'Exclude hints');
  const domainsInput = mkInput(opts.initial.matchDomains.join(', '), 'Match domains (comma-separated)', 'Match domains');
  const btnRow = createEl('div', 'btn-row');
  btnRow.append(
    mkBtn('btn-pill', 'Save', () => {
      const label = labelInput.value.trim();
      if (!label) { opts.onError('Category name cannot be empty.'); labelInput.focus(); return; }
      opts.onSave({
        label, color: (colorSelect.value as TabGroupColor) || opts.initial.color,
        description: descInput.value.trim(), excludeHints: splitCsv(excludeInput.value), matchDomains: splitCsv(domainsInput.value),
      });
    }),
    mkBtn('btn-pill', 'Cancel', opts.onCancel),
  );
  if (opts.onDelete) btnRow.appendChild(mkBtn('btn-pill btn-danger-outline', 'Delete', opts.onDelete));
  form.append(labelInput, colorSelect, descInput, excludeInput, domainsInput, btnRow);
  return form;
}

function saveCategoryChanges(ctx: SettingsCtx, editKey: string | null, values: CategoryFormValues): void {
  const folder = `Other Bookmarks/${BOOKMARK_SAVED_ROOT_NAME}/${values.label}`;
  runAction(ctx, async () => {
    await mutateTaxonomy((taxonomy) => {
      const categories = editKey
        ? taxonomy.categories.map((c) => (c.categoryKey === editKey ? { ...c, ...values, bookmarkFolderPath: folder } : c))
        : [...taxonomy.categories, { categoryKey: uniqueCategoryKey(values.label, taxonomy.categories), ...values, enabled: true, bookmarkFolderPath: folder, keywords: [], lastActiveAt: null }];
      return { ...taxonomy, categories };
    });
    return `${editKey ? 'Saved' : 'Added'} "${values.label}".`;
  }, 'Failed to save category.');
}

function deleteCategory(ctx: SettingsCtx, cat: CategoryEntry): void {
  if (ctx.latestData && ctx.latestData.taxonomy.categories.length <= 1) {
    ctx.callbacks?.onStatus('At least one category must remain.', 'error'); return;
  }
  ctx.editingCategoryKey = null;
  runAction(ctx, async () => {
    await mutateTaxonomy((t) => {
      if (t.categories.length <= 1) throw new Error('At least one category must remain.');
      return { ...t, categories: t.categories.filter((c) => c.categoryKey !== cat.categoryKey) };
    });
    return `Deleted "${cat.label}".`;
  }, 'Failed to delete category.', 'neutral');
}

function mutateScopedCategories(ctx: SettingsCtx, mapper: (c: CategoryEntry) => CategoryEntry, fallbackErr: string): void {
  runAction(ctx, async () => {
    try {
      await mutateTaxonomy((t) => {
        const next = t.categories.map(mapper);
        const newlyLive = next.some((c, i) => isTabCategoryEnabled(c) && !isTabCategoryEnabled(t.categories[i]!));
        if (newlyLive && filterCategoriesByScope(next, 'tabs').length > WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) throw new Error(`Live Tabs category cap (${WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP}) reached.`);
        return { ...t, categories: next };
      });
    } catch (err) { if (ctx.latestData) renderCategoriesList(ctx, ctx.latestData); throw err; }
  }, fallbackErr);
}

function renderCategoriesList(ctx: SettingsCtx, data: PanelData): void {
  const { categories } = data.taxonomy;
  ctx.el.categoriesCountBadge.textContent = `${categories.filter((c) => c.enabled).length} of ${categories.length}`;
  ctx.el.categoriesList.replaceChildren();
  for (const cat of categories) {
    const scopeDisabled = !cat.enabled || (!isTabCategoryEnabled(cat) && !isBookmarkCategoryEnabled(cat));
    const row = createEl('div', scopeDisabled ? 'category-row is-scope-disabled' : 'category-row');
    row.dataset.categoryKey = cat.categoryKey;
    const head = createEl('div', 'category-row-head');
    const grip = createEl('span', 'drag-grip');
    grip.setAttribute('aria-hidden', 'true'); grip.appendChild(createDragGripIcon());
    const chk = createEl('input', 'check-input');
    chk.type = 'checkbox'; chk.checked = cat.enabled; chk.setAttribute('aria-label', `Enable ${cat.label}`);
    chk.addEventListener('change', () => {
      const enabled = chk.checked;
      mutateScopedCategories(ctx, (c) => (c.categoryKey !== cat.categoryKey ? c : enabled && c.appliesToTabs === false && c.appliesToBookmarks === false ? applyCategoryScopePatch(c, true, true) : { ...c, enabled }), 'Failed to update category.');
    });
    const labelWrap = createEl('span', 'category-label');
    const pill = createEl('span', 'category-pill-badge', cat.label);
    pill.dataset.groupColor = cat.color; pill.title = cat.label;
    labelWrap.appendChild(pill);
    const scopeChips = createCategoryScopeChips(cat, {
      onToggle: (categoryKey, appliesToTabs, appliesToBookmarks) => {
        row.classList.toggle('is-scope-disabled', !appliesToTabs && !appliesToBookmarks);
        chk.checked = appliesToTabs || appliesToBookmarks;
        if (ctx.callbacks?.onToggleCategoryScope) {
          const res = ctx.callbacks.onToggleCategoryScope(categoryKey, appliesToTabs, appliesToBookmarks);
          if (res === false) { if (ctx.latestData) renderCategoriesList(ctx, ctx.latestData); }
          else if (typeof res === 'object' && res !== null) void Promise.resolve(res).then((ok) => { if (ok === false && ctx.latestData) renderCategoriesList(ctx, ctx.latestData); }, () => { if (ctx.latestData) renderCategoriesList(ctx, ctx.latestData); });
          return;
        }
        mutateScopedCategories(ctx, (c) => (c.categoryKey === categoryKey ? applyCategoryScopePatch(c, appliesToTabs, appliesToBookmarks) : c), 'Failed to update category scope.');
      },
    });
    const editBtn = mkBtn('icon-btn edit-cat-btn', '', () => {
      ctx.editingCategoryKey = ctx.editingCategoryKey === cat.categoryKey ? null : cat.categoryKey;
      if (ctx.latestData) renderCategoriesList(ctx, ctx.latestData);
    });
    editBtn.setAttribute('aria-label', `Edit ${cat.label}`); editBtn.appendChild(createPencilIcon());
    head.append(grip, chk, labelWrap, scopeChips, editBtn);
    row.appendChild(head);
    if (ctx.editingCategoryKey === cat.categoryKey) {
      row.appendChild(buildCategoryForm({
        initial: { label: cat.label, color: cat.color, description: cat.description, excludeHints: cat.excludeHints, matchDomains: cat.matchDomains },
        onError: (msg) => ctx.callbacks?.onStatus(msg, 'error'),
        onCancel: () => { ctx.editingCategoryKey = null; if (ctx.latestData) renderCategoriesList(ctx, ctx.latestData); },
        onSave: (values) => { ctx.editingCategoryKey = null; saveCategoryChanges(ctx, cat.categoryKey, values); },
        onDelete: () => deleteCategory(ctx, cat),
      }));
    }
    ctx.el.categoriesList.appendChild(row);
  }
  wireSettingsCategoryListDrag(ctx.el.categoriesList, (orderedKeys) => ctx.callbacks?.onReorderCategories(orderedKeys));
}

function openAddCategoryForm(ctx: SettingsCtx): void {
  if (ctx.addingCategory) return;
  ctx.addingCategory = true; ctx.el.addCategorySlot.hidden = false;
  const closeSlot = () => { ctx.addingCategory = false; ctx.el.addCategorySlot.hidden = true; ctx.el.addCategorySlot.replaceChildren(); };
  ctx.el.addCategorySlot.replaceChildren(buildCategoryForm({
    initial: { label: '', color: 'blue', description: '', excludeHints: [], matchDomains: [] },
    onError: (msg) => ctx.callbacks?.onStatus(msg, 'error'),
    onCancel: closeSlot, onSave: (values) => { closeSlot(); saveCategoryChanges(ctx, null, values); },
  }));
}

const MODEL_TIERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/helium/i, 'Fastest (Minimal)'], [/hydrogen/i, 'Fast (Low)'], [/carbon/i, 'Balanced (Low)'], [/neon/i, 'Deep (Low)'],
];

function formatModelOptionLabel(id: string, displayName?: string): string {
  const trimmed = displayName?.trim() ?? '';
  const name = trimmed && !trimmed.startsWith('models/') && (/\s/.test(trimmed) || /[A-Z]/.test(trimmed)) ? trimmed : id;
  return `${name} · ${MODEL_TIERS.find(([re]) => re.test(id))?.[1] ?? 'Low'}`;
}

function renderModelSelect(el: SettingsElements, data: PanelData): void {
  const cached = data.modelCache ? filterCachedModels(data.modelCache.models) : [];
  const selected = data.secrets.geminiModel?.trim() ?? '';
  el.selectModel.replaceChildren();
  const appendOpt = (id: string, text: string) => {
    const opt = createEl('option', undefined, text); opt.value = id; el.selectModel.appendChild(opt);
  };
  if (cached.length > 0) {
    for (const m of cached) appendOpt(m.id, formatModelOptionLabel(m.id, m.displayName));
    if (selected && !cached.some((m) => m.id === selected)) appendOpt(selected, formatModelOptionLabel(selected));
    el.selectModel.value = selected || (cached[0]?.id ?? ''); el.selectModel.disabled = false;
  } else if (selected) {
    appendOpt(selected, formatModelOptionLabel(selected));
    el.selectModel.value = selected; el.selectModel.disabled = false;
  } else {
    appendOpt('', 'Verify API key to load Gemini 4 models'); el.selectModel.disabled = true;
  }
  el.modelStatusLine.textContent = !data.secrets.geminiApiKey ? 'Local rules' : cached.length > 0 ? `${cached.length} verified` : 'Click Verify';
}

function renderProtectedDomains(ctx: SettingsCtx, domains: readonly string[]): void {
  ctx.el.protectedDomainsList.replaceChildren();
  for (const domain of domains) {
    const li = createEl('li');
    const btn = mkBtn('icon-btn', '', () => runAction(ctx, () => mutateTaxonomy((t) => ({
      ...t, protectedTabs: { ...t.protectedTabs, protectedDomains: t.protectedTabs.protectedDomains.filter((d) => d !== domain) },
    })), 'Failed to remove protected domain.'));
    btn.style.cssText = 'width:18px;height:18px;flex:0 0 18px;';
    btn.setAttribute('aria-label', `Remove ${domain}`); btn.appendChild(createCloseXIcon());
    li.append(createEl('span', undefined, domain), btn);
    ctx.el.protectedDomainsList.appendChild(li);
  }
}

function renderActivity(el: SettingsElements, data: PanelData): void {
  el.activityDot.classList.toggle('is-active', data.activeRun.running);
  el.activityState.textContent = data.activeRun.running ? `Running: ${data.activeRun.kind ?? 'task'}` : 'Idle';
  el.activityList.replaceChildren();
  if (data.activityLog.length === 0) { el.activityList.appendChild(createEl('li', undefined, 'No recent activity.')); return; }
  for (const entry of [...data.activityLog].reverse()) {
    const li = createEl('li', entry.tone === 'error' ? 'is-error' : undefined);
    const { summary, detail } = splitActivityMessage(entry.message);
    const topRow = createEl('div', 'activity-row-top');
    const ageSpan = createEl('span', 'activity-age', formatRelativeTime(entry.at));
    ageSpan.title = formatActivityTime(entry.at) || entry.at;
    topRow.append(createEl('span', 'activity-summary', summary), ageSpan);
    li.appendChild(topRow);
    if (detail) li.appendChild(createEl('div', 'activity-detail', detail));
    el.activityList.appendChild(li);
  }
}

function bindTabSwitcher(el: SettingsElements): void {
  const pairs = [[el.tabBtnSettings, el.tabPanelSettings], [el.tabBtnActivity, el.tabPanelActivity]] as const;
  const selectTab = (index: number, focus: boolean) => {
    pairs.forEach(([tab, panel], i) => {
      const selected = i === index;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = selected ? 0 : -1;
      panel.hidden = !selected;
    });
    if (index === 1) setApiKeyVisible(el, false);
    const target = pairs[index];
    if (focus && target) target[0].focus();
  };
  selectTab(el.tabBtnActivity.getAttribute('aria-selected') === 'true' ? 1 : 0, false);
  pairs.forEach(([tab], idx) => {
    tab.addEventListener('click', () => selectTab(idx, false));
    tab.addEventListener('keydown', (ev) => {
      const keyMap: Record<string, number> = { ArrowLeft: (idx + 1) % 2, ArrowRight: (idx + 1) % 2, Home: 0, End: 1 };
      const nextIdx = keyMap[ev.key];
      if (nextIdx !== undefined) { ev.preventDefault(); selectTab(nextIdx, true); }
    });
  });
}

function showDeviceSavedBadge(ctx: SettingsCtx): void {
  if (ctx.savedBadgeTimer !== null) clearTimeout(ctx.savedBadgeTimer);
  ctx.el.deviceSavedBadge.hidden = false;
  ctx.savedBadgeTimer = setTimeout(() => { ctx.el.deviceSavedBadge.hidden = true; ctx.savedBadgeTimer = null; }, SAVED_BADGE_MS);
}

function commitDeviceLabel(ctx: SettingsCtx, revertIfEmpty: boolean): void {
  const { el } = ctx;
  const savedLabel = ctx.latestData?.device.deviceLabel ?? '';
  const trimmed = el.inputDeviceLabel.value.trim();
  if (!trimmed) { if (revertIfEmpty) el.inputDeviceLabel.value = savedLabel; return; }
  const seq = ++ctx.deviceLabelSeq;
  ctx.deviceLabelQueue = ctx.deviceLabelQueue
    .then(async () => {
      if (seq !== ctx.deviceLabelSeq) return;
      if (trimmed === (ctx.latestData?.device.deviceLabel ?? '')) return;
      const updated = await updateDeviceLabel(trimmed);
      if (ctx.latestData) ctx.latestData = { ...ctx.latestData, device: updated };
      if (seq !== ctx.deviceLabelSeq) return;
      if (document.activeElement !== el.inputDeviceLabel) el.inputDeviceLabel.value = updated.deviceLabel;
      showDeviceSavedBadge(ctx);
      await ctx.callbacks?.onReload();
    })
    .catch((err) => {
      if (seq === ctx.deviceLabelSeq) {
        ctx.callbacks?.onStatus(err instanceof Error ? err.message : 'Failed to save device label.', 'error');
      }
    });
}

function setApiKeyVisible(el: SettingsElements, visible: boolean): void {
  el.inputApiKey.type = visible ? 'text' : 'password';
  el.btnToggleKey.textContent = visible ? 'Hide' : 'Show';
  el.btnToggleKey.setAttribute('aria-pressed', visible ? 'true' : 'false');
  el.btnToggleKey.setAttribute('aria-label', visible ? 'Hide API key' : 'Show API key');
}

function bindDeviceAndGemini(ctx: SettingsCtx): void {
  const { el } = ctx;
  el.inputDeviceLabel.addEventListener('blur', () => commitDeviceLabel(ctx, true));
  el.inputDeviceLabel.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commitDeviceLabel(ctx, false); } });
  el.btnSyncNow.addEventListener('click', () => {
    el.btnSyncNow.disabled = true;
    void ctx.callbacks?.onSyncNow().finally(() => { el.btnSyncNow.disabled = false; });
  });
  el.btnToggleKey.addEventListener('click', () => setApiKeyVisible(el, el.inputApiKey.type === 'password'));
  el.inputApiKey.addEventListener('change', () => {
    const trimmed = el.inputApiKey.value.trim();
    if (!trimmed) setApiKeyVisible(el, false);
    runAction(ctx, () => saveSecrets({ geminiApiKey: trimmed }).then(() => undefined), 'Failed to save API key.');
  });
  el.btnVerifyModels.addEventListener('click', () => {
    const trimmed = el.inputApiKey.value.trim();
    if (!trimmed) { ctx.callbacks?.onStatus('Enter a Gemini API key first.', 'error'); el.inputApiKey.focus(); return; }
    el.btnVerifyModels.disabled = true;
    void saveSecrets({ geminiApiKey: trimmed }).then(() => ctx.callbacks?.onVerifyModels())
      .catch((e) => ctx.callbacks?.onStatus(e instanceof Error ? e.message : 'Model verification failed.', 'error'))
      .finally(() => { el.btnVerifyModels.disabled = false; });
  });
  el.btnClearKey.addEventListener('click', () => runAction(ctx, async () => {
    await Promise.all([clearGeminiApiKey(), clearModelCache()]);
    el.inputApiKey.value = ''; setApiKeyVisible(el, false);
    return 'Gemini API key cleared.';
  }, 'Failed to clear API key.', 'neutral'));
  el.selectModel.addEventListener('change', () => {
    const geminiModel = el.selectModel.value;
    if (geminiModel) runAction(ctx, async () => { await saveSecrets({ geminiModel }); return `Selected model ${geminiModel}.`; }, 'Failed to save selected model.');
  });
}

function bindCategoriesAndProtection(ctx: SettingsCtx): void {
  const { el } = ctx;
  el.btnAddCategory.addEventListener('click', () => openAddCategoryForm(ctx));
  el.btnResetDefaults.addEventListener('click', () => { el.resetConfirmBar.hidden = false; });
  el.btnResetCancel.addEventListener('click', () => { el.resetConfirmBar.hidden = true; });
  el.btnResetConfirm.addEventListener('click', () => {
    el.resetConfirmBar.hidden = true; ctx.editingCategoryKey = null;
    runAction(ctx, async () => {
      await mutateTaxonomy((t) => ({ ...t, categories: createDefaultTaxonomy(t.originDeviceId).categories }));
      return 'Categories reset to defaults.';
    }, 'Failed to reset categories.');
  });
  const patchProtected = (patch: Partial<TaxonomyEnvelope['protectedTabs']>) =>
    runAction(ctx, () => mutateTaxonomy((t) => ({ ...t, protectedTabs: { ...t.protectedTabs, ...patch } })), 'Failed to update protection settings.');
  el.chkIgnorePinned.addEventListener('change', () => patchProtected({ ignorePinned: el.chkIgnorePinned.checked }));
  el.chkIgnoreAudible.addEventListener('change', () => patchProtected({ ignoreAudible: el.chkIgnoreAudible.checked }));
  const addDomain = () => {
    const domain = el.inputProtectedDomain.value.trim().toLowerCase();
    el.inputProtectedDomain.value = '';
    if (!domain) return;
    runAction(ctx, () => mutateTaxonomy((t) => t.protectedTabs.protectedDomains.includes(domain)
      ? t : { ...t, protectedTabs: { ...t.protectedTabs, protectedDomains: [...t.protectedTabs.protectedDomains, domain] } }
    ), 'Failed to update protection settings.');
  };
  el.btnAddDomain.addEventListener('click', addDomain);
  el.inputProtectedDomain.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') addDomain(); });
  el.btnClearActivity.addEventListener('click', () => runAction(ctx, async () => { await clearActivityLog(); return 'Activity log cleared.'; }, 'Failed to clear activity log.', 'neutral'));
}

/** Creates the Settings & Activity controller bound to the Side Panel DOM. */
export function createSettingsController(): SettingsController {
  const ctx: SettingsCtx = {
    el: querySettingsElements(), latestData: null, callbacks: null,
    editingCategoryKey: null, addingCategory: false, savedBadgeTimer: null,
    deviceLabelSeq: 0, deviceLabelQueue: Promise.resolve(),
  };
  let bound = false;
  return {
    syncFromData(data: PanelData): void {
      ctx.latestData = data;
      if (document.activeElement !== ctx.el.inputDeviceLabel) ctx.el.inputDeviceLabel.value = data.device.deviceLabel;
      ctx.el.syncStatusLine.textContent = data.remoteDeviceCount > 0 ? `${data.remoteDeviceCount} synced` : '0 other devices';
      if (document.activeElement !== ctx.el.inputApiKey) {
        ctx.el.inputApiKey.value = data.secrets.geminiApiKey ?? ''; if (!ctx.el.inputApiKey.value) setApiKeyVisible(ctx.el, false);
      }
      renderModelSelect(ctx.el, data);
      ctx.el.categoriesCountBadge.textContent = `${data.taxonomy.categories.filter((c) => c.enabled).length} of ${data.taxonomy.categories.length}`;
      if (ctx.editingCategoryKey === null) renderCategoriesList(ctx, data);
      ctx.el.chkIgnorePinned.checked = data.taxonomy.protectedTabs.ignorePinned;
      ctx.el.chkIgnoreAudible.checked = data.taxonomy.protectedTabs.ignoreAudible;
      renderProtectedDomains(ctx, data.taxonomy.protectedTabs.protectedDomains);
      renderDomainRulesSection(ctx.el.domainRulesContainer, data.domainRules, data.taxonomy, {
        onPinRule: (domain, categoryKey) => ctx.callbacks?.onPinRule(domain, categoryKey),
        onRemoveRule: (domain) => ctx.callbacks?.onRemoveRule(domain),
        onClearLearned: () => ctx.callbacks?.onClearLearned(),
        wave6: ctx.callbacks?.wave6,
      }, data.wave6);
      renderActivity(ctx.el, data);
    },
    bind(callbacks: SettingsCallbacks): void {
      ctx.callbacks = callbacks;
      if (bound) return;
      bound = true;
      bindTabSwitcher(ctx.el); bindDeviceAndGemini(ctx); bindCategoriesAndProtection(ctx);
    },
    hideApiKey(): void {
      setApiKeyVisible(ctx.el, false);
    },
  };
}

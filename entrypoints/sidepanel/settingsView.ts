import { BOOKMARK_SAVED_ROOT_NAME, WAVE7_HIERARCHY, createDefaultTaxonomy } from '../../src/config/constants';
import { filterCachedModels } from '../../src/ai/geminiAdapter';
import type { CategoryEntry, TaxonomyEnvelope } from '../../src/models/types';
import { normalizeAiEngineMode, type AiEngineMode, type BuiltInAiStatusSnapshot } from '../../src/models/wave8Types';
import { clearActivityLog } from '../../src/storage/activityLog';
import { normalizeRuleDomain } from '../../src/storage/domainRuleStore';
import { clearGeminiApiKey, clearModelCache, mutateTaxonomy as storeMutateTaxonomy, saveSecrets } from '../../src/storage/localStore';
import { syncTaxonomyToCloud, updateDeviceLabel } from '../../src/storage/syncStore';
import { applyCategoryScopePatch, filterCategoriesByScope, isBookmarkCategoryEnabled, isTabCategoryEnabled, resolveCategoryKeyAlias } from '../../src/storage/taxonomyMigration';
import { createCloseXIcon } from '../../src/ui/icons';
import { slugifyCategoryKey } from '../../src/utils/urlUtils';
import { buildCategoryAccordionCard, type CategoryCardFormValues, type CategoryCardHandle } from './categoryCardView';
import { renderDomainRulesSection } from './domainRulesView';
import { createEl, formatActivityTime, formatRelativeTime, splitActivityMessage, type PanelData } from './panelState';
import type { ScopedRulesUiCallbacks } from './scopedRulesUi';
import { createSettingsAiEngineController, type SettingsAiEngineController } from './settingsAiEngine';
import { wireSettingsCategoryListDrag } from './treeDragDrop';

/** Callbacks invoked by the Settings & Activity view to notify the Side Panel shell. */
export interface SettingsCallbacks {
  onReload: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  onVerifyModels: () => Promise<void>;
  onReorderCategories: (orderedCategoryKeys: string[]) => void;
  onToggleCategoryScope?: (categoryKey: string, appliesToTabs: boolean, appliesToBookmarks: boolean) => void | boolean | Promise<void | boolean>;
  onPinRule: (domain: string, categoryKey: string) => void | Promise<boolean | void>;
  onRemoveRule: (domain: string) => void | Promise<boolean | void>;
  onClearLearned: () => void;
  onStatus: (msg: string, tone?: 'neutral' | 'success' | 'error') => void;
  onAiEngineModeChange?: (mode: AiEngineMode) => void | Promise<void>;
  onDownloadBuiltInAi?: () => void;
  onCancelBuiltInAiDownload?: () => void;
  wave6?: ScopedRulesUiCallbacks;
}

/** Public controller API for binding and refreshing the Settings & Activity view. */
export interface SettingsController {
  syncFromData(data: PanelData): void;
  bind(callbacks: SettingsCallbacks): void;
  hideApiKey(): void;
  openCategoryEditor(categoryKey: string): void;
  setBuiltInAiStatus?(snapshot: BuiltInAiStatusSnapshot): void;
  dispose?(): void;
}

function reqEl<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing settings element #${id}`);
  return el as T;
}

function querySettingsElements() {
  const b = <T extends HTMLElement = HTMLElement>(id: string) => reqEl<T>(id);
  return {
    tabBtnSettings: b<HTMLButtonElement>('tab-btn-settings'), tabBtnActivity: b<HTMLButtonElement>('tab-btn-activity'),
    tabPanelSettings: b('tab-panel-settings'), tabPanelActivity: b('tab-panel-activity'), inputDeviceLabel: b<HTMLInputElement>('input-device-label'),
    deviceSavedBadge: b('device-saved-badge'), syncStatusLine: b('sync-status-line'), btnSyncNow: b<HTMLButtonElement>('btn-sync-now'),
    sectionAiEngine: document.getElementById('section-ai-engine'), sectionGeminiApi: document.getElementById('section-gemini-api'), geminiHelperCopy: document.getElementById('gemini-helper-copy'),
    inputApiKey: b<HTMLInputElement>('input-api-key'), btnToggleKey: b<HTMLButtonElement>('btn-toggle-key'), btnVerifyModels: b<HTMLButtonElement>('btn-verify-models'),
    btnClearKey: b<HTMLButtonElement>('btn-clear-key'), selectModel: b<HTMLSelectElement>('select-model'), modelStatusLine: b('model-status-line'),
    categoriesCountBadge: b('categories-count-badge'), categoriesList: b('categories-list'), btnAddCategory: b<HTMLButtonElement>('btn-add-category'),
    btnResetDefaults: b<HTMLButtonElement>('btn-reset-defaults'), resetConfirmBar: b('reset-confirm-bar'), btnResetCancel: b<HTMLButtonElement>('btn-reset-cancel'),
    btnResetConfirm: b<HTMLButtonElement>('btn-reset-confirm'), chkIgnorePinned: b<HTMLInputElement>('chk-ignore-pinned'), chkIgnoreAudible: b<HTMLInputElement>('chk-ignore-audible'),
    inputProtectedDomain: b<HTMLInputElement>('input-protected-domain'), btnAddDomain: b<HTMLButtonElement>('btn-add-domain'), protectedDomainsList: b('protected-domains-list'),
    domainRulesContainer: b('domain-rules-container'), btnClearActivity: b<HTMLButtonElement>('btn-clear-activity'),
    activityDot: b('activity-dot'), activityState: b('activity-state'), activityList: b('activity-list'),
  };
}

type SettingsElements = ReturnType<typeof querySettingsElements>;
interface SettingsCtx {
  el: SettingsElements; latestData: PanelData | null; callbacks: SettingsCallbacks | null;
  editingCategoryKey: string | null; openCardHandle: CategoryCardHandle | null;
  newCardHandle: CategoryCardHandle | null; cardHandles: Map<string, CategoryCardHandle>;
  scopeToggleSeq: Map<string, number>;
  savedBadgeTimer: ReturnType<typeof setTimeout> | null; deviceLabelSeq: number; deviceLabelQueue: Promise<unknown>;
  aiEngineCtrl: SettingsAiEngineController | null; builtInSnapshot: BuiltInAiStatusSnapshot;
}

const splitCsv = (raw: string): string[] => raw.split(',').map((s) => s.trim()).filter((s, i, a) => s.length > 0 && a.indexOf(s) === i);
const MAX_CATEGORY_KEY_LEN = 40;
const SAVED_BADGE_MS = 1800;

function uniqueCategoryKey(label: string, existing: readonly CategoryEntry[]): string {
  const base = slugifyCategoryKey(label).slice(0, MAX_CATEGORY_KEY_LEN) || 'category';
  const taken = new Set(existing.map((c) => c.categoryKey));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`, candidate = `${base.slice(0, MAX_CATEGORY_KEY_LEN - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function runAction(ctx: SettingsCtx, task: () => Promise<string | void>, fallbackErr: string, tone: 'neutral' | 'success' = 'success'): void {
  void task().then(async (msg) => { if (msg) ctx.callbacks?.onStatus(msg, tone); await ctx.callbacks?.onReload(); })
    .catch((err) => ctx.callbacks?.onStatus(err instanceof Error ? err.message : fallbackErr, 'error'));
}

function runCardAction(
  ctx: SettingsCtx, handle: CategoryCardHandle | undefined, task: () => Promise<string | void>, fallbackErr: string, tone: 'neutral' | 'success' = 'success',
): void {
  handle?.setBusy(true);
  runAction(ctx, async () => { try { return await task(); } catch (err) { handle?.setBusy(false); throw err; } }, fallbackErr, tone);
}

async function mutateTaxonomy(mutator: (current: TaxonomyEnvelope) => TaxonomyEnvelope): Promise<void> {
  let changed = false;
  const saved = await storeMutateTaxonomy((current) => { const next = mutator(current); changed = next !== current; return next; });
  if (changed) { try { await syncTaxonomyToCloud(saved); } catch { /* local save succeeded */ } }
}

function mkBtn(cls: string, text: string, onClick: () => void): HTMLButtonElement {
  const btn = createEl('button', cls, text); btn.type = 'button'; btn.addEventListener('click', onClick); return btn;
}

function updateCategoriesBadge(ctx: SettingsCtx, categories: readonly CategoryEntry[]): void {
  const enabled = categories.filter((c) => isTabCategoryEnabled(c) || isBookmarkCategoryEnabled(c)).length;
  ctx.el.categoriesCountBadge.textContent = `${enabled} active`;
}

async function pinCategoryDomains(ctx: SettingsCtx, categoryKey: string, domains: readonly string[]): Promise<boolean> {
  const seen = new Set<string>();
  let allPinned = true;
  for (const raw of domains) {
    const norm = raw ? normalizeRuleDomain(raw) : null;
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    if ((await ctx.callbacks?.onPinRule(norm, categoryKey)) === false) allPinned = false;
  }
  return allPinned;
}

function saveCategoryChanges(ctx: SettingsCtx, editKey: string | null, values: CategoryCardFormValues, handle?: CategoryCardHandle): void {
  const folder = `Other Bookmarks/${BOOKMARK_SAVED_ROOT_NAME}/${values.label}`, excludeHints = splitCsv(values.negativeHints);
  const newTabs = values.appliesToTabs ?? true, newBookmarks = values.appliesToBookmarks ?? true, newEnabled = newTabs || newBookmarks;
  const capErr = `Live Tabs category cap (${WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP}) reached.`;
  if (!editKey && newTabs && ctx.latestData && filterCategoriesByScope(ctx.latestData.taxonomy.categories, 'tabs').length >= WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) {
    ctx.callbacks?.onStatus(capErr, 'error'); return;
  }
  runCardAction(ctx, handle, async () => {
    let createdKey = '', editedEnabled = true;
    await mutateTaxonomy((taxonomy) => {
      if (editKey) {
        const next = taxonomy.categories.map((c) => {
          if (c.categoryKey !== editKey) return c;
          const appliesToTabs = values.appliesToTabs ?? isTabCategoryEnabled(c);
          const appliesToBookmarks = values.appliesToBookmarks ?? isBookmarkCategoryEnabled(c);
          editedEnabled = appliesToTabs || appliesToBookmarks;
          return { ...c, label: values.label, color: values.color, description: values.description, excludeHints, bookmarkFolderPath: folder, appliesToTabs, appliesToBookmarks, enabled: editedEnabled };
        });
        const newlyLive = next.some((c, i) => isTabCategoryEnabled(c) && !isTabCategoryEnabled(taxonomy.categories[i]!));
        if (newlyLive && filterCategoriesByScope(next, 'tabs').length > WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) throw new Error(capErr);
        return { ...taxonomy, categories: next };
      }
      if (newTabs && filterCategoriesByScope(taxonomy.categories, 'tabs').length >= WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) throw new Error(capErr);
      createdKey = uniqueCategoryKey(values.label, taxonomy.categories);
      return { ...taxonomy, categories: [...taxonomy.categories, { categoryKey: createdKey, label: values.label, color: values.color, description: values.description, excludeHints, matchDomains: [], appliesToTabs: newTabs, appliesToBookmarks: newBookmarks, enabled: newEnabled, bookmarkFolderPath: folder, keywords: [], lastActiveAt: null }] };
    });
    let allPinned = true;
    if (editKey) {
      if (ctx.editingCategoryKey === editKey && ctx.openCardHandle === handle) { ctx.editingCategoryKey = null; ctx.openCardHandle = null; }
      if (editedEnabled && values.flushDomainInput) allPinned = await pinCategoryDomains(ctx, editKey, [values.flushDomainInput]);
    } else if (createdKey) {
      if (handle && ctx.newCardHandle === handle) { handle.rowEl.remove(); ctx.newCardHandle = null; }
      if (newEnabled) allPinned = await pinCategoryDomains(ctx, createdKey, [...values.pendingDomains, values.flushDomainInput]);
    }
    const verb = editKey ? 'Saved' : 'Added';
    if (!allPinned) { ctx.callbacks?.onStatus(`${verb} "${values.label}", but some domain rules could not be pinned.`, 'error'); return; }
    return `${verb} "${values.label}".`;
  }, 'Failed to save category.');
}

function deleteCategory(ctx: SettingsCtx, cat: CategoryEntry, handle?: CategoryCardHandle): void {
  if (ctx.latestData && ctx.latestData.taxonomy.categories.length <= 1) { ctx.callbacks?.onStatus('At least one category must remain.', 'error'); return; }
  const editKey = cat.categoryKey;
  runCardAction(ctx, handle, async () => {
    await mutateTaxonomy((t) => {
      if (t.categories.length <= 1) throw new Error('At least one category must remain.');
      return { ...t, categories: t.categories.filter((c) => c.categoryKey !== editKey) };
    });
    if (ctx.editingCategoryKey === editKey && ctx.openCardHandle === handle) { ctx.editingCategoryKey = null; ctx.openCardHandle = null; }
    return `Deleted "${cat.label}".`;
  }, 'Failed to delete category.', 'neutral');
}

function removeCategoryDomain(ctx: SettingsCtx, rawDomain: string, categoryKey: string): void {
  const norm = normalizeRuleDomain(rawDomain) ?? rawDomain.trim().toLowerCase();
  if (!norm) return;
  const canonKey = resolveCategoryKeyAlias(categoryKey).toLowerCase();
  const targetCat = ctx.latestData?.taxonomy.categories.find((c) => c.categoryKey === categoryKey);
  const hasLegacyMatch = Boolean(targetCat?.matchDomains?.some((d) => normalizeRuleDomain(d) === norm));
  const hasRule = Boolean((ctx.latestData?.domainRules?.rules ?? []).some((r) => {
    const sk = (r as { scopeKind?: unknown }).scopeKind;
    return r.pinned === true && (!sk || sk === 'host') && resolveCategoryKeyAlias(r.categoryKey).toLowerCase() === canonKey && normalizeRuleDomain(r.domain) === norm;
  }));
  void (async () => {
    if (hasLegacyMatch) await mutateTaxonomy((t) => ({ ...t, categories: t.categories.map((c) => (c.categoryKey !== categoryKey ? c : { ...c, matchDomains: c.matchDomains.filter((d) => normalizeRuleDomain(d) !== norm) })) }));
    if (hasRule) {
      const removed = await ctx.callbacks?.onRemoveRule(norm);
      if (removed === false && hasLegacyMatch) await ctx.callbacks?.onReload();
    } else if (hasLegacyMatch) await ctx.callbacks?.onReload();
  })().catch((err) => ctx.callbacks?.onStatus(err instanceof Error ? err.message : 'Failed to remove domain.', 'error'));
}

function rollbackCategoryScope(ctx: SettingsCtx, categoryKey: string): void {
  const prevCat = ctx.latestData?.taxonomy.categories.find((c) => c.categoryKey === categoryKey), handle = ctx.cardHandles.get(categoryKey);
  if (prevCat && handle) handle.syncScopes(prevCat); else if (ctx.latestData) renderCategoriesList(ctx, ctx.latestData);
}

function mutateScopedCategories(ctx: SettingsCtx, mapper: (c: CategoryEntry) => CategoryEntry, fallbackErr: string, rollbackKey?: string, seq?: number): void {
  runAction(ctx, async () => {
    try {
      await mutateTaxonomy((t) => {
        const next = t.categories.map(mapper);
        const newlyLive = next.some((c, i) => isTabCategoryEnabled(c) && !isTabCategoryEnabled(t.categories[i]!));
        if (newlyLive && filterCategoriesByScope(next, 'tabs').length > WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) throw new Error(`Live Tabs category cap (${WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP}) reached.`);
        return { ...t, categories: next };
      });
    } catch (err) {
      if (rollbackKey) {
        if (seq === undefined || ctx.scopeToggleSeq.get(rollbackKey) === seq) rollbackCategoryScope(ctx, rollbackKey);
      } else if (ctx.latestData) renderCategoriesList(ctx, ctx.latestData);
      throw err;
    }
  }, fallbackErr);
}

function handleCardScopeToggle(ctx: SettingsCtx, key: string, appliesToTabs: boolean, appliesToBookmarks: boolean): void {
  const seq = (ctx.scopeToggleSeq.get(key) ?? 0) + 1;
  ctx.scopeToggleSeq.set(key, seq);
  const maybeRollback = () => { if (ctx.scopeToggleSeq.get(key) === seq) rollbackCategoryScope(ctx, key); };
  if (ctx.callbacks?.onToggleCategoryScope) {
    const res = ctx.callbacks.onToggleCategoryScope(key, appliesToTabs, appliesToBookmarks);
    if (res === false) maybeRollback();
    else if (typeof res === 'object' && res !== null) void Promise.resolve(res).then((ok) => { if (ok === false) maybeRollback(); }, maybeRollback);
    return;
  }
  mutateScopedCategories(ctx, (c) => (c.categoryKey === key ? applyCategoryScopePatch(c, appliesToTabs, appliesToBookmarks) : c), 'Failed to update category scope.', key, seq);
}

function renderCategoriesList(ctx: SettingsCtx, data: PanelData): void {
  const { categories } = data.taxonomy, rules = data.domainRules?.rules ?? [];
  updateCategoriesBadge(ctx, categories); ctx.cardHandles.clear(); ctx.openCardHandle = null; ctx.el.categoriesList.replaceChildren();
  for (const cat of categories) {
    const expanded = ctx.editingCategoryKey === cat.categoryKey;
    const handle = buildCategoryAccordionCard({
      category: cat, rules, expanded, canDelete: categories.length > 1,
      onToggleExpand: (key, isExpanded) => {
        if (!isExpanded) { if (ctx.editingCategoryKey === key) { ctx.editingCategoryKey = null; ctx.openCardHandle = null; } return; }
        const switchCards = (ctx.editingCategoryKey !== null && ctx.editingCategoryKey !== key) || ctx.newCardHandle !== null;
        ctx.editingCategoryKey = key;
        if (switchCards && ctx.latestData) { ctx.newCardHandle?.rowEl.remove(); ctx.newCardHandle = null; renderCategoriesList(ctx, ctx.latestData); return; }
        ctx.openCardHandle = ctx.cardHandles.get(key) ?? null;
      },
      onToggleScope: (key, t, b) => handleCardScopeToggle(ctx, key, t, b), onPinDomain: (d, k) => { void ctx.callbacks?.onPinRule(d, k); },
      onRemoveDomain: (d, k) => removeCategoryDomain(ctx, d, k), onRemoveLearnedRule: (d) => { void ctx.callbacks?.onRemoveRule(d); },
      onError: (msg) => ctx.callbacks?.onStatus(msg, 'error'),
      onCancel: () => { if (ctx.editingCategoryKey === cat.categoryKey) { ctx.editingCategoryKey = null; ctx.openCardHandle = null; } },
      onSave: (values) => saveCategoryChanges(ctx, cat.categoryKey, values, handle), onDelete: () => deleteCategory(ctx, cat, handle),
    });
    ctx.cardHandles.set(cat.categoryKey, handle); if (expanded) ctx.openCardHandle = handle; ctx.el.categoriesList.appendChild(handle.rowEl);
  }
  wireSettingsCategoryListDrag(ctx.el.categoriesList, (orderedKeys) => ctx.callbacks?.onReorderCategories(orderedKeys));
}

function syncMountedCards(ctx: SettingsCtx, data: PanelData): void {
  const rules = data.domainRules?.rules ?? [];
  for (const cat of data.taxonomy.categories) {
    const handle = ctx.cardHandles.get(cat.categoryKey);
    if (handle) { handle.syncRules(cat, rules); handle.syncScopes(cat); }
  }
}

function syncCategoriesFromData(ctx: SettingsCtx, data: PanelData): void {
  updateCategoriesBadge(ctx, data.taxonomy.categories);
  if (ctx.editingCategoryKey !== null) {
    const updatedCat = data.taxonomy.categories.find((c) => c.categoryKey === ctx.editingCategoryKey);
    if (!updatedCat) { ctx.editingCategoryKey = null; ctx.openCardHandle = null; renderCategoriesList(ctx, data); return; }
    syncMountedCards(ctx, data);
    if (ctx.openCardHandle && ctx.cardHandles.get(updatedCat.categoryKey) !== ctx.openCardHandle) {
      ctx.openCardHandle.syncRules(updatedCat, data.domainRules?.rules ?? []); ctx.openCardHandle.syncScopes(updatedCat);
    }
    return;
  }
  if (ctx.newCardHandle !== null) { syncMountedCards(ctx, data); return; }
  renderCategoriesList(ctx, data);
}

function openAddCategoryCard(ctx: SettingsCtx): void {
  if (ctx.newCardHandle) { ctx.newCardHandle.focusName(); return; }
  if (ctx.editingCategoryKey !== null) { ctx.editingCategoryKey = null; ctx.openCardHandle = null; if (ctx.latestData) renderCategoriesList(ctx, ctx.latestData); }
  const draftCat: CategoryEntry = { categoryKey: '', label: '', enabled: true, description: '', excludeHints: [], color: 'blue', bookmarkFolderPath: '', matchDomains: [], keywords: [], lastActiveAt: null, appliesToTabs: true, appliesToBookmarks: true };
  const handle = buildCategoryAccordionCard({
    category: draftCat, rules: [], expanded: true, isNew: true, canDelete: false,
    onError: (msg) => ctx.callbacks?.onStatus(msg, 'error'),
    onCancel: () => { handle.rowEl.remove(); ctx.newCardHandle = null; },
    onSave: (values) => saveCategoryChanges(ctx, null, values, handle),
  });
  ctx.newCardHandle = handle; ctx.el.categoriesList.appendChild(handle.rowEl); handle.focusName();
}

const MODEL_TIERS: ReadonlyArray<readonly [RegExp, string]> = [[/helium/i, 'Fastest (Minimal)'], [/hydrogen/i, 'Fast (Low)'], [/carbon/i, 'Balanced (Low)'], [/neon/i, 'Deep (Low)']];

function formatModelOptionLabel(id: string, displayName?: string): string {
  const trimmed = displayName?.trim() ?? '';
  const name = trimmed && !trimmed.startsWith('models/') && (/\s/.test(trimmed) || /[A-Z]/.test(trimmed)) ? trimmed : id;
  return `${name} · ${MODEL_TIERS.find(([re]) => re.test(id))?.[1] ?? 'Low'}`;
}

function renderModelSelect(el: SettingsElements, data: PanelData): void {
  const cached = data.modelCache ? filterCachedModels(data.modelCache.models) : [];
  const selected = data.secrets.geminiModel?.trim() ?? '';
  el.selectModel.replaceChildren();
  const appendOpt = (id: string, text: string) => { const opt = createEl('option', undefined, text); opt.value = id; el.selectModel.appendChild(opt); };
  if (cached.length > 0) {
    for (const m of cached) appendOpt(m.id, formatModelOptionLabel(m.id, m.displayName));
    if (selected && !cached.some((m) => m.id === selected)) appendOpt(selected, formatModelOptionLabel(selected));
    el.selectModel.value = selected || (cached[0]?.id ?? ''); el.selectModel.disabled = false;
  } else if (selected) { appendOpt(selected, formatModelOptionLabel(selected)); el.selectModel.value = selected; el.selectModel.disabled = false; }
  else { appendOpt('', 'Verify API key to load Gemini 4 models'); el.selectModel.disabled = true; }
  el.modelStatusLine.textContent = !data.secrets.geminiApiKey ? 'Local rules' : cached.length > 0 ? `${cached.length} verified` : 'Click Verify';
}

function renderProtectedDomains(ctx: SettingsCtx, domains: readonly string[]): void {
  ctx.el.protectedDomainsList.replaceChildren();
  for (const domain of domains) {
    const li = createEl('li');
    const btn = mkBtn('icon-btn', '', () => runAction(ctx, () => mutateTaxonomy((t) => ({ ...t, protectedTabs: { ...t.protectedTabs, protectedDomains: t.protectedTabs.protectedDomains.filter((d) => d !== domain) } })), 'Failed to remove protected domain.'));
    btn.style.cssText = 'width:18px;height:18px;flex:0 0 18px;'; btn.setAttribute('aria-label', `Remove ${domain}`); btn.appendChild(createCloseXIcon());
    li.append(createEl('span', undefined, domain), btn); ctx.el.protectedDomainsList.appendChild(li);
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
    const topRow = createEl('div', 'activity-row-top'), ageSpan = createEl('span', 'activity-age', formatRelativeTime(entry.at));
    ageSpan.title = formatActivityTime(entry.at) || entry.at; topRow.append(createEl('span', 'activity-summary', summary), ageSpan); li.appendChild(topRow);
    if (detail) li.appendChild(createEl('div', 'activity-detail', detail));
    el.activityList.appendChild(li);
  }
}

function selectSettingsTab(el: SettingsElements, index: number, focus: boolean): void {
  const pairs = [[el.tabBtnSettings, el.tabPanelSettings], [el.tabBtnActivity, el.tabPanelActivity]] as const;
  pairs.forEach(([tab, panel], i) => {
    const selected = i === index;
    tab.setAttribute('aria-selected', selected ? 'true' : 'false'); tab.tabIndex = selected ? 0 : -1; panel.hidden = !selected;
  });
  if (index === 1) setApiKeyVisible(el, false);
  const target = pairs[index]; if (focus && target) target[0].focus();
}

function bindTabSwitcher(el: SettingsElements): void {
  selectSettingsTab(el, el.tabBtnActivity.getAttribute('aria-selected') === 'true' ? 1 : 0, false);
  ([el.tabBtnSettings, el.tabBtnActivity] as const).forEach((tab, idx) => {
    tab.addEventListener('click', () => selectSettingsTab(el, idx, false));
    tab.addEventListener('keydown', (ev) => {
      const nextIdx = ({ ArrowLeft: (idx + 1) % 2, ArrowRight: (idx + 1) % 2, Home: 0, End: 1 } as Record<string, number>)[ev.key];
      if (nextIdx !== undefined) { ev.preventDefault(); selectSettingsTab(el, nextIdx, true); }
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
  const savedLabel = ctx.latestData?.device.deviceLabel ?? '', trimmed = el.inputDeviceLabel.value.trim();
  if (!trimmed) { if (revertIfEmpty) el.inputDeviceLabel.value = savedLabel; return; }
  const seq = ++ctx.deviceLabelSeq;
  ctx.deviceLabelQueue = ctx.deviceLabelQueue.then(async () => {
    if (seq !== ctx.deviceLabelSeq || trimmed === (ctx.latestData?.device.deviceLabel ?? '')) return;
    const updated = await updateDeviceLabel(trimmed);
    if (ctx.latestData) ctx.latestData = { ...ctx.latestData, device: updated };
    if (seq !== ctx.deviceLabelSeq) return;
    if (document.activeElement !== el.inputDeviceLabel) el.inputDeviceLabel.value = updated.deviceLabel;
    showDeviceSavedBadge(ctx); await ctx.callbacks?.onReload();
  }).catch((err) => { if (seq === ctx.deviceLabelSeq) ctx.callbacks?.onStatus(err instanceof Error ? err.message : 'Failed to save device label.', 'error'); });
}

function setApiKeyVisible(el: SettingsElements, visible: boolean): void {
  el.inputApiKey.type = visible ? 'text' : 'password'; el.btnToggleKey.textContent = visible ? 'Hide' : 'Show';
  el.btnToggleKey.setAttribute('aria-pressed', visible ? 'true' : 'false');
  el.btnToggleKey.setAttribute('aria-label', visible ? 'Hide API key' : 'Show API key');
}

function bindDeviceAndGemini(ctx: SettingsCtx): void {
  const { el } = ctx;
  el.inputDeviceLabel.addEventListener('blur', () => commitDeviceLabel(ctx, true));
  el.inputDeviceLabel.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commitDeviceLabel(ctx, false); } });
  el.btnSyncNow.addEventListener('click', () => { el.btnSyncNow.disabled = true; void ctx.callbacks?.onSyncNow().finally(() => { el.btnSyncNow.disabled = false; }); });
  el.btnToggleKey.addEventListener('click', () => setApiKeyVisible(el, el.inputApiKey.type === 'password'));
  el.inputApiKey.addEventListener('change', () => {
    const trimmed = el.inputApiKey.value.trim(); if (!trimmed) setApiKeyVisible(el, false);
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
  el.btnClearKey.addEventListener('click', () => runAction(ctx, async () => { await Promise.all([clearGeminiApiKey(), clearModelCache()]); el.inputApiKey.value = ''; setApiKeyVisible(el, false); return 'Gemini API key cleared.'; }, 'Failed to clear API key.', 'neutral'));
  el.selectModel.addEventListener('change', () => { const geminiModel = el.selectModel.value; if (geminiModel) runAction(ctx, async () => { await saveSecrets({ geminiModel }); return `Selected model ${geminiModel}.`; }, 'Failed to save selected model.'); });
}

function bindCategoriesAndProtection(ctx: SettingsCtx): void {
  const { el } = ctx;
  el.btnAddCategory.addEventListener('click', () => openAddCategoryCard(ctx));
  el.btnResetDefaults.addEventListener('click', () => { el.resetConfirmBar.hidden = false; });
  el.btnResetCancel.addEventListener('click', () => { el.resetConfirmBar.hidden = true; });
  el.btnResetConfirm.addEventListener('click', () => {
    el.resetConfirmBar.hidden = true; ctx.editingCategoryKey = null; ctx.openCardHandle = null; ctx.newCardHandle?.rowEl.remove(); ctx.newCardHandle = null;
    runAction(ctx, async () => { await mutateTaxonomy((t) => ({ ...t, categories: createDefaultTaxonomy(t.originDeviceId).categories })); return 'Categories reset to defaults.'; }, 'Failed to reset categories.');
  });
  const patchProtected = (patch: Partial<TaxonomyEnvelope['protectedTabs']>) => runAction(ctx, () => mutateTaxonomy((t) => ({ ...t, protectedTabs: { ...t.protectedTabs, ...patch } })), 'Failed to update protection settings.');
  el.chkIgnorePinned.addEventListener('change', () => patchProtected({ ignorePinned: el.chkIgnorePinned.checked }));
  el.chkIgnoreAudible.addEventListener('change', () => patchProtected({ ignoreAudible: el.chkIgnoreAudible.checked }));
  const addDomain = () => {
    const domain = el.inputProtectedDomain.value.trim().toLowerCase(); el.inputProtectedDomain.value = '';
    if (domain) runAction(ctx, () => mutateTaxonomy((t) => (t.protectedTabs.protectedDomains.includes(domain) ? t : { ...t, protectedTabs: { ...t.protectedTabs, protectedDomains: [...t.protectedTabs.protectedDomains, domain] } })), 'Failed to update protection settings.');
  };
  el.btnAddDomain.addEventListener('click', addDomain); el.inputProtectedDomain.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') addDomain(); });
  el.btnClearActivity.addEventListener('click', () => runAction(ctx, async () => { await clearActivityLog(); return 'Activity log cleared.'; }, 'Failed to clear activity log.', 'neutral'));
}

function openCategoryEditor(ctx: SettingsCtx, categoryKey: string): void {
  selectSettingsTab(ctx.el, 0, false);
  if (ctx.newCardHandle) { ctx.newCardHandle.rowEl.remove(); ctx.newCardHandle = null; }
  const cats = ctx.latestData?.taxonomy.categories;
  const alias = resolveCategoryKeyAlias(categoryKey);
  const targetKey = cats && !cats.some((c) => c.categoryKey === categoryKey) && cats.some((c) => c.categoryKey === alias) ? alias : categoryKey;
  ctx.editingCategoryKey = cats && !cats.some((c) => c.categoryKey === targetKey) ? null : targetKey;
  if (ctx.latestData) renderCategoriesList(ctx, ctx.latestData);
  const handle = ctx.cardHandles.get(targetKey);
  const cardEl = handle?.rowEl ?? Array.from(ctx.el.categoriesList.querySelectorAll<HTMLElement>('[data-category-key]')).find((n) => n.getAttribute('data-category-key') === targetKey);
  cardEl?.scrollIntoView?.({ block: 'nearest' });
  if (handle) handle.focusName();
  else cardEl?.querySelector<HTMLInputElement>('input')?.focus();
}

function mountAiEngineCtrl(ctx: SettingsCtx): SettingsAiEngineController | null {
  const { sectionAiEngine, sectionGeminiApi, geminiHelperCopy } = ctx.el;
  if (!sectionAiEngine || !sectionGeminiApi || !geminiHelperCopy) return null;
  return createSettingsAiEngineController(
    { container: sectionAiEngine, geminiSection: sectionGeminiApi, geminiHelperCopy },
    {
      onModeChange: (mode) => ctx.callbacks?.onAiEngineModeChange?.(mode),
      onDownload: () => ctx.callbacks?.onDownloadBuiltInAi?.(),
      onCancelDownload: () => ctx.callbacks?.onCancelBuiltInAiDownload?.(),
      onHideApiKey: () => setApiKeyVisible(ctx.el, false),
    },
  );
}

/** Creates the Settings & Activity controller bound to the Side Panel DOM. */
export function createSettingsController(): SettingsController {
  const ctx: SettingsCtx = { el: querySettingsElements(), latestData: null, callbacks: null, editingCategoryKey: null, openCardHandle: null, newCardHandle: null, cardHandles: new Map(), scopeToggleSeq: new Map(), savedBadgeTimer: null, deviceLabelSeq: 0, deviceLabelQueue: Promise.resolve(), aiEngineCtrl: null, builtInSnapshot: { availability: 'unavailable', progressPct: null, downloading: false } };
  ctx.aiEngineCtrl = mountAiEngineCtrl(ctx);
  let bound = false;
  return {
    syncFromData(data: PanelData): void {
      ctx.latestData = data;
      ctx.aiEngineCtrl?.render(normalizeAiEngineMode(data.preferences?.aiEngineMode), ctx.builtInSnapshot);
      if (document.activeElement !== ctx.el.inputDeviceLabel) ctx.el.inputDeviceLabel.value = data.device.deviceLabel;
      ctx.el.syncStatusLine.textContent = data.remoteDeviceCount > 0 ? `${data.remoteDeviceCount} synced` : '0 other devices';
      if (document.activeElement !== ctx.el.inputApiKey) { ctx.el.inputApiKey.value = data.secrets.geminiApiKey ?? ''; if (!ctx.el.inputApiKey.value) setApiKeyVisible(ctx.el, false); }
      renderModelSelect(ctx.el, data); syncCategoriesFromData(ctx, data);
      ctx.el.chkIgnorePinned.checked = data.taxonomy.protectedTabs.ignorePinned; ctx.el.chkIgnoreAudible.checked = data.taxonomy.protectedTabs.ignoreAudible;
      renderProtectedDomains(ctx, data.taxonomy.protectedTabs.protectedDomains);
      renderDomainRulesSection(ctx.el.domainRulesContainer, data.domainRules, data.taxonomy, { onPinRule: (d, k) => ctx.callbacks?.onPinRule(d, k), onRemoveRule: (d) => ctx.callbacks?.onRemoveRule(d), onClearLearned: () => ctx.callbacks?.onClearLearned(), wave6: ctx.callbacks?.wave6 }, data.wave6);
      renderActivity(ctx.el, data);
    },
    bind(callbacks: SettingsCallbacks): void { ctx.callbacks = callbacks; if (bound) return; bound = true; bindTabSwitcher(ctx.el); bindDeviceAndGemini(ctx); bindCategoriesAndProtection(ctx); },
    hideApiKey(): void { setApiKeyVisible(ctx.el, false); },
    openCategoryEditor(categoryKey: string): void { openCategoryEditor(ctx, categoryKey); },
    setBuiltInAiStatus(snapshot: BuiltInAiStatusSnapshot): void {
      ctx.builtInSnapshot = snapshot;
      ctx.aiEngineCtrl?.render(normalizeAiEngineMode(ctx.latestData?.preferences?.aiEngineMode), ctx.builtInSnapshot);
    },
    dispose(): void {
      if (ctx.savedBadgeTimer !== null) { clearTimeout(ctx.savedBadgeTimer); ctx.savedBadgeTimer = null; }
      ctx.aiEngineCtrl?.dispose();
      ctx.aiEngineCtrl = null;
    },
  };
}

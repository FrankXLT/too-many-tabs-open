/**
 * Pure DOM renderer for Settings -> Domain Rules (pinned & learned site rules).
 */
import { DOMAIN_RULES_MAX } from '../../src/config/constants';
import type {
  CategoryEntry, ScopedRule, TabGroupColor, TaxonomyEnvelope, Wave6SettingsSnapshot,
} from '../../src/models/types';
import type { DomainRule, DomainRulesSummary } from '../../src/models/wave3Types';
import { filterCategoriesByScope } from '../../src/storage/taxonomyMigration';
import { createCloseXIcon } from '../../src/ui/icons';
import { createEl } from './panelState';
import {
  buildCustomHubsDetails, buildLearnDragsToggleRow, buildScopedAddControls,
  createScopedRuleRow, type ScopedRulesUiCallbacks,
} from './scopedRulesUi';

const TOP_LEARNED_LIMIT = 15;
const FORM_READY_ATTR = '1';

/** UI interaction callbacks for pinning, removing, and clearing domain rules. */
export interface DomainRulesCallbacks {
  onPinRule: (domain: string, categoryKey: string) => void | Promise<boolean | void>;
  onRemoveRule: (domain: string) => void | Promise<boolean | void>;
  onClearLearned: () => void;
  wave6?: ScopedRulesUiCallbacks;
}

const callbackStore = new WeakMap<HTMLElement, DomainRulesCallbacks>();
const formStateStore = new WeakMap<HTMLFormElement, { syncCustomHubs: (hubs: readonly string[]) => void }>();

function buildCategoryMap(taxonomy: TaxonomyEnvelope | null): Map<string, CategoryEntry> {
  return new Map((taxonomy?.categories ?? []).map((cat) => [cat.categoryKey, cat]));
}

function createCategoryDot(color: TabGroupColor | undefined): HTMLSpanElement {
  const dot = createEl('span', 'swatch-dot');
  dot.dataset.groupColor = color ?? 'grey';
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

function createRuleRow(
  rule: DomainRule, catMap: Map<string, CategoryEntry>, onRemove: (domain: string) => void, showHitCount: boolean,
): HTMLLIElement {
  const cat = catMap.get(rule.categoryKey);
  const li = createEl('li', showHitCount ? 'rule-row rule-row-learned' : 'rule-row');
  const domainEl = createEl('span', 'rule-domain', rule.domain);
  domainEl.title = rule.domain;
  li.append(createCategoryDot(cat?.color), domainEl, createEl('span', 'rule-cat-label', cat?.label ?? rule.categoryKey));
  if (showHitCount) {
    const hitsEl = createEl('span', 'count-pill rule-hit-count', `${rule.hitCount}×`);
    hitsEl.title = `${rule.hitCount} learned matches`;
    li.appendChild(hitsEl);
  }
  const btn = createEl('button', 'tab-close-btn rule-remove-btn');
  btn.type = 'button';
  btn.title = `Remove rule for ${rule.domain}`;
  btn.setAttribute('aria-label', `Remove rule for ${rule.domain}`);
  btn.appendChild(createCloseXIcon());
  btn.addEventListener('click', () => onRemove(rule.domain));
  li.appendChild(btn);
  return li;
}

function ensureContainerSlots(container: HTMLElement, initialCustomHubs: readonly string[]): {
  summaryRow: HTMLElement;
  addForm: HTMLFormElement;
  customHubsSlot: HTMLElement;
  learnDragsSlot: HTMLElement;
  pinnedBlock: HTMLElement;
  learnedDetails: HTMLDetailsElement;
} {
  const existingForm = container.querySelector<HTMLFormElement>(':scope > form.rules-add-row');
  if (existingForm?.dataset.rulesFormReady === FORM_READY_ATTR) {
    const summaryRow = container.querySelector<HTMLElement>(':scope > .rules-summary-row');
    const customHubsSlot = container.querySelector<HTMLElement>(':scope > .rules-custom-hubs-slot');
    const learnDragsSlot = container.querySelector<HTMLElement>(':scope > .rules-learn-drags-slot');
    const pinnedBlock = container.querySelector<HTMLElement>(':scope > .rules-pinned-block');
    const learnedDetails = container.querySelector<HTMLDetailsElement>(':scope > details.rules-learned-details');
    if (summaryRow && customHubsSlot && learnDragsSlot && pinnedBlock && learnedDetails) {
      return { summaryRow, addForm: existingForm, customHubsSlot, learnDragsSlot, pinnedBlock, learnedDetails };
    }
  }
  container.replaceChildren();
  const summaryRow = createEl('div', 'rules-summary-row');
  const addForm = buildAddRuleForm(container, initialCustomHubs);
  const customHubsSlot = createEl('div', 'rules-custom-hubs-slot');
  customHubsSlot.hidden = true;
  const learnDragsSlot = createEl('div', 'rules-learn-drags-slot');
  learnDragsSlot.hidden = true;
  const pinnedBlock = createEl('div', 'rules-pinned-block');
  const learnedDetails = createEl('details', 'rules-learned-details');
  container.append(summaryRow, addForm, customHubsSlot, learnDragsSlot, pinnedBlock, learnedDetails);
  return { summaryRow, addForm, customHubsSlot, learnDragsSlot, pinnedBlock, learnedDetails };
}

function buildAddRuleForm(container: HTMLElement, initialCustomHubs: readonly string[]): HTMLFormElement {
  const form = createEl('form', 'rules-add-row');
  form.dataset.rulesFormReady = FORM_READY_ATTR;
  const domainInput = createEl('input', 'text-input rules-domain-input');
  domainInput.type = 'text';
  domainInput.placeholder = 'domain.com';
  domainInput.setAttribute('aria-label', 'Domain to always open in category');

  const customHubsRef = [...initialCustomHubs];
  const scopedControls = buildScopedAddControls(domainInput, customHubsRef);
  formStateStore.set(form, {
    syncCustomHubs: (hubs) => {
      customHubsRef.splice(0, customHubsRef.length, ...hubs);
      scopedControls.updateHint();
    },
  });

  const catSelect = createEl('select', 'select-input rules-cat-select');
  catSelect.setAttribute('aria-label', 'Target category');
  const pinBtn = createEl('button', 'btn-pill btn-pill-sm', 'Pin');
  pinBtn.type = 'submit';

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const domain = domainInput.value.trim();
    const catKey = catSelect.value;
    if (!domain) { domainInput.focus(); return; }
    if (!catKey) { catSelect.focus(); return; }
    const cb = callbackStore.get(container);
    const scope = scopedControls.getSelectedScope();
    if (scope && cb?.wave6) {
      cb.wave6.onPinScopedRule(scope.hubHost, scope.scopeKind, scope.scopeValue, catKey);
    } else {
      void cb?.onPinRule(domain, catKey);
    }
    scopedControls.reset();
    domainInput.value = '';
  });
  form.append(domainInput, scopedControls.container, catSelect, pinBtn);
  return form;
}

function syncAddRuleSelect(addForm: HTMLFormElement, enabledCategories: CategoryEntry[]): void {
  const catSelect = addForm.querySelector<HTMLSelectElement>('select.rules-cat-select');
  const pinBtn = addForm.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!catSelect) return;

  const signature = enabledCategories.map((c) => `${c.categoryKey}:${c.label}`).join('\0');
  if (catSelect.dataset.catSignature !== signature) {
    const previousValue = catSelect.value;
    catSelect.replaceChildren();
    if (enabledCategories.length === 0) {
      const opt = createEl('option', undefined, 'No enabled categories');
      opt.value = '';
      catSelect.appendChild(opt);
    } else {
      for (const cat of enabledCategories) {
        const opt = createEl('option', undefined, cat.label);
        opt.value = cat.categoryKey;
        catSelect.appendChild(opt);
      }
      if (enabledCategories.some((c) => c.categoryKey === previousValue)) catSelect.value = previousValue;
    }
    catSelect.dataset.catSignature = signature;
  }
  const noCats = enabledCategories.length === 0;
  catSelect.disabled = noCats;
  if (pinBtn) pinBtn.disabled = noCats;
}

function renderSummaryRow(
  summaryRow: HTMLElement, summary: DomainRulesSummary | null, onClearLearned: () => void,
): void {
  const pinnedCount = summary?.pinnedCount ?? 0;
  const learnedCount = summary?.learnedCount ?? 0;
  const maxRules = summary?.maxRules || DOMAIN_RULES_MAX;
  const kb = ((summary?.totalSyncBytes ?? 0) / 1024).toFixed(1);
  const statsText = `${pinnedCount} pinned · ${learnedCount}/${maxRules} learned · ${kb} KB`;
  const clearBtn = createEl('button', 'btn-text', 'Clear learned');
  clearBtn.type = 'button';
  clearBtn.disabled = learnedCount === 0;
  clearBtn.addEventListener('click', onClearLearned);
  summaryRow.replaceChildren(createEl('span', 'rules-summary-text', statsText), clearBtn);
}

type LearnRefs = { row: HTMLElement; input: HTMLInputElement | null; meta: HTMLElement | null; count: HTMLElement | null; clear: HTMLButtonElement | null };
type HubsRefs = { details: HTMLDetailsElement; summary: HTMLElement | null; list: HTMLUListElement | null; form: HTMLFormElement | null; input: HTMLInputElement | null };
type Wave6SlotRefs = { cbRef: { current: ScopedRulesUiCallbacks | undefined }; cbProxy: ScopedRulesUiCallbacks; learn?: LearnRefs; hubs?: HubsRefs };
const wave6SlotsStore = new WeakMap<HTMLElement, Wave6SlotRefs>();

function syncLearnDragsSlot(slot: HTMLElement, refs: Wave6SlotRefs, snap: Wave6SettingsSnapshot): void {
  if (!refs.learn || refs.learn.row.parentElement !== slot) {
    const row = buildLearnDragsToggleRow(snap.learnFromDrags, snap.pendingDragCount, refs.cbProxy);
    refs.learn = { row, input: row.querySelector('input.learn-drags-switch'), meta: row.querySelector('.learn-drags-meta'), count: row.querySelector('.learn-drags-pending-count'), clear: row.querySelector('button.learn-drags-clear') };
    slot.replaceChildren(row);
    return;
  }
  const { input, meta, count, clear } = refs.learn;
  if (input) { if (input.checked !== snap.learnFromDrags) input.checked = snap.learnFromDrags; if (input.getAttribute('aria-checked') !== String(snap.learnFromDrags)) input.setAttribute('aria-checked', String(snap.learnFromDrags)); }
  const hasPending = snap.pendingDragCount > 0;
  const text = hasPending ? `${snap.pendingDragCount} pending` : '';
  if (meta) meta.hidden = !hasPending;
  if (count && count.textContent !== text) count.textContent = text;
  if (clear) { clear.disabled = !hasPending; clear.hidden = !hasPending; }
}

function syncCustomHubsSlot(slot: HTMLElement, refs: Wave6SlotRefs, snap: Wave6SettingsSnapshot): void {
  const sig = snap.customChameleonHubs.join('\0');
  if (!refs.hubs || refs.hubs.details.parentElement !== slot || !refs.hubs.form || !refs.hubs.input) {
    const built = buildCustomHubsDetails(snap.customChameleonHubs, refs.cbProxy);
    const list = built.querySelector<HTMLUListElement>('ul.custom-hubs-list');
    if (list) list.dataset.hubsSig = sig;
    if (built instanceof HTMLDetailsElement) refs.hubs = { details: built, summary: built.querySelector('summary.custom-hubs-summary'), list, form: built.querySelector('form.custom-hub-form'), input: built.querySelector('input.custom-hub-input') };
    slot.replaceChildren(built);
    return;
  }
  const summaryText = `Custom Multi-Topic Sites (${snap.customChameleonHubs.length})`;
  if (refs.hubs.summary && refs.hubs.summary.textContent !== summaryText) refs.hubs.summary.textContent = summaryText;
  if (refs.hubs.list && refs.hubs.list.dataset.hubsSig !== sig) {
    const fresh = buildCustomHubsDetails(snap.customChameleonHubs, refs.cbProxy).querySelector('ul.custom-hubs-list');
    if (fresh) refs.hubs.list.replaceChildren(...fresh.childNodes);
    refs.hubs.list.dataset.hubsSig = sig;
  }
}

function renderWave6Slots(
  learnDragsSlot: HTMLElement, customHubsSlot: HTMLElement,
  wave6State: Wave6SettingsSnapshot | null | undefined, wave6Callbacks: ScopedRulesUiCallbacks | undefined,
): void {
  let refs = wave6SlotsStore.get(learnDragsSlot);
  if (!wave6State || !wave6Callbacks) {
    for (const slot of [learnDragsSlot, customHubsSlot]) { slot.replaceChildren(); slot.hidden = true; }
    if (refs) { refs.cbRef.current = undefined; refs.learn = undefined; refs.hubs = undefined; }
    return;
  }
  if (!refs) {
    const cbRef: { current: ScopedRulesUiCallbacks | undefined } = { current: wave6Callbacks };
    refs = { cbRef, cbProxy: {
      onToggleLearnFromDrags: (v) => cbRef.current?.onToggleLearnFromDrags(v), onClearPendingDrags: () => cbRef.current?.onClearPendingDrags(),
      onPinScopedRule: (h, k, v, c) => cbRef.current?.onPinScopedRule(h, k, v, c), onRemoveScopedRule: (h, k, v) => cbRef.current?.onRemoveScopedRule(h, k, v),
      onAddCustomHub: (h) => cbRef.current?.onAddCustomHub(h), onRemoveCustomHub: (h) => cbRef.current?.onRemoveCustomHub(h),
    } };
    wave6SlotsStore.set(learnDragsSlot, refs);
  }
  refs.cbRef.current = wave6Callbacks;
  syncLearnDragsSlot(learnDragsSlot, refs, wave6State);
  syncCustomHubsSlot(customHubsSlot, refs, wave6State);
  learnDragsSlot.hidden = customHubsSlot.hidden = false;
}

function renderPinnedBlock(
  pinnedBlock: HTMLElement, rules: readonly DomainRule[], categories: readonly CategoryEntry[],
  catMap: Map<string, CategoryEntry>, onRemove: (d: string) => void,
  scopedRules: readonly ScopedRule[], onRemoveScoped: (rule: ScopedRule) => void,
): void {
  const list = createEl('ul', 'rules-list');
  const pinnedRules = rules.filter((r) => r.pinned);
  if (scopedRules.length === 0 && pinnedRules.length === 0) {
    list.appendChild(createEl('li', 'rules-empty', 'No pinned domains yet. Hover any tab row to pin its site to a Category.'));
  } else {
    if (scopedRules.length > 0) {
      list.appendChild(createEl('li', 'domain-rule-subgroup-label', 'Scoped rules'));
      for (const rule of scopedRules) list.appendChild(createScopedRuleRow(rule, categories, onRemoveScoped));
      if (pinnedRules.length > 0) list.appendChild(createEl('li', 'domain-rule-subgroup-label', 'Host rules'));
    }
    for (const rule of pinnedRules) list.appendChild(createRuleRow(rule, catMap, onRemove, false));
  }
  pinnedBlock.replaceChildren(createEl('div', 'rules-subheading', 'Always Open Here'), list);
}

function renderLearnedDetails(
  detailsEl: HTMLDetailsElement, rules: readonly DomainRule[], learnedCount: number,
  catMap: Map<string, CategoryEntry>, onRemove: (d: string) => void,
): void {
  const topLearned = rules
    .filter((r) => !r.pinned)
    .sort((a, b) => b.hitCount - a.hitCount || b.lastUsedEpochMin - a.lastUsedEpochMin || a.domain.localeCompare(b.domain))
    .slice(0, TOP_LEARNED_LIMIT);
  const summaryEl = createEl('summary', 'rules-learned-summary');
  summaryEl.append(createEl('span', undefined, 'Top Learned'), createEl('span', 'count-pill', String(learnedCount)));
  const list = createEl('ul', 'rules-list');
  if (topLearned.length === 0) {
    list.appendChild(createEl('li', 'rules-empty', 'No learned domains yet.'));
  } else {
    for (const rule of topLearned) list.appendChild(createRuleRow(rule, catMap, onRemove, true));
  }
  detailsEl.replaceChildren(summaryEl, list);
}

/**
 * Renders the Domain Rules section inside Settings, preserving add-rule input
 * state and focus across live re-renders.
 */
export function renderDomainRulesSection(
  container: HTMLElement,
  summary: DomainRulesSummary | null,
  taxonomy: TaxonomyEnvelope | null,
  callbacks: DomainRulesCallbacks,
  wave6State?: Wave6SettingsSnapshot | null,
): void {
  callbackStore.set(container, callbacks);
  const customHubs = wave6State?.customChameleonHubs ?? [];
  const { summaryRow, addForm, customHubsSlot, learnDragsSlot, pinnedBlock, learnedDetails } = ensureContainerSlots(container, customHubs);
  formStateStore.get(addForm)?.syncCustomHubs(customHubs);

  const allCats = taxonomy?.categories ?? [];
  const catMap = buildCategoryMap(taxonomy);
  const enabledCats = filterCategoriesByScope(allCats, 'tabs');
  const rules = summary?.rules ?? [];
  const onRemove = (domain: string) => { void callbackStore.get(container)?.onRemoveRule(domain); };
  const onRemoveScoped = (rule: ScopedRule) =>
    callbackStore.get(container)?.wave6?.onRemoveScopedRule(rule.hubHost, rule.scopeKind, rule.scopeValue);

  renderSummaryRow(summaryRow, summary, () => callbackStore.get(container)?.onClearLearned());
  syncAddRuleSelect(addForm, enabledCats);
  renderWave6Slots(learnDragsSlot, customHubsSlot, wave6State, callbacks.wave6);
  renderPinnedBlock(pinnedBlock, rules, allCats, catMap, onRemove, wave6State?.scopedRules ?? [], onRemoveScoped);
  renderLearnedDetails(learnedDetails, rules, summary?.learnedCount ?? rules.filter((r) => !r.pinned).length, catMap, onRemove);
}

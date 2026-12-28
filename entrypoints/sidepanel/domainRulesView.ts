/**
 * Pure DOM renderer for Settings -> Domain Rules (pinned & learned site rules).
 */
import { DOMAIN_RULES_MAX } from '../../src/config/constants';
import type { CategoryEntry, TabGroupColor, TaxonomyEnvelope } from '../../src/models/types';
import type { DomainRule, DomainRulesSummary } from '../../src/models/wave3Types';
import { createCloseXIcon } from '../../src/ui/icons';
import { createEl } from './panelState';

const TOP_LEARNED_LIMIT = 15;
const FORM_READY_ATTR = '1';

/** UI interaction callbacks for pinning, removing, and clearing domain rules. */
export interface DomainRulesCallbacks {
  onPinRule: (domain: string, categoryKey: string) => void;
  onRemoveRule: (domain: string) => void;
  onClearLearned: () => void;
}

const callbackStore = new WeakMap<HTMLElement, DomainRulesCallbacks>();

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

function ensureContainerSlots(container: HTMLElement): {
  summaryRow: HTMLElement; addForm: HTMLFormElement; pinnedBlock: HTMLElement; learnedDetails: HTMLDetailsElement;
} {
  const existingForm = container.querySelector<HTMLFormElement>(':scope > form.rules-add-row');
  if (existingForm?.dataset.rulesFormReady === FORM_READY_ATTR) {
    const summaryRow = container.querySelector<HTMLElement>(':scope > .rules-summary-row');
    const pinnedBlock = container.querySelector<HTMLElement>(':scope > .rules-pinned-block');
    const learnedDetails = container.querySelector<HTMLDetailsElement>(':scope > details.rules-learned-details');
    if (summaryRow && pinnedBlock && learnedDetails) return { summaryRow, addForm: existingForm, pinnedBlock, learnedDetails };
  }
  container.replaceChildren();
  const summaryRow = createEl('div', 'rules-summary-row');
  const addForm = buildAddRuleForm(container);
  const pinnedBlock = createEl('div', 'rules-pinned-block');
  const learnedDetails = createEl('details', 'rules-learned-details');
  container.append(summaryRow, addForm, pinnedBlock, learnedDetails);
  return { summaryRow, addForm, pinnedBlock, learnedDetails };
}

function buildAddRuleForm(container: HTMLElement): HTMLFormElement {
  const form = createEl('form', 'rules-add-row');
  form.dataset.rulesFormReady = FORM_READY_ATTR;
  const domainInput = createEl('input', 'text-input rules-domain-input');
  domainInput.type = 'text';
  domainInput.placeholder = 'domain.com';
  domainInput.setAttribute('aria-label', 'Domain to always open in category');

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
    callbackStore.get(container)?.onPinRule(domain, catKey);
    domainInput.value = '';
  });
  form.append(domainInput, catSelect, pinBtn);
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

function renderPinnedBlock(
  pinnedBlock: HTMLElement, rules: readonly DomainRule[], catMap: Map<string, CategoryEntry>, onRemove: (d: string) => void,
): void {
  const list = createEl('ul', 'rules-list');
  const pinnedRules = rules.filter((r) => r.pinned);
  if (pinnedRules.length === 0) {
    list.appendChild(createEl('li', 'rules-empty', 'No pinned domains yet. Hover any tab row to pin its site to a Category.'));
  } else {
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
  container: HTMLElement, summary: DomainRulesSummary | null, taxonomy: TaxonomyEnvelope | null, callbacks: DomainRulesCallbacks,
): void {
  callbackStore.set(container, callbacks);
  const { summaryRow, addForm, pinnedBlock, learnedDetails } = ensureContainerSlots(container);
  const catMap = buildCategoryMap(taxonomy);
  const enabledCats = (taxonomy?.categories ?? []).filter((cat) => cat.enabled);
  const rules = summary?.rules ?? [];
  const onRemove = (domain: string) => callbackStore.get(container)?.onRemoveRule(domain);

  renderSummaryRow(summaryRow, summary, () => callbackStore.get(container)?.onClearLearned());
  syncAddRuleSelect(addForm, enabledCats);
  renderPinnedBlock(pinnedBlock, rules, catMap, onRemove);
  renderLearnedDetails(learnedDetails, rules, summary?.learnedCount ?? rules.filter((r) => !r.pinned).length, catMap, onRemove);
}

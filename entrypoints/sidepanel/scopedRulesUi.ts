/**
 * Pure DOM builders for Wave 6 scoped Chameleon Hub rules, drag-learning
 * toggle controls, and user-defined custom Chameleon Hub management.
 */

import { classifyChameleonHub } from '../../src/grouping/chameleonHubs';
import type { CategoryEntry, TabGroupColor } from '../../src/models/types';
import type {
  ChameleonHubDescriptor,
  ChameleonHubKind,
  ScopedRule,
  ScopedRuleKind,
} from '../../src/models/wave6Types';
import { createCloseXIcon } from '../../src/ui/icons';
import { createEl } from './panelState';

const DEFAULT_HUB_PILL_TEXT = 'Multi-topic \u2014 defaults to scoped rule';

const SCOPE_KIND_OPTIONS: ReadonlyArray<{ value: ScopedRuleKind; label: string }> = [
  { value: 't', label: 'Title token' },
  { value: 'p', label: 'Path / repo' },
  { value: 'r', label: 'Resource ID' },
  { value: 'h', label: 'Host:port' },
];

/** UI interaction callbacks for Wave 6 drag-learning and scoped Chameleon Hub controls. */
export type ScopedRulesUiCallbacks = {
  onToggleLearnFromDrags: (enabled: boolean) => void;
  onClearPendingDrags: () => void;
  onPinScopedRule: (hubHost: string, scopeKind: ScopedRuleKind, scopeValue: string, categoryKey: string) => void;
  onRemoveScopedRule: (hubHost: string, scopeKind: ScopedRuleKind, scopeValue: string) => void;
  onAddCustomHub: (hubHost: string) => void;
  onRemoveCustomHub: (hubHost: string) => void;
};

/** Handle returned by `buildScopedAddControls` for inspecting and resetting scope state. */
export type ScopedAddControlsHandle = {
  container: HTMLElement;
  getSelectedScope: () => { hubHost: string; scopeKind: ScopedRuleKind; scopeValue: string } | null;
  reset: () => void;
  updateHint: () => void;
};

function createCategoryDot(color: TabGroupColor | undefined): HTMLSpanElement {
  const dot = createEl('span', 'swatch-dot');
  dot.dataset.groupColor = color ?? 'grey';
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

function defaultScopeKindForHub(kind: ChameleonHubKind): ScopedRuleKind {
  if (kind === 'lan_port') return 'h';
  if (kind === 'code' || kind === 'forum') return 'p';
  return 't';
}

/**
 * Builds the "Learn from manual drags (3 repeats)" switch row along with
 * pending pattern count metadata and a compact Clear button.
 */
export function buildLearnDragsToggleRow(
  enabled: boolean,
  pendingDragCount: number,
  callbacks: ScopedRulesUiCallbacks,
): HTMLElement {
  const row = createEl('div', 'learn-drags-row');
  const label = createEl('label', 'learn-drags-label');
  const switchInput = createEl('input', 'learn-drags-switch');
  switchInput.type = 'checkbox';
  switchInput.setAttribute('role', 'switch');
  switchInput.setAttribute('switch', '');
  switchInput.checked = enabled;
  switchInput.setAttribute('aria-checked', String(enabled));
  switchInput.addEventListener('change', () => {
    switchInput.setAttribute('aria-checked', String(switchInput.checked));
    callbacks.onToggleLearnFromDrags(switchInput.checked);
  });

  label.append(switchInput, createEl('span', 'learn-drags-label-text', 'Learn from manual drags (3 repeats)'));

  const hasPending = pendingDragCount > 0;
  const metaEl = createEl('div', 'learn-drags-meta');
  metaEl.hidden = !hasPending;
  const countText = createEl('span', 'learn-drags-pending-count', hasPending ? `${pendingDragCount} pending` : '');

  const clearBtn = createEl('button', 'btn-text learn-drags-clear', 'Clear');
  clearBtn.type = 'button';
  clearBtn.disabled = !hasPending;
  clearBtn.hidden = !hasPending;
  clearBtn.setAttribute('aria-label', 'Clear pending manual drag patterns');
  clearBtn.addEventListener('click', () => callbacks.onClearPendingDrags());

  metaEl.append(countText, clearBtn);
  row.append(label, metaEl);
  return row;
}

/**
 * Renders a single scoped Chameleon Hub rule row matching the visual rhythm
 * of `domainRulesView.ts`.
 */
export function createScopedRuleRow(
  rule: ScopedRule,
  categories: readonly CategoryEntry[],
  onRemove: (rule: ScopedRule) => void,
): HTMLElement {
  const category = categories.find((cat) => cat.categoryKey === rule.categoryKey);
  const li = createEl('li', 'domain-rule-row scoped-rule-row');

  const scopeChip = createEl('span', 'rule-scope-chip', rule.displayLabel);
  scopeChip.title = rule.displayLabel;

  const arrowEl = createEl('span', 'domain-rule-arrow', '\u2192');
  arrowEl.setAttribute('aria-hidden', 'true');
  const catLabelEl = createEl('span', 'rule-cat-label', category?.label ?? rule.categoryKey);

  const metaLabel = rule.pinned ? 'Pinned' : `${rule.hitCount}\u00d7`;
  const metaEl = createEl('span', 'count-pill scoped-rule-meta', metaLabel);
  metaEl.title = rule.pinned ? 'Pinned scoped rule' : `${rule.hitCount} learned matches`;

  const removeBtn = createEl('button', 'tab-close-btn rule-remove-btn');
  removeBtn.type = 'button';
  removeBtn.title = `Remove scoped rule ${rule.displayLabel}`;
  removeBtn.setAttribute('aria-label', `Remove scoped rule ${rule.displayLabel}`);
  removeBtn.appendChild(createCloseXIcon());
  removeBtn.addEventListener('click', () => onRemove(rule));

  li.append(createCategoryDot(category?.color), scopeChip, arrowEl, catLabelEl, metaEl, removeBtn);
  return li;
}

/**
 * Builds the progressive-disclosure scoped rule controls paired with a host/domain
 * input. Automatically reveals when `domainInput` matches a Chameleon Hub.
 */
export function buildScopedAddControls(
  domainInput: HTMLInputElement,
  customHubs: readonly string[],
): ScopedAddControlsHandle {
  const container = createEl('div', 'scoped-add-controls');
  container.hidden = true;

  const pillEl = createEl('span', 'hub-indicator-pill', DEFAULT_HUB_PILL_TEXT);
  const scopeSelect = createEl('select', 'select-input scoped-kind-select');
  scopeSelect.setAttribute('aria-label', 'Rule scope');
  for (const optionDef of SCOPE_KIND_OPTIONS) {
    const opt = createEl('option', undefined, optionDef.label);
    opt.value = optionDef.value;
    scopeSelect.appendChild(opt);
  }

  const scopeValueInput = createEl('input', 'text-input scoped-value-input');
  scopeValueInput.type = 'text';
  scopeValueInput.placeholder = 'e.g. paperless';
  scopeValueInput.setAttribute('aria-label', 'Scope value');
  container.append(pillEl, scopeSelect, scopeValueInput);

  let activeHub: ChameleonHubDescriptor | null = null;

  const updateHint = (): void => {
    const raw = domainInput.value.trim();
    const hub = raw ? classifyChameleonHub(raw, customHubs) : null;
    if (!hub) {
      activeHub = null;
      container.hidden = true;
      pillEl.textContent = DEFAULT_HUB_PILL_TEXT;
      return;
    }

    const shouldSetDefaultKind = container.hidden || activeHub?.hubHost !== hub.hubHost;
    activeHub = hub;
    container.hidden = false;
    pillEl.textContent = `${hub.shortLabel} \u00b7 Multi-topic (scoped rule recommended)`;
    if (shouldSetDefaultKind) {
      scopeSelect.value = defaultScopeKindForHub(hub.kind);
    }
  };

  const reset = (): void => {
    activeHub = null;
    container.hidden = true;
    pillEl.textContent = DEFAULT_HUB_PILL_TEXT;
    scopeSelect.value = 't';
    scopeValueInput.value = '';
  };

  const getSelectedScope = (): { hubHost: string; scopeKind: ScopedRuleKind; scopeValue: string } | null => {
    if (container.hidden || !activeHub) return null;
    const scopeValue = scopeValueInput.value.trim();
    if (!scopeValue) return null;
    return { hubHost: activeHub.hubHost, scopeKind: scopeSelect.value as ScopedRuleKind, scopeValue };
  };

  domainInput.addEventListener('input', updateHint);
  return { container, getSelectedScope, reset, updateHint };
}

function buildCustomHubChip(hubHost: string, onRemoveCustomHub: (host: string) => void): HTMLLIElement {
  const chip = createEl('li', 'custom-hub-chip');
  const hostEl = createEl('span', 'custom-hub-host', hubHost);
  hostEl.title = hubHost;

  const removeBtn = createEl('button', 'tab-close-btn custom-hub-remove-btn');
  removeBtn.type = 'button';
  removeBtn.title = `Remove custom hub ${hubHost}`;
  removeBtn.setAttribute('aria-label', `Remove custom hub ${hubHost}`);
  removeBtn.appendChild(createCloseXIcon());
  removeBtn.addEventListener('click', () => onRemoveCustomHub(hubHost));

  chip.append(hostEl, removeBtn);
  return chip;
}

/**
 * Renders the collapsible Custom Chameleon Hubs `<details>` section with chip
 * removal controls and an inline add-host form.
 */
export function buildCustomHubsDetails(
  customHubs: readonly string[],
  callbacks: ScopedRulesUiCallbacks,
): HTMLElement {
  const details = createEl('details', 'custom-hubs-details');
  const summary = createEl('summary', 'custom-hubs-summary', `Custom Multi-Topic Sites (${customHubs.length})`);

  const body = createEl('div', 'custom-hubs-body');
  const list = createEl('ul', 'custom-hubs-list');
  if (customHubs.length === 0) {
    list.appendChild(createEl('li', 'rules-empty', 'No custom multi-topic sites configured.'));
  } else {
    for (const hubHost of customHubs) {
      list.appendChild(buildCustomHubChip(hubHost, callbacks.onRemoveCustomHub));
    }
  }

  const form = createEl('form', 'custom-hub-form');
  const input = createEl('input', 'text-input custom-hub-input');
  input.type = 'text';
  input.placeholder = 'e.g. sharepoint.com';
  input.setAttribute('aria-label', 'Custom multi-topic site hostname');

  const addBtn = createEl('button', 'btn-pill btn-pill-sm custom-hub-add-btn', 'Add');
  addBtn.type = 'submit';

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const val = input.value.trim();
    if (!val) {
      input.focus();
      return;
    }
    callbacks.onAddCustomHub(val);
    input.value = '';
  });

  form.append(input, addBtn);
  body.append(list, form);
  details.append(summary, body);
  return details;
}

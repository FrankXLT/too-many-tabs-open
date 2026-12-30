/**
 * Pure DOM builder for connected CR2023 category accordion cards in Settings.
 * Unifies header pill, quiet scope note, inline editor with Applies-to switches,
 * pinned domain chips, and collapsible learned-domain promotion in a single card.
 */

import { TAB_GROUP_COLORS } from '../../src/config/constants';
import type { CategoryEntry, DomainRule, TabGroupColor } from '../../src/models/types';
import { normalizeRuleDomain } from '../../src/storage/domainRuleStore';
import { isBookmarkCategoryEnabled, isTabCategoryEnabled, resolveCategoryKeyAlias } from '../../src/storage/taxonomyMigration';
import { createChevronIcon, createCloseXIcon, createDragGripIcon, createPinIcon } from '../../src/ui/icons';
import { createEl } from './panelState';

const DISABLED_PIN_HINT = 'Turn on Tabs or Bookmarks to pin domains';
const INVALID_DOMAIN_MSG = 'Enter a valid domain such as example.com.';
const EMPTY_NAME_MSG = 'Category name cannot be empty.';

let cardInstanceSeq = 0;

/** Form values submitted when saving a category accordion card. */
export interface CategoryCardFormValues {
  label: string;
  color: TabGroupColor;
  description: string;
  negativeHints: string;
  pendingDomains: string[];
  flushDomainInput: string;
  appliesToTabs: boolean;
  appliesToBookmarks: boolean;
}

/** Imperative handle returned by `buildCategoryAccordionCard`. */
export interface CategoryCardHandle {
  rowEl: HTMLElement;
  syncRules: (category: CategoryEntry, rules: readonly DomainRule[]) => void;
  syncScopes: (category: CategoryEntry) => void;
  focusName: () => void;
  setBusy: (busy: boolean) => void;
}

/** Options and callbacks for building a category accordion card. */
export interface CategoryCardOptions {
  category: CategoryEntry;
  rules?: readonly DomainRule[];
  expanded?: boolean;
  isNew?: boolean;
  canDelete?: boolean;
  onToggleExpand?: (categoryKey: string, expanded: boolean) => void;
  onToggleScope?: (categoryKey: string, appliesToTabs: boolean, appliesToBookmarks: boolean) => void;
  onPinDomain?: (domain: string, categoryKey: string) => void | Promise<void>;
  onRemoveDomain?: (domain: string, categoryKey: string) => void | Promise<void>;
  onRemoveLearnedRule?: (domain: string, categoryKey: string) => void | Promise<void>;
  onSave: (values: CategoryCardFormValues) => void | Promise<void>;
  onCancel: () => void;
  onDelete?: (categoryKey: string) => void | Promise<void>;
  onError?: (message: string) => void;
}

const isHostRule = (rule: DomainRule): boolean => {
  const sk = (rule as { scopeKind?: unknown }).scopeKind;
  return !sk || sk === 'host';
};
const sameCategoryKey = (a: string, b: string): boolean =>
  resolveCategoryKeyAlias(a).toLowerCase() === resolveCategoryKeyAlias(b).toLowerCase();
const resolveColor = (color: TabGroupColor): TabGroupColor => (TAB_GROUP_COLORS.includes(color) ? color : 'grey');

/**
 * Returns the deduplicated, normalized lowercase union of pinned host rules and
 * legacy `category.matchDomains` entries for `category`, sorted alphabetically.
 */
export function getUnifiedPinnedDomains(category: CategoryEntry, rules: readonly DomainRule[]): string[] {
  const unified = new Set<string>();
  for (const rule of rules) {
    if (rule.pinned === true && isHostRule(rule) && sameCategoryKey(rule.categoryKey, category.categoryKey)) {
      const domain = normalizeRuleDomain(rule.domain);
      if (domain) unified.add(domain);
    }
  }
  for (const raw of category.matchDomains ?? []) {
    const domain = normalizeRuleDomain(raw);
    if (domain) unified.add(domain);
  }
  return Array.from(unified).sort((a, b) => a.localeCompare(b));
}

/**
 * Returns non-pinned host rules belonging to `category`, sorted by `hitCount`
 * descending and then `lastUsedEpochMin` descending.
 */
export function getCategoryLearnedRules(category: CategoryEntry, rules: readonly DomainRule[]): DomainRule[] {
  return rules
    .filter((r) => !r.pinned && isHostRule(r) && sameCategoryKey(r.categoryKey, category.categoryKey))
    .sort((a, b) => b.hitCount - a.hitCount || b.lastUsedEpochMin - a.lastUsedEpochMin || a.domain.localeCompare(b.domain));
}

function autoSizeTextarea(ta: HTMLTextAreaElement): void {
  const hasCssSizing = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');
  if (hasCssSizing || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return;
  const s = window.getComputedStyle(ta);
  const lineH = Number.parseFloat(s.lineHeight) || 19;
  const padY = (Number.parseFloat(s.paddingTop) || 0) + (Number.parseFloat(s.paddingBottom) || 0);
  const minH = Math.ceil(lineH * 3 + padY);
  const maxH = Math.ceil(lineH * 5 + padY);
  ta.style.height = 'auto';
  const scrollH = typeof ta.scrollHeight === 'number' && ta.scrollHeight > 0 ? ta.scrollHeight : minH;
  ta.style.height = `${Math.min(maxH, Math.max(minH, scrollH))}px`;
}

function mkBtn(cls: string, text?: string, ariaLabel?: string): HTMLButtonElement {
  const btn = createEl('button', cls, text);
  btn.type = 'button';
  if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
  return btn;
}

function mkInput(cls: string, id: string, placeholder: string, value = ''): HTMLInputElement {
  const input = createEl('input', cls);
  input.id = id; input.type = 'text'; input.placeholder = placeholder; input.value = value;
  return input;
}

function buildColorRadiogroup(
  labelId: string, initialColor: TabGroupColor, isBusy: () => boolean, onSelect: (color: TabGroupColor) => void,
): { groupEl: HTMLElement; setColor: (color: TabGroupColor) => void; setDisabled: (disabled: boolean) => void } {
  const groupEl = createEl('div', 'cat-color-swatches');
  groupEl.setAttribute('role', 'radiogroup'); groupEl.setAttribute('aria-labelledby', labelId);
  const buttons = new Map<TabGroupColor, HTMLButtonElement>();
  let disabled = false;
  const apply = (nextColor: TabGroupColor, focus: boolean): void => {
    const active = resolveColor(nextColor);
    for (const [color, btn] of buttons) {
      const checked = color === active;
      btn.setAttribute('aria-checked', String(checked)); btn.tabIndex = checked ? 0 : -1;
      btn.classList.toggle('is-selected', checked);
    }
    if (focus) buttons.get(active)?.focus();
  };
  TAB_GROUP_COLORS.forEach((color, idx) => {
    const btn = mkBtn('cat-color-swatch', undefined, color.charAt(0).toUpperCase() + color.slice(1));
    btn.setAttribute('role', 'radio'); btn.dataset.groupColor = color;
    const dot = createEl('span', 'cat-color-swatch-dot');
    dot.dataset.groupColor = color; dot.setAttribute('aria-hidden', 'true');
    btn.appendChild(dot);
    btn.addEventListener('click', () => { if (disabled || isBusy()) return; apply(color, false); onSelect(color); });
    btn.addEventListener('keydown', (ev) => {
      if (disabled || isBusy()) return;
      const n = TAB_GROUP_COLORS.length;
      const nextIdx = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? (idx + 1) % n
        : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? (idx - 1 + n) % n
          : ev.key === 'Home' ? 0 : ev.key === 'End' ? n - 1 : null;
      if (nextIdx === null) return;
      ev.preventDefault(); const target = TAB_GROUP_COLORS[nextIdx]!; apply(target, true); onSelect(target);
    });
    buttons.set(color, btn); groupEl.appendChild(btn);
  });
  apply(initialColor, false);
  return { groupEl, setColor: (c) => apply(c, false), setDisabled: (next) => { disabled = next; for (const btn of buttons.values()) btn.disabled = next; } };
}

function buildPinnedChip(domain: string, label: string, disabled: boolean, onRemove: (domain: string) => void): HTMLElement {
  const chip = createEl('span', 'cat-domain-chip');
  const btn = mkBtn('cat-domain-chip-remove', undefined, `Remove ${domain} from ${label || 'category'}`);
  btn.disabled = disabled;
  btn.appendChild(createCloseXIcon('cat-domain-chip-x'));
  btn.addEventListener('click', () => { if (!btn.disabled) onRemove(domain); });
  chip.append(createEl('span', 'cat-domain-chip-text', domain), btn);
  return chip;
}

function buildLearnedSection(
  rules: readonly DomainRule[], label: string, canPin: boolean, busy: boolean, onPin: (d: string) => void, onRemove: (d: string) => void,
): HTMLDetailsElement {
  const details = createEl('details', 'cat-learned-details');
  const list = createEl('ul', 'cat-learned-list');
  for (const rule of rules) {
    const li = createEl('li', 'cat-learned-row');
    const domainEl = createEl('span', 'cat-learned-domain', rule.domain); domainEl.title = rule.domain;
    const pinBtn = mkBtn('cat-learned-pin-btn btn-secondary-sm', undefined, `Pin ${rule.domain} to ${label || 'category'}`);
    pinBtn.disabled = busy || !canPin; if (!canPin) pinBtn.title = DISABLED_PIN_HINT;
    pinBtn.append(createPinIcon('cat-learned-pin-icon'), createEl('span', undefined, 'Pin'));
    pinBtn.addEventListener('click', () => { if (!pinBtn.disabled) onPin(rule.domain); });
    const rmBtn = mkBtn('cat-learned-remove-btn', undefined, `Remove learned rule for ${rule.domain}`);
    rmBtn.disabled = busy;
    rmBtn.appendChild(createCloseXIcon('cat-learned-remove-x'));
    rmBtn.addEventListener('click', () => { if (!rmBtn.disabled) onRemove(rule.domain); });
    li.append(domainEl, createEl('span', 'cat-learned-hits count-pill', `${rule.hitCount}\u00d7`), pinBtn, rmBtn);
    list.appendChild(li);
  }
  details.append(createEl('summary', 'cat-learned-summary', `Learned domains (${rules.length})`), list);
  return details;
}

function buildHeader(isNew: boolean, color: TabGroupColor, label: string, bodyId: string) {
  const headerEl = createEl('div', 'category-row-header');
  if (!isNew) {
    const grip = createEl('span', 'cat-drag-grip drag-grip');
    grip.setAttribute('aria-hidden', 'true'); grip.appendChild(createDragGripIcon());
    headerEl.appendChild(grip);
  }
  const pillBtn = mkBtn('category-pill category-pill-toggle'); pillBtn.dataset.groupColor = color;
  const pillLabel = createEl('span', 'cat-pill-label', label || 'New category');
  pillBtn.append(pillLabel);
  const scopeNote = createEl('span', 'category-scope-note');
  scopeNote.hidden = true;
  const expandBtn = mkBtn('category-expand-btn');
  expandBtn.setAttribute('aria-controls', bodyId); expandBtn.appendChild(createChevronIcon());
  headerEl.append(pillBtn, scopeNote, expandBtn);
  return { headerEl, pillBtn, pillLabel, scopeNote, expandBtn };
}

function wrapField(labelText: string, control: HTMLElement, inputId?: string, labelId?: string): HTMLElement {
  const field = createEl('div', 'cat-field');
  const label = inputId ? createEl('label', 'cat-field-label', labelText) : createEl('span', 'cat-field-label', labelText);
  if (inputId) (label as HTMLLabelElement).htmlFor = inputId;
  if (labelId) label.id = labelId;
  field.append(label, control);
  return field;
}

function buildScopeSwitch(
  id: string, text: string, checked: boolean, isBusy: () => boolean, onToggle: () => void,
): { labelEl: HTMLLabelElement; inputEl: HTMLInputElement } {
  const labelEl = createEl('label', 'cat-scope-switch') as HTMLLabelElement;
  labelEl.htmlFor = id;
  const inputEl = createEl('input', 'cat-scope-switch-input') as HTMLInputElement;
  inputEl.id = id; inputEl.type = 'checkbox'; inputEl.setAttribute('role', 'switch'); inputEl.checked = checked;
  inputEl.addEventListener('change', () => {
    if (isBusy()) { inputEl.checked = !inputEl.checked; return; }
    onToggle();
  });
  labelEl.append(inputEl, createEl('span', 'cat-scope-switch-label', text));
  return { labelEl, inputEl };
}

function wireDomainInput(
  domainInput: HTMLInputElement, onClearError: () => void, onError: (m: string) => void, onAdd: (d: string) => void,
): void {
  let composing = false;
  const flush = (raw: string, keepTail: boolean): void => {
    const parts = raw.split(',');
    const tail = keepTail ? (parts.pop() ?? '') : '';
    const remaining: string[] = [];
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const norm = normalizeRuleDomain(trimmed);
      if (!norm) { remaining.push(trimmed); continue; }
      onAdd(norm);
    }
    const hasInvalid = remaining.length > 0;
    if (keepTail && tail.trim()) remaining.push(tail.trim());
    domainInput.value = remaining.length > 0 ? remaining.join(', ') : (keepTail ? tail : '');
    if (hasInvalid) onError(INVALID_DOMAIN_MSG);
    else onClearError();
  };
  domainInput.addEventListener('compositionstart', () => { composing = true; });
  domainInput.addEventListener('compositionend', () => { composing = false; });
  domainInput.addEventListener('input', () => {
    if (domainInput.disabled) return;
    onClearError();
    if (!composing && domainInput.value.includes(',')) flush(domainInput.value, true);
  });
  domainInput.addEventListener('keydown', (ev) => {
    if (domainInput.disabled || ev.isComposing || composing || ev.keyCode === 229) return;
    if (ev.key === 'Enter' || ev.key === ',') { ev.preventDefault(); flush(domainInput.value, false); }
  });
}

function buildCardFormBody(
  uid: string, bodyId: string, cat: CategoryEntry, color: TabGroupColor,
  tabsOn: boolean, bmOn: boolean, canDelete: boolean, isBusy: () => boolean,
  onColor: (c: TabGroupColor) => void, onScope: (nextTabs: boolean, nextBm: boolean) => void,
) {
  const nameInput = mkInput('cat-input text-input', `${uid}-name`, 'e.g. Travel & Trips', cat.label);
  const colorPicker = buildColorRadiogroup(`${uid}-color-label`, color, isBusy, onColor);
  const appliesToEl = createEl('div', 'cat-applies-to');
  appliesToEl.setAttribute('role', 'group'); appliesToEl.setAttribute('aria-labelledby', `${uid}-applies-label`);
  const emitScope = (): void => onScope(tabsSw.inputEl.checked, bmSw.inputEl.checked);
  const tabsSw = buildScopeSwitch(`${uid}-tabs`, 'Live Tabs', tabsOn, isBusy, emitScope);
  const bmSw = buildScopeSwitch(`${uid}-bookmarks`, 'Bookmarks', bmOn, isBusy, emitScope);
  appliesToEl.append(tabsSw.labelEl, bmSw.labelEl);
  const descInput = createEl('textarea', 'cat-textarea text-input');
  descInput.id = `${uid}-desc`; descInput.rows = 3; descInput.placeholder = 'Topics, sites, or types of tabs that belong here'; descInput.value = cat.description;
  descInput.addEventListener('input', () => autoSizeTextarea(descInput));
  const negInput = mkInput('cat-input text-input', `${uid}-neg`, 'e.g. social feeds, forums, threads', (cat.excludeHints ?? []).join(', '));
  const domainWrap = createEl('div', 'cat-domain-field-wrap'), domainTray = createEl('div', 'cat-domain-tray'), domainChipsWrap = createEl('div', 'cat-domain-chips');
  const domainInput = mkInput('cat-domain-add-input', `${uid}-domain`, 'Add domain');
  domainTray.append(domainChipsWrap, domainInput);
  const domainHintEl = createEl('p', 'cat-domain-hint', DISABLED_PIN_HINT);
  const domainErrorEl = createEl('p', 'cat-domain-error'); domainErrorEl.setAttribute('role', 'status'); domainErrorEl.hidden = true;
  domainWrap.append(domainTray, domainHintEl, domainErrorEl);
  const learnedSlot = createEl('div', 'cat-learned-slot'), actionsEl = createEl('div', 'cat-card-actions');
  const saveBtn = mkBtn('btn-primary', 'Save'), cancelBtn = mkBtn('btn-secondary', 'Cancel');
  actionsEl.append(saveBtn, cancelBtn);
  const deleteBtn = canDelete ? mkBtn('btn-danger', 'Delete') : null;
  if (deleteBtn) actionsEl.appendChild(deleteBtn);
  const formEl = createEl('div', 'category-edit-form'); formEl.id = bodyId;
  formEl.append(
    wrapField('Name', nameInput, nameInput.id),
    wrapField('Color', colorPicker.groupEl, undefined, `${uid}-color-label`),
    wrapField('Applies to', appliesToEl, undefined, `${uid}-applies-label`),
    wrapField('What belongs here', descInput, descInput.id),
    wrapField('Keep out (route elsewhere)', negInput, negInput.id),
    wrapField('Pinned domains', domainWrap),
    learnedSlot,
    actionsEl,
  );
  return {
    formEl, nameInput, colorPicker, tabsSwitch: tabsSw.inputEl, bmSwitch: bmSw.inputEl,
    descInput, negInput, domainChipsWrap, domainInput, domainHintEl, domainErrorEl, learnedSlot, saveBtn, cancelBtn, deleteBtn,
  };
}

interface CardMutableState {
  isNew: boolean; cat: CategoryEntry; rules: readonly DomainRule[];
  expanded: boolean; busy: boolean; activeColor: TabGroupColor;
  tabsOn: boolean; bmOn: boolean; pinned: string[]; learned: DomainRule[];
}

function renderDomainLists(
  st: CardMutableState, label: string, body: ReturnType<typeof buildCardFormBody>, options: CategoryCardOptions,
): void {
  const wasOpen = (body.learnedSlot.querySelector('details') as HTMLDetailsElement | null)?.open === true;
  body.domainChipsWrap.replaceChildren(...st.pinned.map((d) => buildPinnedChip(d, label, st.busy, (t) => {
    if (st.busy) return;
    st.pinned = st.pinned.filter((x) => x !== t);
    renderDomainLists(st, label, body, options);
    if (!st.isNew) void options.onRemoveDomain?.(t, st.cat.categoryKey);
  })));
  if (st.learned.length === 0) { body.learnedSlot.hidden = true; body.learnedSlot.replaceChildren(); return; }
  body.learnedSlot.hidden = false;
  const details = buildLearnedSection(
    st.learned, label, st.tabsOn || st.bmOn, st.busy,
    (d) => {
      if (st.busy) return;
      if (!st.pinned.includes(d)) st.pinned = [...st.pinned, d].sort((a, b) => a.localeCompare(b));
      st.learned = st.learned.filter((r) => r.domain !== d);
      renderDomainLists(st, label, body, options);
      void options.onPinDomain?.(d, st.cat.categoryKey);
    },
    (d) => {
      if (st.busy) return;
      st.learned = st.learned.filter((r) => r.domain !== d);
      renderDomainLists(st, label, body, options);
      void (options.onRemoveLearnedRule ?? options.onRemoveDomain)?.(d, st.cat.categoryKey);
    },
  );
  details.open = wasOpen;
  body.learnedSlot.replaceChildren(details);
}

function setCardBusyState(
  st: CardMutableState, rowEl: HTMLElement, body: ReturnType<typeof buildCardFormBody>, nextBusy: boolean, syncDisabled: () => void,
): void {
  st.busy = nextBusy; rowEl.classList.toggle('is-busy', nextBusy); rowEl.setAttribute('aria-busy', String(nextBusy));
  body.nameInput.disabled = nextBusy; body.descInput.disabled = nextBusy; body.negInput.disabled = nextBusy;
  body.tabsSwitch.disabled = nextBusy; body.bmSwitch.disabled = nextBusy;
  body.saveBtn.disabled = nextBusy; body.cancelBtn.disabled = nextBusy;
  if (body.deleteBtn) body.deleteBtn.disabled = nextBusy;
  body.colorPicker.setDisabled(nextBusy);
  syncDisabled();
}

function resetCardDraft(
  st: CardMutableState, body: ReturnType<typeof buildCardFormBody>, applyColor: (c: TabGroupColor) => void, setDomainErr: (m: string | null) => void,
): void {
  applyColor(st.cat.color); body.colorPicker.setColor(st.activeColor);
  st.tabsOn = isTabCategoryEnabled(st.cat); st.bmOn = isBookmarkCategoryEnabled(st.cat);
  body.tabsSwitch.checked = st.tabsOn; body.bmSwitch.checked = st.bmOn;
  body.nameInput.value = st.cat.label; body.descInput.value = st.cat.description;
  body.negInput.value = (st.cat.excludeHints ?? []).join(', '); body.domainInput.value = '';
  setDomainErr(null); st.pinned = st.isNew ? [] : getUnifiedPinnedDomains(st.cat, st.rules);
}

function submitCardSave(
  st: CardMutableState, body: ReturnType<typeof buildCardFormBody>, options: CategoryCardOptions, setDomainErr: (m: string | null) => void,
): void {
  if (st.busy) return;
  const label = body.nameInput.value.trim();
  if (!label) { options.onError?.(EMPTY_NAME_MSG); body.nameInput.focus(); return; }
  const flushDomainInput = body.domainInput.value.trim();
  if (flushDomainInput && flushDomainInput.split(',').map((t) => t.trim()).filter(Boolean).some((t) => !normalizeRuleDomain(t))) {
    setDomainErr(INVALID_DOMAIN_MSG); body.domainInput.focus(); return;
  }
  setDomainErr(null);
  void options.onSave({
    label, color: st.activeColor, description: body.descInput.value.trim(), negativeHints: body.negInput.value.trim(),
    pendingDomains: [...st.pinned], flushDomainInput, appliesToTabs: st.tabsOn, appliesToBookmarks: st.bmOn,
  });
}

/**
 * Builds a connected CR2023 category accordion card combining the draggable header,
 * live-updating color pill, quiet scope note, inline editor with Applies-to switches,
 * unified pinned domain tray, collapsible learned domains, and Save/Cancel/Delete actions.
 */
export function buildCategoryAccordionCard(options: CategoryCardOptions): CategoryCardHandle {
  const isNew = Boolean(options.isNew);
  const canDelete = !isNew && options.canDelete !== false && typeof options.onDelete === 'function';
  const st: CardMutableState = {
    isNew, cat: options.category, rules: options.rules ?? [], expanded: Boolean(options.expanded ?? isNew),
    busy: false, activeColor: resolveColor(options.category.color),
    tabsOn: isTabCategoryEnabled(options.category), bmOn: isBookmarkCategoryEnabled(options.category),
    pinned: isNew ? [] : getUnifiedPinnedDomains(options.category, options.rules ?? []),
    learned: isNew ? [] : getCategoryLearnedRules(options.category, options.rules ?? []),
  };
  const uid = `cat-card-${++cardInstanceSeq}`, bodyId = `${uid}-body`;
  const rowEl = createEl('div', 'category-row');
  rowEl.dataset.categoryKey = st.cat.categoryKey; rowEl.dataset.groupColor = st.activeColor;
  if (!isNew && !st.expanded) rowEl.draggable = true;

  const hdr = buildHeader(isNew, st.activeColor, st.cat.label, bodyId);
  const applyColor = (c: TabGroupColor): void => {
    st.activeColor = resolveColor(c);
    rowEl.dataset.groupColor = st.activeColor; hdr.pillBtn.dataset.groupColor = st.activeColor;
  };
  const displayName = (): string => body.nameInput.value.trim() || st.cat.label || 'New category';
  const setDomainErr = (m: string | null): void => { body.domainErrorEl.textContent = m ?? ''; body.domainErrorEl.hidden = !m; };
  const syncHeader = (): void => {
    const label = displayName();
    hdr.pillLabel.textContent = label;
    hdr.expandBtn.setAttribute('aria-label', `${st.expanded ? 'Collapse' : 'Expand'} ${label}`);
    body.domainInput.setAttribute('aria-label', `Add pinned domain for ${label}`);
  };
  const syncDisabled = (): void => {
    const bothOff = !(st.tabsOn || st.bmOn);
    const scopeNoteText = st.tabsOn && st.bmOn ? '' : st.tabsOn ? 'Tabs only' : st.bmOn ? 'Bookmarks only' : 'Off';
    rowEl.classList.toggle('is-disabled', bothOff); hdr.pillBtn.classList.toggle('is-disabled', bothOff);
    if (bothOff) { rowEl.dataset.disabled = 'true'; hdr.pillBtn.dataset.disabled = 'true'; }
    else { delete rowEl.dataset.disabled; delete hdr.pillBtn.dataset.disabled; }
    hdr.scopeNote.textContent = scopeNoteText; hdr.scopeNote.hidden = scopeNoteText.length === 0;
    body.domainInput.disabled = st.busy || bothOff; body.domainHintEl.hidden = !bothOff;
    renderDomainLists(st, displayName(), body, options);
  };
  const body = buildCardFormBody(
    uid, bodyId, st.cat, st.activeColor, st.tabsOn, st.bmOn, canDelete, () => st.busy, applyColor,
    (nextTabs, nextBm) => {
      if (st.busy) return;
      st.tabsOn = nextTabs; st.bmOn = nextBm;
      st.cat = { ...st.cat, appliesToTabs: nextTabs, appliesToBookmarks: nextBm, enabled: nextTabs || nextBm };
      syncDisabled();
      if (!st.isNew) options.onToggleScope?.(st.cat.categoryKey, nextTabs, nextBm);
    },
  );
  const setExpanded = (next: boolean, notify = false): void => {
    st.expanded = next;
    rowEl.classList.toggle('is-expanded', st.expanded); rowEl.dataset.expanded = st.expanded ? 'true' : 'false';
    hdr.pillBtn.setAttribute('aria-expanded', String(st.expanded)); hdr.expandBtn.setAttribute('aria-expanded', String(st.expanded));
    if (!isNew) rowEl.draggable = !st.expanded;
    if (st.expanded) { rowEl.replaceChildren(hdr.headerEl, body.formEl); autoSizeTextarea(body.descInput); }
    else rowEl.replaceChildren(hdr.headerEl);
    syncHeader();
    if (notify) options.onToggleExpand?.(st.cat.categoryKey, st.expanded);
  };

  wireDomainInput(body.domainInput, () => setDomainErr(null), setDomainErr, (norm) => {
    if (st.busy || !(st.tabsOn || st.bmOn)) return;
    if (!st.pinned.includes(norm)) {
      st.pinned = [...st.pinned, norm].sort((a, b) => a.localeCompare(b));
      renderDomainLists(st, displayName(), body, options);
      if (!isNew) void options.onPinDomain?.(norm, st.cat.categoryKey);
    }
  });
  body.nameInput.addEventListener('input', () => { setDomainErr(null); syncHeader(); });
  hdr.pillBtn.addEventListener('click', () => setExpanded(!st.expanded, true));
  hdr.expandBtn.addEventListener('click', () => setExpanded(!st.expanded, true));
  body.deleteBtn?.addEventListener('click', () => { if (!st.busy) options.onDelete?.(st.cat.categoryKey); });
  body.saveBtn.addEventListener('click', () => submitCardSave(st, body, options, setDomainErr));
  body.cancelBtn.addEventListener('click', () => {
    if (st.busy) return;
    resetCardDraft(st, body, applyColor, setDomainErr);
    syncDisabled();
    if (!isNew) setExpanded(false, false);
    syncHeader(); options.onCancel();
  });

  syncDisabled(); setExpanded(st.expanded, false);
  return {
    rowEl,
    syncRules: (nextCat, nextRules) => { st.cat = nextCat; st.rules = nextRules; st.pinned = isNew ? st.pinned : getUnifiedPinnedDomains(nextCat, nextRules); st.learned = isNew ? [] : getCategoryLearnedRules(nextCat, nextRules); renderDomainLists(st, displayName(), body, options); },
    syncScopes: (nextCat) => { st.cat = nextCat; st.tabsOn = isTabCategoryEnabled(nextCat); st.bmOn = isBookmarkCategoryEnabled(nextCat); body.tabsSwitch.checked = st.tabsOn; body.bmSwitch.checked = st.bmOn; syncDisabled(); },
    focusName: () => { if (!st.expanded) setExpanded(true, false); body.nameInput.focus(); },
    setBusy: (nextBusy) => setCardBusyState(st, rowEl, body, nextBusy, syncDisabled),
  };
}

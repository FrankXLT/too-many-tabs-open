/**
 * Pure DOM renderers for the Bookmarks Reorganization Scope Sheet,
 * Proposal Progress/Action Footer Bar, and Dry-Run Proposal Preview Tree.
 */
import { WAVE7_HIERARCHY } from '../../src/config/constants';
import { SOFT_MAX_SUBGROUP_OPTIONS, clampMaxDepth, clampMinSubgroupItems, clampSoftMaxSubgroupItems, normalizeSubgroupBounds } from '../../src/grouping/hierarchyPolicy';
import type {
  BookmarkReorgMode, BookmarkReorgScopeOptions, CategoryEntry,
  ReorgProgressPhase, ReorgProposal, ReorgProposalBookmark, ReorgProposalFolder,
} from '../../src/models/types';
import type { CategorySplitSuggestion, DepthLevel } from '../../src/models/wave7Types';
import { createFaviconElement } from '../../src/ui/favicon';
import { createCaretDownIcon, createFolderIcon, createToolbarWindowIcon } from '../../src/ui/icons';
import { buildReorgSplitSuggestionsCard } from './categorySplitBannerView';
import { createEl } from './panelState';
import { decorateToolbarRootBookmarkRow, renderKeptOnToolbarRootSection } from './reorgToolbarRootView';

export type ReorgBooleanScopeKey = Exclude<keyof BookmarkReorgScopeOptions, 'maxDepth' | 'minSubgroupItems' | 'softMaxSubgroupItems'>;

export interface ReorgSheetState {
  open: boolean;
  mode: BookmarkReorgMode;
  scope: BookmarkReorgScopeOptions;
  guidance: string;
  busy: boolean;
  tweakOpen: boolean;
  tweakText: string;
  phase: ReorgProgressPhase;
  elapsedMs: number;
  error: string | null;
  accepting?: boolean;
}

export interface ReorgSheetCallbacks {
  onModeChange: (mode: BookmarkReorgMode) => void;
  onScopeToggle: (key: ReorgBooleanScopeKey, checked: boolean) => void;
  onMaxDepthChange?: (depth: DepthLevel) => void;
  onMinSubgroupItemsChange?: (minItems: number) => void;
  onSoftMaxSubgroupItemsChange?: (softMaxItems: number) => void;
  onPromoteSplit?: (suggestion: CategorySplitSuggestion) => void;
  onDismissSplit?: (suggestion: CategorySplitSuggestion) => void;
  onGuidanceInput: (value: string) => void;
  onPreview: () => void;
  onAccept: () => void;
  onToggleTweak: () => void;
  onTweakInput: (value: string) => void;
  onSubmitTweak: () => void;
  onReject: () => void;
}

interface FocusSnap { selector: string; start: number | null; end: number | null; }

const STRUCTURE_MODES: ReadonlyArray<{ value: BookmarkReorgMode; label: string }> = [
  { value: 'existing', label: 'Existing' },
  { value: 'category', label: 'Category' },
  { value: 'category_purpose', label: 'Category + Purpose' },
];
const SCOPE_OPTIONS: ReadonlyArray<{ key: ReorgBooleanScopeKey; label: string }> = [
  { key: 'drainLoose', label: 'Drain loose & Read Later' },
  { key: 'mergeDuplicates', label: 'Merge duplicate URLs' },
  { key: 'purposeSubfolders', label: 'Purpose subfolders (3+)' },
  { key: 'renameExisting', label: 'Rename existing folders' },
  { key: 'includeBookmarksBar', label: 'Include Bookmarks Bar' },
  { key: 'includeMobile', label: 'Include Mobile' },
  { key: 'retainToolbarQuickLaunch', label: 'Keep quick-launch links on Toolbar root' },
];
const DEPTH_LEVELS: readonly DepthLevel[] = [1, 2, 3];
const MIN_SUBGROUP_OPTIONS: readonly number[] = Array.from(
  { length: WAVE7_HIERARCHY.MIN_SUBGROUP_MAX - WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR + 1 },
  (_, i) => WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR + i,
);
const PHASE_LABELS: Record<ReorgProgressPhase, string> = {
  idle: '', local_rules: 'Local domain rules', sending: 'Sending to Gemini',
  waiting: 'Waiting', proposed: 'Here is the proposed',
  tweaked: 'Here is the proposed · Tweaked', error: 'Preview failed',
};
const EXCLUDE_FOOTNOTE = 'Excludes bookmarklets, TMTO Saved & TMTO Backups.';

const getSafeHostname = (rawUrl: string): string => {
  try { return new URL(rawUrl).hostname.replace(/^www\./i, ''); } catch { return ''; }
};
const formatElapsed = (ms: number): string => `${((Number.isFinite(ms) && ms > 0 ? ms : 0) / 1000).toFixed(1)}s`;

function captureInputFocus(container: HTMLElement, selector: string): FocusSnap | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLInputElement) || !container.contains(active) || !active.matches(selector)) return null;
  return { selector, start: active.selectionStart, end: active.selectionEnd };
}

function restoreInputFocus(container: HTMLElement, snap: FocusSnap | null): void {
  if (!snap) return;
  const input = container.querySelector<HTMLInputElement>(snap.selector);
  if (!input || input.disabled) return;
  input.focus();
  if (snap.start !== null && snap.end !== null) {
    try { input.setSelectionRange(snap.start, snap.end); } catch { /* ignore */ }
  }
}

function createActionBtn(label: string, className: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
  const btn = createEl('button', className, label);
  btn.type = 'button'; btn.disabled = disabled;
  btn.addEventListener('click', onClick);
  return btn;
}

function createSubmitInput(
  className: string, placeholder: string, ariaLabel: string, value: string,
  disabled: boolean, onInput: (v: string) => void, onEnter: () => void,
): HTMLInputElement {
  const input = createEl('input', className);
  input.type = 'text'; input.placeholder = placeholder; input.value = value; input.disabled = disabled;
  input.setAttribute('aria-label', ariaLabel);
  input.addEventListener('input', () => onInput(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (!disabled) onEnter(); }
  });
  return input;
}

function buildModeControl(state: ReorgSheetState, cb: ReorgSheetCallbacks): HTMLDivElement {
  const group = createEl('div', 'reorg-mode-group');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Target structure');
  STRUCTURE_MODES.forEach((opt, idx) => {
    const selected = state.mode === opt.value;
    const btn = createEl('button', selected ? 'reorg-mode-btn is-active' : 'reorg-mode-btn', opt.label);
    btn.type = 'button'; btn.dataset.mode = opt.value; btn.disabled = state.busy;
    btn.setAttribute('role', 'radio'); btn.setAttribute('aria-checked', String(selected));
    btn.tabIndex = selected ? 0 : -1;
    btn.addEventListener('click', () => { if (!state.busy && state.mode !== opt.value) cb.onModeChange(opt.value); });
    btn.addEventListener('keydown', (e) => {
      if (state.busy) return;
      const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      const next = STRUCTURE_MODES[(idx + step + STRUCTURE_MODES.length) % STRUCTURE_MODES.length];
      if (next) cb.onModeChange(next.value);
    });
    group.appendChild(btn);
  });
  return group;
}

function buildScopeGrid(state: ReorgSheetState, cb: ReorgSheetCallbacks): HTMLDivElement {
  const grid = createEl('div', 'reorg-checks');
  for (const item of SCOPE_OPTIONS) {
    if (item.key === 'retainToolbarQuickLaunch' && state.scope.includeBookmarksBar !== true) continue;
    const isPurpose = item.key === 'purposeSubfolders';
    const purposeLocked = isPurpose && state.mode !== 'category_purpose';
    const label = createEl('label', purposeLocked ? 'reorg-check is-disabled' : 'reorg-check');
    if (purposeLocked) label.dataset.disabled = 'true';
    const checkbox = createEl('input', 'reorg-checkbox');
    checkbox.type = 'checkbox'; checkbox.dataset.scopeKey = item.key;
    checkbox.checked = isPurpose ? state.mode === 'category_purpose' && state.scope.purposeSubfolders : Boolean(state.scope[item.key] ?? (item.key === 'retainToolbarQuickLaunch'));
    checkbox.disabled = state.busy || purposeLocked;
    checkbox.addEventListener('change', () => { if (!state.busy && !purposeLocked) cb.onScopeToggle(item.key, checkbox.checked); });
    label.append(checkbox, createEl('span', undefined, item.label));
    grid.appendChild(label);
  }
  return grid;
}

function createHierarchySelect(
  className: string, ariaLabel: string, options: readonly number[], selected: number, disabled: boolean,
): { select: HTMLSelectElement; optionEls: HTMLOptionElement[] } {
  const select = createEl('select', className) as HTMLSelectElement;
  select.setAttribute('aria-label', ariaLabel);
  select.disabled = disabled;
  const optionEls: HTMLOptionElement[] = [];
  for (const n of options) {
    const opt = createEl('option', undefined, String(n)) as HTMLOptionElement;
    opt.value = String(n);
    opt.selected = n === selected;
    optionEls.push(opt);
    select.appendChild(opt);
  }
  select.value = String(selected);
  return { select, optionEls };
}

function syncSoftMaxOptionState(optionEls: readonly HTMLOptionElement[], minVal: number, selectedSoftMax: number): void {
  const minRequired = 2 * minVal;
  for (const opt of optionEls) {
    const val = Number(opt.value);
    opt.disabled = val < minRequired;
    opt.selected = val === selectedSoftMax;
  }
}

function buildHierarchyRow(state: ReorgSheetState, cb: ReorgSheetCallbacks): HTMLDivElement {
  const row = createEl('div', 'reorg-hierarchy-row');
  const depthField = createEl('div', 'reorg-control-pair reorg-hierarchy-field');
  depthField.appendChild(createEl('span', 'reorg-sheet-label', 'Max depth'));
  const depthGroup = createEl('div', 'reorg-depth-group');
  depthGroup.setAttribute('role', 'group');
  depthGroup.setAttribute('aria-label', 'Max depth');

  const currentDepth = clampMaxDepth(state.scope.maxDepth, 'bookmarks');
  const bounds = normalizeSubgroupBounds(state.scope.minSubgroupItems, state.scope.softMaxSubgroupItems);
  const subgroupDisabled = state.busy || currentDepth === 1 || state.mode === 'category';

  const minPair = createEl('div', 'reorg-control-pair reorg-hierarchy-field');
  minPair.appendChild(createEl('span', 'reorg-sheet-label', 'Min'));
  const { select: minSelect, optionEls: minOptions } = createHierarchySelect(
    'reorg-min-items-select reorg-hierarchy-select', 'Min subgroup items',
    MIN_SUBGROUP_OPTIONS, bounds.minSubgroupItems, subgroupDisabled,
  );
  minPair.appendChild(minSelect);

  const softMaxPair = createEl('div', 'reorg-control-pair reorg-hierarchy-field');
  softMaxPair.appendChild(createEl('span', 'reorg-sheet-label', 'Soft max'));
  const { select: softMaxSelect, optionEls: softMaxOptions } = createHierarchySelect(
    'reorg-hierarchy-select', 'Soft max subgroup items',
    SOFT_MAX_SUBGROUP_OPTIONS, bounds.softMaxSubgroupItems, subgroupDisabled,
  );
  syncSoftMaxOptionState(softMaxOptions, bounds.minSubgroupItems, bounds.softMaxSubgroupItems);
  softMaxPair.appendChild(softMaxSelect);

  const depthButtons: HTMLButtonElement[] = [];
  for (const depth of DEPTH_LEVELS) {
    const selected = currentDepth === depth;
    const btn = createEl('button', selected ? 'reorg-depth-btn is-active' : 'reorg-depth-btn', String(depth));
    btn.type = 'button'; btn.dataset.depth = String(depth); btn.disabled = state.busy;
    btn.setAttribute('aria-pressed', String(selected));
    btn.setAttribute('aria-label', `Max depth ${depth}`);
    btn.addEventListener('click', () => {
      if (state.busy) return;
      state.scope.maxDepth = depth;
      for (const sibling of depthButtons) {
        const active = sibling.dataset.depth === String(depth);
        sibling.setAttribute('aria-pressed', String(active));
        if (active) sibling.classList.add('is-active');
        else sibling.classList.remove('is-active');
      }
      const nextDisabled = state.busy || depth === 1 || state.mode === 'category';
      minSelect.disabled = nextDisabled;
      softMaxSelect.disabled = nextDisabled;
      cb.onMaxDepthChange?.(depth);
    });
    depthButtons.push(btn);
    depthGroup.appendChild(btn);
  }
  depthField.appendChild(depthGroup);

  const handleSubgroupChange = (source: 'min' | 'softMax'): void => {
    const select = source === 'min' ? minSelect : softMaxSelect;
    if (state.busy || select.disabled) return;
    const prevScope = state.scope;
    const prevSoftMax = clampSoftMaxSubgroupItems(
      prevScope.softMaxSubgroupItems ?? Number(softMaxSelect.value),
      clampMinSubgroupItems(prevScope.minSubgroupItems),
    );
    const next = normalizeSubgroupBounds(Number(minSelect.value), Number(softMaxSelect.value));
    if (source === 'min') {
      minSelect.value = String(next.minSubgroupItems);
      for (const opt of minOptions) opt.selected = Number(opt.value) === next.minSubgroupItems;
    }
    softMaxSelect.value = String(next.softMaxSubgroupItems);
    syncSoftMaxOptionState(softMaxOptions, next.minSubgroupItems, next.softMaxSubgroupItems);
    if (source === 'min') {
      cb.onMinSubgroupItemsChange?.(next.minSubgroupItems);
      if (next.softMaxSubgroupItems !== prevSoftMax) cb.onSoftMaxSubgroupItemsChange?.(next.softMaxSubgroupItems);
    } else {
      cb.onSoftMaxSubgroupItemsChange?.(next.softMaxSubgroupItems);
    }
    if (state.scope === prevScope) {
      state.scope.minSubgroupItems = next.minSubgroupItems;
      state.scope.softMaxSubgroupItems = next.softMaxSubgroupItems;
    }
  };
  minSelect.addEventListener('change', () => handleSubgroupChange('min'));
  softMaxSelect.addEventListener('change', () => handleSubgroupChange('softMax'));

  row.append(depthField, minPair, softMaxPair);
  return row;
}

/** Renders the collapsible bookmark reorganization scope sheet into `container`. */
export function renderReorgSheet(container: HTMLElement, state: ReorgSheetState, cb: ReorgSheetCallbacks): void {
  if (!state.open) { container.hidden = true; container.replaceChildren(); return; }
  const focusSnap = captureInputFocus(container, '.reorg-guidance-input');
  container.hidden = false;

  const guidanceRow = createEl('div', 'reorg-guidance-row');
  guidanceRow.append(
    createSubmitInput('text-input reorg-guidance-input', 'Guidance...', 'Reorganization guidance',
      state.guidance, state.busy, cb.onGuidanceInput, cb.onPreview),
    createActionBtn('Preview', 'reorg-preview-btn', state.busy, () => { if (!state.busy) cb.onPreview(); }),
  );
  const children: HTMLElement[] = [
    buildModeControl(state, cb),
    buildScopeGrid(state, cb),
    buildHierarchyRow(state, cb),
    guidanceRow,
    createEl('p', 'reorg-exclusion-note', EXCLUDE_FOOTNOTE),
  ];
  if (state.error !== null && state.error.length > 0) {
    const errEl = createEl('p', 'reorg-error', state.error);
    errEl.setAttribute('role', 'alert');
    children.push(errEl);
  }
  container.replaceChildren(...children);
  restoreInputFocus(container, focusSnap);
}

/** Formats a reorganization progress phase into concise status-footer copy. */
export function formatProposalPhaseLabel(phase: ReorgProgressPhase): string {
  return PHASE_LABELS[phase] ?? '';
}

function buildTweakRow(state: ReorgSheetState, cb: ReorgSheetCallbacks): HTMLDivElement {
  const row = createEl('div', 'proposal-tweak-row');
  row.append(
    createSubmitInput('text-input proposal-tweak-input', 'Tweak instruction...', 'Tweak proposal',
      state.tweakText, state.busy, cb.onTweakInput, cb.onSubmitTweak),
    createActionBtn('Apply', 'proposal-btn is-accept', state.busy, () => { if (!state.busy) cb.onSubmitTweak(); }),
  );
  return row;
}

/** Renders the proposal progress bar, optional tweak input row, and Accept/Tweak/Reject footer. */
export function renderProposalBar(
  container: HTMLElement, state: ReorgSheetState, proposal: ReorgProposal | null, cb: ReorgSheetCallbacks,
): void {
  if (state.phase === 'idle' && !proposal && !state.error) {
    container.hidden = true; container.dataset.phase = 'idle'; container.replaceChildren(); return;
  }
  const focusSnap = captureInputFocus(container, '.proposal-tweak-input');
  container.hidden = false; container.dataset.phase = state.phase;

  const nodes: HTMLElement[] = [];
  if (state.tweakOpen && proposal && !state.busy) nodes.push(buildTweakRow(state, cb));

  const footerRow = createEl('div', 'proposal-footer-row');
  const statusWrap = createEl('div', 'proposal-status');
  const dot = createEl('span', 'proposal-status-dot');
  dot.dataset.phase = state.phase; dot.setAttribute('aria-hidden', 'true');
  const labelText = state.phase === 'error'
    ? (state.error || formatProposalPhaseLabel(state.phase))
    : (formatProposalPhaseLabel(state.phase) || (state.error ?? ''));
  const label = createEl('span', 'proposal-status-text', labelText);
  label.setAttribute('role', 'status'); label.setAttribute('aria-live', 'polite'); label.setAttribute('aria-atomic', 'true');
  if (labelText) label.title = labelText;
  const timer = createEl('span', 'proposal-timer', formatElapsed(state.elapsedMs));
  timer.setAttribute('aria-hidden', 'true');
  statusWrap.append(dot, label, timer);
  footerRow.appendChild(statusWrap);

  if (proposal) {
    const actions = createEl('div', 'proposal-actions');
    const tweakBtn = createActionBtn('Tweak', 'proposal-btn proposal-tweak-btn', state.busy, () => cb.onToggleTweak());
    tweakBtn.setAttribute('aria-expanded', String(state.tweakOpen));
    actions.append(
      createActionBtn('Accept', 'proposal-btn is-accept', state.busy, () => cb.onAccept()),
      tweakBtn,
      createActionBtn('Reject', 'proposal-btn', Boolean(state.accepting), () => cb.onReject()),
    );
    footerRow.appendChild(actions);
  }
  nodes.push(footerRow);
  container.replaceChildren(...nodes);
  restoreInputFocus(container, focusSnap);
}

function countProposalBookmarks(folder: ReorgProposalFolder): number {
  let count = 0;
  for (const child of folder.children) count += child.kind === 'folder' ? countProposalBookmarks(child) : 1;
  return count;
}

function createCategoryDotSlot(category: CategoryEntry | undefined): HTMLSpanElement {
  const slot = createEl('span', 'bm-cat-dot-slot');
  if (!category) return slot;
  const pill = createEl('span', 'bm-cat-pill');
  pill.dataset.groupColor = category.color; pill.title = category.label;
  const dot = createEl('span', 'bm-cat-dot');
  dot.setAttribute('aria-hidden', 'true');
  pill.append(dot, createEl('span', 'bm-cat-label', category.label));
  slot.appendChild(pill);
  return slot;
}

function createDisabledToolbarBtn(state: 'full' | 'partial' | 'none', label: string): HTMLButtonElement {
  const btn = createEl('button', 'bm-toolbar-btn');
  btn.type = 'button'; btn.disabled = true; btn.dataset.toolbar = state;
  const desc = state === 'full' ? `${label} (on Bookmarks Bar)`
    : state === 'partial' ? `${label} (partially on Bookmarks Bar)` : `${label} (not on Bookmarks Bar)`;
  btn.title = desc; btn.setAttribute('aria-label', desc);
  btn.appendChild(createToolbarWindowIcon(state));
  return btn;
}

function renderProposalBookmark(
  bookmark: ReorgProposalBookmark, catByKey: ReadonlyMap<string, CategoryEntry>, onToggleRetainItem?: (bookmarkId: string, retain: boolean) => void,
): HTMLDivElement {
  const row = createEl('div', 'bm-leaf-row');
  row.dataset.bookmarkId = bookmark.bookmarkId; row.dataset.action = bookmark.action; row.dataset.sourceRoot = bookmark.sourceRoot;
  const host = getSafeHostname(bookmark.url);
  const label = bookmark.title || host || bookmark.url || 'Untitled';
  const main = createEl('div', 'bm-leaf-main');
  const favicon = createFaviconElement(bookmark.url, undefined, 16);
  favicon.classList.add('bm-favicon');
  const titleEl = createEl('span', 'bm-title', label);
  titleEl.title = host ? `${label} — ${host}` : label;
  main.append(favicon, titleEl);
  if (host) main.appendChild(createEl('span', 'bm-domain', host));
  const cat = bookmark.categoryKey ? catByKey.get(bookmark.categoryKey) : undefined;
  row.append(main, createCategoryDotSlot(cat), createDisabledToolbarBtn(bookmark.toolbarPromoted ? 'full' : 'none', label));
  if (onToggleRetainItem) decorateToolbarRootBookmarkRow(row, bookmark, (id) => onToggleRetainItem(id, true));
  return row;
}

function renderProposalFolder(
  folder: ReorgProposalFolder, catByKey: ReadonlyMap<string, CategoryEntry>, onToggleRetainItem?: (bookmarkId: string, retain: boolean) => void,
): HTMLDivElement {
  const title = folder.title || 'Untitled folder';
  const wrapper = createEl('div', 'bm-folder'); wrapper.dataset.action = folder.action;
  const row = createEl('div', 'bm-folder-row'); row.dataset.action = folder.action;
  if (folder.isPurposeSubfolder) row.dataset.purpose = 'true';

  const toggle = createEl('button', 'bm-folder-toggle');
  toggle.type = 'button'; toggle.setAttribute('aria-expanded', 'true'); toggle.setAttribute('aria-label', `Collapse ${title}`);
  const caret = createEl('span', 'bm-section-caret'); caret.setAttribute('aria-hidden', 'true'); caret.appendChild(createCaretDownIcon());
  const icon = createFolderIcon(); icon.setAttribute('aria-hidden', 'true');
  const titleEl = createEl('span', 'bm-title', title); titleEl.title = title;
  toggle.append(caret, icon, titleEl);
  row.appendChild(toggle);

  if (folder.action === 'create' || folder.action === 'rename') {
    const tag = createEl('span', 'bm-action-tag', folder.action === 'create' ? 'new' : 'renamed');
    tag.dataset.action = folder.action;
    if (folder.action === 'rename' && folder.originalTitle) tag.title = `Was: ${folder.originalTitle}`;
    row.appendChild(tag);
  }
  const cat = folder.categoryKey ? catByKey.get(folder.categoryKey) : undefined;
  row.append(createEl('span', 'bm-count-badge', String(countProposalBookmarks(folder))), createCategoryDotSlot(cat), createDisabledToolbarBtn(folder.toolbarState, title));
  wrapper.appendChild(row);

  if (folder.children.length > 0) {
    const childrenWrap = createEl('div', 'bm-trunk-children');
    for (const child of folder.children) {
      childrenWrap.appendChild(child.kind === 'folder' ? renderProposalFolder(child, catByKey, onToggleRetainItem) : renderProposalBookmark(child, catByKey, onToggleRetainItem));
    }
    toggle.addEventListener('click', () => {
      const next = toggle.getAttribute('aria-expanded') === 'false';
      toggle.setAttribute('aria-expanded', String(next));
      toggle.setAttribute('aria-label', `${next ? 'Collapse' : 'Expand'} ${title}`);
      childrenWrap.hidden = !next;
    });
    wrapper.appendChild(childrenWrap);
  } else toggle.disabled = true;
  return wrapper;
}

/** Renders the dry-run bookmark reorganization proposal tree using live CR2023 bookmark DOM classes. */
export function renderProposalPreviewTree(
  container: HTMLElement,
  proposal: ReorgProposal,
  categories: readonly CategoryEntry[],
  cb?: Pick<ReorgSheetCallbacks, 'onPromoteSplit' | 'onDismissSplit'> & { onToggleRetainItem?: (bookmarkId: string, retain: boolean) => void },
): void {
  const catByKey = new Map<string, CategoryEntry>();
  for (const cat of categories) catByKey.set(cat.categoryKey, cat);

  const summary = [`${proposal.stats.movedCount} moved`, `${proposal.stats.createdFolders} new`, `${proposal.stats.dedupedCount} deduped`];
  if (proposal.stats.renamedFolders > 0) summary.push(`${proposal.stats.renamedFolders} renamed`);
  if (proposal.stats.promotedCount > 0) summary.push(`${proposal.stats.promotedCount} bar`);
  if ((proposal.stats.retainedCount ?? 0) > 0) summary.push(`${proposal.stats.retainedCount} kept on bar`);

  const header = createEl('div', 'proposal-preview-header');
  const summaryEl = createEl('span', 'proposal-preview-summary', summary.join(' · '));
  if (proposal.excludedCount > 0) summaryEl.title = `${proposal.excludedCount} excluded`;
  const engineBadge = createEl('span', 'proposal-engine-badge', proposal.engine === 'local' ? 'Local rules' : (proposal.modelId || 'Gemini'));
  engineBadge.dataset.engine = proposal.engine;
  header.append(createEl('span', 'proposal-preview-title', 'Proposed structure'), summaryEl, engineBadge);

  const nodes: HTMLElement[] = [header];
  if (proposal.fallbackReason) {
    const note = createEl('p', 'proposal-fallback-note', proposal.fallbackReason);
    note.setAttribute('role', 'note'); nodes.push(note);
  }
  if (proposal.splitSuggestions?.length) {
    const splitCard = buildReorgSplitSuggestionsCard(proposal.splitSuggestions, { onPromote: (s) => cb?.onPromoteSplit?.(s), onDismiss: (s) => cb?.onDismissSplit?.(s) });
    if (splitCard) nodes.push(splitCard);
  }
  if (proposal.retainedToolbarItems?.length) {
    nodes.push(renderKeptOnToolbarRootSection(proposal.retainedToolbarItems, (id) => cb?.onToggleRetainItem?.(id, false)));
  }
  if (proposal.rootFolders.length === 0) nodes.push(createEl('p', 'bm-empty', 'No folders in proposal.'));
  else {
    const rootWrap = createEl('div', 'bm-root proposal-preview-tree');
    for (const folder of proposal.rootFolders) rootWrap.appendChild(renderProposalFolder(folder, catByKey, cb?.onToggleRetainItem));
    nodes.push(rootWrap);
  }
  container.replaceChildren(...nodes);
}

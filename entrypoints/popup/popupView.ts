import { filterCachedModels, getModelSpeedHint } from '../../src/ai/geminiAdapter';
import { DEFAULT_GEMINI_MODEL, GROUP_TITLE_MAX_LEN, TAB_GROUP_COLORS, TAB_GROUP_COLOR_HEX } from '../../src/config/constants';
import type {
  ActiveRunKind,
  ActiveRunState,
  ActivityEntry,
  CachedModelEntry,
  CategoryEntry,
  ScopeMode,
  TabGroupColor,
} from '../../src/models/types';

export const SCOPE_LABELS: Record<ScopeMode, string> = {
  organize_ungrouped: 'Organize Ungrouped',
  clean_window: 'Clean This Window',
  clean_all_windows: 'Clean All Windows',
};

export interface CategoryPatch {
  label: string;
  description: string;
  color: TabGroupColor;
  excludeHints: string[];
}

export interface CategoryHandlers {
  onToggle(key: string, enabled: boolean): void;
  onSave(key: string, patch: CategoryPatch): void;
  onDelete(key: string): void;
}

interface EditorOptions {
  initial: CategoryPatch;
  submitLabel: string;
  onSubmit: (draft: CategoryPatch) => void;
  onCancel: () => void;
  onDelete?: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
let nextFormUid = 0;

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  attrs?: Record<string, string>,
  ...children: Node[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  }
  if (children.length > 0) node.append(...children);
  return node;
}

function createPencilIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs: Record<string, string> = {
    width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z');
  svg.appendChild(path);
  return svg;
}

function formatCategoryDescription(cat: CategoryEntry): string {
  const desc = cat.description.trim();
  if (cat.excludeHints.length === 0) return desc;
  const excl = `Excludes (${cat.excludeHints.length}): ${cat.excludeHints.join(', ')}`;
  return desc.length > 0 ? `${desc} · ${excl}` : excl;
}

function createColorPicker(initialColor: TabGroupColor, onChange: (color: TabGroupColor) => void): HTMLElement {
  const group = createEl('div', undefined, undefined, { role: 'group', 'aria-label': 'Group color' });
  Object.assign(group.style, { display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px' });
  const buttons = new Map<TabGroupColor, HTMLButtonElement>();

  const applySelection = (activeColor: TabGroupColor): void => {
    for (const [color, btn] of buttons) {
      const selected = color === activeColor;
      btn.setAttribute('aria-pressed', String(selected));
      btn.style.boxShadow = selected ? '0 0 0 2px #ffffff, 0 0 0 4px #1a73e8' : 'none';
    }
  };

  for (const color of TAB_GROUP_COLORS) {
    const btn = createEl('button', undefined, undefined, { type: 'button', 'aria-label': color, title: color });
    Object.assign(btn.style, {
      width: '24px', height: '24px', minWidth: '24px', minHeight: '24px', padding: '0',
      border: '1px solid rgba(32, 33, 36, 0.22)', borderRadius: '50%',
      backgroundColor: TAB_GROUP_COLOR_HEX[color], cursor: 'pointer',
    });
    btn.addEventListener('click', () => {
      applySelection(color);
      onChange(color);
    });
    buttons.set(color, btn);
    group.appendChild(btn);
  }

  applySelection(initialColor);
  return group;
}

function createLabeledField(
  id: string,
  labelText: string,
  control: HTMLInputElement | HTMLTextAreaElement,
): HTMLDivElement {
  control.id = id;
  control.className = 'text-input';
  const label = createEl('label', 'field-label', labelText, { for: id });
  return createEl('div', undefined, undefined, undefined, label, control);
}

function buildCategoryEditorForm(options: EditorOptions): {
  form: HTMLFormElement;
  labelInput: HTMLInputElement;
} {
  const uid = ++nextFormUid;
  const form = createEl('form');
  Object.assign(form.style, { display: 'flex', flexDirection: 'column', gap: '8px' });
  let selectedColor: TabGroupColor = options.initial.color;

  const labelInput = createEl('input', undefined, undefined, { type: 'text', placeholder: 'Category label' });
  labelInput.value = options.initial.label;
  labelInput.maxLength = GROUP_TITLE_MAX_LEN;

  const descInput = createEl('textarea', undefined, undefined, { rows: '2', placeholder: 'Topics and tabs for this category' });
  descInput.value = options.initial.description;

  const excludesInput = createEl('input', undefined, undefined, { type: 'text', placeholder: 'Comma-separated keywords or domains' });
  excludesInput.value = options.initial.excludeHints.join(', ');

  const colorGroup = createEl(
    'div', undefined, undefined, undefined,
    createEl('span', 'field-label', 'Color'),
    createColorPicker(selectedColor, (color) => { selectedColor = color; }),
  );

  const errorEl = createEl('div', 'status-line', undefined, { role: 'status', 'aria-live': 'polite' });
  errorEl.hidden = true;

  const saveBtn = createEl('button', 'btn-primary', options.submitLabel, { type: 'submit' });
  const cancelBtn = createEl('button', 'btn-secondary', 'Cancel', { type: 'button' });
  cancelBtn.addEventListener('click', options.onCancel);
  const actions = createEl('div', 'btn-row', undefined, undefined, saveBtn, cancelBtn);

  if (options.onDelete) {
    const deleteBtn = createEl('button', 'btn-text', 'Remove', { type: 'button', 'aria-label': `Remove ${options.initial.label}` });
    deleteBtn.addEventListener('click', options.onDelete);
    actions.appendChild(deleteBtn);
  }

  form.append(
    createLabeledField(`cat-label-${uid}`, 'Label', labelInput),
    createLabeledField(`cat-desc-${uid}`, 'Description', descInput),
    createLabeledField(`cat-excl-${uid}`, 'Exclude hints', excludesInput),
    colorGroup, errorEl, actions,
  );

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const label = labelInput.value.trim();
    if (label.length === 0) {
      setStatusMessage(errorEl, 'Enter a category label.', 'error');
      labelInput.focus();
      return;
    }
    setStatusMessage(errorEl, '');
    const excludeHints = excludesInput.value.split(',').map((s) => s.trim()).filter(Boolean);
    options.onSubmit({ label, description: descInput.value.trim(), color: selectedColor, excludeHints });
  });

  return { form, labelInput };
}

export function renderCategoryList(
  container: HTMLElement,
  categories: CategoryEntry[],
  editingKey: string | null,
  onStartEdit: (key: string | null) => void,
  handlers: CategoryHandlers,
): void {
  container.replaceChildren();
  const canDelete = categories.length > 1;

  for (const cat of categories) {
    const isEditing = editingKey === cat.categoryKey;
    const checkbox = createEl('input', 'checkbox-input', undefined, { type: 'checkbox', 'aria-label': `Enable ${cat.label}` });
    checkbox.checked = cat.enabled;
    checkbox.addEventListener('change', () => handlers.onToggle(cat.categoryKey, checkbox.checked));

    const dot = createEl('span', 'swatch-dot', undefined, { 'aria-hidden': 'true' });
    dot.dataset.color = cat.color;
    dot.style.backgroundColor = TAB_GROUP_COLOR_HEX[cat.color];

    const textCol = createEl(
      'span', 'category-text', undefined, undefined,
      createEl('span', 'category-name', cat.label),
      createEl('span', 'category-desc', formatCategoryDescription(cat)),
    );
    const checkWrap = createEl('label', 'category-check-wrap', undefined, undefined, checkbox, dot, textCol);

    const editBtn = createEl(
      'button', 'icon-btn', undefined,
      { type: 'button', title: 'Edit category', 'aria-label': `Edit ${cat.label}`, 'aria-expanded': String(isEditing) },
      createPencilIcon(),
    );
    editBtn.addEventListener('click', () => onStartEdit(isEditing ? null : cat.categoryKey));
    container.appendChild(createEl('div', 'category-row', undefined, undefined, checkWrap, editBtn));

    if (isEditing) {
      const { form } = buildCategoryEditorForm({
        initial: { label: cat.label, description: cat.description, color: cat.color, excludeHints: [...cat.excludeHints] },
        submitLabel: 'Save',
        onSubmit: (patch) => handlers.onSave(cat.categoryKey, patch),
        onCancel: () => onStartEdit(null),
        onDelete: canDelete ? () => handlers.onDelete(cat.categoryKey) : undefined,
      });
      container.appendChild(createEl('div', 'inline-editor', undefined, undefined, form));
    }
  }
}

export function renderAddCategoryForm(
  container: HTMLElement,
  onCreate: (draft: CategoryPatch) => void,
  onCancel: () => void,
): void {
  container.replaceChildren();
  container.hidden = false;
  const { form, labelInput } = buildCategoryEditorForm({
    initial: { label: '', description: '', color: 'blue', excludeHints: [] },
    submitLabel: 'Add Category',
    onSubmit: onCreate,
    onCancel,
  });
  container.appendChild(form);
  labelInput.focus();
}

export function renderModelOptions(
  select: HTMLSelectElement,
  models: CachedModelEntry[],
  selectedModelId: string | undefined,
  hasKey: boolean,
): void {
  select.replaceChildren();

  const sorted = models.length === 0 ? [] : filterCachedModels(models);
  if (sorted.length === 0) {
    select.appendChild(
      createEl('option', undefined, `${DEFAULT_GEMINI_MODEL} — Fastest default · Minimal thinking`, { value: DEFAULT_GEMINI_MODEL }),
    );
    select.value = DEFAULT_GEMINI_MODEL;
    select.disabled = !hasKey;
    return;
  }

  for (const model of sorted) {
    const speedHint = getModelSpeedHint(model.id);
    const hasDistinctName = Boolean(model.displayName && model.displayName !== model.id);
    const label = hasDistinctName
      ? `${model.displayName} — ${speedHint} (${model.id})`
      : `${model.id} — ${speedHint}`;
    select.appendChild(createEl('option', undefined, label, { value: model.id }));
  }

  const hasSelected = Boolean(selectedModelId && sorted.some((m) => m.id === selectedModelId));
  const firstModel = sorted[0];
  if (hasSelected && selectedModelId) {
    select.value = selectedModelId;
  } else if (firstModel) {
    select.value = firstModel.id;
  }
  select.disabled = false;
}

export function renderProtectedDomains(
  container: HTMLElement,
  domains: string[],
  onRemove: (domain: string) => void,
): void {
  container.replaceChildren();

  if (domains.length === 0) {
    container.appendChild(createEl('p', 'helper-text', 'No custom protected domains added.'));
    return;
  }

  for (const domain of domains) {
    const removeBtn = createEl('button', 'btn-secondary btn-compact', 'Remove', {
      type: 'button',
      'aria-label': `Remove ${domain}`,
    });
    removeBtn.addEventListener('click', () => onRemove(domain));
    const nameEl = createEl('span', 'domain-pattern', domain);
    container.appendChild(createEl('div', 'domain-row', undefined, undefined, nameEl, removeBtn));
  }
}

export function setStatusMessage(
  el: HTMLElement,
  message: string,
  tone: 'neutral' | 'success' | 'error' = 'neutral',
): void {
  el.textContent = message;
  el.hidden = message.trim().length === 0;
  el.setAttribute('data-tone', tone);
}

const ACTIVE_RUN_LABELS: Record<ActiveRunKind, string> = {
  organize: 'Organizing...',
  undo: 'Undoing...',
  verify_models: 'Verifying models...',
};

/** Formats an ISO timestamp into local 24-hour `HH:MM:SS` or empty string if invalid. */
export function formatActivityTime(iso: string): string {
  if (!iso || iso.trim().length === 0) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Renders the chronological activity log feed or calm empty state into the container. */
export function renderActivityLog(container: HTMLElement, entries: ActivityEntry[]): void {
  container.replaceChildren();

  if (entries.length === 0) {
    container.appendChild(
      createEl('div', 'activity-empty', 'No activity yet. Run Organize, Undo, or Verify Models to see live progress.'),
    );
    return;
  }

  for (const entry of entries) {
    const timeEl = createEl('time', 'activity-time', formatActivityTime(entry.at), { datetime: entry.at });
    const msgEl = createEl('span', 'activity-msg', entry.message);
    container.appendChild(createEl('div', 'activity-entry', undefined, { 'data-tone': entry.tone }, timeEl, msgEl));
  }
}

/** Updates the live activity tab dot visibility and status label for the active worker run. */
export function updateActivityIndicator(
  dotEl: HTMLElement,
  stateEl: HTMLElement,
  activeRun: ActiveRunState,
): void {
  dotEl.hidden = !activeRun.running;
  if (!activeRun.running) {
    stateEl.textContent = 'Idle';
    return;
  }
  stateEl.textContent = activeRun.kind ? ACTIVE_RUN_LABELS[activeRun.kind] : 'Running...';
}

/** Wires two-step inline confirmation for resetting categories to defaults without modal prompts. */
export function bindResetDefaultsControls(
  resetBtn: HTMLButtonElement,
  confirmBar: HTMLElement,
  cancelBtn: HTMLButtonElement,
  confirmBtn: HTMLButtonElement,
  onConfirm: () => void,
): void {
  const hideAndFocusReset = (): void => {
    confirmBar.hidden = true;
    resetBtn.focus();
  };
  resetBtn.addEventListener('click', () => {
    const opening = confirmBar.hidden;
    confirmBar.hidden = !opening;
    if (opening) cancelBtn.focus();
  });
  cancelBtn.addEventListener('click', hideAndFocusReset);
  confirmBtn.addEventListener('click', () => {
    hideAndFocusReset();
    onConfirm();
  });
  confirmBar.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    hideAndFocusReset();
  });
}

/**
 * Pure DOM renderers for Wave 7 subcategory-to-category split suggestions:
 * the single-line Live Tabs banner and the embedded Reorganize sheet card.
 */

import type { TabGroupColor } from '../../src/models/types';
import type { CategorySplitSuggestion } from '../../src/models/wave7Types';
import { createEl } from './panelState';

/** Interaction callbacks for resolving a live subcategory split suggestion banner. */
export type SplitBannerCallbacks = {
  onPromote(s: CategorySplitSuggestion): void;
  onKeepAsSubgroup(s: CategorySplitSuggestion): void;
  onDismiss(s: CategorySplitSuggestion): void;
};

/** Creates a calm CR2023 color dot bound to the category color token scale. */
function createColorDot(color: TabGroupColor): HTMLSpanElement {
  const dot = createEl('span', 'swatch-dot');
  dot.dataset.groupColor = color || 'grey';
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

/** Creates a typed button element with an accessible label and click handler. */
function createActionButton(
  label: string,
  className: string,
  ariaLabel: string,
  onClick: () => void,
): HTMLButtonElement {
  const btn = createEl('button', className, label);
  btn.type = 'button';
  btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', onClick);
  return btn;
}

/** Builds one compact row inside the Reorganize Category Split Suggestions card. */
function createReorgSplitRow(
  suggestion: CategorySplitSuggestion,
  cb: { onPromote(s: CategorySplitSuggestion): void; onDismiss(s: CategorySplitSuggestion): void },
): HTMLLIElement {
  const row = createEl('li', 'reorg-split-item');
  const info = createEl('div', 'reorg-split-item-info');
  const top = createEl('div', 'reorg-split-item-top');
  const name = createEl('span', 'reorg-split-item-name', suggestion.subcategoryLabel);
  name.title = suggestion.subcategoryLabel;
  const meta = createEl(
    'span',
    'reorg-split-item-meta',
    `${suggestion.parentCategoryLabel} \u2192 ${suggestion.itemCount}`,
  );
  top.append(createColorDot(suggestion.proposedColor), name, meta);

  const reason = createEl('p', 'reorg-split-item-reason', suggestion.reason);
  info.append(top, reason);

  const actions = createEl('div', 'reorg-split-actions');
  actions.append(
    createActionButton(
      'Promote',
      'reorg-split-btn is-primary',
      `Promote ${suggestion.subcategoryLabel} to its own category`,
      () => cb.onPromote(suggestion),
    ),
    createActionButton(
      'Dismiss',
      'reorg-split-btn',
      `Dismiss split suggestion for ${suggestion.subcategoryLabel}`,
      () => cb.onDismiss(suggestion),
    ),
  );

  row.append(info, actions);
  return row;
}

/**
 * Renders or hides the single-line Category Split Suggestion banner inside `el`.
 * Uses plain-text DOM construction with `document.createElement` and `textContent`.
 */
export function renderSplitSuggestionBanner(
  el: HTMLElement,
  suggestion: CategorySplitSuggestion | null,
  cb: SplitBannerCallbacks,
): void {
  if (!suggestion) {
    el.hidden = true;
    el.replaceChildren();
    delete el.dataset.splitId;
    return;
  }

  el.hidden = false;
  el.dataset.splitId = suggestion.id;
  el.replaceChildren();

  const main = createEl('div', 'split-banner-main');
  const text = createEl(
    'span',
    'split-banner-text',
    `Split "${suggestion.subcategoryLabel}" (${suggestion.itemCount}) into its own Category?`,
  );
  main.append(createColorDot(suggestion.proposedColor), text);

  const actions = createEl('div', 'split-banner-actions');
  actions.append(
    createActionButton(
      'Promote',
      'split-btn split-btn-primary',
      `Promote ${suggestion.subcategoryLabel} into its own Category`,
      () => cb.onPromote(suggestion),
    ),
    createActionButton(
      'Keep as Subgroup',
      'split-btn split-btn-secondary',
      `Keep ${suggestion.subcategoryLabel} as Subgroup`,
      () => cb.onKeepAsSubgroup(suggestion),
    ),
    createActionButton(
      'Dismiss',
      'split-btn split-btn-ghost',
      `Dismiss split suggestion for ${suggestion.subcategoryLabel}`,
      () => cb.onDismiss(suggestion),
    ),
  );

  el.append(main, actions);
}

/**
 * Builds the compact Reorganize card listing pending Category Split Suggestions,
 * or returns `null` when there are no suggestions to show.
 */
export function buildReorgSplitSuggestionsCard(
  suggestions: ReadonlyArray<CategorySplitSuggestion>,
  cb: { onPromote(s: CategorySplitSuggestion): void; onDismiss(s: CategorySplitSuggestion): void },
): HTMLElement | null {
  if (suggestions.length === 0) return null;

  const card = createEl('section', 'reorg-split-card');
  card.setAttribute('aria-label', 'Category Split Suggestions');

  const head = createEl('div', 'reorg-split-head');
  const title = createEl('h4', 'reorg-split-title', 'Category Split Suggestions');
  const badge = createEl('span', 'reorg-split-badge', String(suggestions.length));
  head.append(title, badge);

  const list = createEl('ul', 'reorg-split-list');
  for (const suggestion of suggestions) {
    list.append(createReorgSplitRow(suggestion, cb));
  }

  card.append(head, list);
  return card;
}

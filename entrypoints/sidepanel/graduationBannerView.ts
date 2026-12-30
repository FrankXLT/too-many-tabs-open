/**
 * Pure DOM renderer for the Wave 6 drag-learning graduation prompt banner.
 * Offers scoped vs. host-wide rule graduation without stealing keyboard focus.
 */

import type { GraduationAction, GraduationSignature } from '../../src/models/wave6Types';
import { createEl } from './panelState';

/** Interaction callbacks for resolving a pending drag-learning graduation prompt. */
export type GraduationBannerCallbacks = {
  onResolve: (signatureKey: string, action: GraduationAction) => void;
};

/** Creates a typed banner action button with an accessible label. */
function createBannerButton(
  label: string,
  variantClass: string,
  ariaLabel: string,
  onClick: () => void,
): HTMLButtonElement {
  const button = createEl('button', `grad-btn ${variantClass}`, label);
  button.type = 'button';
  button.setAttribute('aria-label', ariaLabel);
  button.addEventListener('click', onClick);
  return button;
}

/** Builds the prompt text span using plain text nodes and a strong pattern badge. */
function buildBannerText(sig: GraduationSignature): HTMLSpanElement {
  const textEl = createEl('span', 'grad-banner-text');
  const patternEl = createEl('strong', 'grad-banner-pattern', sig.displayPattern);
  textEl.append(
    document.createTextNode('Save rule: '),
    patternEl,
    document.createTextNode(` \u2192 ${sig.toCategoryLabel}?`),
  );
  return textEl;
}

/** Builds the action button group tailored to Chameleon Hub vs. regular host patterns. */
function buildBannerActions(
  sig: GraduationSignature,
  callbacks: GraduationBannerCallbacks,
): HTMLDivElement {
  const actionsEl = createEl('div', 'grad-banner-actions');
  const resolve = (action: GraduationAction) => () => {
    callbacks.onResolve(sig.signatureKey, action);
  };

  if (sig.isChameleonHub) {
    actionsEl.append(
      createBannerButton(
        'Save Scoped',
        'grad-btn-primary',
        `Save scoped rule ${sig.displayPattern} to ${sig.toCategoryLabel}`,
        resolve('save_scoped'),
      ),
    );
    if (sig.scopeKind !== 'h') {
      actionsEl.append(
        createBannerButton(
          `All ${sig.hubLabel}`,
          'grad-btn-secondary',
          `Save rule for all ${sig.hubLabel} tabs to ${sig.toCategoryLabel}`,
          resolve('save_host'),
        ),
      );
    }
    actionsEl.append(
      createBannerButton(
        'Not now',
        'grad-btn-ghost',
        `Dismiss suggestion for ${sig.displayPattern}`,
        resolve('dismiss'),
      ),
    );
    return actionsEl;
  }

  actionsEl.append(
    createBannerButton(
      'Save Rule',
      'grad-btn-primary',
      `Save rule ${sig.displayPattern} to ${sig.toCategoryLabel}`,
      resolve('save_host'),
    ),
    createBannerButton(
      'Not now',
      'grad-btn-ghost',
      `Dismiss suggestion for ${sig.displayPattern}`,
      resolve('dismiss'),
    ),
  );
  return actionsEl;
}

/**
 * Renders or hides the drag-learning graduation prompt banner inside `container`.
 * Uses plain-text DOM construction and never steals focus on render.
 */
export function renderGraduationBanner(
  container: HTMLElement,
  sig: GraduationSignature | null,
  callbacks: GraduationBannerCallbacks,
): void {
  container.replaceChildren();

  if (!sig) {
    container.hidden = true;
    delete container.dataset.signatureKey;
    return;
  }

  container.hidden = false;
  container.dataset.signatureKey = sig.signatureKey;
  container.append(buildBannerText(sig), buildBannerActions(sig, callbacks));
}

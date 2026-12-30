import type {
  BackgroundRequest, DomainRulePinResult, FocusWindowTabResult,
  MobileGroupDissolveResult, MobileGroupPushResult, ReopenClosedWindowResult,
} from '../../src/models/types';
import { normalizeRuleDomain } from '../../src/storage/domainRuleStore';
import type { ClosedWindowsCallbacks } from './closedWindowsView';
import type { DomainRulesCallbacks } from './domainRulesView';
import type { CrossSourceCallbacks, TreeCallbacks } from './panelState';

/** Active Organize primary button selection (window vs all windows, with/without intent split). */
export type OrganizeSelection = { scope: 'window' | 'all'; withIntents: boolean };

/** Options for wiring the 4-option Organize split button and popover menu. */
export interface OrganizeMenuOptions {
  primaryBtn: HTMLButtonElement;
  caretBtn: HTMLButtonElement;
  menu: HTMLElement;
  getSelection: () => OrganizeSelection;
  onSelect: (sel: OrganizeSelection) => void;
  onRun: (sel: OrganizeSelection) => void;
}

/** Background action runner signature injected from `main.ts` into Wave 3 UI callbacks. */
export type BgActionRunner = <T = unknown>(
  request: BackgroundRequest,
  formatSuccess: (data: T) => { message: string; undo?: boolean } | null,
  onSuccess?: () => void,
) => Promise<boolean>;

/** Dependencies required to construct all Wave 3 Side Panel callback groups. */
export interface Wave3Deps {
  runBgAction: BgActionRunner;
  withWindow: (fn: (windowId: number) => Promise<unknown>) => void;
  onInvalidDomain?: (msg: string) => void;
}

/** Grouped Wave 3 callbacks wired into tree, cross-source, settings, and closed-windows views. */
export interface Wave3Callbacks {
  treeWave3: Pick<TreeCallbacks, 'onTogglePinDomain' | 'onToggleMobileGroup'>;
  crossSourceFocus: Pick<CrossSourceCallbacks, 'onFocusWindowTab'>;
  domainRules: DomainRulesCallbacks;
  closedWindows: ClosedWindowsCallbacks;
}

const pluralSuffix = (n: number): string => (n === 1 ? '' : 's');

/** Formats the calm primary button label and tooltip for an `OrganizeSelection`. */
export function formatOrganizeLabel(sel: OrganizeSelection): string {
  if (sel.scope === 'all') return sel.withIntents ? 'Organize All + Intents' : 'Organize All';
  return sel.withIntents ? 'Organize + Intents' : 'Organize';
}

const parseMenuSelection = (item: HTMLElement): OrganizeSelection => ({
  scope: item.dataset.scope === 'all' ? 'all' : 'window',
  withIntents: item.dataset.intents === 'true',
});

const matchesSelection = (item: HTMLElement, sel: OrganizeSelection): boolean => {
  const parsed = parseMenuSelection(item);
  return parsed.scope === sel.scope && parsed.withIntents === sel.withIntents;
};

/**
 * Wires the 4-option Organize split button, popover menu, and Modern Web Guidance
 * keyboard navigation (`ArrowDown`/`ArrowUp` wrap, `Home`/`End`, `Escape`).
 */
export function wireOrganizeMenu(options: OrganizeMenuOptions): { applyLabel: (sel: OrganizeSelection) => void } {
  const { primaryBtn, caretBtn, menu, getSelection, onSelect, onRun } = options;
  let focusFirstOnOpen = false;
  const getItems = (): HTMLButtonElement[] => Array.from(menu.querySelectorAll<HTMLButtonElement>('[data-action]'));
  const hideMenu = (): void => {
    focusFirstOnOpen = false;
    try { menu.hidePopover?.(); } catch { /* popover unsupported */ }
  };
  const applyLabel = (sel: OrganizeSelection): void => {
    const label = formatOrganizeLabel(sel);
    primaryBtn.textContent = label;
    primaryBtn.title = label;
    for (const item of getItems()) item.setAttribute('aria-current', matchesSelection(item, sel) ? 'true' : 'false');
  };

  primaryBtn.addEventListener('click', () => onRun(getSelection()));

  caretBtn.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown') return;
    ev.preventDefault();
    focusFirstOnOpen = true;
    let shown = false;
    try { menu.showPopover?.(); shown = true; } catch { /* popover unsupported */ }
    getItems()[0]?.focus();
    if (!shown) focusFirstOnOpen = false;
  });

  menu.addEventListener('toggle', (ev) => {
    const open = (ev as ToggleEvent).newState === 'open' || menu.matches(':popover-open');
    caretBtn.setAttribute('aria-expanded', String(open));
    if (!open) { focusFirstOnOpen = false; return; }
    const items = getItems();
    if (focusFirstOnOpen) { focusFirstOnOpen = false; items[0]?.focus(); return; }
    const cur = getSelection();
    (items.find((item) => matchesSelection(item, cur)) ?? items[0])?.focus();
  });

  menu.addEventListener('click', (ev) => {
    const item = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-action]');
    if (!item) return;
    const sel = parseMenuSelection(item);
    onSelect(sel);
    applyLabel(sel);
    hideMenu();
    onRun(sel);
  });

  menu.addEventListener('keydown', (ev) => {
    const items = getItems();
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (ev.key === 'ArrowDown') { ev.preventDefault(); items[idx < 0 ? 0 : (idx + 1) % items.length]?.focus(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); items[idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length]?.focus(); }
    else if (ev.key === 'Home') { ev.preventDefault(); items[0]?.focus(); }
    else if (ev.key === 'End') { ev.preventDefault(); items[items.length - 1]?.focus(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); hideMenu(); caretBtn.focus(); }
  });

  return { applyLabel };
}

/** Builds all Wave 3 Side Panel callbacks backed by `runBgAction`. */
export function buildWave3Callbacks(deps: Wave3Deps): Wave3Callbacks {
  const pinDomain = (rawDomainOrUrl: string, categoryKey: string): Promise<boolean> => {
    const domain = normalizeRuleDomain(rawDomainOrUrl);
    if (!domain) { deps.onInvalidDomain?.('Enter a valid http(s) domain.'); return Promise.resolve(false); }
    return deps.runBgAction<DomainRulePinResult>(
      { type: 'tmto:pinDomainRule', domain, categoryKey },
      (res) => ({ message: res.ok ? `Always open ${res.rule.domain} here` : res.error }),
    );
  };
  const removeRule = (rawDomainOrUrl: string): Promise<boolean> => {
    const domain = normalizeRuleDomain(rawDomainOrUrl) ?? rawDomainOrUrl.trim().toLowerCase();
    if (!domain) return Promise.resolve(false);
    return deps.runBgAction<boolean>({ type: 'tmto:removeDomainRule', domain }, (ok) => (ok ? { message: `Unpinned ${domain}` } : null));
  };

  return {
    treeWave3: {
      onTogglePinDomain: (url, categoryKey, currentlyPinnedToCat) => {
        const domain = normalizeRuleDomain(url);
        if (!domain) { deps.onInvalidDomain?.('Cannot pin this tab URL.'); return; }
        if (currentlyPinnedToCat) void removeRule(domain);
        else void pinDomain(domain, categoryKey);
      },
      onToggleMobileGroup: (categoryKey, subgroupId, isActive) => {
        deps.withWindow((windowId) => (isActive
          ? deps.runBgAction<MobileGroupDissolveResult>(
              { type: 'tmto:dissolveMobileGroup', windowId, categoryKey, subgroupId },
              (res) => {
                const hasUndo = Boolean(res.dissolvedCount > 0 && res.undoLabel);
                return {
                  message: hasUndo ? res.undoLabel! : 'Ungrouped from Chrome & Mobile',
                  undo: hasUndo,
                };
              },
            )
          : deps.runBgAction<MobileGroupPushResult>(
              { type: 'tmto:pushToMobileGroup', windowId, categoryKey, subgroupId },
              (res) => {
                const hasUndo = Boolean(res.undoLabel);
                return {
                  message: res.undoLabel || 'Synced to Mobile (Chrome Group)',
                  undo: hasUndo,
                };
              },
            )));
      },
    },
    crossSourceFocus: {
      onFocusWindowTab: (windowId, tabId) => {
        void deps.runBgAction<FocusWindowTabResult>(
          { type: 'tmto:focusWindowTab', windowId, tabId },
          (res) => (res.restoredFromMinimized ? { message: 'Restored window' } : null),
        );
      },
    },
    domainRules: {
      onPinRule: pinDomain,
      onRemoveRule: removeRule,
      onClearLearned: () => {
        void deps.runBgAction<number>(
          { type: 'tmto:clearLearnedDomainRules' },
          (count) => ({ message: count > 0 ? `Cleared ${count} learned rule${pluralSuffix(count)}` : 'No learned rules to clear' }),
        );
      },
    },
    closedWindows: {
      onReopenWindow: (snapshotId) => {
        void deps.runBgAction<ReopenClosedWindowResult>(
          { type: 'tmto:reopenClosedWindow', snapshotId },
          (res) => ({ message: `Reopened window (${res.tabCount} tab${pluralSuffix(res.tabCount)})` }),
        );
      },
      onOpenClosedTab: (snapshotId, tabIndex) => {
        deps.withWindow((targetWindowId) =>
          deps.runBgAction<{ tabId: number; categoryKey: string | null }>(
            { type: 'tmto:openClosedWindowTab', snapshotId, tabIndex, targetWindowId },
            () => ({ message: 'Opened tab here' }),
          ),
        );
      },
      onDismissWindow: (snapshotId) => {
        void deps.runBgAction({ type: 'tmto:dismissClosedWindow', snapshotId }, () => ({ message: 'Dismissed closed window' }));
      },
    },
  };
}

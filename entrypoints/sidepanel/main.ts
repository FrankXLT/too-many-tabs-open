import { CLOSED_WINDOWS_MAX, STORAGE_KEYS } from '../../src/config/constants';
import type {
  BackgroundRequest, CloseGroupResult, OrganizeRunResult,
  RestoreBookmarkResult, SplitCategoryResult,
} from '../../src/models/types';
import { getActiveRun } from '../../src/storage/activityLog';
import { savePreferences } from '../../src/storage/localStore';
import { toggleCategoryCollapsed, toggleSubgroupCollapsed } from '../../src/storage/virtualTreeStore';
import {
  createBackArrowIcon, createCaretDownIcon, createCloseXIcon,
  createGearIcon, createPlusIcon, createSearchIcon, createUndoIcon,
} from '../../src/ui/icons';
import { createStatusFooterController, type StatusFooterController } from '../../src/ui/statusFooter';
import { createAutoDismissTimer, type AutoDismissTimer } from '../../src/ui/toastTimer';
import { renderRecentlyClosedSection } from './closedWindowsView';
import {
  loadPanelData, sendBg, type CrossSourceCallbacks, type PanelData, type TreeCallbacks,
} from './panelState';
import { createSettingsController, type SettingsController } from './settingsView';
import { getActiveTreeDrag, setTreeDragEndCallback } from './treeDragDrop';
import { renderMainTree, renderRollupBar, type RenderTreeOptions } from './treeView';
import {
  buildWave3Callbacks, wireOrganizeMenu, type OrganizeSelection, type Wave3Callbacks,
} from './wave3Menu';

const TOAST_DISMISS_MS = 6_000;
const LIVE_DEBOUNCE_MS = 120;

function reqEl<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing sidepanel element #${id}`);
  return node as T;
}

function queryElements() {
  const panelShell = document.querySelector<HTMLElement>('.panel-shell');
  const topBar = document.querySelector<HTMLElement>('.top-bar');
  const searchIcon = document.querySelector<HTMLElement>('.search-icon');
  if (!panelShell) throw new Error('Missing sidepanel element .panel-shell');
  if (!topBar) throw new Error('Missing sidepanel element .top-bar');
  if (!searchIcon) throw new Error('Missing sidepanel element .search-icon');
  return {
    panelShell, topBar,
    btnOrganizePrimary: reqEl<HTMLButtonElement>('btn-organize-primary'), btnOrganizeCaret: reqEl<HTMLButtonElement>('btn-organize-caret'),
    organizeMenu: reqEl<HTMLDivElement>('organize-menu'), btnUndo: reqEl<HTMLButtonElement>('btn-undo'),
    btnNewTab: reqEl<HTMLButtonElement>('btn-new-tab'), btnSettings: reqEl<HTMLButtonElement>('btn-settings'),
    nativeGroupsBanner: reqEl<HTMLDivElement>('native-groups-banner'), btnUngroupNative: reqEl<HTMLButtonElement>('btn-ungroup-native'),
    btnSearchToggle: reqEl<HTMLButtonElement>('btn-search-toggle'), searchOverlay: reqEl<HTMLDivElement>('search-overlay'),
    searchIcon, searchInput: reqEl<HTMLInputElement>('search-input'), btnSearchClose: reqEl<HTMLButtonElement>('btn-search-close'),
    undoToast: reqEl<HTMLDivElement>('undo-toast'), undoToastText: reqEl<HTMLSpanElement>('undo-toast-text'),
    btnToastUndo: reqEl<HTMLButtonElement>('btn-toast-undo'), btnToastDismiss: reqEl<HTMLButtonElement>('btn-toast-dismiss'),
    viewTree: reqEl('view-tree'), treeContainer: reqEl<HTMLDivElement>('tree-container'),
    emptyWindowState: reqEl<HTMLDivElement>('empty-window-state'), rollupBar: reqEl('rollup-bar'),
    rollupCount: reqEl<HTMLSpanElement>('rollup-count'), rollupContainer: reqEl<HTMLDivElement>('rollup-container'),
    statusFooter: reqEl('status-footer'), statusFooterDot: reqEl('status-footer-dot'),
    statusFooterLabel: reqEl('status-footer-label'), statusFooterTimer: reqEl('status-footer-timer'),
    viewSettings: reqEl('view-settings'), btnSettingsBack: reqEl<HTMLButtonElement>('btn-settings-back'),
  };
}

type PanelElements = ReturnType<typeof queryElements>;

interface PanelCtx {
  el: PanelElements; settingsCtrl: SettingsController; statusFooter: StatusFooterController;
  latestData: PanelData | null; organizeSel: OrganizeSelection; isOrganizing: boolean;
  organizeMenu: { applyLabel: (sel: OrganizeSelection) => void };
  toastTimer: AutoDismissTimer; lastToastTrigger: HTMLElement | null; refreshTimer: number | null;
  refreshInFlight: boolean; refreshQueued: boolean; pendingRefresh: boolean; renderOptions: RenderTreeOptions;
  treeCb: TreeCallbacks; csCb: CrossSourceCallbacks; wave3: Wave3Callbacks;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function injectStaticIcons(el: PanelElements): void {
  const pairs: Array<[HTMLElement, SVGSVGElement]> = [
    [el.btnUndo, createUndoIcon()], [el.btnOrganizeCaret, createCaretDownIcon()], [el.btnNewTab, createPlusIcon()],
    [el.btnSettings, createGearIcon()], [el.btnSearchToggle, createSearchIcon()], [el.searchIcon, createSearchIcon()],
    [el.btnSearchClose, createCloseXIcon()], [el.btnToastDismiss, createCloseXIcon()], [el.btnSettingsBack, createBackArrowIcon()],
  ];
  for (const [host, icon] of pairs) host.replaceChildren(icon);
}

function hideToast(ctx: PanelCtx, restoreFocus: boolean): void {
  ctx.toastTimer.clear();
  const inside = ctx.el.undoToast.contains(document.activeElement);
  ctx.el.undoToast.hidden = true;
  if (!restoreFocus || !inside) return;
  const fallback = ctx.el.searchOverlay.hidden ? ctx.el.btnSearchToggle : ctx.el.searchInput;
  const target = ctx.lastToastTrigger?.isConnected && !ctx.lastToastTrigger.closest('[hidden]')
    ? ctx.lastToastTrigger : fallback;
  target.focus();
}

function showToast(ctx: PanelCtx, message: string, showUndoButton: boolean): void {
  ctx.toastTimer.clear();
  if (!ctx.el.undoToast.contains(document.activeElement)) {
    ctx.lastToastTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  ctx.el.undoToastText.textContent = message;
  if (!showUndoButton && document.activeElement === ctx.el.btnToastUndo) ctx.el.btnToastDismiss.focus();
  ctx.el.btnToastUndo.hidden = !showUndoButton;
  ctx.el.undoToast.hidden = false;
  ctx.toastTimer.start();
  if (ctx.el.undoToast.matches(':hover') || ctx.el.undoToast.contains(document.activeElement)) {
    ctx.toastTimer.pause();
  }
}

const updateRollupOffset = (el: PanelElements): void => {
  const rollupH = el.rollupBar.hidden ? 0 : Math.ceil(el.rollupBar.getBoundingClientRect().height);
  const footerH = el.statusFooter.hidden ? 0 : Math.ceil(el.statusFooter.getBoundingClientRect().height);
  el.panelShell.style.setProperty('--rollup-offset', `${rollupH + footerH}px`);
};

function applyScopeUi(ctx: PanelCtx): void {
  ctx.el.btnOrganizePrimary.disabled = ctx.isOrganizing;
  ctx.el.btnOrganizeCaret.disabled = ctx.isOrganizing;
  ctx.organizeMenu.applyLabel(ctx.organizeSel);
  if (ctx.isOrganizing) ctx.el.btnOrganizePrimary.textContent = 'Organizing...';
}

function renderTreeAndRollup(ctx: PanelCtx, data: PanelData): void {
  if (ctx.el.treeContainer.querySelector('.rename-input') || getActiveTreeDrag() !== null) { ctx.pendingRefresh = true; return; }
  ctx.pendingRefresh = false;
  ctx.renderOptions.pinnedDomains = data.pinnedDomains;
  ctx.renderOptions.mobileGroups = data.activeWindowMobileGroups;
  renderMainTree(ctx.el.treeContainer, ctx.el.emptyWindowState, data, ctx.renderOptions, ctx.treeCb, ctx.csCb);
  renderRollupBar(ctx.el.rollupBar, ctx.el.rollupCount, ctx.el.rollupContainer, data, ctx.renderOptions, ctx.csCb);
  if (renderRecentlyClosedSection(ctx.el.rollupContainer, data.closedWindows, data.taxonomy, ctx.wave3.closedWindows)) {
    const baseCount = Number.parseInt(ctx.el.rollupCount.textContent ?? '0', 10) || 0;
    ctx.el.rollupCount.textContent = String(baseCount + Math.min(data.closedWindows.length, CLOSED_WINDOWS_MAX));
    ctx.el.rollupBar.hidden = false;
  }
  updateRollupOffset(ctx.el);
}

function renderAll(ctx: PanelCtx, data: PanelData): void {
  const wasRollupHidden = ctx.el.rollupBar.hidden;
  applyScopeUi(ctx);
  ctx.el.btnUndo.disabled = data.undoCount === 0;
  ctx.el.btnUndo.title = data.undoCount > 0 ? `Undo (${data.undoCount}): ${data.undoTopLabel ?? 'last action'}` : 'Undo';
  ctx.el.nativeGroupsBanner.hidden = !data.hasNativeGroups;
  ctx.statusFooter.update(data.activeRun);
  renderTreeAndRollup(ctx, data);
  if (ctx.el.rollupBar.hidden !== wasRollupHidden) updateRollupOffset(ctx.el);
  ctx.settingsCtrl.syncFromData(data);
}

async function refresh(ctx: PanelCtx): Promise<void> {
  if (ctx.refreshInFlight) { ctx.refreshQueued = true; return; }
  ctx.refreshInFlight = true;
  try {
    do {
      ctx.refreshQueued = false;
      const data = await loadPanelData();
      ctx.latestData = data;
      ctx.organizeSel = {
        scope: (data.preferences.organizeScopeAll ?? data.preferences.scopeMode === 'clean_all_windows') ? 'all' : 'window',
        withIntents: Boolean(data.preferences.organizeWithIntents),
      };
      renderAll(ctx, data);
    } while (ctx.refreshQueued);
  } finally { ctx.refreshInFlight = false; }
}

function scheduleRefresh(ctx: PanelCtx): void {
  if (ctx.refreshTimer !== null) window.clearTimeout(ctx.refreshTimer);
  ctx.refreshTimer = window.setTimeout(() => { ctx.refreshTimer = null; void refresh(ctx).catch(() => undefined); }, LIVE_DEBOUNCE_MS);
}

async function getWindowId(ctx: PanelCtx): Promise<number> {
  if (ctx.latestData && ctx.latestData.currentWindowId >= 0) return ctx.latestData.currentWindowId;
  try { return (await chrome.windows.getCurrent()).id ?? -1; } catch { return -1; }
}

async function runBgAction<T>(
  ctx: PanelCtx, request: BackgroundRequest,
  formatSuccess: (data: T) => { message: string; undo?: boolean } | null, onSuccess?: () => void,
): Promise<boolean> {
  try {
    const res = await sendBg<T>(request);
    if (res.ok) onSuccess?.();
    await refresh(ctx);
    if (!res.ok) { showToast(ctx, res.error, false); return false; }
    const notice = formatSuccess(res.data);
    if (notice) showToast(ctx, notice.message, Boolean(notice.undo));
    return true;
  } catch (err) {
    showToast(ctx, err instanceof Error ? err.message : 'Action failed.', false);
    return false;
  }
}

const withWin = (ctx: PanelCtx, fn: (windowId: number) => Promise<unknown>, onInvalid?: () => void): void => {
  void getWindowId(ctx)
    .then((windowId) => (windowId < 0 ? (onInvalid?.(), undefined) : fn(windowId)))
    .catch(() => { onInvalid?.(); });
};

async function handleUndo(ctx: PanelCtx, hideBefore = false): Promise<void> {
  if (hideBefore) hideToast(ctx, true);
  await runBgAction<{ label: string; restoredTabs: number }>(ctx, { type: 'tmto:undo' }, (d) => ({
    message: d.label ? `Undid "${d.label}" (${plural(d.restoredTabs, 'tab')})` : 'Nothing to undo',
  }));
}

function buildTreeCallbacks(ctx: PanelCtx, treeWave3: Wave3Callbacks['treeWave3']): TreeCallbacks {
  const closeGroup = (categoryKey: string, subgroupId: string | null, save: boolean) =>
    withWin(ctx, (windowId) => runBgAction<CloseGroupResult>(ctx, {
      type: save ? 'tmto:saveAndCloseGroup' : 'tmto:closeGroup', windowId, categoryKey, subgroupId,
    }, (d) => {
      if (d.closedCount === 0 && d.skippedProtected > 0) return { message: `Kept ${d.skippedProtected} protected tab(s) open`, undo: false };
      return d.undoLabel ? { message: d.undoLabel, undo: d.closedCount > 0 } : null;
    }));
  return {
    ...treeWave3,
    onFocusTab: (tabId, windowId) => {
      void chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
      if (windowId !== ctx.latestData?.currentWindowId && chrome.windows?.update) {
        void chrome.windows.update(windowId, { focused: true }).catch(() => undefined);
      }
    },
    onCloseTab: (tabId) => withWin(ctx, (windowId) => runBgAction<CloseGroupResult>(
      ctx, { type: 'tmto:closeTab', windowId, tabId },
      (d) => (d.undoLabel
        ? { message: d.undoLabel, undo: true }
        : d.skippedProtected > 0 ? { message: 'Protected tab kept open', undo: false } : null),
    )),
    onToggleMute: (tabId, nextMuted) => {
      void chrome.tabs.update(tabId, { muted: nextMuted }).then(() => refresh(ctx)).catch(() => undefined);
    },
    onToggleCategory: (categoryKey) => withWin(ctx, (wid) => toggleCategoryCollapsed(wid, categoryKey).then(() => refresh(ctx)).catch(() => undefined)),
    onToggleSubgroup: (subgroupId) => withWin(ctx, (wid) => toggleSubgroupCollapsed(wid, subgroupId).then(() => refresh(ctx)).catch(() => undefined)),
    onSplitCategory: (categoryKey) => withWin(ctx, async (windowId) => {
      ctx.renderOptions.busyCategoryKey = categoryKey;
      if (ctx.latestData) renderTreeAndRollup(ctx, ctx.latestData);
      try {
        await runBgAction<SplitCategoryResult>(ctx, { type: 'tmto:splitCategory', windowId, categoryKey }, (d) =>
          d.subgroupsCreated > 0
            ? { message: `Split into ${plural(d.subgroupsCreated, 'subgroup')}`, undo: true }
            : { message: d.fallbackReason ?? 'No distinct subgroups found' });
      } finally {
        ctx.renderOptions.busyCategoryKey = null;
        if (ctx.latestData) renderTreeAndRollup(ctx, ctx.latestData);
      }
    }),
    onSaveCloseCategory: (categoryKey) => closeGroup(categoryKey, null, true),
    onCloseCategory: (categoryKey) => closeGroup(categoryKey, null, false),
    onSaveCloseSubgroup: (categoryKey, subgroupId) => closeGroup(categoryKey, subgroupId, true),
    onCloseSubgroup: (categoryKey, subgroupId) => closeGroup(categoryKey, subgroupId, false),
    onDissolveSubgroup: (subgroupId) => withWin(ctx, (windowId) => runBgAction<{ parentLabel: string }>(
      ctx, { type: 'tmto:dissolveSubgroup', windowId, subgroupId }, (d) => ({ message: `Dissolved into ${d.parentLabel}`, undo: true }),
    )),
    onRenameSubgroup: (subgroupId, title) => withWin(ctx, (windowId) =>
      runBgAction(ctx, { type: 'tmto:renameSubgroup', windowId, subgroupId, title }, () => null)),
    onMoveTab: (tabId, categoryKey, subgroupId, targetIndex) => withWin(ctx, (windowId) => runBgAction(ctx, {
      type: 'tmto:moveTab', windowId, tabId, categoryKey, subgroupId, ...(targetIndex !== undefined ? { targetIndex } : {}),
    }, () => null)),
    onReorderCategories: (orderedCategoryKeys) => withWin(ctx, (windowId) =>
      runBgAction(ctx, { type: 'tmto:reorderCategories', windowId, orderedCategoryKeys }, () => null)),
    onReorderSubgroup: (subgroupId, targetCategoryKey, targetIndex) => withWin(ctx, (windowId) =>
      runBgAction(ctx, { type: 'tmto:reorderSubgroup', windowId, subgroupId, targetCategoryKey, targetIndex }, () => null)),
  };
}

function clearSelectionPrefix(ctx: PanelCtx, prefix: string): void {
  for (const key of Array.from(ctx.renderOptions.selectedCheckboxes.keys())) {
    if (key.startsWith(prefix)) ctx.renderOptions.selectedCheckboxes.delete(key);
  }
}

function buildCrossSourceCallbacks(ctx: PanelCtx, crossSourceFocus: Wave3Callbacks['crossSourceFocus']): CrossSourceCallbacks {
  return {
    ...crossSourceFocus,
    onPullTabs: (sourceTabIds, categoryKey) => withWin(ctx, (targetWindowId) => runBgAction<{ movedCount: number }>(ctx, {
      type: 'tmto:pullTabs', sourceTabIds, targetWindowId, categoryKey, subgroupId: null,
    }, (d) => ({ message: `Moved ${plural(d.movedCount, 'tab')} here` }), () => clearSelectionPrefix(ctx, `win:${categoryKey}:`))),
    onOpenDeviceTabs: (items, categoryKey) => withWin(ctx, (targetWindowId) => runBgAction<{ openedCount: number }>(ctx, {
      type: 'tmto:openDeviceTabs', items, targetWindowId, categoryKey,
    }, (d) => ({ message: `Opened ${plural(d.openedCount, 'tab')}` }), () => clearSelectionPrefix(ctx, `dev:${categoryKey}:`))),
    onRestoreItem: (bookmarkId, categoryKey, subgroupTitle) => withWin(ctx, (windowId) => runBgAction<RestoreBookmarkResult>(ctx, {
      type: 'tmto:restoreBookmarkItem', bookmarkId, windowId, categoryKey, ...(subgroupTitle !== undefined ? { subgroupTitle } : {}),
    }, (d) => ({ message: d.openedCount > 0 ? 'Restored 1 tab' : 'Unable to restore tab' }))),
    onRestoreAndClear: (folderId, categoryKey, selectedBookmarkIds) => withWin(ctx, (windowId) => runBgAction<RestoreBookmarkResult>(ctx, {
      type: 'tmto:restoreAndClearBundle', folderId, windowId, categoryKey, ...(selectedBookmarkIds ? { selectedBookmarkIds } : {}),
    }, (d) => ({ message: `Restored ${plural(d.openedCount, 'tab')}` }), () => {
      ctx.renderOptions.selectedCheckboxes.delete(`bm:${categoryKey}:${folderId}`);
      ctx.renderOptions.selectedCheckboxes.delete(`bm:${folderId}`);
    })),
  };
}

function runOrganize(ctx: PanelCtx, sel: OrganizeSelection): void {
  if (ctx.isOrganizing) return;
  ctx.isOrganizing = true;
  applyScopeUi(ctx);
  withWin(ctx, async (activeWindowId) => {
    try {
      await runBgAction<OrganizeRunResult>(ctx, {
        type: 'tmto:organize',
        scopeMode: sel.scope === 'all' ? 'clean_all_windows' : 'clean_window',
        freedomMode: ctx.latestData?.preferences.freedomMode ?? 'balanced',
        activeWindowId,
        withIntents: sel.withIntents,
      }, (d) => ({
        message: d.emptyReason ?? d.fallbackReason ?? `Organized ${plural(d.groupedCount, 'tab')}`,
        undo: d.groupedCount > 0,
      }));
    } finally { ctx.isOrganizing = false; applyScopeUi(ctx); }
  }, () => { ctx.isOrganizing = false; applyScopeUi(ctx); });
}

const isEditableTarget = (node: EventTarget | null): boolean =>
  node instanceof HTMLElement && (
    node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || node.isContentEditable
  );

export interface ExpandingSearchHost {
  el: Pick<PanelElements, 'searchOverlay' | 'btnSearchToggle' | 'searchInput' | 'btnSearchClose' | 'viewSettings'>;
  renderOptions: Pick<RenderTreeOptions, 'searchQuery'>;
  onSearchChange: () => void;
}

export function bindExpandingSearch(ctx: ExpandingSearchHost): { open: () => void; close: (clear: boolean, restoreFocus: boolean) => void } {
  const { el } = ctx;
  const hostWin = typeof window !== 'undefined' ? window : globalThis;
  let blurTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelBlur = (): void => {
    if (blurTimer !== null) { hostWin.clearTimeout(blurTimer); blurTimer = null; }
  };
  const open = (): void => {
    cancelBlur();
    el.searchOverlay.hidden = false;
    el.btnSearchToggle.setAttribute('aria-expanded', 'true');
    el.searchInput.focus();
  };
  const close = (clear: boolean, restoreFocus: boolean): void => {
    cancelBlur();
    if (clear) {
      el.searchInput.value = '';
      ctx.renderOptions.searchQuery = '';
      ctx.onSearchChange();
    }
    el.searchOverlay.hidden = true;
    el.btnSearchToggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) el.btnSearchToggle.focus();
  };
  el.btnSearchToggle.addEventListener('click', open);
  el.searchInput.addEventListener('input', () => {
    ctx.renderOptions.searchQuery = el.searchInput.value;
    ctx.onSearchChange();
  });
  el.searchInput.addEventListener('focus', cancelBlur);
  el.searchInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); close(true, true); }
  });
  el.searchInput.addEventListener('blur', () => {
    cancelBlur();
    blurTimer = hostWin.setTimeout(() => {
      blurTimer = null;
      if (el.searchOverlay.hidden || el.searchOverlay.contains?.(document.activeElement) || document.activeElement === el.searchInput || document.activeElement === el.btnSearchClose) return;
      if (el.searchInput.value.trim().length === 0) close(el.searchInput.value.length > 0 || ctx.renderOptions.searchQuery.length > 0, false);
    }, 140);
  });
  el.btnSearchClose.addEventListener('mousedown', (ev) => { ev.preventDefault(); cancelBlur(); });
  el.btnSearchClose.addEventListener('click', () => close(true, true));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f' && el.viewSettings.hidden) {
      e.preventDefault();
      open();
    }
  });
  return { open, close };
}

function bindTopAndToastControls(ctx: PanelCtx): void {
  const { el } = ctx;
  const setSettingsOpen = (open: boolean) => {
    el.viewTree.hidden = open;
    el.viewSettings.hidden = !open;
    el.btnSettings.setAttribute('aria-pressed', String(open));
    if (!open) ctx.settingsCtrl.hideApiKey?.();
    if (open) el.btnSettingsBack.focus();
    else if (!el.searchOverlay.hidden && ctx.renderOptions.searchQuery.length > 0) el.searchInput.focus();
    else el.btnSettings.focus();
  };
  el.btnUndo.addEventListener('click', () => { void handleUndo(ctx); });
  el.btnNewTab.addEventListener('click', () => withWin(ctx, (windowId) => runBgAction(ctx, { type: 'tmto:openLooseTab', windowId }, () => null)));
  el.btnSettings.addEventListener('click', () => setSettingsOpen(el.viewSettings.hidden));
  el.btnSettingsBack.addEventListener('click', () => setSettingsOpen(false));
  el.btnUngroupNative.addEventListener('click', () => withWin(ctx, (windowId) => runBgAction<{ ungroupedCount: number }>(
    ctx, { type: 'tmto:ungroupNativeStrip', windowId }, (d) => ({ message: `Ungrouped ${plural(d.ungroupedCount, 'tab')}` }),
  )));
  bindExpandingSearch({ el, renderOptions: ctx.renderOptions, onSearchChange: () => { if (ctx.latestData) renderTreeAndRollup(ctx, ctx.latestData); } });
  el.viewTree.addEventListener('scroll', () => { el.topBar.classList.toggle('is-scrolled', el.viewTree.scrollTop > 0); }, { passive: true });
  const flushPendingRefresh = () => {
    if (!ctx.pendingRefresh || el.treeContainer.querySelector('.rename-input') || getActiveTreeDrag() !== null) return;
    ctx.pendingRefresh = false;
    if (ctx.latestData) renderTreeAndRollup(ctx, ctx.latestData);
  };
  el.treeContainer.addEventListener('focusout', () => { if (ctx.pendingRefresh) queueMicrotask(flushPendingRefresh); });
  setTreeDragEndCallback(flushPendingRefresh);
}

function bindToastAndShortcuts(ctx: PanelCtx): void {
  const { el } = ctx;
  el.btnToastUndo.addEventListener('click', () => { ctx.toastTimer.clear(); void handleUndo(ctx, true); });
  el.btnToastDismiss.addEventListener('click', () => hideToast(ctx, true));
  el.undoToast.addEventListener('mouseenter', () => ctx.toastTimer.pause());
  el.undoToast.addEventListener('mouseleave', () => { if (!el.undoToast.contains(document.activeElement)) ctx.toastTimer.resume(); });
  el.undoToast.addEventListener('focusin', () => ctx.toastTimer.pause());
  el.undoToast.addEventListener('focusout', (ev) => {
    if (!(ev.relatedTarget instanceof Node && el.undoToast.contains(ev.relatedTarget)) && !el.undoToast.matches(':hover')) ctx.toastTimer.resume();
  });
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
    e.preventDefault();
    void handleUndo(ctx);
  });
}

function registerLiveListeners(ctx: PanelCtx): void {
  const onChange = () => scheduleRefresh(ctx);
  const events: Array<{ addListener?: (cb: () => void) => void } | undefined> = [
    chrome.tabs?.onCreated, chrome.tabs?.onRemoved, chrome.tabs?.onUpdated, chrome.tabs?.onMoved, chrome.tabs?.onActivated,
    chrome.tabs?.onAttached, chrome.tabs?.onDetached, chrome.tabGroups?.onCreated, chrome.tabGroups?.onRemoved, chrome.tabGroups?.onUpdated,
    chrome.tabGroups?.onMoved, chrome.bookmarks?.onCreated, chrome.bookmarks?.onRemoved, chrome.bookmarks?.onChanged, chrome.bookmarks?.onMoved,
  ];
  for (const ev of events) ev?.addListener?.(onChange);
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'session' && changes[STORAGE_KEYS.session.activeRun]) {
      void getActiveRun().then((run) => { ctx.statusFooter.update(run); updateRollupOffset(ctx.el); }).catch(() => undefined);
    }
    const onlyRunTick = area === 'session' && Object.keys(changes).length === 1
      && Boolean((changes[STORAGE_KEYS.session.activeRun]?.newValue as { running?: boolean } | undefined)?.running);
    if (!onlyRunTick) scheduleRefresh(ctx);
  });
}

async function init(): Promise<void> {
  const el = queryElements();
  injectStaticIcons(el);
  const statusFooter = createStatusFooterController({ root: el.statusFooter, dot: el.statusFooterDot, label: el.statusFooterLabel, timer: el.statusFooterTimer });
  window.addEventListener('beforeunload', () => statusFooter.dispose());
  const ctx: PanelCtx = {
    el, settingsCtrl: createSettingsController(), statusFooter, latestData: null,
    organizeSel: { scope: 'window', withIntents: false }, isOrganizing: false, organizeMenu: { applyLabel: () => undefined },
    toastTimer: createAutoDismissTimer(() => hideToast(ctx, false), TOAST_DISMISS_MS),
    lastToastTrigger: null, refreshTimer: null, refreshInFlight: false, refreshQueued: false, pendingRefresh: false,
    renderOptions: { searchQuery: '', expandedCrossSource: new Set(), selectedCheckboxes: new Map(), busyCategoryKey: null },
    treeCb: {} as TreeCallbacks, csCb: {} as CrossSourceCallbacks, wave3: {} as Wave3Callbacks,
  };
  ctx.wave3 = buildWave3Callbacks({
    runBgAction: (req, fmt, onOk) => runBgAction(ctx, req, fmt, onOk),
    withWindow: (fn) => withWin(ctx, fn),
    onInvalidDomain: (msg) => showToast(ctx, msg, false),
  });
  ctx.treeCb = buildTreeCallbacks(ctx, ctx.wave3.treeWave3);
  ctx.csCb = buildCrossSourceCallbacks(ctx, ctx.wave3.crossSourceFocus);
  ctx.settingsCtrl.bind({
    onReload: () => refresh(ctx),
    onSyncNow: async () => { await runBgAction(ctx, { type: 'tmto:syncNow' }, () => ({ message: 'Sync complete.' })); },
    onVerifyModels: async () => { await runBgAction(ctx, { type: 'tmto:verifyModels' }, () => ({ message: 'Verified Gemini 4 models.' })); },
    onStatus: (msg) => showToast(ctx, msg, false),
    onReorderCategories: (orderedCategoryKeys) => ctx.treeCb.onReorderCategories(orderedCategoryKeys),
    ...ctx.wave3.domainRules,
  });
  ctx.organizeMenu = wireOrganizeMenu({
    primaryBtn: el.btnOrganizePrimary, caretBtn: el.btnOrganizeCaret, menu: el.organizeMenu, getSelection: () => ctx.organizeSel,
    onSelect: (sel) => {
      ctx.organizeSel = sel;
      void savePreferences({ scopeMode: sel.scope === 'all' ? 'clean_all_windows' : 'clean_window', organizeScopeAll: sel.scope === 'all', organizeWithIntents: sel.withIntents }).catch(() => undefined);
    },
    onRun: (sel) => runOrganize(ctx, sel),
  });
  bindTopAndToastControls(ctx);
  bindToastAndShortcuts(ctx);
  registerLiveListeners(ctx);
  if (typeof ResizeObserver !== 'undefined') { const ro = new ResizeObserver(() => updateRollupOffset(el)); ro.observe(el.rollupBar); ro.observe(el.statusFooter); }
  updateRollupOffset(el);
  await refresh(ctx);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void init().catch(() => undefined); });
  else void init().catch(() => undefined);
}

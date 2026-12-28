import type {
  BackgroundRequest, CloseGroupResult, OrganizeRunResult,
  RestoreBookmarkResult, SplitCategoryResult,
} from '../../src/models/types';
import { savePreferences } from '../../src/storage/localStore';
import { toggleCategoryCollapsed, toggleSubgroupCollapsed } from '../../src/storage/virtualTreeStore';
import {
  createBackArrowIcon, createCaretDownIcon, createCloseXIcon,
  createGearIcon, createPlusIcon, createSearchIcon, createUndoIcon,
} from '../../src/ui/icons';
import { createAutoDismissTimer, type AutoDismissTimer } from '../../src/ui/toastTimer';
import {
  loadPanelData, sendBg, type CrossSourceCallbacks, type PanelData, type TreeCallbacks,
} from './panelState';
import { createSettingsController, type SettingsController } from './settingsView';
import { renderMainTree, renderRollupBar, type RenderTreeOptions } from './treeView';

type OrganizeScope = 'window' | 'all';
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
    searchIcon, searchInput: reqEl<HTMLInputElement>('search-input'), btnSearchClear: reqEl<HTMLButtonElement>('btn-search-clear'),
    undoToast: reqEl<HTMLDivElement>('undo-toast'), undoToastText: reqEl<HTMLSpanElement>('undo-toast-text'),
    btnToastUndo: reqEl<HTMLButtonElement>('btn-toast-undo'), btnToastDismiss: reqEl<HTMLButtonElement>('btn-toast-dismiss'),
    viewTree: reqEl('view-tree'), treeContainer: reqEl<HTMLDivElement>('tree-container'),
    emptyWindowState: reqEl<HTMLDivElement>('empty-window-state'), rollupBar: reqEl('rollup-bar'),
    rollupCount: reqEl<HTMLSpanElement>('rollup-count'), rollupContainer: reqEl<HTMLDivElement>('rollup-container'),
    viewSettings: reqEl('view-settings'), btnSettingsBack: reqEl<HTMLButtonElement>('btn-settings-back'),
  };
}

type PanelElements = ReturnType<typeof queryElements>;

interface PanelCtx {
  el: PanelElements; settingsCtrl: SettingsController; latestData: PanelData | null;
  currentScope: OrganizeScope; isOrganizing: boolean; toastTimer: AutoDismissTimer;
  lastToastTrigger: HTMLElement | null; refreshTimer: number | null;
  refreshInFlight: boolean; refreshQueued: boolean; pendingRefresh: boolean; renderOptions: RenderTreeOptions;
  treeCb: TreeCallbacks; csCb: CrossSourceCallbacks;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const scopeLabel = (scope: OrganizeScope): string => (scope === 'all' ? 'Organize All Windows' : 'Organize Window');

function injectStaticIcons(el: PanelElements): void {
  const pairs: Array<[HTMLElement, SVGSVGElement]> = [
    [el.btnUndo, createUndoIcon()], [el.btnOrganizeCaret, createCaretDownIcon()], [el.btnNewTab, createPlusIcon()],
    [el.btnSettings, createGearIcon()], [el.btnSearchClear, createCloseXIcon()], [el.btnToastDismiss, createCloseXIcon()],
    [el.btnSettingsBack, createBackArrowIcon()], [el.searchIcon, createSearchIcon()],
  ];
  for (const [host, icon] of pairs) host.replaceChildren(icon);
}

function hideToast(ctx: PanelCtx, restoreFocus: boolean): void {
  ctx.toastTimer.clear();
  const inside = ctx.el.undoToast.contains(document.activeElement);
  ctx.el.undoToast.hidden = true;
  if (!restoreFocus || !inside) return;
  const target = ctx.lastToastTrigger?.isConnected && !ctx.lastToastTrigger.closest('[hidden]')
    ? ctx.lastToastTrigger : ctx.el.searchInput;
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
  el.panelShell.style.setProperty('--rollup-offset', el.rollupBar.hidden ? '0px' : `${Math.ceil(el.rollupBar.getBoundingClientRect().height)}px`);
};

function applyScopeUi(ctx: PanelCtx): void {
  ctx.el.btnOrganizePrimary.disabled = ctx.isOrganizing;
  ctx.el.btnOrganizeCaret.disabled = ctx.isOrganizing;
  ctx.el.btnOrganizePrimary.textContent = ctx.isOrganizing ? 'Organizing...' : scopeLabel(ctx.currentScope);
  for (const item of ctx.el.organizeMenu.querySelectorAll<HTMLButtonElement>('.menu-item')) {
    item.setAttribute('aria-current', (item.dataset.scope === 'all' ? 'all' : 'window') === ctx.currentScope ? 'true' : 'false');
  }
}

function renderTreeAndRollup(ctx: PanelCtx, data: PanelData): void {
  if (ctx.el.treeContainer.querySelector('.rename-input')) { ctx.pendingRefresh = true; return; }
  ctx.pendingRefresh = false;
  renderMainTree(ctx.el.treeContainer, ctx.el.emptyWindowState, data, ctx.renderOptions, ctx.treeCb, ctx.csCb);
  renderRollupBar(ctx.el.rollupBar, ctx.el.rollupCount, ctx.el.rollupContainer, data, ctx.renderOptions, ctx.csCb);
  updateRollupOffset(ctx.el);
}

function renderAll(ctx: PanelCtx, data: PanelData): void {
  const wasRollupHidden = ctx.el.rollupBar.hidden;
  applyScopeUi(ctx);
  ctx.el.btnUndo.disabled = data.undoCount === 0;
  ctx.el.btnUndo.title = data.undoCount > 0
    ? `Undo (${data.undoCount}): ${data.undoTopLabel ?? 'last action'}`
    : 'Undo';
  ctx.el.nativeGroupsBanner.hidden = data.nativeGroupCount <= 0;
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
      ctx.currentScope = data.preferences.scopeMode === 'clean_all_windows' ? 'all' : 'window';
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
  ctx: PanelCtx,
  request: BackgroundRequest,
  formatSuccess: (data: T) => { message: string; undo?: boolean } | null,
  onSuccess?: () => void,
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

function buildTreeCallbacks(ctx: PanelCtx): TreeCallbacks {
  const closeGroup = (categoryKey: string, subgroupId: string | null, save: boolean) =>
    withWin(ctx, (windowId) => runBgAction<CloseGroupResult>(ctx, {
      type: save ? 'tmto:saveAndCloseGroup' : 'tmto:closeGroup', windowId, categoryKey, subgroupId,
    }, (d) => {
      if (d.closedCount === 0 && d.skippedProtected > 0) return { message: `Kept ${d.skippedProtected} protected tab(s) open`, undo: false };
      return d.undoLabel ? { message: d.undoLabel, undo: d.closedCount > 0 } : null;
    }));
  return {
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
  };
}

function clearSelectionPrefix(ctx: PanelCtx, prefix: string): void {
  for (const key of Array.from(ctx.renderOptions.selectedCheckboxes.keys())) {
    if (key.startsWith(prefix)) ctx.renderOptions.selectedCheckboxes.delete(key);
  }
}

function buildCrossSourceCallbacks(ctx: PanelCtx): CrossSourceCallbacks {
  return {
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

function bindSplitOrganizeMenu(ctx: PanelCtx): void {
  const { btnOrganizePrimary, btnOrganizeCaret, organizeMenu } = ctx.el;
  const getItems = () => Array.from(organizeMenu.querySelectorAll<HTMLButtonElement>('.menu-item'));
  const hideMenu = () => { try { organizeMenu.hidePopover(); } catch { /* unsupported */ } };
  btnOrganizePrimary.addEventListener('click', () => {
    if (ctx.isOrganizing) return;
    ctx.isOrganizing = true;
    applyScopeUi(ctx);
    withWin(ctx, async (activeWindowId) => {
      try {
        await runBgAction<OrganizeRunResult>(ctx, {
          type: 'tmto:organize', scopeMode: ctx.currentScope === 'all' ? 'clean_all_windows' : 'clean_window',
          freedomMode: ctx.latestData?.preferences.freedomMode ?? 'balanced',
          activeWindowId,
        }, (d) => ({
          message: d.emptyReason ?? d.fallbackReason ?? `Organized ${plural(d.groupedCount, 'tab')}`, undo: d.groupedCount > 0,
        }));
      } finally { ctx.isOrganizing = false; applyScopeUi(ctx); }
    }, () => { ctx.isOrganizing = false; applyScopeUi(ctx); });
  });
  organizeMenu.addEventListener('toggle', (ev) => {
    const open = (ev as ToggleEvent).newState === 'open' || organizeMenu.matches(':popover-open');
    btnOrganizeCaret.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const items = getItems();
    (items.find((i) => (i.dataset.scope === 'all' ? 'all' : 'window') === ctx.currentScope) ?? items[0])?.focus();
  });
  organizeMenu.addEventListener('click', (ev) => {
    const item = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('.menu-item');
    if (!item) return;
    ctx.currentScope = item.dataset.scope === 'all' ? 'all' : 'window';
    applyScopeUi(ctx);
    hideMenu();
    btnOrganizePrimary.focus();
    void savePreferences({ scopeMode: ctx.currentScope === 'all' ? 'clean_all_windows' : 'clean_window' }).catch(() => undefined);
  });
  organizeMenu.addEventListener('keydown', (ev) => {
    const items = getItems();
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    const move: Record<string, number> = { ArrowDown: (idx + 1) % items.length, ArrowUp: (idx - 1 + items.length) % items.length, Home: 0, End: items.length - 1 };
    if (ev.key in move) { ev.preventDefault(); items[move[ev.key]!]?.focus(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); hideMenu(); btnOrganizeCaret.focus(); }
  });
}

const isEditableTarget = (node: EventTarget | null): boolean =>
  node instanceof HTMLElement && (
    node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || node.isContentEditable
  );

function bindTopAndToastControls(ctx: PanelCtx): void {
  const { el } = ctx;
  const setSettingsOpen = (open: boolean) => {
    el.viewTree.hidden = open;
    el.viewSettings.hidden = !open;
    el.btnSettings.setAttribute('aria-pressed', String(open));
    (open ? el.btnSettingsBack : el.btnSettings).focus();
  };
  const applySearch = (focusInput: boolean) => {
    ctx.renderOptions.searchQuery = el.searchInput.value;
    el.btnSearchClear.hidden = el.searchInput.value.length === 0;
    if (ctx.latestData) renderTreeAndRollup(ctx, ctx.latestData);
    if (focusInput) el.searchInput.focus();
  };
  el.btnUndo.addEventListener('click', () => { void handleUndo(ctx); });
  el.btnNewTab.addEventListener('click', () => withWin(ctx, (windowId) => runBgAction(ctx, { type: 'tmto:openLooseTab', windowId }, () => null)));
  el.btnSettings.addEventListener('click', () => setSettingsOpen(el.viewSettings.hidden));
  el.btnSettingsBack.addEventListener('click', () => setSettingsOpen(false));
  el.btnUngroupNative.addEventListener('click', () => withWin(ctx, (windowId) => runBgAction<{ ungroupedCount: number }>(
    ctx, { type: 'tmto:ungroupNativeStrip', windowId }, (d) => ({ message: `Ungrouped ${plural(d.ungroupedCount, 'tab')}` }),
  )));
  el.btnSearchClear.hidden = el.searchInput.value.length === 0;
  el.searchInput.addEventListener('input', () => applySearch(false));
  el.searchInput.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || el.searchInput.value.length === 0) return;
    ev.preventDefault();
    el.searchInput.value = '';
    applySearch(false);
  });
  el.btnSearchClear.addEventListener('click', () => { el.searchInput.value = ''; applySearch(true); });
  el.viewTree.addEventListener('scroll', () => {
    el.topBar.classList.toggle('is-scrolled', el.viewTree.scrollTop > 0);
  }, { passive: true });
  el.treeContainer.addEventListener('focusout', () => {
    if (!ctx.pendingRefresh) return;
    queueMicrotask(() => {
      if (!ctx.pendingRefresh || el.treeContainer.querySelector('.rename-input')) return;
      ctx.pendingRefresh = false;
      if (ctx.latestData) renderTreeAndRollup(ctx, ctx.latestData);
    });
  });
}

function bindToastAndShortcuts(ctx: PanelCtx): void {
  const { el } = ctx;
  el.btnToastUndo.addEventListener('click', () => { ctx.toastTimer.clear(); void handleUndo(ctx, true); });
  el.btnToastDismiss.addEventListener('click', () => hideToast(ctx, true));
  el.undoToast.addEventListener('mouseenter', () => ctx.toastTimer.pause());
  el.undoToast.addEventListener('mouseleave', () => {
    if (!el.undoToast.contains(document.activeElement)) ctx.toastTimer.resume();
  });
  el.undoToast.addEventListener('focusin', () => ctx.toastTimer.pause());
  el.undoToast.addEventListener('focusout', (ev) => {
    const inside = ev.relatedTarget instanceof Node && el.undoToast.contains(ev.relatedTarget);
    if (!inside && !el.undoToast.matches(':hover')) ctx.toastTimer.resume();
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
    chrome.tabs?.onCreated, chrome.tabs?.onRemoved, chrome.tabs?.onUpdated, chrome.tabs?.onMoved,
    chrome.tabs?.onActivated, chrome.tabs?.onAttached, chrome.tabs?.onDetached,
    chrome.tabGroups?.onCreated, chrome.tabGroups?.onRemoved, chrome.tabGroups?.onUpdated, chrome.tabGroups?.onMoved,
    chrome.bookmarks?.onCreated, chrome.bookmarks?.onRemoved, chrome.bookmarks?.onChanged, chrome.bookmarks?.onMoved,
    chrome.storage?.onChanged,
  ];
  for (const ev of events) ev?.addListener?.(onChange);
}

async function init(): Promise<void> {
  const el = queryElements();
  injectStaticIcons(el);
  const ctx: PanelCtx = {
    el, settingsCtrl: createSettingsController(), latestData: null, currentScope: 'window',
    isOrganizing: false, toastTimer: createAutoDismissTimer(() => hideToast(ctx, false), TOAST_DISMISS_MS),
    lastToastTrigger: null, refreshTimer: null, refreshInFlight: false, refreshQueued: false, pendingRefresh: false,
    renderOptions: { searchQuery: '', expandedCrossSource: new Set(), selectedCheckboxes: new Map(), busyCategoryKey: null },
    treeCb: {} as TreeCallbacks, csCb: {} as CrossSourceCallbacks,
  };
  ctx.treeCb = buildTreeCallbacks(ctx);
  ctx.csCb = buildCrossSourceCallbacks(ctx);
  ctx.settingsCtrl.bind({
    onReload: () => refresh(ctx),
    onSyncNow: async () => { await runBgAction(ctx, { type: 'tmto:syncNow' }, () => ({ message: 'Sync complete.' })); },
    onVerifyModels: async () => { await runBgAction(ctx, { type: 'tmto:verifyModels' }, () => ({ message: 'Verified Gemini 4 models.' })); },
    onStatus: (msg) => showToast(ctx, msg, false),
  });
  bindSplitOrganizeMenu(ctx);
  bindTopAndToastControls(ctx);
  bindToastAndShortcuts(ctx);
  registerLiveListeners(ctx);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => updateRollupOffset(el)).observe(el.rollupBar);
  updateRollupOffset(el);
  await refresh(ctx);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void init().catch(() => undefined); });
else void init().catch(() => undefined);

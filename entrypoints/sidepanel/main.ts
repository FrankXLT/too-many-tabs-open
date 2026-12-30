import { STORAGE_KEYS } from '../../src/config/constants';
import { classifyChameleonHub } from '../../src/grouping/chameleonHubs';
import type { BackgroundRequest, CloseGroupResult, ExternalLinkDropResult, OpenBookmarksResult, OrganizeRunResult, RestoreBookmarkResult, SplitCategoryResult } from '../../src/models/types';
import { getActiveRun } from '../../src/storage/activityLog';
import { savePreferences } from '../../src/storage/localStore';
import { toggleCategoryCollapsed, toggleSubgroupCollapsed } from '../../src/storage/virtualTreeStore';
import { createBackArrowIcon, createBookmarkOutlineIcon, createCaretDownIcon, createCircleBackArrowIcon, createCloseXIcon, createGearIcon, createPlusIcon, createSearchIcon, createUndoIcon } from '../../src/ui/icons';
import { createStatusFooterController, type StatusFooterController } from '../../src/ui/statusFooter';
import { createAutoDismissTimer, type AutoDismissTimer } from '../../src/ui/toastTimer';
import { closeBookmarkPicker, createBookmarksViewState, hasOpenBookmarkPicker, renderBookmarksView, type BookmarksViewCallbacks, type BookmarksViewState } from './bookmarksView';
import { bindExternalLinkDropZone, type ExternalDropTarget, type ParsedExternalLink } from './externalDrop';
import { loadPanelData, sendBg, type CrossSourceCallbacks, type PanelData, type TreeCallbacks } from './panelState';
import { createSettingsController, type SettingsController } from './settingsView';
import { getActiveTreeDrag, setTreeDragEndCallback } from './treeDragDrop';
import { renderMainTree, renderRollupBar, type RenderTreeOptions } from './treeView';
import { createViewRouter, type ViewRouter } from './viewRouter';
import { buildWave3Callbacks, wireOrganizeMenu, type OrganizeSelection, type Wave3Callbacks } from './wave3Menu';
import { createWave5Controller, type Wave5Controller } from './wave5Wiring';
import { createWave6Controller, type Wave6Controller } from './wave6Wiring';
import { createWave7Controller, type Wave7Controller } from './wave7Wiring';

const TOAST_DISMISS_MS = 6_000;
const LIVE_DEBOUNCE_MS = 120;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function reqEl<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing sidepanel element #${id}`);
  return node as T;
}

function queryElements() {
  const sel = (s: string): HTMLElement => { const n = document.querySelector<HTMLElement>(s); if (!n) throw new Error(`Missing ${s}`); return n; };
  const btn = (id: string) => reqEl<HTMLButtonElement>(id);
  const div = (id: string) => reqEl<HTMLDivElement>(id);
  return {
    panelShell: sel('.panel-shell'), topBar: sel('.top-bar'), searchIcon: sel('.search-icon'),
    btnBookmarksBack: btn('btn-bookmarks-back'), btnBookmarks: btn('btn-bookmarks'), btnOrganizePrimary: btn('btn-organize-primary'),
    btnOrganizeCaret: btn('btn-organize-caret'), organizeMenu: div('organize-menu'), btnUndo: btn('btn-undo'),
    btnNewTab: btn('btn-new-tab'), btnSettings: btn('btn-settings'), nativeGroupsBanner: div('native-groups-banner'),
    btnUngroupNative: btn('btn-ungroup-native'), btnSearchToggle: btn('btn-search-toggle'), searchOverlay: div('search-overlay'),
    searchInput: reqEl<HTMLInputElement>('search-input'), btnSearchClose: btn('btn-search-close'),
    undoToast: div('undo-toast'), undoToastText: reqEl<HTMLSpanElement>('undo-toast-text'),
    btnToastUndo: btn('btn-toast-undo'), btnToastDismiss: btn('btn-toast-dismiss'),
    viewTree: reqEl('view-tree'), treeContainer: div('tree-container'), emptyWindowState: div('empty-window-state'),
    viewBookmarks: reqEl('view-bookmarks'), rollupBar: reqEl('rollup-bar'), rollupCount: reqEl<HTMLSpanElement>('rollup-count'),
    rollupContainer: div('rollup-container'), statusFooter: reqEl('status-footer'), statusFooterDot: reqEl('status-footer-dot'),
    statusFooterLabel: reqEl('status-footer-label'), statusFooterTimer: reqEl('status-footer-timer'),
    viewSettings: reqEl('view-settings'), btnSettingsBack: btn('btn-settings-back'),
    bookmarksOrgSlot: sel('#bookmarks-org-slot'), btnBmReorg: btn('btn-bm-reorg'), reorgSheet: reqEl('reorg-sheet'),
    proposalBar: div('proposal-bar'), graduationBanner: div('graduation-banner'), splitBannerEl: div('split-suggestion-banner'),
    firstRunBannerEl: div('onboarding-first-run-banner'), tunerSlotEl: div('onboarding-tuner-slot'), tuneBtnEl: btn('btn-tune-categories'), hierarchySlotEl: div('hierarchy-prefs-slot'),
  };
}

type PanelElements = ReturnType<typeof queryElements>;
interface PanelCtx {
  el: PanelElements; settingsCtrl: SettingsController; statusFooter: StatusFooterController;
  latestData: PanelData | null; organizeSel: OrganizeSelection; isOrganizing: boolean;
  organizeMenu: { applyLabel: (sel: OrganizeSelection) => void };
  toastTimer: AutoDismissTimer; lastToastTrigger: HTMLElement | null; refreshTimer: number | null;
  refreshInFlight: boolean; refreshQueued: boolean; pendingRefresh: boolean; renderOptions: RenderTreeOptions;
  bookmarksViewState: BookmarksViewState; viewRouter: ViewRouter;
  searchCtrl: { open: () => void; close: (clear: boolean, restoreFocus: boolean) => void };
  treeCb: TreeCallbacks; csCb: CrossSourceCallbacks; bmCb: BookmarksViewCallbacks;
  wave3: Wave3Callbacks; wave5: Wave5Controller; wave6: Wave6Controller; wave7: Wave7Controller;
}

function injectStaticIcons(el: PanelElements): void {
  const pairs: Array<[HTMLElement, SVGSVGElement]> = [
    [el.btnBookmarksBack, createCircleBackArrowIcon()], [el.btnBookmarks, createBookmarkOutlineIcon()], [el.btnUndo, createUndoIcon()],
    [el.btnOrganizeCaret, createCaretDownIcon()], [el.btnNewTab, createPlusIcon()], [el.btnSettings, createGearIcon()],
    [el.btnSearchToggle, createSearchIcon()], [el.searchIcon, createSearchIcon()], [el.btnSearchClose, createCloseXIcon()],
    [el.btnToastDismiss, createCloseXIcon()], [el.btnSettingsBack, createBackArrowIcon()],
  ];
  for (const [host, icon] of pairs) host.replaceChildren(icon);
}

function hideToast(ctx: PanelCtx, restoreFocus: boolean): void {
  ctx.toastTimer.clear();
  const inside = ctx.el.undoToast.contains(document.activeElement);
  ctx.el.undoToast.hidden = true;
  if (!restoreFocus || !inside) return;
  const fallback = ctx.el.searchOverlay.hidden ? ctx.el.btnSearchToggle : ctx.el.searchInput;
  (ctx.lastToastTrigger?.isConnected && !ctx.lastToastTrigger.closest('[hidden]') ? ctx.lastToastTrigger : fallback).focus();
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
  if (ctx.el.undoToast.matches(':hover') || ctx.el.undoToast.contains(document.activeElement)) ctx.toastTimer.pause();
}

const updateRollupOffset = (el: PanelElements): void => {
  const rollupH = el.rollupBar.hidden ? 0 : Math.ceil(el.rollupBar.getBoundingClientRect().height);
  const footerH = el.statusFooter.hidden ? 0 : Math.ceil(el.statusFooter.getBoundingClientRect().height);
  const proposalH = el.proposalBar.hidden ? 0 : Math.ceil(el.proposalBar.getBoundingClientRect().height);
  el.panelShell.style.setProperty('--rollup-offset', `${rollupH + footerH + proposalH}px`);
};

function applyScopeUi(ctx: PanelCtx): void {
  ctx.el.btnOrganizePrimary.disabled = ctx.isOrganizing; ctx.el.btnOrganizeCaret.disabled = ctx.isOrganizing;
  ctx.organizeMenu.applyLabel(ctx.organizeSel);
  if (ctx.isOrganizing) ctx.el.btnOrganizePrimary.textContent = 'Organizing...';
}

function renderTreeAndRollup(ctx: PanelCtx, data: PanelData): void {
  if (ctx.el.treeContainer.querySelector('.rename-input') || getActiveTreeDrag() !== null) { ctx.pendingRefresh = true; return; }
  ctx.pendingRefresh = false;
  ctx.renderOptions.pinnedDomains = data.pinnedDomains; ctx.renderOptions.mobileGroups = data.activeWindowMobileGroups;
  renderMainTree(ctx.el.treeContainer, ctx.el.emptyWindowState, data, ctx.renderOptions, ctx.treeCb, ctx.csCb);
  renderRollupBar(ctx.el.rollupBar, ctx.el.rollupCount, ctx.el.rollupContainer, data, ctx.renderOptions, ctx.csCb);
  updateRollupOffset(ctx.el);
}

function renderBookmarksPanel(ctx: PanelCtx, data: PanelData): void {
  renderBookmarksView(ctx.el.viewBookmarks, {
    categories: data.taxonomy.categories, savedBundlesByCategory: data.savedBundlesByCategory,
    closedWindows: data.closedWindows, bookmarkRoots: data.bookmarkRoots, domainRules: data.domainRules?.rules ?? [],
    searchQuery: ctx.viewRouter.getMode() === 'bookmarks' ? ctx.viewRouter.getSearchQuery() : '', state: ctx.bookmarksViewState, callbacks: ctx.bmCb,
    proposal: ctx.wave5.getActiveProposal(), proposalRenderer: ctx.wave5.renderProposalInto, bookmarkFolderColors: data.bookmarkFolderColors,
  });
}

function renderAll(ctx: PanelCtx, data: PanelData): void {
  const wasRollupHidden = ctx.el.rollupBar.hidden;
  applyScopeUi(ctx);
  ctx.el.btnUndo.disabled = data.undoCount === 0;
  ctx.el.btnUndo.title = data.undoCount > 0 ? `Undo (${data.undoCount}): ${data.undoTopLabel ?? 'last action'}` : 'Undo';
  ctx.el.nativeGroupsBanner.hidden = !data.hasNativeGroups;
  ctx.statusFooter.update(data.activeRun);
  renderTreeAndRollup(ctx, data); renderBookmarksPanel(ctx, data);
  ctx.wave6.renderBanner(data); ctx.wave7.renderFromSnapshot(data.wave7);
  if (ctx.el.rollupBar.hidden !== wasRollupHidden) updateRollupOffset(ctx.el);
  ctx.settingsCtrl.syncFromData(data);
}

async function refresh(ctx: PanelCtx): Promise<void> {
  if (ctx.refreshInFlight) { ctx.refreshQueued = true; return; }
  ctx.refreshInFlight = true;
  try {
    do {
      ctx.refreshQueued = false;
      const data = await loadPanelData(); ctx.latestData = data;
      ctx.organizeSel = { scope: (data.preferences.organizeScopeAll ?? data.preferences.scopeMode === 'clean_all_windows') ? 'all' : 'window', withIntents: Boolean(data.preferences.organizeWithIntents) };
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
  ctx: PanelCtx, request: BackgroundRequest, formatSuccess: (data: T) => { message: string; undo?: boolean } | null, onSuccess?: () => void,
): Promise<boolean> {
  try {
    const res = await sendBg<T>(request);
    if (res.ok) onSuccess?.();
    await refresh(ctx);
    if (!res.ok) { showToast(ctx, res.error, false); return false; }
    const notice = formatSuccess(res.data);
    if (notice) showToast(ctx, notice.message, Boolean(notice.undo));
    return true;
  } catch (err) { showToast(ctx, err instanceof Error ? err.message : 'Action failed.', false); return false; }
}

const withWin = (ctx: PanelCtx, fn: (windowId: number) => Promise<unknown>, onInvalid?: () => void): void => {
  void getWindowId(ctx).then((wid) => (wid < 0 ? (onInvalid?.(), undefined) : fn(wid))).catch(() => { onInvalid?.(); });
};

const winBg = <T = unknown>(
  ctx: PanelCtx, build: (windowId: number) => BackgroundRequest, fmt: (data: T) => { message: string; undo?: boolean } | null = () => null, onOk?: () => void,
): void => withWin(ctx, (wid) => runBgAction<T>(ctx, build(wid), fmt, onOk));

async function handleUndo(ctx: PanelCtx, hideBefore = false): Promise<void> {
  if (hideBefore) hideToast(ctx, true);
  await runBgAction<{ label: string; restoredTabs: number }>(ctx, { type: 'tmto:undo' }, (d) => ({ message: d.label ? `Undid "${d.label}" (${plural(d.restoredTabs, 'tab')})` : 'Nothing to undo' }));
}

function buildTreeCallbacks(ctx: PanelCtx, treeWave3: Wave3Callbacks['treeWave3']): TreeCallbacks {
  const closeGroup = (categoryKey: string, subgroupId: string | null, save: boolean) => winBg<CloseGroupResult>(
    ctx, (windowId) => ({ type: save ? 'tmto:saveAndCloseGroup' : 'tmto:closeGroup', windowId, categoryKey, subgroupId }),
    (d) => (d.closedCount === 0 && d.skippedProtected > 0 ? { message: `Kept ${d.skippedProtected} protected tab(s) open`, undo: false }
      : d.undoLabel ? { message: d.undoLabel, undo: d.closedCount > 0 } : null),
  );
  return {
    ...treeWave3,
    onTogglePinDomain: (url, categoryKey, currentlyPinnedToCat) => {
      if (!currentlyPinnedToCat && classifyChameleonHub(url, ctx.latestData?.wave6?.customChameleonHubs)) {
        const title = ctx.latestData?.currentTabs.find((t) => t.url === url)?.title ?? '';
        void ctx.wave6.onPinTabSmart({ url, title }, categoryKey);
        return;
      }
      treeWave3.onTogglePinDomain(url, categoryKey, currentlyPinnedToCat);
    },
    onFocusTab: (tabId, windowId) => {
      void chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
      if (windowId !== ctx.latestData?.currentWindowId && chrome.windows?.update) void chrome.windows.update(windowId, { focused: true }).catch(() => undefined);
    },
    onCloseTab: (tabId) => winBg<CloseGroupResult>(ctx, (windowId) => ({ type: 'tmto:closeTab', windowId, tabId }),
      (d) => (d.undoLabel ? { message: d.undoLabel, undo: true } : d.skippedProtected > 0 ? { message: 'Protected tab kept open', undo: false } : null)),
    onToggleMute: (tabId, nextMuted) => { void chrome.tabs.update(tabId, { muted: nextMuted }).then(() => refresh(ctx)).catch(() => undefined); },
    onToggleCategory: (categoryKey) => withWin(ctx, (wid) => toggleCategoryCollapsed(wid, categoryKey).then(() => refresh(ctx)).catch(() => undefined)),
    onToggleSubgroup: (subgroupId) => withWin(ctx, (wid) => toggleSubgroupCollapsed(wid, subgroupId).then(() => refresh(ctx)).catch(() => undefined)),
    onSplitCategory: (categoryKey) => withWin(ctx, async (windowId) => {
      ctx.renderOptions.busyCategoryKey = categoryKey;
      if (ctx.latestData) renderTreeAndRollup(ctx, ctx.latestData);
      try {
        await runBgAction<SplitCategoryResult>(ctx, { type: 'tmto:splitCategory', windowId, categoryKey },
          (d) => (d.subgroupsCreated > 0 ? { message: `Split into ${plural(d.subgroupsCreated, 'subgroup')}`, undo: true } : { message: d.fallbackReason ?? 'No distinct subgroups found' }));
      } finally { ctx.renderOptions.busyCategoryKey = null; if (ctx.latestData) renderTreeAndRollup(ctx, ctx.latestData); }
    }),
    onSaveCloseCategory: (k) => closeGroup(k, null, true), onCloseCategory: (k) => closeGroup(k, null, false),
    onSaveCloseSubgroup: (k, s) => closeGroup(k, s, true), onCloseSubgroup: (k, s) => closeGroup(k, s, false),
    onDissolveSubgroup: (subgroupId) => winBg<{ parentLabel: string }>(ctx, (windowId) => ({ type: 'tmto:dissolveSubgroup', windowId, subgroupId }), (d) => ({ message: `Dissolved into ${d.parentLabel}`, undo: true })),
    onRenameSubgroup: (subgroupId, title) => winBg(ctx, (windowId) => ({ type: 'tmto:renameSubgroup', windowId, subgroupId, title })),
    onMoveTab: (tabId, categoryKey, subgroupId, targetIndex) => winBg(ctx, (windowId) => ({ type: 'tmto:moveTab', windowId, tabId, categoryKey, subgroupId, ...(targetIndex !== undefined ? { targetIndex } : {}) })),
    onReorderCategories: (orderedCategoryKeys) => winBg(ctx, (windowId) => ({ type: 'tmto:reorderCategories', windowId, orderedCategoryKeys })),
    onReorderSubgroup: (subgroupId, targetCategoryKey, targetIndex) => winBg(ctx, (windowId) => ({ type: 'tmto:reorderSubgroup', windowId, subgroupId, targetCategoryKey, targetIndex })),
  };
}

function clearSelectionPrefix(ctx: PanelCtx, prefix: string): void {
  for (const key of Array.from(ctx.renderOptions.selectedCheckboxes.keys())) if (key.startsWith(prefix)) ctx.renderOptions.selectedCheckboxes.delete(key);
}

function buildCrossSourceCallbacks(ctx: PanelCtx, crossSourceFocus: Wave3Callbacks['crossSourceFocus']): CrossSourceCallbacks {
  return {
    ...crossSourceFocus,
    onPullTabs: (sourceTabIds, categoryKey) => winBg<{ movedCount: number }>(ctx, (targetWindowId) => ({ type: 'tmto:pullTabs', sourceTabIds, targetWindowId, categoryKey, subgroupId: null }),
      (d) => ({ message: `Moved ${plural(d.movedCount, 'tab')} here` }), () => clearSelectionPrefix(ctx, `win:${categoryKey}:`)),
    onOpenDeviceTabs: (items, categoryKey) => winBg<{ openedCount: number }>(ctx, (targetWindowId) => ({ type: 'tmto:openDeviceTabs', items, targetWindowId, categoryKey }),
      (d) => ({ message: `Opened ${plural(d.openedCount, 'tab')}` }), () => clearSelectionPrefix(ctx, `dev:${categoryKey}:`)),
    onRestoreItem: (bookmarkId, categoryKey, subgroupTitle) => winBg<RestoreBookmarkResult>(ctx, (windowId) => ({
      type: 'tmto:restoreBookmarkItem', bookmarkId, windowId, categoryKey, ...(subgroupTitle !== undefined ? { subgroupTitle } : {}),
    }), (d) => ({ message: d.openedCount > 0 ? 'Restored 1 tab' : 'Unable to restore tab' })),
    onRestoreAndClear: (folderId, categoryKey, selectedBookmarkIds) => winBg<OpenBookmarksResult>(ctx, (windowId) => ({
      type: 'tmto:restoreAndClearBundle', folderId, windowId, categoryKey, ...(selectedBookmarkIds ? { selectedBookmarkIds } : {}),
    }), (d) => fmtOpened(d, 'Restored'), () => {
      ctx.renderOptions.selectedCheckboxes.delete(`bm:${categoryKey}:${folderId}`); ctx.renderOptions.selectedCheckboxes.delete(`bm:${folderId}`);
    }),
  };
}

function handleExternalDrop(ctx: PanelCtx, link: ParsedExternalLink, target: ExternalDropTarget): void {
  winBg<ExternalLinkDropResult>(ctx, (windowId) => ({
    type: 'tmto:openExternalLink', url: link.url, windowId, ...(link.title ? { title: link.title } : {}),
    ...(target.categoryKey !== undefined ? { categoryKey: target.categoryKey } : {}), ...(target.subgroupId !== undefined ? { subgroupId: target.subgroupId } : {}),
  }), (d) => (d.tabId > 0 ? { message: 'Opened link', undo: true } : null));
}

const fmtOpened = (d: OpenBookmarksResult, verb: string) =>
  d.openedTabIds?.length ? { message: d.message ?? `${verb} ${plural(d.openedTabIds.length, 'tab')}`, undo: true } : null;

function buildBookmarksCallbacks(ctx: PanelCtx): BookmarksViewCallbacks {
  const openBm = (build: (windowId: number) => BackgroundRequest, verb: string, onOk?: () => void) =>
    winBg<OpenBookmarksResult>(ctx, build, (d) => fmtOpened(d, verb), onOk);
  return {
    onOpenBundleKeep: (folderId, categoryKey) => openBm((windowId) => ({ type: 'tmto:openBookmarkBundleKeep', folderId, windowId, categoryKey }), 'Opened'),
    onOpenBundleAndClear: (folderId, categoryKey) => openBm((windowId) => ({ type: 'tmto:restoreAndClearBundle', folderId, windowId, categoryKey }), 'Restored'),
    onOpenBundleItem: (_f, bookmarkId, categoryKey) => openBm((windowId) => ({ type: 'tmto:openSingleBookmark', bookmarkId, windowId, categoryKey, subgroupTitle: null }), 'Opened'),
    onOpenSingleBookmark: (bookmarkId) => openBm((windowId) => ({ type: 'tmto:openSingleBookmark', bookmarkId, windowId }), 'Opened'),
    onOpenFolderAsSubgroup: (folderId, targetCategoryKey) => openBm(
      (windowId) => ({ type: 'tmto:openBookmarkFolderAsSubgroup', folderId, windowId, ...(targetCategoryKey !== undefined ? { targetCategoryKey } : {}) }),
      'Opened', () => { closeBookmarkPicker(ctx.bookmarksViewState); },
    ),
    onOpenFolderAutoSort: (folderId) => withWin(ctx, async (windowId) => {
      ctx.statusFooter.update({ running: true, kind: 'bookmark_autosort', startedAt: new Date().toISOString(), phase: 'local_rules', startedAtMs: Date.now() });
      updateRollupOffset(ctx.el);
      try { await runBgAction<OpenBookmarksResult>(ctx, { type: 'tmto:openBookmarkFolderAutoSort', folderId, windowId, withIntents: ctx.organizeSel.withIntents }, (d) => fmtOpened(d, 'Auto-sorted')); }
      finally { void getActiveRun().then((run) => { ctx.statusFooter.update(run); updateRollupOffset(ctx.el); }).catch(() => undefined); }
    }),
    onReopenClosedWindow: (snapshotId) => ctx.wave3.closedWindows.onReopenWindow(snapshotId),
    onOpenClosedWindowTab: (snapshotId, url, categoryKey) => {
      const idx = ctx.latestData?.closedWindows.find((s) => s.snapshotId === snapshotId)?.tabs.findIndex((t) => t.reopenUrl === url && t.categoryKey === categoryKey) ?? -1;
      if (idx >= 0) ctx.wave3.closedWindows.onOpenClosedTab(snapshotId, idx);
      else handleExternalDrop(ctx, { url }, { categoryKey });
    },
    onDismissClosedWindow: (snapshotId) => ctx.wave3.closedWindows.onDismissWindow(snapshotId),
    onToggleViewMode: (m) => ctx.wave5.onToggleViewMode(m),
    onToggleToolbar: (r) => ctx.wave5.onToggleToolbar(r), onSetFolderColor: (k, c) => ctx.wave5.onSetFolderColor(k, c),
  };
}

function runOrganize(ctx: PanelCtx, sel: OrganizeSelection): void {
  if (ctx.isOrganizing) return;
  ctx.isOrganizing = true; applyScopeUi(ctx);
  withWin(ctx, async (activeWindowId) => {
    try {
      await runBgAction<OrganizeRunResult>(ctx, {
        type: 'tmto:organize', scopeMode: sel.scope === 'all' ? 'clean_all_windows' : 'clean_window',
        freedomMode: ctx.latestData?.preferences.freedomMode ?? 'balanced', activeWindowId, withIntents: sel.withIntents,
      }, (d) => ({ message: d.emptyReason ?? d.fallbackReason ?? `Organized ${plural(d.groupedCount, 'tab')}`, undo: d.groupedCount > 0 }));
    } finally { ctx.isOrganizing = false; applyScopeUi(ctx); }
  }, () => { ctx.isOrganizing = false; applyScopeUi(ctx); });
}

const isEditableTarget = (node: EventTarget | null): boolean =>
  node instanceof HTMLElement && (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || node.isContentEditable);

export interface ExpandingSearchHost {
  el: Pick<PanelElements, 'searchOverlay' | 'btnSearchToggle' | 'searchInput' | 'btnSearchClose' | 'viewSettings'>;
  renderOptions: Pick<RenderTreeOptions, 'searchQuery'>;
  onSearchChange: () => void;
  onEscape?: (ev: KeyboardEvent) => boolean;
}

export function bindExpandingSearch(ctx: ExpandingSearchHost): { open: () => void; close: (clear: boolean, restoreFocus: boolean) => void } {
  const { el } = ctx;
  const hostWin = typeof window !== 'undefined' ? window : globalThis;
  let blurTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelBlur = (): void => { if (blurTimer !== null) { hostWin.clearTimeout(blurTimer); blurTimer = null; } };
  const open = (): void => { cancelBlur(); el.searchOverlay.hidden = false; el.btnSearchToggle.setAttribute('aria-expanded', 'true'); el.searchInput.focus(); };
  const close = (clear: boolean, restoreFocus: boolean): void => {
    cancelBlur();
    if (clear) { el.searchInput.value = ''; ctx.renderOptions.searchQuery = ''; ctx.onSearchChange(); }
    el.searchOverlay.hidden = true;
    el.btnSearchToggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) el.btnSearchToggle.focus();
  };
  el.btnSearchToggle.addEventListener('click', open);
  el.searchInput.addEventListener('input', () => { ctx.renderOptions.searchQuery = el.searchInput.value; ctx.onSearchChange(); });
  el.searchInput.addEventListener('focus', cancelBlur);
  el.searchInput.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (ctx.onEscape) { if (ctx.onEscape(ev)) ev.stopPropagation(); return; }
    ev.preventDefault(); close(true, true);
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
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f' && el.viewSettings.hidden) { e.preventDefault(); open(); }
  });
  return { open, close };
}

const renderActiveView = (ctx: PanelCtx, mode = ctx.viewRouter.getMode()): void => {
  if (!ctx.latestData) return;
  if (mode === 'bookmarks') renderBookmarksPanel(ctx, ctx.latestData);
  else if (mode === 'tabs') renderTreeAndRollup(ctx, ctx.latestData);
};

const syncTopShadow = (ctx: PanelCtx, mode = ctx.viewRouter.getMode()): void => {
  ctx.el.topBar.classList.toggle('is-scrolled', (mode === 'bookmarks' ? ctx.el.viewBookmarks : ctx.el.viewTree).scrollTop > 0);
};

function bindControlsAndShortcuts(ctx: PanelCtx): void {
  const { el } = ctx;
  el.btnUndo.addEventListener('click', () => { void handleUndo(ctx); });
  el.btnNewTab.addEventListener('click', () => winBg(ctx, (windowId) => ({ type: 'tmto:openLooseTab', windowId })));
  el.btnBookmarks.addEventListener('click', () => ctx.viewRouter.toggleBookmarks());
  el.btnBookmarksBack.addEventListener('click', () => { ctx.viewRouter.returnToTabs(); el.btnBookmarks.focus(); });
  el.btnSettings.addEventListener('click', () => (ctx.viewRouter.getMode() === 'settings' ? ctx.viewRouter.closeSettings() : ctx.viewRouter.openSettings()));
  el.btnSettingsBack.addEventListener('click', () => { ctx.viewRouter.closeSettings(); (ctx.viewRouter.getMode() === 'bookmarks' ? el.btnBookmarks : el.btnSettings).focus(); });
  el.btnUngroupNative.addEventListener('click', () => winBg<{ ungroupedCount: number }>(
    ctx, (windowId) => ({ type: 'tmto:ungroupNativeStrip', windowId }), (d) => ({ message: `Ungrouped ${plural(d.ungroupedCount, 'tab')}` }),
  ));
  ctx.searchCtrl = bindExpandingSearch({
    el, renderOptions: ctx.renderOptions, onEscape: (ev) => ctx.viewRouter.handleEscape(ev),
    onSearchChange: () => { ctx.viewRouter.setSearchQuery(el.searchInput.value); renderActiveView(ctx); },
  });
  for (const v of [el.viewTree, el.viewBookmarks]) v.addEventListener('scroll', () => syncTopShadow(ctx), { passive: true });
  const flushPending = () => {
    if (!ctx.pendingRefresh || el.treeContainer.querySelector('.rename-input') || getActiveTreeDrag() !== null) return;
    ctx.pendingRefresh = false;
    if (ctx.latestData) renderTreeAndRollup(ctx, ctx.latestData);
  };
  el.treeContainer.addEventListener('focusout', () => { if (ctx.pendingRefresh) queueMicrotask(flushPending); });
  setTreeDragEndCallback(flushPending);
  const onDrop = (link: ParsedExternalLink, target: ExternalDropTarget) => handleExternalDrop(ctx, link, target);
  ctx.renderOptions.onExternalDrop = onDrop;
  for (const zone of [el.viewTree, el.viewBookmarks]) bindExternalLinkDropZone(zone, {}, onDrop);
  el.btnToastUndo.addEventListener('click', () => { ctx.toastTimer.clear(); void handleUndo(ctx, true); });
  el.btnToastDismiss.addEventListener('click', () => hideToast(ctx, true));
  for (const ev of ['mouseenter', 'focusin'] as const) el.undoToast.addEventListener(ev, () => ctx.toastTimer.pause());
  el.undoToast.addEventListener('mouseleave', () => { if (!el.undoToast.contains(document.activeElement)) ctx.toastTimer.resume(); });
  el.undoToast.addEventListener('focusout', (ev) => {
    if (!(ev.relatedTarget instanceof Node && el.undoToast.contains(ev.relatedTarget)) && !el.undoToast.matches(':hover')) ctx.toastTimer.resume();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (ctx.wave7.handleEscape()) { e.preventDefault(); return; } ctx.viewRouter.handleEscape(e); return; }
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
    e.preventDefault(); void handleUndo(ctx);
  });
}

function registerLiveListeners(ctx: PanelCtx): void {
  const onChange = () => scheduleRefresh(ctx);
  for (const ev of [
    chrome.tabs?.onCreated, chrome.tabs?.onRemoved, chrome.tabs?.onUpdated, chrome.tabs?.onMoved, chrome.tabs?.onActivated,
    chrome.tabs?.onAttached, chrome.tabs?.onDetached, chrome.tabGroups?.onCreated, chrome.tabGroups?.onRemoved, chrome.tabGroups?.onUpdated,
    chrome.tabGroups?.onMoved, chrome.bookmarks?.onCreated, chrome.bookmarks?.onRemoved, chrome.bookmarks?.onChanged,
    chrome.bookmarks?.onMoved, chrome.bookmarks?.onChildrenReordered, chrome.bookmarks?.onImportEnded,
  ]) ev?.addListener?.(onChange);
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
  const el = queryElements(); injectStaticIcons(el);
  const statusFooter = createStatusFooterController({ root: el.statusFooter, dot: el.statusFooterDot, label: el.statusFooterLabel, timer: el.statusFooterTimer });
  window.addEventListener('beforeunload', () => { statusFooter.dispose(); ctx.wave5.dispose(); });
  const ctx: PanelCtx = {
    el, settingsCtrl: createSettingsController(), statusFooter, latestData: null,
    organizeSel: { scope: 'window', withIntents: false }, isOrganizing: false, organizeMenu: { applyLabel: () => undefined },
    toastTimer: createAutoDismissTimer(() => hideToast(ctx, false), TOAST_DISMISS_MS), lastToastTrigger: null, refreshTimer: null,
    refreshInFlight: false, refreshQueued: false, pendingRefresh: false,
    renderOptions: { searchQuery: '', expandedCrossSource: new Set(), selectedCheckboxes: new Map(), busyCategoryKey: null },
    bookmarksViewState: createBookmarksViewState(), viewRouter: {} as ViewRouter, searchCtrl: { open: () => undefined, close: () => undefined },
    treeCb: {} as TreeCallbacks, csCb: {} as CrossSourceCallbacks, bmCb: {} as BookmarksViewCallbacks,
    wave3: {} as Wave3Callbacks, wave5: {} as Wave5Controller, wave6: {} as Wave6Controller, wave7: {} as Wave7Controller,
  };
  ctx.viewRouter = createViewRouter({
    shell: el.panelShell, btnBookmarks: el.btnBookmarks, btnBookmarksBack: el.btnBookmarksBack, btnSettings: el.btnSettings,
    viewTree: el.viewTree, viewBookmarks: el.viewBookmarks, viewSettings: el.viewSettings,
    searchOverlay: el.searchOverlay, searchInput: el.searchInput, btnSearchToggle: el.btnSearchToggle, bookmarksOrgSlot: el.bookmarksOrgSlot,
  }, {
    onViewChange: (mode, q) => {
      el.btnSettings.setAttribute('aria-pressed', String(mode === 'settings'));
      if (mode !== 'settings') ctx.settingsCtrl.hideApiKey?.();
      ctx.renderOptions.searchQuery = q;
      if (mode === 'settings') el.btnSettingsBack.focus();
      ctx.wave5.syncVisibility(mode); ctx.wave6.renderBanner(ctx.latestData); renderActiveView(ctx, mode); syncTopShadow(ctx, mode);
    },
    onCloseSearch: () => ctx.searchCtrl.close(true, false),
    hasOpenReorgSheet: () => ctx.wave5.isSheetOrTweakOpen(), closeReorgSheet: () => ctx.wave5.handleEscape(),
    hasOpenGraduationBanner: () => ctx.wave6.isBannerOpen(), closeGraduationBanner: () => { void ctx.wave6.dismissBanner(); },
    hasOpenBookmarkPicker: () => hasOpenBookmarkPicker(ctx.bookmarksViewState), closeBookmarkPicker: () => { if (closeBookmarkPicker(ctx.bookmarksViewState) && ctx.latestData) renderBookmarksPanel(ctx, ctx.latestData); },
    hasOpenOrganizeMenu: () => Boolean(el.organizeMenu.matches?.(':popover-open')), closeOrganizeMenu: () => { try { el.organizeMenu.hidePopover?.(); } catch { /* popover unsupported */ } },
  });
  ctx.wave3 = buildWave3Callbacks({ runBgAction: (req, fmt, onOk) => runBgAction(ctx, req, fmt, onOk), withWindow: (fn) => withWin(ctx, fn), onInvalidDomain: (msg) => showToast(ctx, msg, false) });
  ctx.wave5 = createWave5Controller({
    btnReorg: el.btnBmReorg, reorgSheet: el.reorgSheet, proposalBar: el.proposalBar, statusFooter: el.statusFooter,
    bookmarksViewState: ctx.bookmarksViewState, getLatestData: () => ctx.latestData, isBookmarksView: () => ctx.viewRouter.getMode() === 'bookmarks',
    onRerenderBookmarks: () => { if (ctx.latestData) renderBookmarksPanel(ctx, ctx.latestData); }, onRefresh: () => refresh(ctx),
    onToast: (msg, undo) => showToast(ctx, msg, Boolean(undo)), onUpdateOffsets: () => updateRollupOffset(el),
    onPromoteSplit: (s) => ctx.wave7.promoteSplit(s), onDismissSplit: (s) => ctx.wave7.dismissSplit(s.id),
  });
  ctx.wave5.injectIcons();
  ctx.wave6 = createWave6Controller({ bannerEl: el.graduationBanner, getActiveView: () => ctx.viewRouter.getMode(), getLatestData: () => ctx.latestData, runAction: sendBg, onRefresh: () => refresh(ctx), onToast: (msg) => showToast(ctx, msg, false) });
  ctx.wave7 = createWave7Controller(
    { splitBannerEl: el.splitBannerEl, firstRunBannerEl: el.firstRunBannerEl, tunerSlotEl: el.tunerSlotEl, tuneBtnEl: el.tuneBtnEl, hierarchySlotEl: el.hierarchySlotEl },
    { onChanged: async () => { await refresh(ctx); ctx.wave5.refreshHierarchyDefaults(); }, showStatus: (msg) => showToast(ctx, msg, false), openSettingsToCategories: () => { if (ctx.viewRouter.getMode() !== 'settings') ctx.viewRouter.openSettings(); reqEl('tab-btn-settings').click(); } },
  );
  ctx.treeCb = buildTreeCallbacks(ctx, ctx.wave3.treeWave3); ctx.csCb = buildCrossSourceCallbacks(ctx, ctx.wave3.crossSourceFocus);
  ctx.bmCb = buildBookmarksCallbacks(ctx);
  ctx.settingsCtrl.bind({
    onReload: () => refresh(ctx), onStatus: (msg) => showToast(ctx, msg, false),
    onSyncNow: async () => { await runBgAction(ctx, { type: 'tmto:syncNow' }, () => ({ message: 'Sync complete.' })); },
    onVerifyModels: async () => { await runBgAction(ctx, { type: 'tmto:verifyModels' }, () => ({ message: 'Verified Gemini 4 models.' })); },
    onReorderCategories: (keys) => ctx.treeCb.onReorderCategories(keys), onToggleCategoryScope: (k, t, b) => { void ctx.wave7.handleCategoryScopeToggle(k, t, b); },
    ...ctx.wave3.domainRules, wave6: ctx.wave6.callbacks,
  });
  ctx.organizeMenu = wireOrganizeMenu({ primaryBtn: el.btnOrganizePrimary, caretBtn: el.btnOrganizeCaret, menu: el.organizeMenu, getSelection: () => ctx.organizeSel,
    onSelect: (sel) => { ctx.organizeSel = sel; void savePreferences({ scopeMode: sel.scope === 'all' ? 'clean_all_windows' : 'clean_window', organizeScopeAll: sel.scope === 'all', organizeWithIntents: sel.withIntents }).catch(() => undefined); },
    onRun: (sel) => runOrganize(ctx, sel) });
  bindControlsAndShortcuts(ctx); registerLiveListeners(ctx);
  if (typeof ResizeObserver !== 'undefined') { const ro = new ResizeObserver(() => updateRollupOffset(el)); ro.observe(el.rollupBar); ro.observe(el.statusFooter); ro.observe(el.proposalBar); }
  updateRollupOffset(el);
  await refresh(ctx);
}

if (typeof document !== 'undefined') {
  const boot = () => { void init().catch(() => undefined); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
}

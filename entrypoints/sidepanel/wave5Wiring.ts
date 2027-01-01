/**
 * Side Panel Wave 5 controller: Reorganize scope sheet, live 0.1s timer,
 * proposal preview/tweak/accept/reject lifecycle, toolbar slicing, and view mode persistence.
 */
import { WAVE7_HIERARCHY } from '../../src/config/constants';
import { clampMaxDepth, clampSoftMaxSubgroupItems, normalizeSubgroupBounds } from '../../src/grouping/hierarchyPolicy';
import { flipToolbarRootRetention } from '../../src/grouping/toolbarRootRetention';
import {
  DEFAULT_REORG_SCOPE, type ActiveRunState, type BackgroundRequest, type BackgroundResponse,
  type BookmarkReorgMode, type BookmarkReorgScopeOptions, type BookmarksViewMode, type CategoryEntry,
  type CategorySplitSuggestion, type DepthLevel, type Preferences, type ReorgAcceptResult,
  type ReorgProgressPhase, type ReorgProposal, type TabGroupColor, type ToolbarSliceRequest,
  type ToolbarSliceResult,
} from '../../src/models/types';
import { createCaretDownIcon } from '../../src/ui/icons';
import type { BookmarksViewState } from './bookmarksView';
import { sendBg, type PanelData } from './panelState';
import {
  renderProposalBar, renderProposalPreviewTree, renderReorgSheet,
  type ReorgBooleanScopeKey, type ReorgSheetCallbacks, type ReorgSheetState,
} from './reorgSheetView';

const VIEW_MODE_KEY = 'tmto:bmViewMode';
const ACTIVE_RUN_KEY = 'tmto:activeRun';
const TIMER_TICK_MS = 100;
const DEFAULT_SCOPE: BookmarkReorgScopeOptions = {
  ...DEFAULT_REORG_SCOPE,
  maxDepth: WAVE7_HIERARCHY.DEFAULT_BOOKMARKS_MAX_DEPTH,
  minSubgroupItems: WAVE7_HIERARCHY.DEFAULT_MIN_SUBGROUP_ITEMS,
  softMaxSubgroupItems: WAVE7_HIERARCHY.DEFAULT_SOFT_MAX_SUBGROUP_ITEMS,
};

/** Request payload forwarded to the optional AI reorg interception callback. */
export interface Wave5InterceptReq {
  action: 'preview' | 'tweak';
  mode: string; scope: Record<string, unknown>; guidance?: string; maxDepth: number; proposal?: ReorgProposal;
}

/** Optional split-suggestion and AI-interception callbacks forwarded from Side Panel `main.ts` to the Reorganize UI. */
export interface Wave5WiringCallbacks {
  onPromoteSplit?: (suggestion: CategorySplitSuggestion) => void | boolean | Promise<void | boolean>;
  onDismissSplit?: (suggestion: CategorySplitSuggestion) => void | boolean | Promise<void | boolean>;
  onInterceptReorg?: (req: Wave5InterceptReq) => Promise<{ handled: true; proposal: ReorgProposal } | { handled: false }>;
}

/** Host dependencies injected from Side Panel `main.ts` into the Wave 5 controller. */
export interface Wave5Host extends Wave5WiringCallbacks {
  btnReorg: HTMLButtonElement;
  reorgSheet: HTMLElement;
  proposalBar: HTMLElement;
  statusFooter: HTMLElement;
  bookmarksViewState: BookmarksViewState;
  getLatestData: () => PanelData | null;
  isBookmarksView: () => boolean;
  onRerenderBookmarks: () => void;
  onRefresh: () => Promise<void>;
  onToast: (message: string, undo?: boolean) => void;
  onUpdateOffsets: () => void;
}

/** Public API exposed to `main.ts` and `viewRouter.ts` for Wave 5 bookmark controls. */
export interface Wave5Controller {
  injectIcons: () => void;
  refreshHierarchyDefaults: () => void;
  getActiveProposal: () => ReorgProposal | null;
  isSheetOpen: () => boolean;
  isSheetOrTweakOpen: () => boolean;
  hasOpenProposalOrSheet: () => boolean;
  closeSheet: () => boolean;
  handleEscape: () => boolean;
  syncVisibility: (mode: 'tabs' | 'bookmarks' | 'settings') => void;
  renderProposalInto: (container: HTMLElement, proposal: ReorgProposal, categories: readonly CategoryEntry[]) => void;
  onToggleViewMode: (mode: BookmarksViewMode) => void;
  onToggleToolbar: (req: ToolbarSliceRequest) => void;
  onSetFolderColor: (pathKey: string, color: TabGroupColor | null) => void;
  renderChrome: () => void;
  dispose: () => void;
}

interface Wave5SheetState extends ReorgSheetState {
  accepting: boolean;
}

interface Wave5Ctx {
  host: Wave5Host;
  callbacks: Wave5WiringCallbacks;
  sheet: Wave5SheetState;
  proposal: ReorgProposal | null;
  lastMode: 'tabs' | 'bookmarks' | 'settings';
  timerId: number | null;
  runStartedMs: number;
  runSeq: number;
  hidStatusFooter: boolean;
  depthOverridden: boolean;
  minSubgroupOverridden: boolean;
  softMaxOverridden: boolean;
  disposed: boolean;
  renderChrome: () => void;
}

const readViewMode = (): BookmarksViewMode => {
  try { return localStorage.getItem(VIEW_MODE_KEY) === 'roots' ? 'roots' : 'unified'; } catch { return 'unified'; }
};
const writeViewMode = (mode: BookmarksViewMode): void => {
  try { localStorage.setItem(VIEW_MODE_KEY, mode); } catch { /* ignore unavailable localStorage */ }
};
const formatTenths = (ms: number): string => `${((Number.isFinite(ms) && ms > 0 ? ms : 0) / 1000).toFixed(1)}s`;

function stopTimer(ctx: Wave5Ctx): void {
  if (ctx.timerId !== null) { window.clearInterval(ctx.timerId); ctx.timerId = null; }
}

function startTimer(ctx: Wave5Ctx): void {
  stopTimer(ctx);
  ctx.runStartedMs = Date.now();
  ctx.sheet.elapsedMs = 0;
  ctx.timerId = window.setInterval(() => {
    if (ctx.disposed || !ctx.sheet.busy) { stopTimer(ctx); return; }
    ctx.sheet.elapsedMs = Math.max(0, Date.now() - ctx.runStartedMs);
    const text = formatTenths(ctx.sheet.elapsedMs);
    for (const el of ctx.host.proposalBar.querySelectorAll<HTMLElement>('.proposal-timer, .status-footer-timer')) {
      if (el.textContent !== text) el.textContent = text;
    }
  }, TIMER_TICK_MS);
}

function buildInterceptReq(request: BackgroundRequest): Wave5InterceptReq | null {
  if (request.type === 'tmto:previewBookmarkReorg') {
    return {
      action: 'preview', mode: request.mode, scope: request.scope as unknown as Record<string, unknown>,
      ...(request.guidance !== undefined ? { guidance: request.guidance } : {}),
      maxDepth: clampMaxDepth(request.scope.maxDepth, 'bookmarks'),
    };
  }
  if (request.type === 'tmto:tweakBookmarkReorg') {
    return {
      action: 'tweak', mode: request.proposal.mode, scope: request.proposal.scope as unknown as Record<string, unknown>,
      guidance: request.instruction,
      maxDepth: clampMaxDepth(request.proposal.maxDepth ?? request.proposal.scope.maxDepth, 'bookmarks'),
      proposal: request.proposal,
    };
  }
  return null;
}

function applyProposalSuccess(ctx: Wave5Ctx, proposal: ReorgProposal, donePhase: 'proposed' | 'tweaked', closeSheetOnDone: boolean): void {
  ctx.proposal = proposal; ctx.sheet.phase = donePhase; ctx.sheet.elapsedMs = proposal.elapsedMs;
  ctx.sheet.tweakOpen = false; ctx.sheet.tweakText = ''; ctx.sheet.error = null;
  if (closeSheetOnDone) ctx.sheet.open = false;
  ctx.renderChrome(); ctx.host.onRerenderBookmarks();
}

function applyOrFailProposal(ctx: Wave5Ctx, data: ReorgProposal, donePhase: 'proposed' | 'tweaked', closeSheetOnDone: boolean): void {
  if (donePhase === 'tweaked' && data.fallbackReason && (!data.tweaked || data.guidance === ctx.proposal?.guidance)) {
    ctx.proposal = data; ctx.sheet.phase = 'error'; ctx.sheet.error = data.fallbackReason; ctx.sheet.elapsedMs = data.elapsedMs;
    ctx.renderChrome();
    return;
  }
  applyProposalSuccess(ctx, data, donePhase, closeSheetOnDone);
}

async function runProposalPhase(
  ctx: Wave5Ctx, initialPhase: ReorgProgressPhase, request: BackgroundRequest,
  donePhase: 'proposed' | 'tweaked', closeSheetOnDone: boolean,
): Promise<void> {
  const seq = ++ctx.runSeq;
  ctx.sheet.busy = true; ctx.sheet.phase = initialPhase; ctx.sheet.error = null;
  startTimer(ctx); ctx.renderChrome();
  const interceptReq = ctx.callbacks.onInterceptReorg ? buildInterceptReq(request) : null;
  if (interceptReq && ctx.callbacks.onInterceptReorg) {
    try {
      const intercepted = await ctx.callbacks.onInterceptReorg(interceptReq);
      if (ctx.disposed || seq !== ctx.runSeq) return;
      if (intercepted.handled) {
        stopTimer(ctx); ctx.sheet.busy = false;
        applyOrFailProposal(ctx, intercepted.proposal, donePhase, closeSheetOnDone);
        return;
      }
    } catch (err) {
      if (ctx.disposed || seq !== ctx.runSeq) return;
      stopTimer(ctx); ctx.sheet.busy = false;
      ctx.sheet.phase = 'error'; ctx.sheet.error = err instanceof Error ? err.message : 'Preview failed.';
      ctx.sheet.elapsedMs = Math.max(0, Date.now() - ctx.runStartedMs);
      ctx.renderChrome();
      return;
    }
  }
  const res = await sendBg<ReorgProposal>(request);
  if (ctx.disposed || seq !== ctx.runSeq) return;
  stopTimer(ctx); ctx.sheet.busy = false;
  if (!res.ok) {
    ctx.sheet.phase = 'error'; ctx.sheet.error = res.error;
    ctx.sheet.elapsedMs = Math.max(0, Date.now() - ctx.runStartedMs);
    ctx.renderChrome();
    return;
  }
  applyOrFailProposal(ctx, res.data, donePhase, closeSheetOnDone);
}

const resolveHierarchyScope = (prefs?: Preferences | null): Pick<BookmarkReorgScopeOptions, 'maxDepth' | 'minSubgroupItems' | 'softMaxSubgroupItems'> => ({
  maxDepth: clampMaxDepth(prefs?.bookmarksMaxDepth, 'bookmarks'),
  ...normalizeSubgroupBounds(prefs?.minSubgroupItems, prefs?.softMaxSubgroupItems),
});
const buildDefaultScope = (prefs?: Preferences | null): BookmarkReorgScopeOptions => ({ ...DEFAULT_SCOPE, ...resolveHierarchyScope(prefs) });

function refreshHierarchyDefaults(ctx: Wave5Ctx): void {
  const { maxDepth, minSubgroupItems, softMaxSubgroupItems } = resolveHierarchyScope(ctx.host.getLatestData()?.preferences);
  const next = { ...ctx.sheet.scope };
  let changed = false;
  if (!ctx.depthOverridden && next.maxDepth !== maxDepth) { next.maxDepth = maxDepth; changed = true; }
  if (!ctx.minSubgroupOverridden && next.minSubgroupItems !== minSubgroupItems) { next.minSubgroupItems = minSubgroupItems; changed = true; }
  if (!ctx.softMaxOverridden && next.softMaxSubgroupItems !== softMaxSubgroupItems) { next.softMaxSubgroupItems = softMaxSubgroupItems; changed = true; }
  const bounds = normalizeSubgroupBounds(next.minSubgroupItems, next.softMaxSubgroupItems);
  if (next.minSubgroupItems !== bounds.minSubgroupItems || next.softMaxSubgroupItems !== bounds.softMaxSubgroupItems) {
    next.minSubgroupItems = bounds.minSubgroupItems; next.softMaxSubgroupItems = bounds.softMaxSubgroupItems; changed = true;
  }
  if (changed) ctx.sheet.scope = next;
}

function resetHierarchyOverrides(ctx: Wave5Ctx): void {
  ctx.depthOverridden = false;
  ctx.minSubgroupOverridden = false;
  ctx.softMaxOverridden = false;
  refreshHierarchyDefaults(ctx);
}

type SplitSheetCallbacks = Pick<ReorgSheetCallbacks, 'onPromoteSplit' | 'onDismissSplit'>;

function buildSplitCallbacks(ctx: Wave5Ctx): SplitSheetCallbacks {
  const runSplitAction = (splitId: string, action: () => void | boolean | Promise<void | boolean>): void => {
    if (ctx.disposed) return;
    void Promise.resolve(action()).then((res) => {
      if (ctx.disposed || res === false) return;
      if (ctx.proposal?.splitSuggestions) {
        ctx.proposal = {
          ...ctx.proposal,
          splitSuggestions: ctx.proposal.splitSuggestions.filter((s) => s.id !== splitId),
        };
      }
      ctx.renderChrome();
      ctx.host.onRerenderBookmarks();
    }).catch((err: unknown) => {
      if (!ctx.disposed) ctx.host.onToast(err instanceof Error ? err.message : 'Split action failed.', false);
    });
  };
  const { onPromoteSplit, onDismissSplit } = ctx.callbacks;
  return {
    ...(onPromoteSplit ? { onPromoteSplit: (suggestion) => runSplitAction(suggestion.id, () => onPromoteSplit(suggestion)) } : {}),
    ...(onDismissSplit ? { onDismissSplit: (suggestion) => runSplitAction(suggestion.id, () => onDismissSplit(suggestion)) } : {}),
  };
}

async function acceptProposal(ctx: Wave5Ctx): Promise<void> {
  if (ctx.sheet.busy || ctx.sheet.accepting || !ctx.proposal) return;
  const seq = ++ctx.runSeq;
  ctx.sheet.busy = true; ctx.sheet.accepting = true; ctx.sheet.error = null; ctx.renderChrome();
  let res: BackgroundResponse<ReorgAcceptResult>;
  try {
    res = await sendBg<ReorgAcceptResult>({ type: 'tmto:acceptBookmarkReorg', proposal: ctx.proposal });
  } finally {
    ctx.sheet.accepting = false;
  }
  if (ctx.disposed) return;
  if (seq !== ctx.runSeq) {
    if (res.ok) await ctx.host.onRefresh();
    return;
  }
  ctx.sheet.busy = false;
  if (!res.ok) { ctx.sheet.phase = 'error'; ctx.sheet.error = res.error; ctx.renderChrome(); return; }
  stopTimer(ctx);
  ctx.proposal = null; ctx.sheet.phase = 'idle'; ctx.sheet.open = false;
  ctx.sheet.tweakOpen = false; ctx.sheet.tweakText = ''; ctx.sheet.elapsedMs = 0; ctx.sheet.error = null;
  resetHierarchyOverrides(ctx);
  ctx.renderChrome();
  await ctx.host.onRefresh();
  if (!ctx.disposed) ctx.host.onToast(`${res.data.undoLabel} (${res.data.appliedMoves} moved)`, true);
}

function buildSheetCallbacks(ctx: Wave5Ctx, splitCb: SplitSheetCallbacks): ReorgSheetCallbacks {
  return {
    onModeChange: (mode: BookmarkReorgMode) => { if (!ctx.sheet.busy) { ctx.sheet.mode = mode; ctx.renderChrome(); } },
    onScopeToggle: (key: ReorgBooleanScopeKey, checked: boolean) => {
      if (!ctx.sheet.busy) { ctx.sheet.scope = { ...ctx.sheet.scope, [key]: checked }; ctx.renderChrome(); }
    },
    onMaxDepthChange: (maxDepth: DepthLevel) => {
      if (!ctx.sheet.busy) {
        ctx.depthOverridden = true;
        ctx.sheet.scope = { ...ctx.sheet.scope, maxDepth: clampMaxDepth(maxDepth, 'bookmarks') };
        ctx.renderChrome();
      }
    },
    onMinSubgroupItemsChange: (minSubgroupItems: number) => {
      if (!ctx.sheet.busy) {
        ctx.minSubgroupOverridden = true;
        const prevSoftMax = clampSoftMaxSubgroupItems(ctx.sheet.scope.softMaxSubgroupItems, ctx.sheet.scope.minSubgroupItems);
        const bounds = normalizeSubgroupBounds(minSubgroupItems, prevSoftMax);
        if (bounds.softMaxSubgroupItems !== prevSoftMax) ctx.softMaxOverridden = true;
        ctx.sheet.scope = {
          ...ctx.sheet.scope,
          minSubgroupItems: bounds.minSubgroupItems,
          softMaxSubgroupItems: bounds.softMaxSubgroupItems,
        };
        ctx.renderChrome();
      }
    },
    onSoftMaxSubgroupItemsChange: (softMaxSubgroupItems: number) => {
      if (!ctx.sheet.busy) {
        ctx.softMaxOverridden = true;
        const bounds = normalizeSubgroupBounds(ctx.sheet.scope.minSubgroupItems, softMaxSubgroupItems);
        ctx.sheet.scope = {
          ...ctx.sheet.scope,
          minSubgroupItems: bounds.minSubgroupItems,
          softMaxSubgroupItems: bounds.softMaxSubgroupItems,
        };
        ctx.renderChrome();
      }
    },
    onGuidanceInput: (value: string) => { ctx.sheet.guidance = value; },
    onPreview: () => {
      if (ctx.sheet.busy) return;
      const bounds = normalizeSubgroupBounds(ctx.sheet.scope.minSubgroupItems, ctx.sheet.scope.softMaxSubgroupItems);
      const scope: BookmarkReorgScopeOptions = {
        ...ctx.sheet.scope,
        purposeSubfolders: ctx.sheet.mode === 'category_purpose' && ctx.sheet.scope.purposeSubfolders,
        retainToolbarQuickLaunch: ctx.sheet.scope.retainToolbarQuickLaunch !== false,
        maxDepth: clampMaxDepth(ctx.sheet.scope.maxDepth, 'bookmarks'),
        minSubgroupItems: bounds.minSubgroupItems,
        softMaxSubgroupItems: bounds.softMaxSubgroupItems,
      };
      void runProposalPhase(ctx, 'local_rules', { type: 'tmto:previewBookmarkReorg', mode: ctx.sheet.mode, scope, guidance: ctx.sheet.guidance }, 'proposed', true);
    },
    onAccept: () => { void acceptProposal(ctx); },
    onToggleTweak: () => { if (!ctx.sheet.busy && ctx.proposal) { ctx.sheet.tweakOpen = !ctx.sheet.tweakOpen; ctx.renderChrome(); } },
    onTweakInput: (value: string) => { ctx.sheet.tweakText = value; },
    onSubmitTweak: () => {
      const instruction = ctx.sheet.tweakText.trim();
      if (!ctx.sheet.busy && ctx.proposal && instruction) {
        const bounds = normalizeSubgroupBounds(
          ctx.minSubgroupOverridden ? ctx.sheet.scope.minSubgroupItems : (ctx.proposal.scope.minSubgroupItems ?? ctx.sheet.scope.minSubgroupItems),
          ctx.softMaxOverridden ? ctx.sheet.scope.softMaxSubgroupItems : (ctx.proposal.scope.softMaxSubgroupItems ?? ctx.sheet.scope.softMaxSubgroupItems),
        );
        const maxDepth = ctx.depthOverridden
          ? clampMaxDepth(ctx.sheet.scope.maxDepth, 'bookmarks')
          : clampMaxDepth(ctx.proposal.scope.maxDepth ?? ctx.sheet.scope.maxDepth, 'bookmarks');
        const proposal: ReorgProposal = {
          ...ctx.proposal,
          maxDepth,
          minSubgroupItems: bounds.minSubgroupItems,
          softMaxSubgroupItems: bounds.softMaxSubgroupItems,
          scope: {
            ...ctx.proposal.scope,
            maxDepth,
            minSubgroupItems: bounds.minSubgroupItems,
            softMaxSubgroupItems: bounds.softMaxSubgroupItems,
          },
        };
        void runProposalPhase(ctx, 'sending', { type: 'tmto:tweakBookmarkReorg', proposal, instruction }, 'tweaked', false);
      }
    },
    onReject: () => {
      if (ctx.sheet.accepting) return;
      ctx.runSeq += 1; stopTimer(ctx); ctx.proposal = null; ctx.sheet.busy = false;
      ctx.sheet.phase = 'idle'; ctx.sheet.tweakOpen = false; ctx.sheet.tweakText = '';
      ctx.sheet.error = null; ctx.sheet.elapsedMs = 0;
      resetHierarchyOverrides(ctx);
      ctx.renderChrome(); ctx.host.onRerenderBookmarks();
    },
    ...splitCb,
  };
}

function handleControllerEscape(ctx: Wave5Ctx): boolean {
  if (ctx.sheet.tweakOpen) {
    const inside = ctx.host.proposalBar.contains(document.activeElement);
    ctx.sheet.tweakOpen = false;
    ctx.renderChrome();
    if (inside) ctx.host.proposalBar.querySelector<HTMLButtonElement>('.proposal-tweak-btn')?.focus();
    return true;
  }
  if (ctx.sheet.open) { ctx.sheet.open = false; ctx.renderChrome(); ctx.host.btnReorg.focus(); return true; }
  return false;
}

const isDownloadingFooter = (footer: HTMLElement): boolean =>
  footer.dataset.phase === 'downloading' || footer.dataset.downloadHold === 'true';

function restoreStatusFooter(ctx: Wave5Ctx): void {
  if (!ctx.hidStatusFooter) return;
  ctx.hidStatusFooter = false;
  const f = ctx.host.statusFooter;
  if (isDownloadingFooter(f) || (f.dataset.phase && f.dataset.phase !== 'idle')) f.hidden = false;
}

function syncWave5Visibility(ctx: Wave5Ctx, sheetCb: ReorgSheetCallbacks, mode: 'tabs' | 'bookmarks' | 'settings'): void {
  ctx.lastMode = mode;
  const { host } = ctx;
  if (mode !== 'bookmarks') { host.reorgSheet.hidden = true; host.proposalBar.hidden = true; restoreStatusFooter(ctx); }
  else {
    if (!ctx.sheet.open && !ctx.proposal) refreshHierarchyDefaults(ctx);
    renderReorgSheet(host.reorgSheet, ctx.sheet, sheetCb);
    renderProposalBar(host.proposalBar, ctx.sheet, ctx.proposal, sheetCb);
    if (!host.proposalBar.hidden && !isDownloadingFooter(host.statusFooter)) { host.statusFooter.hidden = true; ctx.hidStatusFooter = true; }
    else restoreStatusFooter(ctx);
  }
  host.onUpdateOffsets();
}

/** Creates the Side Panel Wave 5 controller managing Reorganize sheet, proposal bar, and toolbar state. */
export function createWave5Controller(host: Wave5Host, options?: Wave5WiringCallbacks): Wave5Controller {
  host.bookmarksViewState.viewMode = readViewMode();
  const callbacks: Wave5WiringCallbacks = {
    onPromoteSplit: options?.onPromoteSplit ?? host.onPromoteSplit,
    onDismissSplit: options?.onDismissSplit ?? host.onDismissSplit,
    onInterceptReorg: options?.onInterceptReorg ?? host.onInterceptReorg,
  };
  const ctx: Wave5Ctx = {
    host, callbacks, proposal: null, lastMode: host.isBookmarksView() ? 'bookmarks' : 'tabs',
    timerId: null, runStartedMs: 0, runSeq: 0, hidStatusFooter: false,
    depthOverridden: false, minSubgroupOverridden: false, softMaxOverridden: false, disposed: false,
    sheet: {
      open: false, mode: 'category_purpose', scope: buildDefaultScope(host.getLatestData()?.preferences), guidance: '',
      busy: false, accepting: false, tweakOpen: false, tweakText: '', phase: 'idle', elapsedMs: 0, error: null,
    },
    renderChrome: () => undefined,
  };
  const splitCb = buildSplitCallbacks(ctx);
  const sheetCb = buildSheetCallbacks(ctx, splitCb);
  const syncVisibility = (mode: 'tabs' | 'bookmarks' | 'settings'): void => syncWave5Visibility(ctx, sheetCb, mode);
  ctx.renderChrome = () => {
    host.btnReorg.setAttribute('aria-expanded', String(ctx.sheet.open));
    syncVisibility(host.isBookmarksView() ? 'bookmarks' : ctx.lastMode === 'bookmarks' ? 'tabs' : ctx.lastMode);
  };

  const onBtnReorgClick = (): void => {
    if (ctx.disposed) return;
    if (!ctx.sheet.open) refreshHierarchyDefaults(ctx);
    ctx.sheet.open = !ctx.sheet.open;
    ctx.renderChrome();
  };
  const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (ctx.disposed || !ctx.sheet.busy || area !== 'session') return;
    const next = changes[ACTIVE_RUN_KEY]?.newValue as ActiveRunState | undefined;
    if (!next?.running || (next.kind && next.kind !== 'bookmark_reorg')) return;
    if ((next.phase === 'local_rules' || next.phase === 'sending' || next.phase === 'waiting') && ctx.sheet.phase !== next.phase) {
      ctx.sheet.phase = next.phase; ctx.renderChrome();
    }
  };
  host.btnReorg.addEventListener('click', onBtnReorgClick);
  try { chrome.storage?.onChanged?.addListener?.(onStorageChanged); } catch { /* ignore unavailable chrome.storage */ }

  return {
    injectIcons: () => {
      const caret = host.btnReorg.querySelector<HTMLElement>('.bm-reorg-caret');
      if (caret && !caret.querySelector('svg')) caret.appendChild(createCaretDownIcon());
    },
    refreshHierarchyDefaults: () => refreshHierarchyDefaults(ctx),
    getActiveProposal: () => ctx.proposal,
    isSheetOpen: () => ctx.sheet.open,
    isSheetOrTweakOpen: () => ctx.sheet.open || ctx.sheet.tweakOpen,
    hasOpenProposalOrSheet: () => ctx.sheet.open || ctx.sheet.tweakOpen || ctx.proposal !== null,
    closeSheet: () => { if (!ctx.sheet.open) return false; ctx.sheet.open = false; ctx.renderChrome(); return true; },
    handleEscape: () => handleControllerEscape(ctx),
    syncVisibility,
    renderProposalInto: (container, proposal, categories) => renderProposalPreviewTree(container, proposal, categories, {
      ...splitCb,
      onToggleRetainItem: (bookmarkId, retain) => {
        if (!ctx.proposal) return;
        ctx.proposal = flipToolbarRootRetention(ctx.proposal, bookmarkId, retain);
        ctx.renderChrome();
        ctx.host.onRerenderBookmarks();
      },
    }),
    onToggleViewMode: (mode) => { host.bookmarksViewState.viewMode = mode; writeViewMode(mode); host.onRerenderBookmarks(); },
    onToggleToolbar: (req) => {
      void sendBg<ToolbarSliceResult>({ type: 'tmto:setBookmarkToolbarState', ...req }).then(async (res) => {
        if (ctx.disposed) return;
        if (!res.ok) { host.onToast(res.error, false); return; }
        await host.onRefresh();
        if (!ctx.disposed && res.data.affectedCount > 0 && res.data.undoLabel) host.onToast(res.data.undoLabel, true);
      });
    },
    onSetFolderColor: (pathKey, color) => {
      void sendBg<Record<string, TabGroupColor>>({ type: 'tmto:setBookmarkFolderColor', pathKey, color }).then(async (res) => {
        if (ctx.disposed) return;
        if (!res.ok) { host.onToast(res.error, false); return; }
        await host.onRefresh();
      }).catch((err: unknown) => {
        if (!ctx.disposed) host.onToast(err instanceof Error ? err.message : 'Failed to set folder color.', false);
      });
    },
    renderChrome: ctx.renderChrome,
    dispose: () => {
      ctx.disposed = true; ctx.runSeq += 1; stopTimer(ctx);
      host.btnReorg.removeEventListener('click', onBtnReorgClick);
      try { chrome.storage?.onChanged?.removeListener?.(onStorageChanged); } catch { /* ignore unavailable chrome.storage */ }
    },
  };
}

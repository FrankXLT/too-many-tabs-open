/**
 * Side Panel Wave 8 Built-in AI (`LanguageModel` — Gemini Nano) orchestrator.
 * Implements local-first 4-mode (`auto` | `builtin` | `cloud` | `off`) routing,
 * Chrome 160+ idle-purge availability re-checks, download progress wiring, and
 * cloud failover without holding background mutation locks during inference.
 */

import { BUILT_IN_AI_AUTO_MAX_ITEMS } from '../../src/config/constants';
import { checkBuiltInAiAvailability, startBuiltInAiDownload } from '../../src/ai/builtInAiClient';
import {
  planBookmarkReorgWithBuiltInAi, planCombinedWithBuiltInAi,
  planSplitCategoryWithBuiltInAi, planStandardWithBuiltInAi,
  type BuiltInAiPlannerResult,
} from '../../src/ai/builtInAiPlanner';
import {
  normalizeAiEngineMode,
  type AiEngineMode, type AiEngineSource, type BuiltInAiAvailability, type BuiltInAiStatusSnapshot,
  type OrganizeRunResult, type PreparedBookmarkItem, type PreparedTabItem, type ReorgProposal,
  type SplitCategoryResult, type Wave8PrecomputedBookmarkFolder, type Wave8PrecomputedCombinedAssignment,
  type Wave8PrecomputedSplitGroup, type Wave8PrecomputedStandardAssignment,
} from '../../src/models/types';
import type { StatusFooterController } from '../../src/ui/statusFooter';

/** Host dependencies injected by the Side Panel shell into the Wave 8 controller. */
export interface Wave8WiringHost {
  sendMessage: <T>(msg: Record<string, unknown>) => Promise<T>;
  getEngineMode: () => AiEngineMode;
  getActiveWindowId: () => Promise<number | undefined>;
  onStatusSnapshot: (snapshot: BuiltInAiStatusSnapshot) => void;
  statusFooter: StatusFooterController;
  showToast: (text: string, tone: 'neutral' | 'error' | 'undo', action?: { label: string; onClick: () => void }) => void;
  onAfterMutate: () => Promise<void>;
}

/** Organize selection parameters passed from the Side Panel organize controls. */
export interface Wave8OrganizeSelection {
  scopeMode: string; freedomMode: string; withIntents: boolean; activeWindowId?: number;
}

/** Bookmark reorganization preview request routed through Wave 8 engine selection. */
export interface Wave8BookmarkReorgRequest {
  mode: string; scope: Record<string, unknown>; guidance?: string; maxDepth: number;
  action?: 'preview' | 'tweak'; proposal?: ReorgProposal;
}

/** Discriminated result returned by `runBookmarkReorg` indicating local/Built-in vs Cloud path. */
export type Wave8BookmarkReorgResult = { handled: true; proposal: ReorgProposal } | { handled: false };

/** Public Side Panel controller for Built-in Chrome AI availability, downloads, and routing. */
export interface Wave8BuiltInAiController {
  refreshAvailability: () => Promise<BuiltInAiStatusSnapshot>;
  getSnapshot: () => BuiltInAiStatusSnapshot;
  startDownload: () => Promise<void>;
  cancelDownload: () => void;
  consumeDownloadToast: () => boolean;
  setMode: (mode: AiEngineMode) => Promise<void>;
  runOrganize: (sel: Wave8OrganizeSelection) => Promise<OrganizeRunResult | undefined>;
  runSplitCategory: (windowId: number, categoryKey: string) => Promise<SplitCategoryResult | undefined>;
  runBookmarkReorg: (req: Wave8BookmarkReorgRequest) => Promise<Wave8BookmarkReorgResult>;
  fallbackOrganizeWithBuiltIn: (sel: Wave8OrganizeSelection) => Promise<OrganizeRunResult | undefined>;
  dispose: () => void;
}

interface NormalizedCategory { key: string; label: string; description?: string; }
interface PreparedOrganizeBatch {
  unresolvedItems: PreparedTabItem[]; categories: NormalizedCategory[];
  hasGeminiKey: boolean; minSubgroupItems?: number; maxDepth?: 1 | 2;
}
interface PreparedSplitBatch {
  unresolvedItems: PreparedTabItem[]; categoryLabel: string; hasGeminiKey: boolean; minSubgroupItems?: number;
}
interface PreparedReorgBatch {
  unresolvedItems: PreparedBookmarkItem[]; categories: Array<{ key: string; label: string }>;
  hasGeminiKey: boolean; scopeKey: string; instruction?: string;
}
type InferenceResult<T> = { aborted: true } | { aborted: false; value: T };
interface InternalDeps {
  host: Wave8WiringHost; isDisposed: () => boolean; getEffectiveMode: () => AiEngineMode;
  resolveEffectiveAvailability: () => Promise<BuiltInAiAvailability>; refreshAvailability: () => Promise<BuiltInAiStatusSnapshot>;
  runWithInferenceSignal: <T>(fn: (signal: AbortSignal) => Promise<T>) => Promise<InferenceResult<T>>;
  triggerDownload: () => void; showDownloadToast: (latch?: boolean) => void;
}

const clampProgressPct = (pct: number): number =>
  Math.max(0, Math.min(100, Number.isFinite(pct) ? Math.round(pct) : 0));
const readPreparedList = <T>(raw: Record<string, unknown> | undefined): T[] =>
  Array.isArray(raw?.unresolvedItems) ? (raw.unresolvedItems as T[])
    : Array.isArray(raw?.items) ? (raw.items as T[]) : [];
const readPosInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : undefined);

function normalizeCategories(raw: unknown): NormalizedCategory[] {
  if (!Array.isArray(raw)) return [];
  const out: NormalizedCategory[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as { key?: unknown; categoryKey?: unknown; label?: unknown; description?: unknown };
    const key = typeof r.key === 'string' ? r.key : typeof r.categoryKey === 'string' ? r.categoryKey : '';
    if (!key) continue;
    const label = typeof r.label === 'string' && r.label.trim().length > 0 ? r.label : key;
    out.push({ key, label, ...(typeof r.description === 'string' ? { description: r.description } : {}) });
  }
  return out;
}

function parseOrganizeBatch(raw: Record<string, unknown> | undefined): PreparedOrganizeBatch {
  const r = raw ?? {};
  const depthRaw = r.maxDepth ?? r.liveTabsMaxDepth;
  return {
    unresolvedItems: readPreparedList<PreparedTabItem>(r),
    categories: normalizeCategories(r.categories),
    hasGeminiKey: Boolean(r.hasGeminiKey),
    minSubgroupItems: readPosInt(r.minSubgroupItems),
    maxDepth: depthRaw === 1 || depthRaw === 2 ? depthRaw : undefined,
  };
}

function parseSplitBatch(raw: Record<string, unknown> | undefined, categoryKey: string): PreparedSplitBatch {
  const r = raw ?? {};
  const label = typeof r.categoryLabel === 'string' && r.categoryLabel.trim().length > 0 ? r.categoryLabel : categoryKey;
  return {
    unresolvedItems: readPreparedList<PreparedTabItem>(r),
    categoryLabel: label,
    hasGeminiKey: Boolean(r.hasGeminiKey),
    minSubgroupItems: readPosInt(r.minSubgroupItems),
  };
}

function parseReorgBatch(raw: Record<string, unknown> | undefined, req: Wave8BookmarkReorgRequest): PreparedReorgBatch {
  const r = raw ?? {};
  const scopeKey = typeof r.scopeKey === 'string' && r.scopeKey.length > 0 ? r.scopeKey : JSON.stringify(req.scope);
  const instruction = typeof r.instruction === 'string' ? r.instruction : req.guidance;
  return {
    unresolvedItems: readPreparedList<PreparedBookmarkItem>(r),
    categories: normalizeCategories(r.categories).map(({ key, label }) => ({ key, label })),
    hasGeminiKey: Boolean(r.hasGeminiKey),
    scopeKey,
    ...(instruction !== undefined ? { instruction } : {}),
  };
}

async function routeWithEngineMode<TResult>(p: {
  mode: AiEngineMode; avail: BuiltInAiAvailability; itemCount: number; hasGeminiKey: boolean;
  triggerDownload: () => void; showDownloadToast: () => void;
  runBuiltIn: () => Promise<TResult | null>; applyLocal: () => Promise<TResult>; cloudFallback: TResult;
}): Promise<TResult> {
  if (p.mode === 'off') return p.applyLocal();
  if (p.mode === 'builtin') {
    if (p.itemCount > 0 && p.avail === 'available') {
      const res = await p.runBuiltIn();
      if (res !== null) return res;
    } else if (p.itemCount > 0 && p.avail === 'downloadable') p.triggerDownload();
    return p.applyLocal();
  }
  if (p.mode === 'cloud') {
    if (p.hasGeminiKey) return p.cloudFallback;
    if (p.itemCount > 0 && p.avail === 'available') {
      const res = await p.runBuiltIn();
      if (res !== null) return res;
    }
    return p.applyLocal();
  }
  if (p.itemCount === 0) return p.applyLocal();
  if (p.itemCount <= BUILT_IN_AI_AUTO_MAX_ITEMS && p.avail === 'available') {
    const res = await p.runBuiltIn();
    if (res !== null) return res;
    return p.hasGeminiKey ? p.cloudFallback : p.applyLocal();
  }
  if (p.itemCount > BUILT_IN_AI_AUTO_MAX_ITEMS && p.hasGeminiKey) return p.cloudFallback;
  if (p.avail === 'downloadable' && !p.hasGeminiKey) {
    const localRes = await p.applyLocal();
    p.showDownloadToast();
    return localRes;
  }
  return p.hasGeminiKey ? p.cloudFallback : p.applyLocal();
}

async function applyOrganizeRun(
  deps: InternalDeps, sel: Wave8OrganizeSelection, activeWindowId: number | undefined, engineSource: AiEngineSource,
  assignments?: { standardAssignments?: Wave8PrecomputedStandardAssignment[]; combinedAssignments?: Wave8PrecomputedCombinedAssignment[] },
): Promise<OrganizeRunResult | undefined> {
  if (deps.isDisposed()) return undefined;
  const result = await deps.host.sendMessage<OrganizeRunResult>({
    type: 'tmto:applyPrecomputedOrganize', scopeMode: sel.scopeMode, freedomMode: sel.freedomMode,
    withIntents: sel.withIntents, engineSource,
    ...(activeWindowId !== undefined ? { activeWindowId } : {}),
    ...(assignments?.standardAssignments ? { standardAssignments: assignments.standardAssignments } : {}),
    ...(assignments?.combinedAssignments ? { combinedAssignments: assignments.combinedAssignments } : {}),
  });
  if (!deps.isDisposed()) await deps.host.onAfterMutate();
  return result;
}

async function runPlannedBuiltIn<TPlan, TResult>(
  deps: InternalDeps,
  planFn: (signal: AbortSignal) => Promise<BuiltInAiPlannerResult<TPlan>>,
  onAborted: TResult,
  applyPlan: (plan: TPlan) => Promise<TResult>,
): Promise<TResult | null> {
  const run = await deps.runWithInferenceSignal(planFn);
  if (run.aborted) return onAborted;
  if (run.value.ok) return applyPlan(run.value.value);
  if (run.value.kind === 'unavailable' && !deps.isDisposed()) await deps.refreshAvailability();
  return null;
}

async function tryBuiltInOrganizeRun(
  deps: InternalDeps, sel: Wave8OrganizeSelection, activeWindowId: number | undefined, batch: PreparedOrganizeBatch,
): Promise<OrganizeRunResult | null | undefined> {
  if (sel.withIntents) {
    return runPlannedBuiltIn(deps, (signal) => planCombinedWithBuiltInAi(batch.unresolvedItems, batch.categories, {
      ...(batch.minSubgroupItems !== undefined ? { minSubgroupItems: batch.minSubgroupItems } : {}),
      ...(batch.maxDepth !== undefined ? { maxDepth: batch.maxDepth } : {}),
      signal,
    }), undefined, (combinedAssignments) => applyOrganizeRun(deps, sel, activeWindowId, 'builtin', { combinedAssignments }));
  }
  return runPlannedBuiltIn(deps, (signal) => planStandardWithBuiltInAi(batch.unresolvedItems, batch.categories, { signal }),
    undefined, (standardAssignments) => applyOrganizeRun(deps, sel, activeWindowId, 'builtin', { standardAssignments }));
}

async function prepareOrganizePayload(
  host: Wave8WiringHost, sel: Wave8OrganizeSelection, activeWindowId: number | undefined,
): Promise<PreparedOrganizeBatch> {
  const raw = await host.sendMessage<Record<string, unknown>>({
    type: 'tmto:prepareAiBatch', kind: sel.withIntents ? 'organize_intents' : 'organize',
    scopeMode: sel.scopeMode, freedomMode: sel.freedomMode, withIntents: sel.withIntents,
    ...(activeWindowId !== undefined ? { activeWindowId } : {}),
  });
  return parseOrganizeBatch(raw);
}

async function prepareFlowContext(
  deps: InternalDeps, msg: Record<string, unknown>,
): Promise<{ mode: AiEngineMode; avail: BuiltInAiAvailability; raw: Record<string, unknown> } | null> {
  if (deps.isDisposed()) return null;
  const mode = deps.getEffectiveMode();
  const avail = await deps.resolveEffectiveAvailability();
  if (deps.isDisposed()) return null;
  const raw = await deps.host.sendMessage<Record<string, unknown>>(msg);
  return deps.isDisposed() ? null : { mode, avail, raw };
}

async function runOrganizeFlow(deps: InternalDeps, sel: Wave8OrganizeSelection): Promise<OrganizeRunResult | undefined> {
  if (deps.isDisposed()) return undefined;
  const mode = deps.getEffectiveMode();
  const [avail, activeWindowId] = await Promise.all([deps.resolveEffectiveAvailability(), sel.activeWindowId ?? deps.host.getActiveWindowId()]);
  if (deps.isDisposed()) return undefined;
  const batch = await prepareOrganizePayload(deps.host, sel, activeWindowId);
  if (deps.isDisposed()) return undefined;
  return routeWithEngineMode<OrganizeRunResult | undefined>({
    mode, avail, itemCount: batch.unresolvedItems.length, hasGeminiKey: batch.hasGeminiKey,
    triggerDownload: deps.triggerDownload, showDownloadToast: deps.showDownloadToast,
    runBuiltIn: () => tryBuiltInOrganizeRun(deps, sel, activeWindowId, batch),
    applyLocal: () => applyOrganizeRun(deps, sel, activeWindowId, 'local'),
    cloudFallback: undefined,
  });
}

async function fallbackOrganizeFlow(deps: InternalDeps, sel: Wave8OrganizeSelection): Promise<OrganizeRunResult | undefined> {
  if (deps.isDisposed() || deps.getEffectiveMode() === 'off') return undefined;
  const [avail, activeWindowId] = await Promise.all([deps.resolveEffectiveAvailability(), sel.activeWindowId ?? deps.host.getActiveWindowId()]);
  if (deps.isDisposed() || avail !== 'available') return undefined;
  const batch = await prepareOrganizePayload(deps.host, sel, activeWindowId);
  if (deps.isDisposed()) return undefined;
  if (batch.unresolvedItems.length === 0) return applyOrganizeRun(deps, sel, activeWindowId, 'local');
  return (await tryBuiltInOrganizeRun(deps, sel, activeWindowId, batch)) ?? undefined;
}

async function runSplitCategoryFlow(deps: InternalDeps, windowId: number, categoryKey: string): Promise<SplitCategoryResult | undefined> {
  const ctx = await prepareFlowContext(deps, { type: 'tmto:prepareAiBatch', kind: 'split_category', windowId, categoryKey });
  if (!ctx) return undefined;
  const batch = parseSplitBatch(ctx.raw, categoryKey);
  const applySplit = async (engineSource: AiEngineSource, groups?: Wave8PrecomputedSplitGroup[]) => {
    if (deps.isDisposed()) return undefined;
    const res = await deps.host.sendMessage<SplitCategoryResult>({
      type: 'tmto:applyPrecomputedSplit', windowId, categoryKey, engineSource,
      ...(groups !== undefined ? { groups } : {}),
    });
    if (!deps.isDisposed()) await deps.host.onAfterMutate();
    return res;
  };
  return routeWithEngineMode<SplitCategoryResult | undefined>({
    mode: ctx.mode, avail: ctx.avail, itemCount: batch.unresolvedItems.length, hasGeminiKey: batch.hasGeminiKey,
    triggerDownload: deps.triggerDownload, showDownloadToast: deps.showDownloadToast,
    runBuiltIn: () => runPlannedBuiltIn(deps, (signal) => planSplitCategoryWithBuiltInAi(batch.categoryLabel, batch.unresolvedItems, {
      ...(batch.minSubgroupItems !== undefined ? { minSubgroupItems: batch.minSubgroupItems } : {}), signal,
    }), undefined, (groups) => applySplit('builtin', groups)),
    applyLocal: () => applySplit('local'),
    cloudFallback: undefined,
  });
}

async function runBookmarkReorgFlow(deps: InternalDeps, req: Wave8BookmarkReorgRequest): Promise<Wave8BookmarkReorgResult> {
  const ctx = await prepareFlowContext(deps, {
    type: 'tmto:prepareAiBatch', kind: 'bookmark_reorg', mode: req.mode, scope: req.scope,
    maxDepth: req.maxDepth, ...(req.guidance !== undefined ? { instruction: req.guidance } : {}),
  });
  if (!ctx) return { handled: false };
  const batch = parseReorgBatch(ctx.raw, req);
  const finalizeReorg = async (engineSource: AiEngineSource, folders?: Wave8PrecomputedBookmarkFolder[]): Promise<Wave8BookmarkReorgResult> => {
    if (deps.isDisposed()) return { handled: false };
    const proposal = await deps.host.sendMessage<ReorgProposal>({
      type: 'tmto:finalizeBookmarkReorg', scopeKey: batch.scopeKey, scope: req.scope, mode: req.mode, maxDepth: req.maxDepth, engineSource,
      ...(folders !== undefined ? { folders } : {}), ...(req.action !== undefined ? { action: req.action } : {}),
      ...(req.proposal !== undefined ? { proposal: req.proposal } : {}), ...(batch.instruction ? { instruction: batch.instruction } : {}),
    });
    return { handled: true, proposal };
  };
  return routeWithEngineMode<Wave8BookmarkReorgResult>({
    mode: ctx.mode, avail: ctx.avail, itemCount: batch.unresolvedItems.length, hasGeminiKey: batch.hasGeminiKey,
    triggerDownload: deps.triggerDownload, showDownloadToast: () => deps.showDownloadToast(false),
    runBuiltIn: () => runPlannedBuiltIn(deps, (signal) => planBookmarkReorgWithBuiltInAi(batch.unresolvedItems, batch.categories, {
      ...(batch.instruction ? { instruction: batch.instruction } : {}), signal,
    }), { handled: false } as const, (folders) => finalizeReorg('builtin', folders)),
    applyLocal: () => finalizeReorg('local'),
    cloudFallback: { handled: false },
  });
}

function createAvailabilityLifecycle(host: Wave8WiringHost, isDisposed: () => boolean) {
  let snapshot: BuiltInAiStatusSnapshot = { availability: 'unavailable', progressPct: null, downloading: false };
  let hasCheckedAvailability = false;
  let downloadAbortController: AbortController | null = null;
  let availabilitySeq = 0;

  const emitSnapshot = (next: BuiltInAiStatusSnapshot): BuiltInAiStatusSnapshot => {
    snapshot = next;
    if (!isDisposed()) host.onStatusSnapshot({ ...snapshot });
    return { ...snapshot };
  };
  const refreshAvailability = async (): Promise<BuiltInAiStatusSnapshot> => {
    const seq = ++availabilitySeq;
    const availability = await checkBuiltInAiAvailability();
    if (isDisposed() || seq !== availabilitySeq) return { ...snapshot };
    hasCheckedAvailability = true;
    if (downloadAbortController !== null && availability !== 'available') {
      return emitSnapshot({ availability: 'downloading', progressPct: snapshot.progressPct, downloading: true });
    }
    return emitSnapshot({ availability, progressPct: null, downloading: availability === 'downloading' });
  };
  const resolveEffectiveAvailability = async (): Promise<BuiltInAiAvailability> => {
    if (isDisposed() || downloadAbortController !== null) return snapshot.availability;
    if (!hasCheckedAvailability || snapshot.availability === 'available' || snapshot.availability === 'downloadable') {
      return (await refreshAvailability()).availability;
    }
    return snapshot.availability;
  };
  const cancelDownload = (): void => { downloadAbortController?.abort(); };
  const startDownload = async (): Promise<void> => {
    if (isDisposed() || downloadAbortController !== null) return;
    const ac = new AbortController();
    downloadAbortController = ac;
    emitSnapshot({ availability: 'downloading', progressPct: null, downloading: true });
    host.statusFooter.setDownloadProgress({ pct: null, label: 'Downloading Chrome local AI…', onCancel: cancelDownload });
    let res: Awaited<ReturnType<typeof startBuiltInAiDownload>>;
    try {
      res = await startBuiltInAiDownload({
        signal: ac.signal,
        onProgress: (pct) => {
          if (isDisposed() || ac.signal.aborted) return;
          const clamped = clampProgressPct(pct);
          emitSnapshot({ availability: 'downloading', progressPct: clamped, downloading: true });
          host.statusFooter.setDownloadProgress({ pct: clamped, label: `Downloading Chrome local AI · ${clamped}%`, onCancel: cancelDownload });
        },
      });
    } finally {
      if (downloadAbortController === ac) downloadAbortController = null;
    }
    if (isDisposed()) return;
    if (res.ok) {
      availabilitySeq += 1;
      hasCheckedAvailability = true;
      host.statusFooter.setDownloadComplete('Chrome local AI ready offline');
      emitSnapshot({ availability: 'available', progressPct: 100, downloading: false });
      return;
    }
    host.statusFooter.clearDownload();
    if (res.cancelled || ac.signal.aborted) { availabilitySeq += 1; await refreshAvailability(); return; }
    const errorMsg = res.error?.trim() || 'Could not download Chrome local AI.';
    host.showToast(errorMsg, 'error');
    availabilitySeq += 1;
    const latest = await refreshAvailability();
    if (!isDisposed() && latest.availability !== 'available') {
      availabilitySeq += 1;
      emitSnapshot({ ...latest, error: errorMsg });
    }
  };

  return {
    getSnapshot: (): BuiltInAiStatusSnapshot => ({ ...snapshot }),
    refreshAvailability, resolveEffectiveAvailability, startDownload, cancelDownload,
    abortForDispose: (): void => { availabilitySeq += 1; downloadAbortController?.abort(); downloadAbortController = null; },
  };
}

/**
 * Creates the Side Panel Wave 8 Built-in AI controller managing availability checks,
 * on-device model downloads, mode persistence, and local-first 4-mode routing.
 */
export function createWave8BuiltInAiController(host: Wave8WiringHost): Wave8BuiltInAiController {
  let disposed = false;
  let downloadToastPrompted = false;
  let pendingMode: AiEngineMode | null = null;
  const activeInferenceControllers = new Set<AbortController>();
  const lifecycle = createAvailabilityLifecycle(host, () => disposed);

  const getEffectiveMode = (): AiEngineMode => normalizeAiEngineMode(pendingMode ?? host.getEngineMode());
  const runWithInferenceSignal = async <T>(fn: (signal: AbortSignal) => Promise<T>): Promise<InferenceResult<T>> => {
    if (disposed) return { aborted: true };
    const ac = new AbortController();
    activeInferenceControllers.add(ac);
    try {
      const value = await fn(ac.signal);
      return disposed || ac.signal.aborted ? { aborted: true } : { aborted: false, value };
    } catch (err) {
      if (disposed || ac.signal.aborted) return { aborted: true };
      throw err;
    } finally {
      activeInferenceControllers.delete(ac);
    }
  };

  const deps: InternalDeps = {
    host, isDisposed: () => disposed, getEffectiveMode, runWithInferenceSignal,
    resolveEffectiveAvailability: lifecycle.resolveEffectiveAvailability, refreshAvailability: lifecycle.refreshAvailability,
    triggerDownload: () => { void lifecycle.startDownload(); },
    showDownloadToast: (latch = true) => {
      if (disposed) return;
      if (latch) downloadToastPrompted = true;
      host.showToast('Offline Chrome AI available — Download', 'neutral', { label: 'Download', onClick: () => { void lifecycle.startDownload(); } });
    },
  };

  return {
    refreshAvailability: lifecycle.refreshAvailability, getSnapshot: lifecycle.getSnapshot,
    startDownload: lifecycle.startDownload, cancelDownload: lifecycle.cancelDownload,
    consumeDownloadToast: () => { const prompted = downloadToastPrompted; downloadToastPrompted = false; return prompted; },
    setMode: async (mode) => {
      const nextMode = normalizeAiEngineMode(mode);
      await host.sendMessage({ type: 'tmto:setAiEngineMode', mode: nextMode });
      if (disposed) return;
      pendingMode = nextMode;
      try { await host.onAfterMutate(); } finally { if (pendingMode === nextMode) pendingMode = null; }
      if (!disposed) await lifecycle.refreshAvailability();
    },
    runOrganize: (sel) => runOrganizeFlow(deps, sel),
    runSplitCategory: (windowId, categoryKey) => runSplitCategoryFlow(deps, windowId, categoryKey),
    runBookmarkReorg: (req) => runBookmarkReorgFlow(deps, req),
    fallbackOrganizeWithBuiltIn: (sel) => fallbackOrganizeFlow(deps, sel),
    dispose: () => {
      disposed = true;
      lifecycle.abortForDispose();
      for (const ac of activeInferenceControllers) ac.abort();
      activeInferenceControllers.clear();
    },
  };
}

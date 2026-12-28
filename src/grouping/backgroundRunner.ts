import type {
  ActiveRunKind, ActiveRunState, ActivityTone, BackgroundResponse, FreedomMode, ModelCache, ScopeMode,
} from '../models/types';
import { DEFAULT_PREFERENCES } from '../config/constants';
import { GeminiError, redactSecret, verifyAndLoadModels } from '../ai/geminiAdapter';
import {
  appendActivity, getActiveRun, getActivityLog, setActiveRun, updateActiveRunPhase,
} from '../storage/activityLog';
import {
  clearLearnedDomainRules, getDomainRulesSummary, pinDomainRule, pullDomainRulesFromCloud,
  recordDomainLearn, removeDomainRule, syncDomainRulesToCloud,
} from '../storage/domainRuleStore';
import { isPlainObject } from '../storage/envelope';
import { commitVerifiedModelsIfKeyMatches, getSecrets, getTaxonomy, peekUndoStack } from '../storage/localStore';
import { flushDeviceSnapshot, pullTaxonomyFromCloud, syncTaxonomyToCloud } from '../storage/syncStore';
import { getVirtualTree } from '../storage/virtualTreeStore';
import {
  dismissClosedWindow, openTabFromClosedWindow, reopenClosedWindow,
  scheduleWindowFingerprintSave, tryRehydrateWindow,
} from '../storage/windowPersistence';
import { dissolveMobileGroup, focusWindowTab, pushToMobileGroup } from './mobileGroupBridge';
import { organizeWithPipeline } from './organizePipeline';
import { closeSingleTab, closeVirtualGroup, saveAndCloseVirtualGroup, undoLastAction } from './undoReopen';
import { reorderCategories, reorderSubgroup } from './reorderOps';
import {
  dissolveSubgroupUp, moveTabToTarget, openLooseTab, openTabsFromOtherDevice,
  pullTabsFromOtherWindow, renameSubgroup, restoreAndClearBookmarkBundle, restoreBookmarkItemToTree,
  splitCategoryIntoIntents, ungroupNativeStrip,
} from './virtualTreeOps';

const STALE_RUN_MS = 150_000;
const IDLE_RUN: ActiveRunState = { running: false, kind: null, startedAt: null };
let inMemoryRunning = false;

async function safeLog(message: string, tone: ActivityTone = 'info'): Promise<void> {
  try { await appendActivity(message, tone); } catch { /* ignore log errors */ }
}

function scrubError(error: unknown, secret?: string): { message: string; kind?: string } {
  const rawMsg = error instanceof Error ? error.message : 'Background operation failed.';
  const message = redactSecret(rawMsg, secret?.trim());
  return error instanceof GeminiError ? { message, kind: error.kind } : { message };
}

async function readGeminiSecret(): Promise<string | undefined> {
  try { return (await getSecrets()).geminiApiKey?.trim(); } catch { return undefined; }
}

function parseScopeMode(v: unknown): ScopeMode | undefined {
  return v === 'organize_ungrouped' || v === 'clean_window' || v === 'clean_all_windows' ? v : undefined;
}

function parseFreedomMode(v: unknown): FreedomMode | undefined {
  return v === 'strict' || v === 'balanced' || v === 'flexible' ? v : undefined;
}

function parseIntVal(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) ? v : undefined;
}

function parseWindowId(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
}

function parseTabId(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;
}

function parseReqStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function parseNullStr(v: unknown): string | null | undefined {
  if (v === null) return null;
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function parseOptNullStr(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return typeof v === 'string' ? v : undefined;
}

function parseTabIdArr(v: unknown): number[] | undefined {
  return Array.isArray(v) && v.every((x): x is number => parseTabId(x) !== undefined) ? v : undefined;
}

function parseStrArr(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x): x is string => typeof x === 'string') ? v : undefined;
}

function parseDeviceItems(v: unknown): Array<{ title: string; url: string; subgroupTitle: string | null }> | undefined {
  if (!Array.isArray(v)) return undefined;
  const items: Array<{ title: string; url: string; subgroupTitle: string | null }> = [];
  for (const item of v) {
    if (!isPlainObject(item) || typeof item.title !== 'string' || typeof item.url !== 'string') return undefined;
    if (item.subgroupTitle !== null && typeof item.subgroupTitle !== 'string') return undefined;
    items.push({ title: item.title, url: item.url, subgroupTitle: item.subgroupTitle });
  }
  return items;
}

function invalidReq(msg: string): BackgroundResponse<unknown> {
  return { ok: false, error: msg };
}

function isStaleRun(state: ActiveRunState): boolean {
  if (!state.startedAt) return true;
  const startedMs = Date.parse(state.startedAt);
  if (!Number.isFinite(startedMs)) return true;
  const now = Date.now();
  return now - startedMs > STALE_RUN_MS || startedMs > now + 5_000;
}

async function readEffectiveActiveRun(): Promise<ActiveRunState> {
  const current = await getActiveRun();
  if (!current.running || inMemoryRunning) return current;
  if (isStaleRun(current)) {
    await setActiveRun(IDLE_RUN);
    return { ...IDLE_RUN };
  }
  return current;
}

async function runWithActiveState<T>(
  kind: ActiveRunKind,
  fn: () => Promise<BackgroundResponse<T>>,
  secretToScrub?: string,
): Promise<BackgroundResponse<T>> {
  if (inMemoryRunning) return { ok: false, error: 'Another operation is already running.' };
  inMemoryRunning = true;
  try {
    if ((await readEffectiveActiveRun()).running) {
      return { ok: false, error: 'Another operation is already running.' };
    }
    const isOrganize = kind === 'organize' || kind === 'organize_intents';
    const runStartedAtMs = Date.now();
    await setActiveRun({
      running: true,
      kind,
      startedAt: new Date(runStartedAtMs).toISOString(),
      ...(isOrganize ? { startedAtMs: runStartedAtMs, phase: 'local_rules' as const, completedElapsedMs: null, phaseMessage: null } : {}),
    });
    try {
      return await fn();
    } catch (error) {
      const secret = secretToScrub?.trim() || await readGeminiSecret();
      const { message, kind: errorKind } = scrubError(error, secret);
      await safeLog(message, 'error');
      if (isOrganize) {
        try { await updateActiveRunPhase({ running: false, phase: 'error', phaseMessage: message, completedElapsedMs: Math.max(0, Date.now() - runStartedAtMs) }); } catch { /* ignore */ }
      }
      return errorKind ? { ok: false, error: message, kind: errorKind } : { ok: false, error: message };
    } finally {
      try {
        if (!isOrganize) await setActiveRun(IDLE_RUN);
        else if ((await getActiveRun()).running) await updateActiveRunPhase({ running: false });
      } catch { /* ignore cleanup error */ }
    }
  } finally {
    inMemoryRunning = false;
  }
}

async function runInstantOp<T>(fn: () => Promise<BackgroundResponse<T>>): Promise<BackgroundResponse<T>> {
  try {
    return await fn();
  } catch (error) {
    const { message, kind } = scrubError(error, await readGeminiSecret());
    await safeLog(message, 'error');
    return kind ? { ok: false, error: message, kind } : { ok: false, error: message };
  }
}

async function executeVerifyModels(): Promise<BackgroundResponse<unknown>> {
  const secrets = await getSecrets();
  const apiKey = secrets.geminiApiKey?.trim() ?? '';
  if (!apiKey) return { ok: false, error: 'Enter a Gemini API key first.', kind: 'unauthorized' };
  const preferredModel = secrets.geminiModel?.trim() || undefined;
  await safeLog('Verifying Gemini API key and loading models...');
  try {
    const models = await verifyAndLoadModels(apiKey);
    const cache: ModelCache = { verifiedAt: new Date().toISOString(), models };
    const { saved, geminiModel } = await commitVerifiedModelsIfKeyMatches(apiKey, cache, preferredModel);
    if (!saved) {
      await safeLog('API key changed or was cleared — cancelled saving model list.', 'warning');
      return { ok: false, error: 'Gemini API key changed while verifying.' };
    }
    await safeLog(`Loaded ${models.length} usable Gemini text models (Gemini 4, Helium first).`, 'success');
    return { ok: true, data: { cache, geminiModel, modelsCount: models.length } };
  } catch (error) {
    const { message, kind: errorKind } = scrubError(error, apiKey);
    await safeLog(message, 'error');
    return errorKind ? { ok: false, error: message, kind: errorKind } : { ok: false, error: message };
  }
}

async function flushSnapshotBestEffort(): Promise<void> {
  try {
    const [allTabs, tree] = await Promise.all([chrome.tabs.query({}), getVirtualTree()]);
    await flushDeviceSnapshot(allTabs, tree);
  } catch { /* non-fatal snapshot flush */ }
}

async function executeOrganize(raw: Record<string, unknown>): Promise<BackgroundResponse<unknown>> {
  const scopeMode = raw.scopeMode === undefined ? DEFAULT_PREFERENCES.scopeMode : parseScopeMode(raw.scopeMode);
  const freedomMode = raw.freedomMode === undefined ? DEFAULT_PREFERENCES.freedomMode : parseFreedomMode(raw.freedomMode);
  const activeWindowId = raw.activeWindowId === undefined ? undefined : parseWindowId(raw.activeWindowId);
  if (!scopeMode || !freedomMode || (raw.activeWindowId !== undefined && activeWindowId === undefined)) {
    return invalidReq('Invalid organize parameters.');
  }
  const withIntents = Boolean(raw.withIntents);
  return runWithActiveState(withIntents ? 'organize_intents' : 'organize', async () => {
    const result = await organizeWithPipeline({
      scopeMode,
      freedomMode,
      ...(activeWindowId !== undefined ? { activeWindowId } : {}),
      withIntents,
    });
    await flushSnapshotBestEffort();
    const summary = result.emptyReason
      ?? `Organized ${result.groupedCount} tab(s) into ${result.newGroupsCreated} group(s) (${result.engine}).`;
    await safeLog(summary, result.emptyReason ? 'info' : (result.fallbackReason ? 'warning' : 'success'));
    return { ok: true, data: result };
  });
}

async function executeSyncNow(): Promise<BackgroundResponse<unknown>> {
  return runWithActiveState('sync', async () => {
    const taxSync = await syncTaxonomyToCloud();
    const pulled = await pullTaxonomyFromCloud();
    let rulesSynced: number | null = null;
    try {
      await pullDomainRulesFromCloud();
      const rulePush = await syncDomainRulesToCloud();
      rulesSynced = rulePush.ruleCount;
    } catch { /* best-effort domain rules sync */ }
    const [allTabs, tree] = await Promise.all([chrome.tabs.query({}), getVirtualTree()]);
    const snap = await flushDeviceSnapshot(allTabs, tree);
    await safeLog(`Cloud sync complete: ${snap.tabCount} open tab(s) synced.`, 'success');
    return { ok: true, data: { taxonomyBytes: taxSync.bytesWritten, pulledRevision: pulled?.revision ?? null, deviceTabs: snap.tabCount, rulesSynced } };
  });
}

async function handleActiveRunMessage(raw: Record<string, unknown>, type: string): Promise<BackgroundResponse<unknown> | null> {
  if (type === 'tmto:organize') return executeOrganize(raw);
  if (type === 'tmto:verifyModels') return runWithActiveState('verify_models', () => executeVerifyModels());
  if (type === 'tmto:syncNow') return executeSyncNow();
  if (type === 'tmto:undo') {
    return runWithActiveState('undo', async () => {
      const res = await undoLastAction();
      await safeLog(`Undid "${res.label}" (restored ${res.restoredTabs} tab(s)).`, 'info');
      return { ok: true, data: res };
    });
  }
  if (type === 'tmto:splitCategory') {
    const windowId = parseWindowId(raw.windowId), categoryKey = parseReqStr(raw.categoryKey);
    if (windowId === undefined || !categoryKey) return invalidReq('Invalid splitCategory parameters.');
    return runWithActiveState('split', async () => {
      const res = await splitCategoryIntoIntents({ windowId, categoryKey });
      await safeLog(`Split ${categoryKey}: ${res.subgroupsCreated} subgroup(s), ${res.movedTabs} tab(s) (${res.engine}).`, res.fallbackReason ? 'warning' : 'success');
      return { ok: true, data: res };
    });
  }
  if (type === 'tmto:closeGroup' || type === 'tmto:saveAndCloseGroup') {
    const windowId = parseWindowId(raw.windowId), categoryKey = parseReqStr(raw.categoryKey), subgroupId = parseNullStr(raw.subgroupId);
    if (windowId === undefined || !categoryKey || subgroupId === undefined) return invalidReq('Invalid close group parameters.');
    const save = type === 'tmto:saveAndCloseGroup';
    return runWithActiveState(save ? 'save_close' : 'close', async () => {
      const res = save ? await saveAndCloseVirtualGroup(windowId, categoryKey, subgroupId) : await closeVirtualGroup(windowId, categoryKey, subgroupId);
      await safeLog(`${save ? 'Saved & closed' : 'Closed'} ${res.closedCount} tab(s) (${res.undoLabel}).`, save ? 'success' : 'info');
      return { ok: true, data: res };
    });
  }
  return null;
}

async function executeCloseTab(raw: Record<string, unknown>): Promise<BackgroundResponse<unknown>> {
  const windowId = parseWindowId(raw.windowId), tabId = parseTabId(raw.tabId);
  if (windowId === undefined || tabId === undefined) return invalidReq('Invalid closeTab parameters.');
  return runInstantOp(async () => {
    const res = await closeSingleTab(windowId, tabId);
    if (res.closedCount > 0) await safeLog(res.undoLabel || 'Closed blank tab.', 'info');
    return { ok: true, data: res };
  });
}

async function handleInstantTreeMessage(raw: Record<string, unknown>, type: string): Promise<BackgroundResponse<unknown> | null> {
  if (type === 'tmto:dissolveSubgroup') {
    const windowId = parseWindowId(raw.windowId), subgroupId = parseReqStr(raw.subgroupId);
    if (windowId === undefined || !subgroupId) return invalidReq('Invalid dissolveSubgroup parameters.');
    return runInstantOp(async () => {
      const res = await dissolveSubgroupUp(windowId, subgroupId);
      await safeLog(`Dissolved subgroup into ${res.parentLabel} (${res.movedTabs} tab(s)).`, 'info');
      return { ok: true, data: res };
    });
  }
  if (type === 'tmto:renameSubgroup') {
    const windowId = parseWindowId(raw.windowId), subgroupId = parseReqStr(raw.subgroupId);
    const title = typeof raw.title === 'string' && raw.title.trim().length > 0 ? raw.title : undefined;
    if (windowId === undefined || !subgroupId || !title) return invalidReq('Invalid renameSubgroup parameters.');
    return runInstantOp(async () => ({ ok: true, data: await renameSubgroup(windowId, subgroupId, title) }));
  }
  if (type === 'tmto:moveTab') {
    const windowId = parseWindowId(raw.windowId), tabId = parseTabId(raw.tabId);
    const categoryKey = parseNullStr(raw.categoryKey), subgroupId = parseNullStr(raw.subgroupId);
    const targetIndex = raw.targetIndex === undefined ? undefined : parseIntVal(raw.targetIndex);
    if (windowId === undefined || tabId === undefined || categoryKey === undefined || subgroupId === undefined || (raw.targetIndex !== undefined && targetIndex === undefined)) {
      return invalidReq('Invalid moveTab parameters.');
    }
    return runInstantOp(async () => {
      await moveTabToTarget(windowId, tabId, categoryKey, subgroupId, targetIndex);
      if (categoryKey !== null) {
        try {
          const [tab, taxonomy] = await Promise.all([chrome.tabs.get(tabId), getTaxonomy()]);
          const tabUrl = tab?.url || tab?.pendingUrl;
          if (tabUrl) await recordDomainLearn([{ urlOrDomain: tabUrl, categoryKey, source: 'drag' }], taxonomy);
        } catch { /* best-effort domain learning on drag */ }
      }
      scheduleWindowFingerprintSave(windowId);
      return { ok: true, data: { moved: true } };
    });
  }
  if (type === 'tmto:reorderCategories') {
    const windowId = parseWindowId(raw.windowId);
    const rawKeys = parseStrArr(raw.orderedCategoryKeys);
    const orderedCategoryKeys = rawKeys?.map((k) => k.trim());
    if (
      windowId === undefined || !orderedCategoryKeys || orderedCategoryKeys.length === 0
      || orderedCategoryKeys.some((k) => k.length === 0)
      || new Set(orderedCategoryKeys).size !== orderedCategoryKeys.length
    ) {
      return invalidReq('Invalid reorderCategories parameters.');
    }
    return runInstantOp(async () => {
      const res = await reorderCategories(windowId, orderedCategoryKeys);
      if (res.moved) await safeLog('Reordered categories.', 'info');
      return { ok: true, data: res };
    });
  }
  if (type === 'tmto:reorderSubgroup') {
    const windowId = parseWindowId(raw.windowId), subgroupId = parseReqStr(raw.subgroupId);
    const targetCategoryKey = parseReqStr(raw.targetCategoryKey), targetIndex = parseIntVal(raw.targetIndex);
    if (windowId === undefined || !subgroupId || !targetCategoryKey || targetIndex === undefined || targetIndex < 0) {
      return invalidReq('Invalid reorderSubgroup parameters.');
    }
    return runInstantOp(async () => {
      const res = await reorderSubgroup(windowId, subgroupId, targetCategoryKey, targetIndex);
      if (res.moved) await safeLog(`Moved subgroup to ${targetCategoryKey}.`, 'info');
      return { ok: true, data: res };
    });
  }
  if (type === 'tmto:closeTab') return executeCloseTab(raw);
  if (type === 'tmto:ungroupNativeStrip' || type === 'tmto:openLooseTab') {
    const windowId = parseWindowId(raw.windowId);
    if (windowId === undefined) return invalidReq('Invalid windowId.');
    return runInstantOp<unknown>(async () => {
      if (type === 'tmto:openLooseTab') return { ok: true, data: { tabId: await openLooseTab(windowId) } };
      const res = await ungroupNativeStrip(windowId);
      await safeLog(`Cleared ${res.ungroupedCount} native tab group(s).`, 'info');
      return { ok: true, data: res };
    });
  }
  return null;
}

async function handleCrossSourceMessage(raw: Record<string, unknown>, type: string): Promise<BackgroundResponse<unknown> | null> {
  if (type === 'tmto:pullTabs') {
    const sourceTabIds = parseTabIdArr(raw.sourceTabIds), targetWindowId = parseWindowId(raw.targetWindowId);
    const categoryKey = parseReqStr(raw.categoryKey), subgroupId = parseNullStr(raw.subgroupId);
    if (!sourceTabIds || targetWindowId === undefined || !categoryKey || subgroupId === undefined) return invalidReq('Invalid pullTabs parameters.');
    return runInstantOp(async () => ({ ok: true, data: await pullTabsFromOtherWindow(sourceTabIds, targetWindowId, categoryKey, subgroupId) }));
  }
  if (type === 'tmto:openDeviceTabs') {
    const items = parseDeviceItems(raw.items), targetWindowId = parseWindowId(raw.targetWindowId), categoryKey = parseReqStr(raw.categoryKey);
    if (!items || targetWindowId === undefined || !categoryKey) return invalidReq('Invalid openDeviceTabs parameters.');
    return runInstantOp(async () => ({ ok: true, data: await openTabsFromOtherDevice(items, targetWindowId, categoryKey) }));
  }
  if (type === 'tmto:restoreBookmarkItem') {
    const bookmarkId = parseReqStr(raw.bookmarkId), windowId = parseWindowId(raw.windowId);
    const categoryKey = parseReqStr(raw.categoryKey), subgroupTitle = parseOptNullStr(raw.subgroupTitle);
    if (!bookmarkId || windowId === undefined || !categoryKey || subgroupTitle === undefined) return invalidReq('Invalid restoreBookmarkItem parameters.');
    return runInstantOp(async () => ({ ok: true, data: await restoreBookmarkItemToTree(bookmarkId, windowId, categoryKey, subgroupTitle) }));
  }
  if (type === 'tmto:restoreAndClearBundle') {
    const folderId = parseReqStr(raw.folderId), windowId = parseWindowId(raw.windowId), categoryKey = parseReqStr(raw.categoryKey);
    const selectedBookmarkIds = raw.selectedBookmarkIds === undefined ? undefined : parseStrArr(raw.selectedBookmarkIds);
    if (!folderId || windowId === undefined || !categoryKey || (raw.selectedBookmarkIds !== undefined && !selectedBookmarkIds)) {
      return invalidReq('Invalid restoreAndClearBundle parameters.');
    }
    return runInstantOp(async () => ({ ok: true, data: await restoreAndClearBookmarkBundle(folderId, windowId, categoryKey, selectedBookmarkIds) }));
  }
  return null;
}

async function handleWave3Message(raw: Record<string, unknown>, type: string): Promise<BackgroundResponse<unknown> | null> {
  if (type === 'tmto:pinDomainRule') {
    const urlOrDomain = parseReqStr(raw.urlOrDomain) ?? parseReqStr(raw.domain), categoryKey = parseReqStr(raw.categoryKey);
    if (!urlOrDomain || !categoryKey) return invalidReq('Invalid pinDomainRule parameters.');
    return runInstantOp(async () => {
      const res = await pinDomainRule(urlOrDomain, categoryKey, await getTaxonomy());
      if (!res.ok) return { ok: false, error: res.error };
      await safeLog(`Pinned ${res.rule.domain} → ${res.rule.categoryKey}.`, 'success');
      return { ok: true, data: res };
    });
  }
  if (type === 'tmto:removeDomainRule') {
    const domain = parseReqStr(raw.domain) ?? parseReqStr(raw.urlOrDomain);
    if (!domain) return invalidReq('Invalid removeDomainRule parameters.');
    return runInstantOp(async () => ({ ok: true, data: await removeDomainRule(domain) }));
  }
  if (type === 'tmto:clearLearnedDomainRules') return runInstantOp(async () => ({ ok: true, data: await clearLearnedDomainRules() }));
  if (type === 'tmto:getDomainRules') return runInstantOp(async () => ({ ok: true, data: await getDomainRulesSummary(await getTaxonomy()) }));
  if (type === 'tmto:focusWindowTab') {
    const windowId = parseWindowId(raw.windowId), tabId = parseTabId(raw.tabId);
    if (!windowId || !tabId) return invalidReq('Invalid focusWindowTab parameters.');
    return runInstantOp(async () => ({ ok: true, data: await focusWindowTab(windowId, tabId) }));
  }
  if (type === 'tmto:pushToMobileGroup' || type === 'tmto:dissolveMobileGroup') {
    const windowId = parseWindowId(raw.windowId), categoryKey = parseReqStr(raw.categoryKey);
    const subgroupId = raw.subgroupId === undefined ? null : parseNullStr(raw.subgroupId);
    if (!windowId || !categoryKey || subgroupId === undefined) return invalidReq('Invalid mobile group parameters.');
    const scope = { windowId, categoryKey, subgroupId };
    return runInstantOp(async () => ({ ok: true, data: type === 'tmto:pushToMobileGroup' ? await pushToMobileGroup(scope) : await dissolveMobileGroup(scope) }));
  }
  if (type === 'tmto:reopenClosedWindow') {
    const snapshotId = parseReqStr(raw.snapshotId);
    if (!snapshotId) return invalidReq('Invalid reopenClosedWindow parameters.');
    return runInstantOp(async () => {
      const res = await reopenClosedWindow(snapshotId);
      await safeLog(`Reopened closed window (${res.tabCount} tab(s)).`, 'success');
      return { ok: true, data: res };
    });
  }
  if (type === 'tmto:openClosedWindowTab') {
    const snapshotId = parseReqStr(raw.snapshotId), tabIndex = parseIntVal(raw.tabIndex), targetWindowId = parseWindowId(raw.targetWindowId);
    if (!snapshotId || tabIndex === undefined || tabIndex < 0 || !targetWindowId) return invalidReq('Invalid openClosedWindowTab parameters.');
    return runInstantOp(async () => ({ ok: true, data: await openTabFromClosedWindow(snapshotId, tabIndex, targetWindowId) }));
  }
  if (type === 'tmto:dismissClosedWindow') {
    const snapshotId = parseReqStr(raw.snapshotId);
    if (!snapshotId) return invalidReq('Invalid dismissClosedWindow parameters.');
    return runInstantOp(async () => ({ ok: true, data: await dismissClosedWindow(snapshotId) }));
  }
  if (type === 'tmto:rehydrateWindow') {
    const windowId = parseWindowId(raw.windowId);
    if (!windowId) return invalidReq('Invalid rehydrateWindow parameters.');
    return runInstantOp(async () => {
      const res = await tryRehydrateWindow(windowId);
      if (res.rehydrated) await safeLog(`Rehydrated ${res.matchedCount} tab(s) from ${res.source} snapshot.`, 'info');
      return { ok: true, data: res };
    });
  }
  return null;
}

/** Handles validated background control messages and returns a structured response envelope. */
export async function handleBackgroundMessage(raw: unknown): Promise<BackgroundResponse<unknown>> {
  if (!isPlainObject(raw) || typeof raw.type !== 'string') return invalidReq('Unknown background request.');
  if (raw.type === 'tmto:getStatus') {
    const [activeRun, activityLog, undoStack] = await Promise.all([readEffectiveActiveRun(), getActivityLog(), peekUndoStack()]);
    return { ok: true, data: { activeRun, undoCount: undoStack.length, undoTopLabel: undoStack.at(-1)?.label ?? null, activityLog } };
  }
  return (await handleActiveRunMessage(raw, raw.type))
    ?? (await handleInstantTreeMessage(raw, raw.type))
    ?? (await handleCrossSourceMessage(raw, raw.type))
    ?? (await handleWave3Message(raw, raw.type))
    ?? invalidReq('Unknown background request.');
}

/** Registers the Chrome runtime message listener for `tmto:` background commands. */
export function registerBackgroundMessageListener(): void {
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const extId = chrome.runtime?.id;
    const extOrigin = typeof chrome.runtime?.getURL === 'function' ? chrome.runtime.getURL('') : '';
    if (
      !sender
      || !extId
      || sender.id !== extId
      || sender.tab !== undefined
      || !extOrigin
      || typeof sender.url !== 'string'
      || !sender.url.startsWith(extOrigin)
    ) {
      return false;
    }
    if (!isPlainObject(message) || typeof message.type !== 'string' || !message.type.startsWith('tmto:')) {
      return false;
    }
    void (async () => {
      try {
        sendResponse(await handleBackgroundMessage(message));
      } catch (error) {
        sendResponse({ ok: false, error: scrubError(error, await readGeminiSecret()).message } satisfies BackgroundResponse);
      }
    })();
    return true;
  });
}

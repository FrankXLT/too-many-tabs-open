/**
 * Wave 6 live dwell, opener/search-epoch tether, co-dwell ping-pong, and session
 * drag-lock tracker. Persisted exclusively in `chrome.storage.session` under
 * `STORAGE_KEYS.session.dwellProvenance` (zero timers, zero RAM-only state).
 */

import { STORAGE_KEYS } from '../config/constants';
import {
  extractEntityTokens, extractSearchEpochQuery, isAuthSink, isChameleonHub, isNeutralLaunchpad,
} from '../grouping/chameleonHubs';
import type { DwellProvenanceState, TabProvenanceRecord } from '../models/wave6Types';
import { getRegistrableDomain, redactUrl, scrubSecretsFromText } from '../utils/urlUtils';
import {
  computeActiveTetherGroups,
  createEmptyDwellProvenanceState,
  finalizeActiveDwell,
  isObj,
  pruneStateBounds,
  sanitizeState,
  toStrList,
  type ActiveTetherSummary,
  type InternalDwellState,
} from './provenanceGraph';

export type { ActiveTetherSummary };
export { computeActiveTetherGroups, createEmptyDwellProvenanceState };

const LOCK_NAME = STORAGE_KEYS.session.dwellProvenance;
const WINDOW_ID_NONE = -1;

let queueTail: Promise<void> = Promise.resolve();

function withProvenanceLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const previous = queueTail;
    let release!: () => void;
    queueTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
        ? await navigator.locks.request(LOCK_NAME, fn)
        : await fn();
    } finally {
      release();
    }
  };
  return run();
}

const getTabUrl = (tab?: chrome.tabs.Tab | null): string => (tab?.url || tab?.pendingUrl || '').trim();

function createEpochId(nowMs: number): string {
  const rand = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `epoch_${nowMs}_${rand}`;
}

function getDomain(url: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? getRegistrableDomain(parsed.hostname) : '';
  } catch {
    return '';
  }
}

function getFlags(url: string, customHubs: readonly string[]) {
  return {
    isLaunchpad: isNeutralLaunchpad(url),
    isAuthSink: isAuthSink(url),
    isChameleonHub: isChameleonHub(url, customHubs),
  };
}

async function readCustomHubsFailSoft(explicit?: readonly string[]): Promise<readonly string[]> {
  if (explicit !== undefined) return explicit;
  try {
    const storage = chrome?.storage?.local;
    if (!storage) return [];
    const res = await storage.get(STORAGE_KEYS.local.chameleonHubs);
    const raw = res?.[STORAGE_KEYS.local.chameleonHubs];
    if (Array.isArray(raw)) return toStrList(raw);
    if (isObj(raw) && Array.isArray(raw.hubs)) return toStrList(raw.hubs);
  } catch {
    // Fail soft when local storage is unavailable or unreadable.
  }
  return [];
}

async function readStateUnlocked(nowMs: number): Promise<InternalDwellState> {
  const storage = chrome?.storage?.session;
  if (!storage) return createEmptyDwellProvenanceState(nowMs);
  const res = await storage.get(STORAGE_KEYS.session.dwellProvenance);
  return sanitizeState(res?.[STORAGE_KEYS.session.dwellProvenance], nowMs);
}

function mutateState<T>(nowMs: number, mutator: (state: InternalDwellState) => T): Promise<{ state: DwellProvenanceState; result: T }> {
  return withProvenanceLock(async () => {
    const state = await readStateUnlocked(nowMs);
    const result = mutator(state);
    state.updatedAtMs = nowMs;
    pruneStateBounds(state, nowMs);
    const storage = chrome?.storage?.session;
    if (storage) await storage.set({ [STORAGE_KEYS.session.dwellProvenance]: state });
    return { state, result };
  });
}

function redactStoredUrl(rawUrl: string, authSink: boolean): string {
  if (!rawUrl) return '';
  if (authSink) {
    try { return new URL(rawUrl).origin; } catch { return ''; }
  }
  return redactUrl(rawUrl).sanitizedUrl;
}

function createBaseRecord(tabId: number, windowId: number, url: string, title: string, hubs: readonly string[]): TabProvenanceRecord {
  const flags = getFlags(url, hubs);
  const registrableDomain = getDomain(url);
  const entityTokens = extractEntityTokens(title, url);
  return {
    tabId, windowId,
    url: redactStoredUrl(url, flags.isAuthSink),
    registrableDomain,
    title: scrubSecretsFromText(title),
    entityTokens,
    activatedAtMs: null, lastQualifiedAtMs: null,
    openerTabId: null, openerTokens: [], searchEpochId: null, searchQuery: null,
    activeSearchEpochId: null, activeSearchQuery: null,
    ...flags, sessionDragLock: null,
  };
}

function upsertRecordFromTab(state: InternalDwellState, tab: chrome.tabs.Tab, nowMs: number, hubs: readonly string[]): TabProvenanceRecord | null {
  if (tab.id === undefined) return null;
  const key = String(tab.id);
  const url = getTabUrl(tab);
  const title = (tab.title ?? '').trim();
  const rec = state.tabs[key];
  if (!rec) {
    const created = createBaseRecord(tab.id, tab.windowId, url, title, hubs);
    const q = extractSearchEpochQuery(url);
    if (q) { created.activeSearchEpochId = createEpochId(nowMs); created.activeSearchQuery = q; }
    state.tabs[key] = created;
    return created;
  }
  const effectiveUrl = url || rec.url;
  const effectiveTitle = title || rec.title;
  const flags = getFlags(effectiveUrl, hubs);
  if (!url && rec.isAuthSink) flags.isAuthSink = true;
  const registrableDomain = getDomain(effectiveUrl);
  const entityTokens = extractEntityTokens(effectiveTitle, effectiveUrl);
  rec.windowId = tab.windowId;
  rec.url = redactStoredUrl(effectiveUrl, flags.isAuthSink);
  rec.registrableDomain = registrableDomain;
  rec.title = scrubSecretsFromText(effectiveTitle);
  rec.entityTokens = entityTokens;
  Object.assign(rec, flags);
  return rec;
}

const hasBond = (state: InternalDwellState, id: number): boolean =>
  Object.values(state.bonds).some((b) => b.tabIds[0] === id || b.tabIds[1] === id);

const hasTetherOrLock = (state: InternalDwellState, rec: TabProvenanceRecord): boolean =>
  rec.openerTabId !== null || rec.searchEpochId !== null || rec.searchQuery !== null
  || rec.openerTokens.length > 0 || rec.sessionDragLock !== null || hasBond(state, rec.tabId);

function deleteBondsForTab(state: InternalDwellState, tabId: number): void {
  for (const [k, b] of Object.entries(state.bonds)) {
    if (b.tabIds[0] === tabId || b.tabIds[1] === tabId) delete state.bonds[k];
  }
}

/** Reads the sanitized dwell & tether provenance state from `chrome.storage.session`. */
export const getDwellProvenance = (nowMs: number = Date.now()): Promise<DwellProvenanceState> => readStateUnlocked(nowMs);

/** Finalizes any qualified dwell (`>= 1500ms`) on the currently focused window and persists state. */
export async function flushQualifiedDwell(nowMs: number = Date.now(), customHubs?: readonly string[]): Promise<DwellProvenanceState> {
  const hubs = await readCustomHubsFailSoft(customHubs);
  return (await mutateState(nowMs, (d) => { if (d.focusedWindowId !== null) finalizeActiveDwell(d, d.focusedWindowId, nowMs, hubs); })).state;
}

/** Handles tab activation, finalizing prior qualified dwell and resetting dwell start on tab/window switch. */
export async function onTabActivatedProvenance(
  activeInfo: { tabId: number; windowId: number },
  tab?: chrome.tabs.Tab | null,
  nowMs: number = Date.now(),
  customHubs?: readonly string[],
): Promise<DwellProvenanceState> {
  const hubs = await readCustomHubsFailSoft(customHubs);
  return (await mutateState(nowMs, (draft) => {
    const winKey = String(activeInfo.windowId);
    if (draft.focusedWindowId !== null) {
      finalizeActiveDwell(draft, draft.focusedWindowId, nowMs, hubs);
    }
    const prevActive = draft.activeTabByWindow[winKey];
    const rec = (tab ? upsertRecordFromTab(draft, tab, nowMs, hubs) : null)
      ?? draft.tabs[String(activeInfo.tabId)]
      ?? createBaseRecord(activeInfo.tabId, activeInfo.windowId, '', '', hubs);
    rec.windowId = activeInfo.windowId;
    draft.tabs[String(activeInfo.tabId)] = rec;
    for (const [k, a] of Object.entries(draft.activeTabByWindow)) if (k !== winKey && a.tabId === activeInfo.tabId) delete draft.activeTabByWindow[k];
    if (!prevActive || prevActive.tabId !== activeInfo.tabId || draft.focusedWindowId !== activeInfo.windowId) {
      draft.activeTabByWindow[winKey] = { tabId: activeInfo.tabId, activatedAtMs: nowMs };
      rec.activatedAtMs = nowMs;
    }
    draft.focusedWindowId = activeInfo.windowId;
  })).state;
}

/** Handles Chrome window focus transitions (`WINDOW_ID_NONE` blurs without crediting unfocused time). */
export async function onWindowFocusChangedProvenance(windowId: number, nowMs: number = Date.now(), customHubs?: readonly string[]): Promise<DwellProvenanceState> {
  const hubs = await readCustomHubsFailSoft(customHubs);
  return (await mutateState(nowMs, (draft) => {
    const prevFocused = draft.focusedWindowId;
    if (prevFocused === windowId || (windowId < 0 && prevFocused === null)) return;
    if (prevFocused !== null) finalizeActiveDwell(draft, prevFocused, nowMs, hubs);
    if (windowId === WINDOW_ID_NONE || windowId < 0) { draft.focusedWindowId = null; return; }
    draft.focusedWindowId = windowId;
    const active = draft.activeTabByWindow[String(windowId)];
    if (active) { active.activatedAtMs = nowMs; const rec = draft.tabs[String(active.tabId)]; if (rec) rec.activatedAtMs = nowMs; }
  })).state;
}

/** Snapshots opener lineage and search-epoch query on tab creation, blocking launchpad/auth inheritance. */
export async function onTabCreatedProvenance(
  tab: chrome.tabs.Tab,
  openerTab?: chrome.tabs.Tab | null,
  nowMs: number = Date.now(),
  customHubs?: readonly string[],
): Promise<{ state: DwellProvenanceState; blockOpenerInheritance: boolean }> {
  const hubs = await readCustomHubsFailSoft(customHubs);
  const { state, result } = await mutateState(nowMs, (draft) => {
    if (tab.id === undefined) return false;
    const url = getTabUrl(tab);
    const rec = createBaseRecord(tab.id, tab.windowId, url, (tab.title ?? '').trim(), hubs);
    const ownQuery = extractSearchEpochQuery(url);
    if (ownQuery) { rec.activeSearchEpochId = createEpochId(nowMs); rec.activeSearchQuery = ownQuery; }
    const openerId = openerTab?.id ?? tab.openerTabId ?? null;
    const openerRec = openerTab ? upsertRecordFromTab(draft, openerTab, nowMs, hubs) : openerId !== null ? draft.tabs[String(openerId)] ?? null : null;
    const openerUrl = openerTab ? getTabUrl(openerTab) : (openerRec?.url ?? '');
    const blockOpener = rec.isAuthSink || rec.isLaunchpad
      || (openerId !== null && (isNeutralLaunchpad(openerUrl) || isAuthSink(openerUrl) || Boolean(openerRec?.isLaunchpad || openerRec?.isAuthSink)));
    if (!blockOpener && openerId !== null && openerRec) {
      const openerQuery = openerUrl ? extractSearchEpochQuery(openerUrl) : openerRec.activeSearchQuery;
      if (openerQuery) {
        if (!openerRec.activeSearchEpochId || openerRec.activeSearchQuery !== openerQuery) {
          openerRec.activeSearchEpochId = createEpochId(nowMs);
          openerRec.activeSearchQuery = openerQuery;
        }
        rec.searchEpochId = openerRec.activeSearchEpochId;
        rec.searchQuery = openerRec.activeSearchQuery;
      }
      rec.openerTabId = openerId;
      rec.openerTokens = [...openerRec.entityTokens];
    }
    draft.tabs[String(tab.id)] = rec;
    return blockOpener;
  });
  return { state, blockOpenerInheritance: result };
}

/** Updates tab URL/title metadata, rotates search epochs, and queues domain-pivot checks for dwell verification. */
export async function onTabUpdatedProvenance(
  tabId: number,
  changeInfo: { url?: string; title?: string; status?: string },
  tab: chrome.tabs.Tab,
  nowMs: number = Date.now(),
  customHubs?: readonly string[],
): Promise<DwellProvenanceState> {
  const hubs = await readCustomHubsFailSoft(customHubs);
  return (await mutateState(nowMs, (draft) => {
    const key = String(tabId);
    const prev = draft.tabs[key];
    const rawCandidateUrl = (changeInfo.url || getTabUrl(tab)).trim();
    const nextUrl = rawCandidateUrl || prev?.url || '';
    const flags = getFlags(nextUrl, hubs);
    if (prev && !rawCandidateUrl && prev.isAuthSink) flags.isAuthSink = true;
    const storedNextUrl = redactStoredUrl(nextUrl, flags.isAuthSink);
    const trimmedChangeUrl = changeInfo.url?.trim() ?? '';
    const redactedChangeUrl = trimmedChangeUrl ? redactStoredUrl(trimmedChangeUrl, isAuthSink(trimmedChangeUrl)) : '';
    const urlChanged = prev !== undefined && (
      (redactedChangeUrl !== '' && redactedChangeUrl !== prev.url)
      || (storedNextUrl !== '' && storedNextUrl !== prev.url)
      || (rawCandidateUrl !== '' && flags.isAuthSink !== prev.isAuthSink)
    );
    const nextTitle = (changeInfo.title ?? (urlChanged ? (tab.title ?? '') : (tab.title || prev?.title || ''))).trim();
    const windowId = tab.windowId ?? prev?.windowId ?? -1;
    const nextDomain = getDomain(nextUrl);
    if (!prev) {
      const created = createBaseRecord(tabId, windowId, nextUrl, nextTitle, hubs);
      const q = extractSearchEpochQuery(nextUrl);
      if (q) { created.activeSearchEpochId = createEpochId(nowMs); created.activeSearchQuery = q; }
      draft.tabs[key] = created;
      return;
    }
    const prevDomain = prev.registrableDomain;
    const entityTokens = extractEntityTokens(nextTitle, nextUrl);
    const nextQuery = urlChanged ? extractSearchEpochQuery(nextUrl) : null;
    prev.windowId = windowId;
    prev.url = storedNextUrl;
    prev.registrableDomain = nextDomain;
    prev.title = scrubSecretsFromText(nextTitle);
    prev.entityTokens = entityTokens;
    Object.assign(prev, flags);
    if (!urlChanged) return;
    if (nextQuery !== null) {
      if (nextQuery !== prev.activeSearchQuery) { prev.activeSearchEpochId = createEpochId(nowMs); prev.activeSearchQuery = nextQuery; }
    } else if (!flags.isAuthSink && prev.activeSearchQuery !== null) {
      prev.activeSearchEpochId = null;
      prev.activeSearchQuery = null;
    }
    if (!flags.isAuthSink && prevDomain && nextDomain && prevDomain !== nextDomain) {
      if (hasTetherOrLock(draft, prev)) draft.pendingPivotByTabId = { ...(draft.pendingPivotByTabId ?? {}), [key]: true };
      const active = draft.activeTabByWindow[String(windowId)];
      if (active?.tabId === tabId) { active.activatedAtMs = nowMs; prev.activatedAtMs = nowMs; }
    }
  })).state;
}

/** Removes closed-tab provenance and bonds while preserving surviving children's snapshotted search epochs. */
export async function onTabRemovedProvenance(tabId: number, _windowId?: number, nowMs: number = Date.now()): Promise<DwellProvenanceState> {
  return (await mutateState(nowMs, (draft) => {
    const key = String(tabId);
    delete draft.tabs[key];
    if (draft.pendingPivotByTabId) delete draft.pendingPivotByTabId[key];
    for (const [wk, active] of Object.entries(draft.activeTabByWindow)) if (active.tabId === tabId) delete draft.activeTabByWindow[wk];
    deleteBondsForTab(draft, tabId);
    for (const rec of Object.values(draft.tabs)) if (rec.openerTabId === tabId) rec.openerTabId = null;
  })).state;
}

/** Pins a tab to a user-dragged category/subgroup for the current browser session. */
export async function setSessionDragLock(
  tabId: number,
  categoryKey: string,
  subgroupId: string | null = null,
  tab?: chrome.tabs.Tab | null,
  nowMs: number = Date.now(),
  customHubs?: readonly string[],
): Promise<DwellProvenanceState> {
  const hubs = await readCustomHubsFailSoft(customHubs);
  return (await mutateState(nowMs, (draft) => {
    const key = String(tabId);
    const rec = (tab ? upsertRecordFromTab(draft, tab, nowMs, hubs) : null) ?? draft.tabs[key] ?? createBaseRecord(tabId, -1, '', '', hubs);
    rec.sessionDragLock = { categoryKey, subgroupId, lockedAtMs: nowMs, lockedDomain: rec.registrableDomain, lockedTokens: [...rec.entityTokens] };
    draft.tabs[key] = rec;
  })).state;
}

/** Clears the session drag lock on a single tab. */
export async function clearSessionDragLock(tabId: number, nowMs: number = Date.now()): Promise<DwellProvenanceState> {
  return (await mutateState(nowMs, (d) => { const rec = d.tabs[String(tabId)]; if (rec) rec.sessionDragLock = null; })).state;
}

/** Clears all session drag locks across every tracked tab. */
export async function resetAllSessionDragLocks(nowMs: number = Date.now()): Promise<DwellProvenanceState> {
  return (await mutateState(nowMs, (d) => { for (const rec of Object.values(d.tabs)) rec.sessionDragLock = null; })).state;
}

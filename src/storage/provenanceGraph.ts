/**
 * Pure provenance graph, state sanitization, bounds pruning, co-dwell ping-pong
 * detection, pivot tethering, and Union-Find tether computation helpers.
 */

import {
  CO_DWELL_MAX_SWITCHES, CO_DWELL_WINDOW_MS, PROVENANCE_MAX_BONDS,
  PROVENANCE_MAX_TABS, SCHEMA_VERSION, WAVE6_QUALIFIED_DWELL_MS,
} from '../config/constants';
import { classifyChameleonHub, extractEntityTokens } from '../grouping/chameleonHubs';
import type {
  DwellProvenanceState, DwellSwitchEntry, SessionDragLock, TabProvenanceRecord,
} from '../models/wave6Types';

/** Derived live-tab tether graph and per-tab provenance lookup maps. */
export type ActiveTetherSummary = {
  tetherGroupByTabId: Map<number, string>;
  parentSearchQueryByTabId: Map<number, string>;
  coDwellPeerTabIdByTabId: Map<number, number>;
  entityTokensByTabId: Map<number, string[]>;
  dragLockByTabId: Map<number, SessionDragLock>;
  tabRecordByTabId: Map<number, TabProvenanceRecord>;
};

export type InternalDwellState = DwellProvenanceState & {
  pendingPivotByTabId?: Record<string, true>;
};

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && Number.isFinite(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const numOrNull = (v: unknown): number | null => (isNum(v) ? v : null);
const strOrEmpty = (v: unknown): string => (typeof v === 'string' ? v : '');
export const toStrList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function isDriveOrNotesHub(url: string, customHubs: readonly string[]): boolean {
  const kind = classifyChameleonHub(url, customHubs)?.kind;
  return kind === 'drive' || kind === 'notes';
}

function sharedTokenList(a: readonly string[], b: readonly string[]): string[] {
  if (!a.length || !b.length) return [];
  const setB = new Set(b);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of a) {
    if (setB.has(t) && !seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

function hasOverlap(a: readonly string[], b: readonly string[]): boolean {
  if (!a.length || !b.length) return false;
  const setB = new Set(b);
  return a.some((t) => setB.has(t));
}

/** Creates an empty schema-v1 dwell & tether provenance state. */
export function createEmptyDwellProvenanceState(nowMs: number = Date.now()): DwellProvenanceState {
  return {
    schemaVersion: SCHEMA_VERSION,
    activeTabByWindow: {},
    focusedWindowId: null,
    tabs: {},
    recentSwitchesByWindow: {},
    bonds: {},
    updatedAtMs: nowMs,
  };
}

function sanitizeDragLock(raw: unknown): SessionDragLock | null {
  if (!isObj(raw) || typeof raw.categoryKey !== 'string' || !isNum(raw.lockedAtMs)) return null;
  return {
    categoryKey: raw.categoryKey,
    subgroupId: strOrNull(raw.subgroupId),
    lockedAtMs: raw.lockedAtMs,
    lockedDomain: strOrEmpty(raw.lockedDomain),
    lockedTokens: toStrList(raw.lockedTokens),
  };
}

function sanitizeTabRecord(raw: unknown): TabProvenanceRecord | null {
  if (!isObj(raw) || !isInt(raw.tabId) || !isInt(raw.windowId)) return null;
  return {
    tabId: raw.tabId, windowId: raw.windowId,
    url: strOrEmpty(raw.url), registrableDomain: strOrEmpty(raw.registrableDomain), title: strOrEmpty(raw.title),
    entityTokens: toStrList(raw.entityTokens),
    activatedAtMs: numOrNull(raw.activatedAtMs), lastQualifiedAtMs: numOrNull(raw.lastQualifiedAtMs),
    openerTabId: isInt(raw.openerTabId) ? raw.openerTabId : null, openerTokens: toStrList(raw.openerTokens),
    searchEpochId: strOrNull(raw.searchEpochId), searchQuery: strOrNull(raw.searchQuery),
    activeSearchEpochId: strOrNull(raw.activeSearchEpochId), activeSearchQuery: strOrNull(raw.activeSearchQuery),
    isLaunchpad: raw.isLaunchpad === true, isAuthSink: raw.isAuthSink === true, isChameleonHub: raw.isChameleonHub === true,
    sessionDragLock: sanitizeDragLock(raw.sessionDragLock),
  };
}

/** Validates and normalizes persisted provenance state, falling back to an empty schema-v1 state. */
export function sanitizeState(raw: unknown, nowMs: number): InternalDwellState {
  if (!isObj(raw) || raw.schemaVersion !== SCHEMA_VERSION) return createEmptyDwellProvenanceState(nowMs);
  const state: InternalDwellState = createEmptyDwellProvenanceState(isNum(raw.updatedAtMs) ? raw.updatedAtMs : nowMs);
  state.focusedWindowId = isInt(raw.focusedWindowId) ? raw.focusedWindowId : null;
  if (isObj(raw.activeTabByWindow)) {
    for (const [k, v] of Object.entries(raw.activeTabByWindow)) {
      if (isObj(v) && isInt(v.tabId) && isNum(v.activatedAtMs)) state.activeTabByWindow[k] = { tabId: v.tabId, activatedAtMs: v.activatedAtMs };
    }
  }
  if (isObj(raw.tabs)) {
    for (const v of Object.values(raw.tabs)) {
      const rec = sanitizeTabRecord(v);
      if (rec) state.tabs[String(rec.tabId)] = rec;
    }
  }
  if (isObj(raw.recentSwitchesByWindow)) {
    for (const [k, list] of Object.entries(raw.recentSwitchesByWindow)) {
      if (!Array.isArray(list)) continue;
      state.recentSwitchesByWindow[k] = list
        .filter((e): e is DwellSwitchEntry => isObj(e) && isInt(e.tabId) && isNum(e.atMs))
        .map((e) => ({ tabId: e.tabId, atMs: e.atMs, isLaunchpad: e.isLaunchpad === true, isAuthSink: e.isAuthSink === true, isChameleonHub: e.isChameleonHub === true }));
    }
  }
  if (isObj(raw.bonds)) {
    for (const [k, b] of Object.entries(raw.bonds)) {
      if (isObj(b) && typeof b.bondId === 'string' && isInt(b.windowId) && Array.isArray(b.tabIds) && b.tabIds.length === 2 && isInt(b.tabIds[0]) && isInt(b.tabIds[1]) && isNum(b.updatedAtMs) && isNum(b.expiresAtMs)) {
        state.bonds[k] = { bondId: b.bondId, windowId: b.windowId, tabIds: [b.tabIds[0], b.tabIds[1]], sharedTokens: toStrList(b.sharedTokens), updatedAtMs: b.updatedAtMs, expiresAtMs: b.expiresAtMs };
      }
    }
  }
  if (isObj(raw.pendingPivotByTabId)) {
    const pivots: Record<string, true> = {};
    for (const [k, v] of Object.entries(raw.pendingPivotByTabId)) if (v === true) pivots[k] = true;
    if (Object.keys(pivots).length > 0) state.pendingPivotByTabId = pivots;
  }
  pruneStateBounds(state, nowMs);
  return state;
}

/** Enforces sliding-window expiry and maximum tab/bond storage bounds in place. */
export function pruneStateBounds(state: InternalDwellState, nowMs: number): void {
  const cutoff = nowMs - CO_DWELL_WINDOW_MS;
  for (const [winKey, list] of Object.entries(state.recentSwitchesByWindow)) {
    const next = list.filter((e) => e.atMs >= cutoff).slice(-CO_DWELL_MAX_SWITCHES);
    if (next.length > 0) state.recentSwitchesByWindow[winKey] = next;
    else delete state.recentSwitchesByWindow[winKey];
  }
  const tabEntries = Object.entries(state.tabs);
  if (tabEntries.length > PROVENANCE_MAX_TABS) {
    const recency = (r: TabProvenanceRecord) =>
      Math.max(r.lastQualifiedAtMs ?? 0, r.activatedAtMs ?? 0, r.sessionDragLock?.lockedAtMs ?? 0);
    tabEntries.sort(([, a], [, b]) => recency(a) - recency(b));
    for (let i = 0; i < tabEntries.length - PROVENANCE_MAX_TABS; i++) {
      const k = tabEntries[i]?.[0];
      if (!k) continue;
      delete state.tabs[k];
      if (state.pendingPivotByTabId) delete state.pendingPivotByTabId[k];
    }
  }
  for (const [bk, b] of Object.entries(state.bonds)) {
    if (b.expiresAtMs <= nowMs || !state.tabs[String(b.tabIds[0])] || !state.tabs[String(b.tabIds[1])]) delete state.bonds[bk];
  }
  const bondEntries = Object.entries(state.bonds);
  if (bondEntries.length > PROVENANCE_MAX_BONDS) {
    bondEntries.sort(([, a], [, b]) => a.updatedAtMs - b.updatedAtMs);
    for (let i = 0; i < bondEntries.length - PROVENANCE_MAX_BONDS; i++) {
      const k = bondEntries[i]?.[0];
      if (k) delete state.bonds[k];
    }
  }
  for (const [wk, active] of Object.entries(state.activeTabByWindow)) {
    if (!state.tabs[String(active.tabId)]) delete state.activeTabByWindow[wk];
  }
  if (state.pendingPivotByTabId) {
    for (const k of Object.keys(state.pendingPivotByTabId)) if (!state.tabs[k]) delete state.pendingPivotByTabId[k];
    if (Object.keys(state.pendingPivotByTabId).length === 0) delete state.pendingPivotByTabId;
  }
}

/** Severs opener, search-epoch, co-dwell bond, and drag-lock tethers when a domain pivot loses token overlap. */
export function maybeSeverPivotedTethers(state: InternalDwellState, rec: TabProvenanceRecord): void {
  const key = String(rec.tabId);
  if (!state.pendingPivotByTabId?.[key]) return;
  delete state.pendingPivotByTabId[key];
  if (Object.keys(state.pendingPivotByTabId).length === 0) delete state.pendingPivotByTabId;
  if (!rec.registrableDomain || rec.isAuthSink) return;

  const openerDomain = rec.openerTabId !== null ? (state.tabs[String(rec.openerTabId)]?.registrableDomain ?? '') : '';
  const anchorTokens = [...rec.openerTokens, ...extractEntityTokens(rec.searchQuery ?? '')];
  const sameAsOpener = openerDomain !== '' && rec.registrableDomain === openerDomain;
  if (!sameAsOpener && !hasOverlap(rec.entityTokens, anchorTokens)) {
    rec.openerTabId = null;
    rec.openerTokens = [];
    rec.searchEpochId = null;
    rec.searchQuery = null;
  }
  for (const [k, b] of Object.entries(state.bonds)) {
    if (b.tabIds[0] !== rec.tabId && b.tabIds[1] !== rec.tabId) continue;
    if (!sameAsOpener && !hasOverlap(rec.entityTokens, b.sharedTokens)) delete state.bonds[k];
  }
  const lock = rec.sessionDragLock;
  if (lock && rec.registrableDomain !== lock.lockedDomain && !hasOverlap(rec.entityTokens, lock.lockedTokens)) {
    rec.sessionDragLock = null;
  }
}

/** Records a co-dwell bond when an A -> B -> A ping-pong switch sequence shares tokens or a Drive/Notes hub. */
export function detectCoDwellBonds(
  state: InternalDwellState,
  windowId: number,
  switches: readonly DwellSwitchEntry[],
  nowMs: number,
  hubs: readonly string[],
): void {
  const [s0, s1, s2] = switches.slice(-3);
  if (!s0 || !s1 || !s2 || s0.tabId !== s2.tabId || s0.tabId === s1.tabId || s2.atMs - s0.atMs > CO_DWELL_WINDOW_MS) return;
  if (s0.isLaunchpad || s0.isAuthSink || s1.isLaunchpad || s1.isAuthSink || s2.isLaunchpad || s2.isAuthSink) return;
  const recA = state.tabs[String(s0.tabId)];
  const recB = state.tabs[String(s1.tabId)];
  if (!recA || !recB || recA.windowId !== windowId || recB.windowId !== windowId) return;
  if (recA.isLaunchpad || recA.isAuthSink || recB.isLaunchpad || recB.isAuthSink) return;

  const sharedTokens = sharedTokenList(recA.entityTokens, recB.entityTokens);
  if (sharedTokens.length === 0 && !isDriveOrNotesHub(recA.url, hubs) && !isDriveOrNotesHub(recB.url, hubs)) return;
  const minId = Math.min(recA.tabId, recB.tabId);
  const maxId = Math.max(recA.tabId, recB.tabId);
  const bondId = `${windowId}:${minId}:${maxId}`;
  state.bonds[bondId] = { bondId, windowId, tabIds: [minId, maxId], sharedTokens, updatedAtMs: nowMs, expiresAtMs: nowMs + CO_DWELL_WINDOW_MS };
}

/** Credits a qualified dwell (`>= 1500ms`) on a window's active tab and updates ping-pong bonds. */
export function finalizeActiveDwell(state: InternalDwellState, windowId: number, nowMs: number, hubs: readonly string[]): void {
  const winKey = String(windowId);
  const active = state.activeTabByWindow[winKey];
  if (!active) return;
  const rec = state.tabs[String(active.tabId)];
  if (!rec || rec.isAuthSink || nowMs - active.activatedAtMs < WAVE6_QUALIFIED_DWELL_MS) return;
  rec.lastQualifiedAtMs = nowMs;
  maybeSeverPivotedTethers(state, rec);
  const switches = (state.recentSwitchesByWindow[winKey] ?? []).filter((e) => e.atMs >= nowMs - CO_DWELL_WINDOW_MS);
  if (switches[switches.length - 1]?.tabId !== rec.tabId) {
    switches.push({ tabId: rec.tabId, atMs: nowMs, isLaunchpad: rec.isLaunchpad, isAuthSink: rec.isAuthSink, isChameleonHub: rec.isChameleonHub });
    state.recentSwitchesByWindow[winKey] = switches.slice(-CO_DWELL_MAX_SWITCHES);
    detectCoDwellBonds(state, windowId, state.recentSwitchesByWindow[winKey] ?? [], nowMs, hubs);
  }
}

/** Builds deterministic same-window tether components (`tether_<minTabId>`) for live tabs of size `>= 2`. */
export function computeActiveTetherGroups(
  liveTabs: readonly chrome.tabs.Tab[],
  state: DwellProvenanceState,
  nowMs: number = Date.now(),
): ActiveTetherSummary {
  const liveById = new Map<number, chrome.tabs.Tab>();
  const tetherGroupByTabId = new Map<number, string>();
  const parentSearchQueryByTabId = new Map<number, string>();
  const coDwellPeerTabIdByTabId = new Map<number, number>();
  const entityTokensByTabId = new Map<number, string[]>();
  const dragLockByTabId = new Map<number, SessionDragLock>();
  const tabRecordByTabId = new Map<number, TabProvenanceRecord>();
  for (const tab of liveTabs) {
    if (tab.id === undefined) continue;
    liveById.set(tab.id, tab);
    const rec = state.tabs[String(tab.id)];
    if (!rec) continue;
    tabRecordByTabId.set(tab.id, rec);
    if (rec.entityTokens.length > 0) entityTokensByTabId.set(tab.id, [...rec.entityTokens]);
    if (rec.searchQuery) parentSearchQueryByTabId.set(tab.id, rec.searchQuery);
    if (rec.sessionDragLock) dragLockByTabId.set(tab.id, rec.sessionDragLock);
  }
  const eligible = (id: number): TabProvenanceRecord | null => {
    const rec = tabRecordByTabId.get(id);
    return rec && liveById.has(id) && !rec.isLaunchpad && !rec.isAuthSink ? rec : null;
  };
  const sameWin = (a: number, b: number): boolean => liveById.get(a)?.windowId === liveById.get(b)?.windowId;
  const parent = new Map<number, number>();
  const find = (x: number): number => { const p = parent.get(x) ?? x; if (p === x) return x; const r = find(p); parent.set(x, r); return r; };
  const union = (a: number, b: number): void => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(ra < rb ? rb : ra, Math.min(ra, rb)); };

  const bestBondMs = new Map<number, number>();
  for (const b of Object.values(state.bonds)) {
    const [a, c] = b.tabIds;
    if (b.expiresAtMs <= nowMs || !eligible(a) || !eligible(c) || !sameWin(a, c)) continue;
    union(a, c);
    if (b.updatedAtMs >= (bestBondMs.get(a) ?? -Infinity)) { bestBondMs.set(a, b.updatedAtMs); coDwellPeerTabIdByTabId.set(a, c); }
    if (b.updatedAtMs >= (bestBondMs.get(c) ?? -Infinity)) { bestBondMs.set(c, b.updatedAtMs); coDwellPeerTabIdByTabId.set(c, a); }
  }
  const epochBuckets = new Map<string, number[]>();
  for (const [id, rec] of tabRecordByTabId) {
    if (!eligible(id)) continue;
    const openerRec = rec.openerTabId !== null ? eligible(rec.openerTabId) : null;
    const epochMismatch = Boolean(
      rec.searchEpochId && openerRec && openerRec.activeSearchEpochId !== rec.searchEpochId,
    );
    if (openerRec && !epochMismatch && sameWin(id, openerRec.tabId)) union(id, openerRec.tabId);
    if (rec.searchEpochId) {
      const bk = `${liveById.get(id)?.windowId}::${rec.searchEpochId}`;
      const bucket = epochBuckets.get(bk) ?? [];
      bucket.push(id);
      epochBuckets.set(bk, bucket);
    }
  }
  for (const ids of epochBuckets.values()) {
    const first = ids[0];
    if (first === undefined || ids.length < 2) continue;
    for (let i = 1; i < ids.length; i++) { const next = ids[i]; if (next !== undefined) union(first, next); }
  }
  const components = new Map<number, number[]>();
  for (const id of tabRecordByTabId.keys()) {
    if (!eligible(id)) continue;
    const root = find(id);
    const list = components.get(root) ?? [];
    list.push(id);
    components.set(root, list);
  }
  for (const [root, members] of components) if (members.length >= 2) for (const id of members) tetherGroupByTabId.set(id, `tether_${root}`);
  return { tetherGroupByTabId, parentSearchQueryByTabId, coDwellPeerTabIdByTabId, entityTokensByTabId, dragLockByTabId, tabRecordByTabId };
}

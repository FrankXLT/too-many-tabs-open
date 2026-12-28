import {
  CLOSED_WINDOWS_MAX, SCHEMA_VERSION, STORAGE_KEYS, SYNC_URL_MAX_LEN,
  WINDOW_FINGERPRINTS_ACTIVE_MAX, WINDOW_REHYDRATE_OVERLAP_MIN,
} from '../config/constants';
import type {
  ClosedWindowSnapshot, ReopenClosedWindowResult, VirtualSubgroup, VirtualTreeState,
  VirtualTreeWindowState, WindowFingerprint, WindowFingerprintSubgroup,
  WindowFingerprintTab, WindowFingerprintsEnvelope,
} from '../models/types';
import { redactUrl, scrubSecretsFromText, SENSITIVE_QUERY_PARAMS } from '../utils/urlUtils';
import { isPlainObject } from './envelope';
import { acquireMutationLock, releaseMutationLock } from './localStore';
import { sanitizeTitleForSync, sanitizeUrlForSync } from './syncStore';
import { compareSubgroups, computeContiguousTabOrder, ensureWindowState, getVirtualTree, mutateVirtualTree } from './virtualTreeStore';

const MAX_REOPEN_URL_LEN = 2048;
const SAVE_DEBOUNCE_MS = 250;
const SESSION_BOOT_ID_KEY = 'tmto:sessionBootId';
const CLOSED_WINDOW_GUARD_MS = 5_000;
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_ORIGINS = new Set<VirtualSubgroup['origin']>(['ai', 'local', 'bookmark', 'user']);
const EXTRA_SENSITIVE_PARAMS = new Set(['email', 'e', 'password', 'secret', 'id_token', 'refresh_token', 'state', 'nonce', 'client_secret']);
const ENVELOPE_RESERVED = new Set(['schemaVersion', 'updatedAt', 'active', 'closed']);
const FP_RESERVED = new Set(['windowId', 'updatedAt', 'sessionBootId', 'collapsedCategories', 'subgroups', 'tabs']);
const SNAP_RESERVED = new Set(['snapshotId', 'closedAt', 'collapsedCategories', 'subgroups', 'tabs', 'categoryKeys', 'tabCount']);

type StoredWindowFingerprint = WindowFingerprint & { sessionBootId?: string };

const reopenInProgressIds = new Set<number>();
const reopenSnapshotIds = new Set<string>();
const closedWindowIds = new Map<number, { at: number; bootId: string | null }>();
const closedWindowSeq = new Map<number, number>();
const pendingSaveTimers = new Map<number, ReturnType<typeof setTimeout>>();
let activeReopenCreates = 0;
let fallbackBootId: string | null = null;
let lastBootId: string | null = null;
let localIdCounter = 0;
let opTail: Promise<void> = Promise.resolve();

/** Match descriptor returned by `matchFingerprintForTabs`. */
export type FingerprintMatchResult = {
  source: 'closed' | 'active';
  key: string;
  snapshot: ClosedWindowSnapshot | WindowFingerprint;
  matchedPairs: Array<{ tab: chrome.tabs.Tab; fpTab: WindowFingerprintTab }>;
};

function runFingerprintsOp<T>(fn: () => Promise<T>): Promise<T> {
  const exec = async (): Promise<T> => (typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
    ? navigator.locks.request(STORAGE_KEYS.local.windowFingerprints, fn) : fn());
  const prev = opTail;
  let release!: () => void;
  opTail = new Promise<void>((resolve) => { release = resolve; });
  return prev.then(exec).finally(release);
}
function makeUniqueId(prefix: string): string {
  const rand = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().slice(0, 8) : (++localIdCounter).toString(36).padStart(4, '0');
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}
const makeBootId = (): string => typeof globalThis.crypto?.randomUUID === 'function'
  ? globalThis.crypto.randomUUID() : `boot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
async function getOrCreateSessionBootId(): Promise<string> {
  const session = typeof chrome !== 'undefined' ? chrome.storage?.session : undefined;
  if (!session?.get || !session?.set) return (lastBootId = fallbackBootId ??= makeBootId());
  try {
    const raw = (await session.get(SESSION_BOOT_ID_KEY))[SESSION_BOOT_ID_KEY];
    if (typeof raw === 'string' && raw.length > 0) return (lastBootId = raw);
    const id = makeBootId();
    await session.set({ [SESSION_BOOT_ID_KEY]: id });
    return (lastBootId = id);
  } catch { return (lastBootId = fallbackBootId ??= makeBootId()); }
}
const readBootId = (fp: WindowFingerprint): string | undefined => {
  const v = (fp as StoredWindowFingerprint).sessionBootId;
  return typeof v === 'string' && v.length > 0 ? v : undefined;
};
const withBootId = (fp: WindowFingerprint, sessionBootId: string): StoredWindowFingerprint => ({ ...fp, sessionBootId });
const hasGroupedTab = (fp: WindowFingerprint | undefined): boolean => Boolean(fp?.tabs.some((t) => t.categoryKey !== null));
const tryDecode = (raw: string): string => { try { return decodeURIComponent(raw); } catch { return raw; } };
const toTs = (iso: string): number => { const ms = Date.parse(iso); return Number.isFinite(ms) ? ms : -Infinity; };
const isValidWinId = (id: number): boolean => Number.isInteger(id) && id > 0;
const isPosInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isSensitiveParam = (key: string): boolean => {
  const r = key.trim().toLowerCase(), d = tryDecode(key).trim().toLowerCase();
  return SENSITIVE_QUERY_PARAMS.has(r) || EXTRA_SENSITIVE_PARAMS.has(r) || SENSITIVE_QUERY_PARAMS.has(d) || EXTRA_SENSITIVE_PARAMS.has(d);
};
function hasSensitiveHash(hash: string): boolean {
  const has = (p: string) => p.length > 1 && p.slice(1).split(/[&?;#]/).some((s) => { const eq = s.indexOf('='); return eq > 0 && isSensitiveParam(s.slice(0, eq)); });
  return has(hash) || has(tryDecode(hash));
}
function parseHttpUrl(rawUrl: string): URL | null {
  if (!rawUrl?.trim()) return null;
  try { const u = new URL(rawUrl); const p = u.protocol.toLowerCase(); return p === 'http:' || p === 'https:' ? u : null; } catch { return null; }
}
/** Returns origin + scrubbed pathname without query, hash, credentials, or trailing slashes; `null` for non-http(s). */
export function buildUrlSignature(rawUrl: string): string | null {
  const u = parseHttpUrl(rawUrl);
  if (!u) return null;
  const dp = tryDecode(u.pathname), sp = scrubSecretsFromText(dp);
  return `${u.origin.toLowerCase()}${(sp !== dp ? sp : u.pathname).replace(/\/+$/, '')}`;
}
function scrubLongReopenUrl(parsed: URL, depth = 0): string | null {
  parsed.username = '';
  parsed.password = '';
  for (const key of Array.from(new Set(parsed.searchParams.keys()))) {
    const dk = tryDecode(key);
    if (isSensitiveParam(key) || scrubSecretsFromText(dk) !== dk) { parsed.searchParams.delete(key); continue; }
    const vals = parsed.searchParams.getAll(key);
    const cleaned = vals.map((v) => {
      const dec = tryDecode(v);
      if (depth < 4) {
        const target = /^https?:\/\//i.test(v) ? v : (/^https?:\/\//i.test(dec) ? dec : null);
        const nested = target ? parseHttpUrl(target) : null;
        if (nested) { const res = scrubLongReopenUrl(nested, depth + 1); return res ? scrubSecretsFromText(res) : ''; }
      }
      const scrubbed = scrubSecretsFromText(/^https?:\/\//i.test(dec) ? redactUrl(dec).sanitizedUrl : dec);
      return scrubbed !== dec ? scrubbed : scrubSecretsFromText(v);
    });
    if (cleaned.some((c, i) => c !== vals[i])) { parsed.searchParams.delete(key); for (const c of cleaned) if (c) parsed.searchParams.append(key, c); }
  }
  const dp = tryDecode(parsed.pathname), sp = scrubSecretsFromText(dp);
  if (sp !== dp) parsed.pathname = sp;
  if (hasSensitiveHash(parsed.hash)) parsed.hash = '';
  else { const dh = tryDecode(parsed.hash), sh = scrubSecretsFromText(dh); if (sh !== dh) parsed.hash = sh; }
  let out = parsed.toString();
  if (out.length > MAX_REOPEN_URL_LEN) { parsed.search = ''; parsed.hash = ''; out = parsed.toString(); }
  return parseHttpUrl(out) ? out : null;
}
/** Removes credentials, sensitive query/hash tokens, emails, and API keys while keeping functional http(s) paths. */
export function sanitizeReopenUrl(rawUrl: string): string | null {
  if (!parseHttpUrl(rawUrl)) return null;
  const parsed = parseHttpUrl(redactUrl(rawUrl).sanitizedUrl);
  if (!parsed) return null;
  parsed.username = ''; parsed.password = '';
  const withoutAuth = parsed.toString();
  if (withoutAuth.length <= SYNC_URL_MAX_LEN) { const synced = sanitizeUrlForSync(withoutAuth); return parseHttpUrl(synced) ? synced : null; }
  return scrubLongReopenUrl(parsed);
}
function copyUnknown(raw: Record<string, unknown>, reserved: ReadonlySet<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) if (!FORBIDDEN_PROTO_KEYS.has(k) && !reserved.has(k) && v !== undefined) out[k] = v;
  return out;
}
const strList = (raw: unknown): string[] => Array.isArray(raw) ? Array.from(new Set(raw.filter((v): v is string => typeof v === 'string' && v.length > 0))) : [];
function normTab(raw: unknown): WindowFingerprintTab | null {
  if (!isPlainObject(raw) || typeof raw.urlSig !== 'string' || !raw.urlSig || typeof raw.reopenUrl !== 'string' || !parseHttpUrl(raw.reopenUrl)) return null;
  return { urlSig: raw.urlSig, reopenUrl: raw.reopenUrl, title: typeof raw.title === 'string' ? raw.title : '', position: isPosInt(raw.position) ? raw.position : 0, categoryKey: typeof raw.categoryKey === 'string' && raw.categoryKey ? raw.categoryKey : null, subgroupKey: typeof raw.subgroupKey === 'string' && raw.subgroupKey ? raw.subgroupKey : null, pinned: Boolean(raw.pinned) };
}
function normSub(raw: unknown): WindowFingerprintSubgroup | null {
  if (!isPlainObject(raw) || typeof raw.key !== 'string' || !raw.key || typeof raw.categoryKey !== 'string' || !raw.categoryKey || typeof raw.title !== 'string' || !VALID_ORIGINS.has(raw.origin as VirtualSubgroup['origin'])) return null;
  return { key: raw.key, categoryKey: raw.categoryKey, title: raw.title, sortOrder: isPosInt(raw.sortOrder) ? raw.sortOrder : 0, collapsed: Boolean(raw.collapsed), origin: raw.origin as VirtualSubgroup['origin'] };
}
const normSubs = (raw: unknown): WindowFingerprintSubgroup[] => Array.isArray(raw) ? raw.map(normSub).filter((s): s is WindowFingerprintSubgroup => s !== null) : [];
const normTabs = (raw: unknown): WindowFingerprintTab[] => Array.isArray(raw) ? raw.map(normTab).filter((t): t is WindowFingerprintTab => t !== null) : [];
function normFp(raw: unknown, fallbackWinId: number): WindowFingerprint | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.tabs)) return null;
  const windowId = typeof raw.windowId === 'number' && isValidWinId(raw.windowId) ? raw.windowId : fallbackWinId;
  if (!isValidWinId(windowId)) return null;
  const boot = typeof raw.sessionBootId === 'string' && raw.sessionBootId ? { sessionBootId: raw.sessionBootId } : {};
  return { ...copyUnknown(raw, FP_RESERVED), windowId, updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(), ...boot, collapsedCategories: strList(raw.collapsedCategories), subgroups: normSubs(raw.subgroups), tabs: normTabs(raw.tabs) };
}
function normSnap(raw: unknown): ClosedWindowSnapshot | null {
  if (!isPlainObject(raw) || typeof raw.snapshotId !== 'string' || !raw.snapshotId || !Array.isArray(raw.tabs)) return null;
  const tabs = normTabs(raw.tabs);
  if (tabs.length === 0) return null;
  const cats = strList(raw.categoryKeys);
  return { ...copyUnknown(raw, SNAP_RESERVED), snapshotId: raw.snapshotId, closedAt: typeof raw.closedAt === 'string' ? raw.closedAt : new Date().toISOString(), collapsedCategories: strList(raw.collapsedCategories), subgroups: normSubs(raw.subgroups), tabs, categoryKeys: cats.length > 0 ? cats : Array.from(new Set(tabs.map((t) => t.categoryKey).filter((c): c is string => c !== null))), tabCount: tabs.length };
}
function normalizeEnvelope(raw: unknown): WindowFingerprintsEnvelope {
  if (!isPlainObject(raw)) return { schemaVersion: SCHEMA_VERSION, updatedAt: new Date().toISOString(), active: {}, closed: [] };
  const active: Record<string, WindowFingerprint> = {};
  if (isPlainObject(raw.active)) for (const [k, v] of Object.entries(raw.active)) { const fp = normFp(v, k.trim() ? Number(k) : NaN); if (fp) active[String(fp.windowId)] = fp; }
  const closed = Array.isArray(raw.closed) ? raw.closed.map(normSnap).filter((s): s is ClosedWindowSnapshot => s !== null) : [];
  return { ...copyUnknown(raw, ENVELOPE_RESERVED), schemaVersion: SCHEMA_VERSION, updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(), active, closed };
}
function pruneActive(active: Record<string, WindowFingerprint>): Record<string, WindowFingerprint> {
  const entries = Object.entries(active);
  return entries.length <= WINDOW_FINGERPRINTS_ACTIVE_MAX ? active : Object.fromEntries(entries.sort(([, a], [, b]) => toTs(b.updatedAt) - toTs(a.updatedAt)).slice(0, WINDOW_FINGERPRINTS_ACTIVE_MAX));
}
const readEnvUnlocked = async (): Promise<WindowFingerprintsEnvelope> => normalizeEnvelope((await chrome.storage.local.get(STORAGE_KEYS.local.windowFingerprints))[STORAGE_KEYS.local.windowFingerprints]);
async function writeEnvUnlocked(env: WindowFingerprintsEnvelope): Promise<WindowFingerprintsEnvelope> {
  const next: WindowFingerprintsEnvelope = { ...copyUnknown(env, ENVELOPE_RESERVED), schemaVersion: SCHEMA_VERSION, updatedAt: new Date().toISOString(), active: pruneActive(env.active), closed: env.closed.slice(0, CLOSED_WINDOWS_MAX) };
  await chrome.storage.local.set({ [STORAGE_KEYS.local.windowFingerprints]: next });
  return next;
}
/** Reads `tmto:windowFingerprints` from `chrome.storage.local`, preserving unknown fields. */
export const getWindowFingerprints = (): Promise<WindowFingerprintsEnvelope> => readEnvUnlocked();
/** Returns `true` while `reopenClosedWindow` is actively creating and assigning tabs in `windowId`. */
export const isReopenInProgress = (windowId: number): boolean => reopenInProgressIds.has(windowId);
/** Builds a redacted structural fingerprint for one Chrome window, ignoring non-http(s) tabs. */
export function captureWindowFingerprint(
  windowId: number, tabs: chrome.tabs.Tab[], windowState: VirtualTreeWindowState | undefined,
): WindowFingerprint | null {
  if (!isValidWinId(windowId)) return null;
  const usedSubs = new Map<string, VirtualSubgroup>();
  const pending: Array<{ urlSig: string; reopenUrl: string; title: string; position: number; categoryKey: string | null; rawSubId: string | null; pinned: boolean }> = [];
  for (const tab of [...tabs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
    const rawUrl = tab.url || tab.pendingUrl || '';
    const urlSig = buildUrlSignature(rawUrl);
    const reopenUrl = sanitizeReopenUrl(rawUrl);
    if (!urlSig || !reopenUrl) continue;
    const a = typeof tab.id === 'number' ? windowState?.assignments[String(tab.id)] : undefined;
    const categoryKey = a?.categoryKey ? a.categoryKey : null;
    const sub = categoryKey && a?.subgroupId ? windowState?.subgroups[a.subgroupId] : undefined;
    const validSub = sub && sub.parentCategoryKey === categoryKey ? sub : undefined;
    if (validSub) usedSubs.set(validSub.subgroupId, validSub);
    pending.push({ urlSig, reopenUrl, title: sanitizeTitleForSync(tab.title ?? ''), position: pending.length, categoryKey, rawSubId: validSub?.subgroupId ?? null, pinned: Boolean(tab.pinned) });
  }
  if (pending.length === 0) return null;
  const subKeyMap = new Map<string, string>();
  const subgroups = Array.from(usedSubs.values()).sort(compareSubgroups).map((s, idx) => {
    const key = `sg-${idx}`;
    subKeyMap.set(s.subgroupId, key);
    return { key, categoryKey: s.parentCategoryKey, title: sanitizeTitleForSync(s.title), sortOrder: isPosInt(s.sortOrder) ? s.sortOrder : idx, collapsed: s.collapsed, origin: s.origin };
  });
  return {
    windowId, updatedAt: new Date().toISOString(), collapsedCategories: strList(windowState?.collapsedCategories), subgroups,
    tabs: pending.map((t) => ({ urlSig: t.urlSig, reopenUrl: t.reopenUrl, title: t.title, position: t.position, categoryKey: t.categoryKey, subgroupKey: t.rawSubId ? (subKeyMap.get(t.rawSubId) ?? null) : null, pinned: t.pinned })),
  };
}
/** Captures and persists the active fingerprint for `windowId` under the serial storage lock. */
export async function saveWindowFingerprint(windowId: number, tabs?: chrome.tabs.Tab[], tree?: VirtualTreeState): Promise<void> {
  if (!isValidWinId(windowId)) return;
  const seqAtStart = closedWindowSeq.get(windowId) ?? 0;
  let liveTabs = tabs;
  if (!liveTabs) { try { liveTabs = await chrome.tabs.query({ windowId }); } catch { return; } }
  const fp = captureWindowFingerprint(windowId, liveTabs, (tree ?? (await getVirtualTree())).windows[String(windowId)]);
  await runFingerprintsOp(async () => {
    if ((closedWindowSeq.get(windowId) ?? 0) !== seqAtStart) return;
    const bootId = await getOrCreateSessionBootId();
    const closed = closedWindowIds.get(windowId);
    if (closed && closed.bootId !== null && closed.bootId !== bootId) closedWindowIds.delete(windowId);
    else if (closed && (Date.now() - closed.at < CLOSED_WINDOW_GUARD_MS || typeof chrome.windows?.get !== 'function')) return;
    if (typeof chrome.windows?.get === 'function') {
      try { await chrome.windows.get(windowId); } catch { return; }
      if ((closedWindowSeq.get(windowId) ?? 0) !== seqAtStart) return;
      closedWindowIds.delete(windowId);
    }
    const env = await readEnvUnlocked(), key = String(windowId), prev = env.active[key];
    const prevBoot = prev ? readBootId(prev) : undefined;
    if (prev && (!prevBoot || prevBoot !== bootId) && hasGroupedTab(prev) && !hasGroupedTab(fp ?? undefined)) return;
    if (!fp) { if (!(key in env.active)) return; delete env.active[key]; } else env.active[key] = withBootId(fp, bootId);
    await writeEnvUnlocked(env);
  });
}
/** Schedules a 250ms debounced active fingerprint save for `windowId`. */
export function scheduleWindowFingerprintSave(windowId: number): void {
  if (!isValidWinId(windowId)) return;
  const existing = pendingSaveTimers.get(windowId);
  if (existing !== undefined) clearTimeout(existing);
  pendingSaveTimers.set(windowId, setTimeout(() => { pendingSaveTimers.delete(windowId); void saveWindowFingerprint(windowId).catch(() => {}); }, SAVE_DEBOUNCE_MS));
}
/** Removes a closed window from `active` and archives it in `closed` (max 3) if it has >= 2 grouped tabs. */
export async function recordWindowClosed(windowId: number): Promise<ClosedWindowSnapshot | null> {
  if (!isValidWinId(windowId)) return null;
  const timer = pendingSaveTimers.get(windowId);
  if (timer !== undefined) { clearTimeout(timer); pendingSaveTimers.delete(windowId); }
  const seq = (closedWindowSeq.get(windowId) ?? 0) + 1;
  closedWindowSeq.set(windowId, seq);
  closedWindowIds.set(windowId, { at: Date.now(), bootId: lastBootId });
  return runFingerprintsOp(async () => {
    const bootId = await getOrCreateSessionBootId();
    if (closedWindowSeq.get(windowId) === seq) closedWindowIds.set(windowId, { at: Date.now(), bootId });
    const env = await readEnvUnlocked(), fp = env.active[String(windowId)];
    if (!fp) return null;
    delete env.active[String(windowId)];
    if (fp.tabs.filter((t) => t.categoryKey !== null).length < 2) { await writeEnvUnlocked(env); return null; }
    const snapshot: ClosedWindowSnapshot = {
      snapshotId: makeUniqueId('cw'), closedAt: new Date().toISOString(), collapsedCategories: [...fp.collapsedCategories],
      subgroups: fp.subgroups.map((s) => ({ ...s })), tabs: fp.tabs.map((t) => ({ ...t })),
      categoryKeys: Array.from(new Set(fp.tabs.map((t) => t.categoryKey).filter((c): c is string => c !== null))), tabCount: fp.tabs.length,
    };
    env.closed = [snapshot, ...env.closed].slice(0, CLOSED_WINDOWS_MAX);
    await writeEnvUnlocked(env);
    return snapshot;
  });
}
function greedyMatchTabs(
  liveHttp: Array<{ tab: chrome.tabs.Tab; urlSig: string; pos: number }>, snapHttp: WindowFingerprintTab[],
): Array<{ tab: chrome.tabs.Tab; fpTab: WindowFingerprintTab }> | null {
  if (liveHttp.length === 0 || snapHttp.length === 0) return null;
  const cands: Array<{ li: number; si: number; dist: number; lp: number; sp: number }> = [];
  for (let i = 0; i < liveHttp.length; i += 1) {
    for (let j = 0; j < snapHttp.length; j += 1) {
      if (liveHttp[i]!.urlSig === snapHttp[j]!.urlSig) cands.push({ li: i, si: j, dist: Math.abs(liveHttp[i]!.pos - snapHttp[j]!.position), lp: liveHttp[i]!.pos, sp: snapHttp[j]!.position });
    }
  }
  cands.sort((a, b) => a.dist - b.dist || a.lp - b.lp || a.sp - b.sp);
  const usedL = new Set<number>(), usedS = new Set<number>();
  const pairs: Array<{ tab: chrome.tabs.Tab; fpTab: WindowFingerprintTab }> = [];
  for (const c of cands) {
    if (usedL.has(c.li) || usedS.has(c.si)) continue;
    usedL.add(c.li); usedS.add(c.si);
    pairs.push({ tab: liveHttp[c.li]!.tab, fpTab: snapHttp[c.si]! });
  }
  const n = pairs.length, denom = Math.max(liveHttp.length, snapHttp.length);
  const multiOk = n >= 2 && n / denom >= WINDOW_REHYDRATE_OVERLAP_MIN;
  const singleOk = snapHttp.length === 1 && liveHttp.length === 1 && n === 1 && snapHttp[0]!.categoryKey !== null;
  return multiOk || singleOk ? pairs : null;
}
/** Matches live http(s) tabs against `closed` snapshots (newest first), then stale grouped `active` entries. */
export function matchFingerprintForTabs(
  tabs: chrome.tabs.Tab[], env: WindowFingerprintsEnvelope, openWindowIds: ReadonlySet<number>, currentBootId?: string,
): FingerprintMatchResult | null {
  const liveHttp: Array<{ tab: chrome.tabs.Tab; urlSig: string; pos: number }> = [];
  for (const tab of [...tabs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
    const urlSig = buildUrlSignature(tab.url || tab.pendingUrl || '');
    if (urlSig) liveHttp.push({ tab, urlSig, pos: liveHttp.length });
  }
  if (liveHttp.length === 0) return null;
  for (const snap of env.closed) {
    const matchedPairs = greedyMatchTabs(liveHttp, snap.tabs.filter((t) => t.urlSig.length > 0));
    if (matchedPairs) return { source: 'closed', key: snap.snapshotId, snapshot: snap, matchedPairs };
  }
  const stale = Object.entries(env.active)
    .filter(([, fp]) => (!readBootId(fp) || (currentBootId !== undefined && readBootId(fp) !== currentBootId) || !openWindowIds.has(fp.windowId)) && hasGroupedTab(fp))
    .sort(([, a], [, b]) => toTs(b.updatedAt) - toTs(a.updatedAt));
  for (const [key, fp] of stale) {
    const matchedPairs = greedyMatchTabs(liveHttp, fp.tabs.filter((t) => t.urlSig.length > 0));
    if (matchedPairs?.some((p) => p.fpTab.categoryKey !== null)) return { source: 'active', key, snapshot: fp, matchedPairs };
  }
  return null;
}
function createSubgroupFromFp(win: VirtualTreeWindowState, s: WindowFingerprintSubgroup, nowIso: string): string {
  const subgroupId = makeUniqueId('sg');
  win.subgroups[subgroupId] = { subgroupId, parentCategoryKey: s.categoryKey, title: s.title, sortOrder: s.sortOrder, collapsed: s.collapsed, origin: s.origin, createdAt: nowIso };
  return subgroupId;
}
function applyMatchedTreeState(
  win: VirtualTreeWindowState, snapshot: ClosedWindowSnapshot | WindowFingerprint,
  pairs: Array<{ tab: chrome.tabs.Tab; fpTab: WindowFingerprintTab }>, nowIso: string,
): number {
  const subByKey = new Map(snapshot.subgroups.map((s) => [s.key, s])), subIdMap = new Map<string, string>();
  win.collapsedCategories = [...snapshot.collapsedCategories];
  for (const { tab, fpTab } of pairs) {
    if (typeof tab.id !== 'number' || !fpTab.categoryKey) continue;
    const fpSub = fpTab.subgroupKey ? subByKey.get(fpTab.subgroupKey) : undefined;
    const subgroupId = fpSub && fpSub.categoryKey === fpTab.categoryKey
      ? (subIdMap.get(fpSub.key) ?? (() => { const id = createSubgroupFromFp(win, fpSub, nowIso); subIdMap.set(fpSub.key, id); return id; })()) : null;
    win.assignments[String(tab.id)] = { tabId: tab.id, windowId: win.windowId, categoryKey: fpTab.categoryKey, subgroupId, assignedBy: 'rehydrated', updatedAt: nowIso };
  }
  win.updatedAt = nowIso;
  return subIdMap.size;
}
async function getOpenWindowIds(currentWindowId: number): Promise<Set<number>> {
  const ids = new Set<number>([currentWindowId]);
  if (typeof chrome.windows?.getAll === 'function') for (const w of await chrome.windows.getAll()) if (typeof w.id === 'number') ids.add(w.id);
  return ids;
}
/** Rehydrates an unassigned window from a matching `closed` snapshot or stale `active` fingerprint. */
export async function tryRehydrateWindow(
  windowId: number, tabs?: chrome.tabs.Tab[],
): Promise<{ rehydrated: boolean; matchedCount: number; source: 'closed' | 'active' | null }> {
  const none = { rehydrated: false, matchedCount: 0, source: null as 'closed' | 'active' | null };
  if (!isValidWinId(windowId) || isReopenInProgress(windowId) || activeReopenCreates > 0) return none;
  const initWin = (await getVirtualTree()).windows[String(windowId)];
  if (initWin && Object.keys(initWin.assignments).length > 0) return none;
  const liveTabs = tabs ?? (await chrome.tabs.query({ windowId }));
  if (liveTabs.length === 0) return none;
  const openIds = await getOpenWindowIds(windowId);
  return runFingerprintsOp(async () => {
    if (isReopenInProgress(windowId) || activeReopenCreates > 0) return none;
    const bootId = await getOrCreateSessionBootId(), env = await readEnvUnlocked();
    const match = matchFingerprintForTabs(liveTabs, env, openIds, bootId);
    if (!match) return none;
    const nowIso = new Date().toISOString();
    const applied = await mutateVirtualTree((tree) => {
      const win = ensureWindowState(tree, windowId);
      if (Object.keys(win.assignments).length > 0) return null;
      applyMatchedTreeState(win, match.snapshot, match.matchedPairs, nowIso);
      return { windowId, subgroups: { ...win.subgroups }, collapsedCategories: [...win.collapsedCategories], assignments: { ...win.assignments }, updatedAt: win.updatedAt };
    });
    if (!applied) return none;
    if (match.source === 'closed') env.closed = env.closed.filter((s) => s.snapshotId !== match.key);
    else delete env.active[match.key];
    const freshFp = captureWindowFingerprint(windowId, liveTabs, applied);
    if (freshFp) env.active[String(windowId)] = withBootId(freshFp, bootId);
    closedWindowIds.delete(windowId);
    await writeEnvUnlocked(env);
    return { rehydrated: true, matchedCount: match.matchedPairs.length, source: match.source };
  });
}
/** Returns recently closed grouped windows (newest first). */
export const listRecentlyClosedWindows = async (): Promise<ClosedWindowSnapshot[]> => (await getWindowFingerprints()).closed;
/** Removes a snapshot from `closed` by ID; returns `true` if removed. */
export async function dismissClosedWindow(snapshotId: string): Promise<boolean> {
  if (!snapshotId) return false;
  return runFingerprintsOp(async () => {
    const env = await readEnvUnlocked(), next = env.closed.filter((s) => s.snapshotId !== snapshotId);
    if (next.length === env.closed.length) return false;
    env.closed = next; await writeEnvUnlocked(env); return true;
  });
}
async function moveReopenedTabs(orderedIds: number[], windowId: number, pinnedCount: number): Promise<number[]> {
  if (orderedIds.length === 0 || typeof chrome.tabs?.move !== 'function') return orderedIds;
  const lockToken = await acquireMutationLock();
  if (!lockToken) return [];
  try {
    try { await chrome.tabs.move(orderedIds, { windowId, index: pinnedCount }); return orderedIds; } catch {
      const moved: number[] = [];
      for (const id of orderedIds) {
        try { await chrome.tabs.move(id, { windowId, index: pinnedCount + moved.length }); moved.push(id); } catch { /* vanished tab */ }
      }
      return moved;
    }
  } finally { await releaseMutationLock(lockToken); }
}
/** Reopens a closed grouped window, restores categories/subgroups/tab order, and consumes its snapshot on success. */
export async function reopenClosedWindow(snapshotId: string): Promise<ReopenClosedWindowResult> {
  if (!snapshotId || reopenSnapshotIds.has(snapshotId)) throw new Error('This closed window is already being reopened.');
  reopenSnapshotIds.add(snapshotId);
  let windowId: number | null = null;
  try {
    const snapshot = (await getWindowFingerprints()).closed.find((s) => s.snapshotId === snapshotId);
    if (!snapshot) throw new Error('Closed window snapshot not found');
    const sortedFp = [...snapshot.tabs].sort((a, b) => a.position - b.position)
      .map((fpTab) => ({ fpTab, reopenUrl: sanitizeReopenUrl(fpTab.reopenUrl) }))
      .filter((e): e is { fpTab: WindowFingerprintTab; reopenUrl: string } => e.reopenUrl !== null);
    const first = sortedFp[0];
    if (!first) throw new Error('Closed window snapshot has no reopenable tabs');
    activeReopenCreates += 1;
    let createdWin: chrome.windows.Window | undefined;
    try {
      createdWin = await chrome.windows.create({ url: first.reopenUrl, focused: true });
      if (!createdWin || typeof createdWin.id !== 'number') throw new Error('Failed to create reopened window');
      windowId = createdWin.id; reopenInProgressIds.add(windowId); closedWindowIds.delete(windowId);
    } finally { activeReopenCreates = Math.max(0, activeReopenCreates - 1); }
    const pairs: Array<{ tab: chrome.tabs.Tab; fpTab: WindowFingerprintTab }> = [];
    const firstTab = createdWin.tabs?.[0] ?? (await chrome.tabs.query({ windowId }))[0];
    if (firstTab && typeof firstTab.id === 'number') {
      if (first.fpTab.pinned && !firstTab.pinned) await chrome.tabs.update(firstTab.id, { pinned: true });
      pairs.push({ tab: { ...firstTab, url: firstTab.url || first.reopenUrl, pinned: first.fpTab.pinned }, fpTab: first.fpTab });
    }
    for (const item of sortedFp.slice(1)) {
      try {
        const t = await chrome.tabs.create({ windowId, url: item.reopenUrl, pinned: item.fpTab.pinned, active: false });
        if (t && typeof t.id === 'number') pairs.push({ tab: { ...t, url: t.url || item.reopenUrl, pinned: item.fpTab.pinned }, fpTab: item.fpTab });
      } catch { /* skip individual un-creatable tab while preserving rest of window */ }
    }
    const nowIso = new Date().toISOString();
    const { subgroupCount, orderedIds, winSnap } = await mutateVirtualTree((tree) => {
      const win = ensureWindowState(tree, windowId!), count = applyMatchedTreeState(win, snapshot, pairs, nowIso);
      const ordered = computeContiguousTabOrder(pairs.map((p) => p.tab), win, snapshot.categoryKeys);
      return { subgroupCount: count, orderedIds: ordered, winSnap: { windowId: windowId!, subgroups: { ...win.subgroups }, collapsedCategories: [...win.collapsedCategories], assignments: { ...win.assignments }, updatedAt: nowIso } };
    });
    const pinnedCount = pairs.filter((p) => p.tab.pinned).length;
    const movedIds = await moveReopenedTabs(orderedIds, windowId, pinnedCount);
    const posById = new Map(movedIds.map((id, idx) => [id, pinnedCount + idx]));
    let nextPin = 0;
    const liveTabs = pairs.map((p) => ({ ...p.tab, index: p.tab.pinned ? nextPin++ : (posById.get(p.tab.id!) ?? p.tab.index) }));
    await runFingerprintsOp(async () => {
      const bootId = await getOrCreateSessionBootId(), latest = await readEnvUnlocked();
      latest.closed = latest.closed.filter((s) => s.snapshotId !== snapshotId);
      const freshFp = captureWindowFingerprint(windowId!, liveTabs, winSnap);
      if (freshFp) latest.active[String(windowId!)] = withBootId(freshFp, bootId);
      await writeEnvUnlocked(latest);
    });
    return { windowId, tabCount: pairs.length, subgroupCount };
  } finally { if (windowId !== null) reopenInProgressIds.delete(windowId); reopenSnapshotIds.delete(snapshotId); }
}
/** Opens a single tab from a closed window snapshot in `targetWindowId`, keeping the snapshot intact. */
export async function openTabFromClosedWindow(
  snapshotId: string, tabIndex: number, targetWindowId: number,
): Promise<{ tabId: number; categoryKey: string | null }> {
  if (!isValidWinId(targetWindowId) || !isPosInt(tabIndex)) throw new Error('Invalid window ID or tab index');
  const snapshot = (await getWindowFingerprints()).closed.find((s) => s.snapshotId === snapshotId);
  const fpTab = snapshot?.tabs[tabIndex];
  if (!snapshot || !fpTab) throw new Error('Closed window snapshot or tab not found');
  const reopenUrl = sanitizeReopenUrl(fpTab.reopenUrl);
  if (!reopenUrl) throw new Error('Closed window tab URL is not reopenable');
  const created = await chrome.tabs.create({ windowId: targetWindowId, url: reopenUrl, pinned: fpTab.pinned, active: true });
  if (!created || typeof created.id !== 'number') throw new Error('Failed to open tab from closed window');
  if (fpTab.categoryKey) {
    const nowIso = new Date().toISOString();
    await mutateVirtualTree((tree) => {
      const win = ensureWindowState(tree, targetWindowId);
      const fpSub = fpTab.subgroupKey ? snapshot.subgroups.find((s) => s.key === fpTab.subgroupKey && s.categoryKey === fpTab.categoryKey) : undefined;
      const existing = fpSub ? Object.values(win.subgroups).find((s) => s.parentCategoryKey === fpSub.categoryKey && s.title.toLowerCase() === fpSub.title.toLowerCase()) : undefined;
      const subgroupId = fpSub ? (existing?.subgroupId ?? createSubgroupFromFp(win, fpSub, nowIso)) : null;
      win.assignments[String(created.id!)] = { tabId: created.id!, windowId: targetWindowId, categoryKey: fpTab.categoryKey!, subgroupId, assignedBy: 'rehydrated', updatedAt: nowIso };
      win.updatedAt = nowIso;
    });
  }
  return { tabId: created.id, categoryKey: fpTab.categoryKey };
}

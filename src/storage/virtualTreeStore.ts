import { GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN, LOOSE_TAB_GUARD_TTL_MS, SCHEMA_VERSION, STORAGE_KEYS } from '../config/constants';
import type { VirtualSubgroup, VirtualTabAssignment, VirtualTreeState, VirtualTreeWindowState } from '../models/types';
import { isPlainObject } from './envelope';

const DETACHED_TAB_IDS_MAX = 200;
const VALID_ORIGINS = new Set<VirtualSubgroup['origin']>(['ai', 'local', 'bookmark', 'user']);
const VALID_ASSIGNED_BY = new Set<VirtualTabAssignment['assignedBy']>(['rule', 'ai', 'user', 'opener', 'bookmark', 'rehydrated']);

function normalizeMobileGroups(raw: unknown): Record<string, number> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, number> = {};
  let count = 0;
  for (const [scopeKey, groupId] of Object.entries(raw)) {
    if (scopeKey.length > 0 && typeof groupId === 'number' && Number.isInteger(groupId) && groupId >= 0) {
      out[scopeKey] = groupId;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return async function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try { return await fn(); } finally { release(); }
  };
}

const enqueueTreeOp = createSerialQueue();
const enqueueLooseOp = createSerialQueue();

function runLocked<T>(queue: ReturnType<typeof createSerialQueue>, lockName: string, fn: () => Promise<T>): Promise<T> {
  return queue(async () =>
    typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
      ? navigator.locks.request(lockName, fn)
      : fn(),
  );
}

/** Creates an empty session virtual tree state (`schemaVersion: 1`). */
export function createEmptyVirtualTree(): VirtualTreeState {
  return { schemaVersion: SCHEMA_VERSION, windows: {}, detachedTabIds: [] };
}

/** Deep JSON-safe clone of a `VirtualTreeState` for Undo snapshots. */
export function cloneVirtualTree(tree: VirtualTreeState): VirtualTreeState {
  const windows: Record<string, VirtualTreeWindowState> = {};
  for (const [winKey, w] of Object.entries(tree.windows)) {
    const mobileGroups = normalizeMobileGroups(w.mobileGroups);
    windows[winKey] = {
      windowId: w.windowId,
      subgroups: Object.fromEntries(Object.entries(w.subgroups).map(([id, s]) => [id, { ...s }])),
      collapsedCategories: [...w.collapsedCategories],
      assignments: Object.fromEntries(Object.entries(w.assignments).map(([id, a]) => [id, { ...a }])),
      updatedAt: w.updatedAt,
      ...(mobileGroups ? { mobileGroups } : {}),
    };
  }
  return { schemaVersion: SCHEMA_VERSION, windows, detachedTabIds: [...tree.detachedTabIds] };
}

function normalizeDetachedTabIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const deduped: number[] = [];
  for (let i = raw.length - 1; i >= 0; i -= 1) {
    const id = raw[i];
    if (typeof id === 'number' && Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      deduped.push(id);
    }
  }
  deduped.reverse();
  return deduped.length > DETACHED_TAB_IDS_MAX ? deduped.slice(deduped.length - DETACHED_TAB_IDS_MAX) : deduped;
}

function normalizeSubgroups(raw: unknown): Record<string, VirtualSubgroup> {
  const subgroups: Record<string, VirtualSubgroup> = {};
  if (!isPlainObject(raw)) return subgroups;
  for (const [key, e] of Object.entries(raw)) {
    if (!isPlainObject(e) || typeof e.parentCategoryKey !== 'string' || !e.parentCategoryKey ||
      typeof e.title !== 'string' || typeof e.collapsed !== 'boolean' || typeof e.createdAt !== 'string' ||
      !VALID_ORIGINS.has(e.origin as VirtualSubgroup['origin'])) continue;
    const subgroupId = typeof e.subgroupId === 'string' && e.subgroupId ? e.subgroupId : key;
    subgroups[subgroupId] = {
      subgroupId, parentCategoryKey: e.parentCategoryKey, title: e.title,
      collapsed: e.collapsed, createdAt: e.createdAt, origin: e.origin as VirtualSubgroup['origin'],
      ...(typeof e.purposeNote === 'string' ? { purposeNote: e.purposeNote } : {}),
      ...(typeof e.sortOrder === 'number' && Number.isInteger(e.sortOrder) && e.sortOrder >= 0 ? { sortOrder: e.sortOrder } : {}),
    };
  }
  return subgroups;
}

function normalizeAssignments(
  raw: unknown, windowId: number, subgroups: Record<string, VirtualSubgroup>, nowIso: string,
): Record<string, VirtualTabAssignment> {
  const assignments: Record<string, VirtualTabAssignment> = {};
  if (!isPlainObject(raw)) return assignments;
  for (const [tabKey, e] of Object.entries(raw)) {
    if (!isPlainObject(e) || typeof e.categoryKey !== 'string' || !e.categoryKey ||
      !VALID_ASSIGNED_BY.has(e.assignedBy as VirtualTabAssignment['assignedBy'])) continue;
    const tabId = typeof e.tabId === 'number' && Number.isInteger(e.tabId) ? e.tabId : Number(tabKey);
    if (!Number.isInteger(tabId) || tabId <= 0) continue;
    const subgroupId = typeof e.subgroupId === 'string' && subgroups[e.subgroupId] ? e.subgroupId : null;
    assignments[String(tabId)] = {
      tabId, windowId, categoryKey: e.categoryKey, subgroupId,
      assignedBy: e.assignedBy as VirtualTabAssignment['assignedBy'],
      updatedAt: typeof e.updatedAt === 'string' ? e.updatedAt : nowIso,
    };
  }
  return assignments;
}

function normalizeWindowState(raw: unknown, fallbackWindowId: number): VirtualTreeWindowState | null {
  if (!isPlainObject(raw)) return null;
  const windowId = typeof raw.windowId === 'number' && Number.isInteger(raw.windowId) ? raw.windowId : fallbackWindowId;
  if (!Number.isInteger(windowId)) return null;
  const nowIso = new Date().toISOString();
  const subgroups = normalizeSubgroups(raw.subgroups);
  const collapsed = Array.isArray(raw.collapsedCategories)
    ? Array.from(new Set(raw.collapsedCategories.filter((c): c is string => typeof c === 'string' && c.length > 0)))
    : [];
  const mobileGroups = normalizeMobileGroups(raw.mobileGroups);
  return {
    windowId, subgroups, collapsedCategories: collapsed,
    assignments: normalizeAssignments(raw.assignments, windowId, subgroups, nowIso),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso,
    ...(mobileGroups ? { mobileGroups } : {}),
  };
}

function normalizeVirtualTree(raw: unknown): VirtualTreeState {
  if (!isPlainObject(raw)) return createEmptyVirtualTree();
  const windows: Record<string, VirtualTreeWindowState> = {};
  if (isPlainObject(raw.windows)) {
    for (const [winKey, winRaw] of Object.entries(raw.windows)) {
      const win = normalizeWindowState(winRaw, winKey.trim() ? Number(winKey) : NaN);
      if (win) windows[String(win.windowId)] = win;
    }
  }
  return { schemaVersion: SCHEMA_VERSION, windows, detachedTabIds: normalizeDetachedTabIds(raw.detachedTabIds) };
}

async function readVirtualTreeUnlocked(): Promise<VirtualTreeState> {
  const stored = await chrome.storage.session.get(STORAGE_KEYS.session.virtualTree);
  return normalizeVirtualTree(stored[STORAGE_KEYS.session.virtualTree]);
}

async function writeVirtualTreeUnlocked(next: VirtualTreeState): Promise<VirtualTreeState> {
  const clean = normalizeVirtualTree(next);
  await chrome.storage.session.set({ [STORAGE_KEYS.session.virtualTree]: clean });
  return clean;
}

/** Reads `tmto:virtualTree` from session storage, returning an empty tree if missing or corrupt. */
export const getVirtualTree = (): Promise<VirtualTreeState> => readVirtualTreeUnlocked();

/** Persists a normalized clone of `next` to `tmto:virtualTree`, deduplicating and capping `detachedTabIds`. */
export const replaceVirtualTree = (next: VirtualTreeState): Promise<VirtualTreeState> =>
  runLocked(enqueueTreeOp, 'tmto:virtualTree', () => writeVirtualTreeUnlocked(next));

/** Ensures `tree.windows[String(windowId)]` exists and returns it. */
export function ensureWindowState(tree: VirtualTreeState, windowId: number): VirtualTreeWindowState {
  const key = String(windowId);
  return (tree.windows[key] ??= {
    windowId, subgroups: {}, collapsedCategories: [], assignments: {}, updatedAt: new Date().toISOString(),
  });
}

/** Deletes subgroups in `winState.subgroups` with zero assigned tabs and returns the count removed. */
export function pruneEmptySubgroups(winState: VirtualTreeWindowState): number {
  const active = new Set<string>();
  for (const a of Object.values(winState.assignments)) if (a.subgroupId) active.add(a.subgroupId);
  let removed = 0;
  for (const subgroupId of Object.keys(winState.subgroups)) {
    if (!active.has(subgroupId)) { delete winState.subgroups[subgroupId]; removed += 1; }
  }
  if (removed > 0) winState.updatedAt = new Date().toISOString();
  return removed;
}

/** Runs an atomic read-modify-write cycle on `tmto:virtualTree` under the serialized lock. */
export async function mutateVirtualTree<T>(fn: (tree: VirtualTreeState) => T | Promise<T>): Promise<T> {
  return runLocked(enqueueTreeOp, 'tmto:virtualTree', async () => {
    const tree = await readVirtualTreeUnlocked();
    const result = await fn(tree);
    await writeVirtualTreeUnlocked(tree);
    return result;
  });
}

/** Marks a short-lived session flag so the next opened tab in `windowId` stays ungrouped/detached. */
export async function markExpectLooseTab(windowId: number): Promise<void> {
  await runLocked(enqueueLooseOp, 'tmto:looseTabWindow', () =>
    chrome.storage.session.set({
      [STORAGE_KEYS.session.looseTabWindow]: { windowId, expiresAt: Date.now() + LOOSE_TAB_GUARD_TTL_MS },
    }));
}

/** Consumes and clears the loose-tab flag if unexpired and matching `windowId` (also clears expired flags). */
export async function consumeExpectLooseTab(windowId: number): Promise<boolean> {
  return runLocked(enqueueLooseOp, 'tmto:looseTabWindow', async () => {
    const stored = await chrome.storage.session.get(STORAGE_KEYS.session.looseTabWindow);
    const raw = stored[STORAGE_KEYS.session.looseTabWindow];
    if (raw === undefined) return false;
    const valid = isPlainObject(raw) && typeof raw.windowId === 'number' && typeof raw.expiresAt === 'number';
    const expired = !valid || (raw.expiresAt as number) <= Date.now();
    if (expired || (raw as { windowId: number }).windowId === windowId) {
      await chrome.storage.session.remove(STORAGE_KEYS.session.looseTabWindow);
    }
    return !expired && (raw as { windowId: number }).windowId === windowId;
  });
}

/** Inherits category/subgroup from `openerTabId` unless skipped, loose-guarded, or detached. */
export async function recordOpenerInheritance(
  tab: { id?: number; windowId: number; openerTabId?: number; pinned?: boolean },
): Promise<VirtualTabAssignment | null> {
  if (!tab.id || tab.pinned) return null;
  const tabId = tab.id;
  const expectLoose = await consumeExpectLooseTab(tab.windowId);
  return runLocked(enqueueTreeOp, 'tmto:virtualTree', async () => {
    const tree = await readVirtualTreeUnlocked();
    if (expectLoose) {
      if (!tree.detachedTabIds.includes(tabId)) tree.detachedTabIds.push(tabId);
      await writeVirtualTreeUnlocked(tree);
      return null;
    }
    if (tree.detachedTabIds.includes(tabId) || !tab.openerTabId) return null;
    const opKey = String(tab.openerTabId);
    const parent = tree.windows[String(tab.windowId)]?.assignments[opKey]
      ?? Object.values(tree.windows).find((w) => w.assignments[opKey])?.assignments[opKey];
    if (!parent) return null;
    const targetWin = ensureWindowState(tree, tab.windowId);
    const subgroupId = parent.subgroupId && targetWin.subgroups[parent.subgroupId] ? parent.subgroupId : null;
    const nowIso = new Date().toISOString();
    const assignment: VirtualTabAssignment = {
      tabId, windowId: tab.windowId, categoryKey: parent.categoryKey, subgroupId, assignedBy: 'opener', updatedAt: nowIso,
    };
    targetWin.assignments[String(tabId)] = assignment;
    targetWin.updatedAt = nowIso;
    await writeVirtualTreeUnlocked(tree);
    return { ...assignment };
  });
}

/** Removes a tab's assignment (in `windowId` or all windows) and `detachedTabIds`, pruning empty subgroups. */
export async function removeTabFromTree(tabId: number, windowId?: number): Promise<void> {
  await runLocked(enqueueTreeOp, 'tmto:virtualTree', async () => {
    const tree = await readVirtualTreeUnlocked();
    let changed = false;
    const targets = windowId !== undefined
      ? (tree.windows[String(windowId)] ? [tree.windows[String(windowId)]!] : [])
      : Object.values(tree.windows);
    for (const win of targets) {
      if (win.assignments[String(tabId)]) {
        delete win.assignments[String(tabId)];
        pruneEmptySubgroups(win);
        win.updatedAt = new Date().toISOString();
        changed = true;
      }
    }
    const nextDetached = tree.detachedTabIds.filter((id) => id !== tabId);
    if (nextDetached.length !== tree.detachedTabIds.length) { tree.detachedTabIds = nextDetached; changed = true; }
    if (changed) await writeVirtualTreeUnlocked(tree);
  });
}

/** Toggles collapsed state for a category in `windowId` and returns the new collapsed boolean. */
export async function toggleCategoryCollapsed(windowId: number, categoryKey: string): Promise<boolean> {
  return mutateVirtualTree((tree) => {
    const win = ensureWindowState(tree, windowId);
    const idx = win.collapsedCategories.indexOf(categoryKey);
    win.updatedAt = new Date().toISOString();
    if (idx >= 0) { win.collapsedCategories.splice(idx, 1); return false; }
    win.collapsedCategories.push(categoryKey);
    return true;
  });
}

/** Toggles collapsed state for a subgroup in `windowId` and returns the new collapsed boolean. */
export async function toggleSubgroupCollapsed(windowId: number, subgroupId: string): Promise<boolean> {
  return mutateVirtualTree((tree) => {
    const win = ensureWindowState(tree, windowId);
    const sub = win.subgroups[subgroupId];
    if (!sub) return false;
    sub.collapsed = !sub.collapsed;
    win.updatedAt = new Date().toISOString();
    return sub.collapsed;
  });
}

/** Explicitly sets collapsed state for a category in `windowId`, skipping storage writes when unchanged. */
export async function setCategoryCollapsed(windowId: number, categoryKey: string, collapsed: boolean): Promise<boolean> {
  return runLocked(enqueueTreeOp, 'tmto:virtualTree', async () => {
    if (!categoryKey) return false;
    const tree = await readVirtualTreeUnlocked();
    const win = tree.windows[String(windowId)];
    const isCollapsed = win ? win.collapsedCategories.includes(categoryKey) : false;
    if (isCollapsed === collapsed) return collapsed;
    const targetWin = win ?? ensureWindowState(tree, windowId);
    if (collapsed) targetWin.collapsedCategories.push(categoryKey);
    else targetWin.collapsedCategories = targetWin.collapsedCategories.filter((k) => k !== categoryKey);
    targetWin.updatedAt = new Date().toISOString();
    await writeVirtualTreeUnlocked(tree);
    return collapsed;
  });
}

/** Explicitly sets collapsed state for a subgroup in `windowId`, skipping storage writes when unchanged or missing. */
export async function setSubgroupCollapsed(windowId: number, subgroupId: string, collapsed: boolean): Promise<boolean> {
  return runLocked(enqueueTreeOp, 'tmto:virtualTree', async () => {
    const tree = await readVirtualTreeUnlocked();
    const win = tree.windows[String(windowId)];
    const sub = win?.subgroups[subgroupId];
    if (!sub || sub.collapsed === collapsed) return sub ? sub.collapsed : false;
    sub.collapsed = collapsed;
    win.updatedAt = new Date().toISOString();
    await writeVirtualTreeUnlocked(tree);
    return sub.collapsed;
  });
}

/** Reconciles the virtual tree against live Chrome tabs, saving only if changes occurred. */
export async function reconcileTreeWithTabs(liveTabs: Array<{ id?: number; windowId: number }>): Promise<VirtualTreeState> {
  const liveTabWin = new Map<number, number>();
  const liveWins = new Set<number>();
  for (const t of liveTabs) {
    liveWins.add(t.windowId);
    if (typeof t.id === 'number') liveTabWin.set(t.id, t.windowId);
  }
  return runLocked(enqueueTreeOp, 'tmto:virtualTree', async () => {
    const tree = await readVirtualTreeUnlocked();
    let changed = false;
    for (const [winKey, win] of Object.entries(tree.windows)) {
      let winChanged = false;
      for (const [tabKey, a] of Object.entries(win.assignments)) {
        if (liveTabWin.get(a.tabId) !== win.windowId) { delete win.assignments[tabKey]; winChanged = true; }
      }
      if (pruneEmptySubgroups(win) > 0) winChanged = true;
      if (winChanged) { win.updatedAt = new Date().toISOString(); changed = true; }
      if (!liveWins.has(win.windowId) && !Object.keys(win.assignments).length && !Object.keys(win.subgroups).length) {
        delete tree.windows[winKey]; changed = true;
      }
    }
    return changed ? writeVirtualTreeUnlocked(tree) : tree;
  });
}

/** Deterministic comparator for sorting subgroups by explicit `sortOrder`, then `createdAt`, then `title`. */
export function compareSubgroups(a: VirtualSubgroup, b: VirtualSubgroup): number {
  const oa = typeof a.sortOrder === 'number' && Number.isFinite(a.sortOrder) ? a.sortOrder : Number.MAX_SAFE_INTEGER;
  const ob = typeof b.sortOrder === 'number' && Number.isFinite(b.sortOrder) ? b.sortOrder : Number.MAX_SAFE_INTEGER;
  return oa - ob || a.createdAt.localeCompare(b.createdAt) || a.title.localeCompare(b.title);
}

/** Computes contiguous movable `tabId` strip order (excluding pinned and `protectedIds`): ungrouped first, then categories & subgroups. */
export function computeContiguousTabOrder(
  liveTabs: Array<{ id?: number; pinned?: boolean; index: number }>,
  winState: VirtualTreeWindowState | undefined,
  categoryOrder: readonly string[],
  protectedIds?: ReadonlySet<number>,
): number[] {
  const unpinned = liveTabs
    .filter((t): t is { id: number; pinned?: boolean; index: number } =>
      typeof t.id === 'number' && !t.pinned && !protectedIds?.has(t.id))
    .sort((a, b) => a.index - b.index);
  if (!winState) return unpinned.map((t) => t.id);
  const ungrouped: number[] = [];
  const buckets = new Map<string, { direct: number[]; bySub: Map<string, number[]> }>();
  for (const tab of unpinned) {
    const a = winState.assignments[String(tab.id)];
    if (!a) { ungrouped.push(tab.id); continue; }
    let b = buckets.get(a.categoryKey);
    if (!b) { b = { direct: [], bySub: new Map() }; buckets.set(a.categoryKey, b); }
    const subId = a.subgroupId && winState.subgroups[a.subgroupId] ? a.subgroupId : null;
    if (!subId) b.direct.push(tab.id);
    else b.bySub.set(subId, [...(b.bySub.get(subId) ?? []), tab.id]);
  }
  const seen = new Set(categoryOrder);
  const orderedCats = [...seen, ...Array.from(buckets.keys()).filter((k) => !seen.has(k)).sort((a, b) => a.localeCompare(b))];
  const result: number[] = [...ungrouped];
  for (const catKey of orderedCats) {
    const b = buckets.get(catKey);
    if (!b) continue;
    result.push(...b.direct);
    const subIds = Array.from(b.bySub.keys()).sort((x, y) =>
      compareSubgroups(winState.subgroups[x]!, winState.subgroups[y]!));
    for (const subId of subIds) result.push(...(b.bySub.get(subId) ?? []));
  }
  return result;
}

/** Normalizes a subgroup title by stripping an optional `"${parentLabel} - "` prefix and enforcing bounds. */
export function normalizeSubgroupTitle(raw: string, parentLabel?: string): string {
  let cleaned = raw.trim().replace(/\s+/g, ' ');
  const label = parentLabel?.trim().replace(/\s+/g, ' ') ?? '';
  if (label && cleaned.toLowerCase().startsWith(`${label.toLowerCase()} - `)) cleaned = cleaned.slice(label.length + 3).trim();
  if (cleaned.length > GROUP_TITLE_MAX_LEN) cleaned = cleaned.slice(0, GROUP_TITLE_MAX_LEN).trim();
  return cleaned.length >= GROUP_TITLE_MIN_LEN ? cleaned : '';
}

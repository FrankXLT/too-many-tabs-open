/**
 * Wave 7 state persistence, category scope updates, hierarchy preference clamping,
 * subcategory split promotion, and Side Panel Wave 7 snapshot aggregation.
 */

import { BOOKMARK_BACKUPS_ROOT_NAME, BOOKMARK_SAVED_ROOT_NAME, SCHEMA_VERSION, STORAGE_KEYS, WAVE7_HIERARCHY } from '../config/constants';
import { evaluateCategorySplits, makePersistenceKey, type SplitCategoryCandidate, type SplitSliceCandidate } from '../grouping/categorySplitAdvisor';
import { isAuthSink, isChameleonHub, isNeutralLaunchpad } from '../grouping/chameleonHubs';
import { inferSubgroupLens, normalizeSubgroupBounds, normalizeSubgroupToken } from '../grouping/hierarchyPolicy';
import type { VirtualTreeState } from '../models/treeTypes';
import type { CategoryEntry, CategorySplitSuggestion, HierarchyPrefs, Preferences, SubcategoryPersistenceEntry, TabGroupColor, TaxonomyEnvelope, Wave7PanelSnapshot, Wave7StateEnvelope } from '../models/types';
import { normalizeRuleDomain, pinDomainRule, readCustomHubsSafe } from './domainRuleStore';
import { isPlainObject } from './envelope';
import { isValidFolderColorPathKey } from './folderColorStore';
import { generateUuid, getPreferences, getTaxonomy, mutatePreferences, mutateTaxonomy } from './localStore';
import { applyCategoryScopePatch, filterCategoriesByScope, isTabCategoryEnabled, migrateTaxonomyForWave7, nextUnusedTabGroupColor, normalizeWave7Prefs, resolveCategoryKeyAlias, slugifyCategoryKey } from './taxonomyMigration';
import { getVirtualTree, mutateVirtualTree, pruneEmptySubgroups } from './virtualTreeStore';

const WAVE7_SESSION_ID_KEY = 'tmto:wave7SessionId';
const PERSISTENCE_STALE_MS = 60 * 24 * 60 * 60 * 1000;
const PERSISTENCE_MAX_ENTRIES = 200;
const PROTECTED_FOLDER_KEYS_MAX = 200;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
let fallbackSessionId: string | null = null;

function createLockedRunner(lockName: string) {
  let tail: Promise<void> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = tail;
    let release!: () => void;
    tail = new Promise<void>((r) => { release = r; });
    return prev.then(async () => {
      try { return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function' ? await navigator.locks.request(lockName, fn) : await fn(); }
      finally { release(); }
    });
  };
}

const runStateOp = createLockedRunner(STORAGE_KEYS.local.wave7State);
const runSessionOp = createLockedRunner(WAVE7_SESSION_ID_KEY);
const appendUniqueTail = (list: string[], nextVal: string, limit: number): string[] => [...list.filter((v) => v !== nextVal), nextVal].slice(-limit);
const cleanStrings = (raw: unknown, limit: number, filter?: (s: string) => boolean): string[] =>
  Array.isArray(raw) ? raw.reduce<string[]>((acc, s) => (typeof s === 'string' && s.trim() && (!filter || filter(s)) ? appendUniqueTail(acc, s, limit) : acc), []) : [];

const normalizeProtectedFolderKey = (raw: unknown): string | null =>
  typeof raw === 'string' && isValidFolderColorPathKey(raw.trim()) ? raw.trim() : null;
const cleanProtectedFolderKeys = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.reduce<string[]>((acc, k) => {
    const key = normalizeProtectedFolderKey(k);
    return key ? appendUniqueTail(acc, key, PROTECTED_FOLDER_KEYS_MAX) : acc;
  }, []) : [];

function parseWave7State(raw: unknown): Wave7StateEnvelope {
  const base: Record<string, unknown> = {};
  if (isPlainObject(raw)) for (const [k, v] of Object.entries(raw)) if (!FORBIDDEN_KEYS.has(k)) base[k] = v;
  const persistence: Record<string, SubcategoryPersistenceEntry> = {};
  if (isPlainObject(base.persistence)) {
    for (const [k, v] of Object.entries(base.persistence)) {
      if (!FORBIDDEN_KEYS.has(k) && isPlainObject(v)) persistence[k] = {
        sessionIds: cleanStrings(v.sessionIds, 10), dayKeys: cleanStrings(v.dayKeys, 14, (d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
        lastCount: typeof v.lastCount === 'number' && Number.isFinite(v.lastCount) ? Math.max(0, Math.round(v.lastCount)) : 0,
        lastSeenAt: typeof v.lastSeenAt === 'number' && Number.isFinite(v.lastSeenAt) ? v.lastSeenAt : 0,
      };
    }
  }
  const next: Wave7StateEnvelope = {
    ...base, schemaVersion: SCHEMA_VERSION, persistence, dismissedSplitIds: cleanStrings(base.dismissedSplitIds, 100),
  };
  if (Array.isArray(base.keptSubgroupIds)) next.keptSubgroupIds = cleanStrings(base.keptSubgroupIds, 100);
  else delete next.keptSubgroupIds;
  if (Array.isArray(base.protectedFolderKeys)) next.protectedFolderKeys = cleanProtectedFolderKeys(base.protectedFolderKeys);
  else delete next.protectedFolderKeys;
  return next;
}

const mutateWave7State = (fn: (current: Wave7StateEnvelope) => Wave7StateEnvelope): Promise<Wave7StateEnvelope> =>
  runStateOp(async () => {
    const next = fn(await getWave7State());
    await chrome.storage.local.set({ [STORAGE_KEYS.local.wave7State]: next });
    return next;
  });

/** Returns or persists the current browser session boot ID in `chrome.storage.session`. */
export async function ensureWave7SessionId(): Promise<string> {
  return runSessionOp(async () => {
    const sessionApi = typeof chrome !== 'undefined' ? chrome.storage?.session : undefined;
    if (sessionApi?.get && sessionApi?.set) {
      try {
        const existing = (await sessionApi.get(WAVE7_SESSION_ID_KEY))?.[WAVE7_SESSION_ID_KEY];
        if (typeof existing === 'string' && existing.trim()) return existing.trim();
        const created = generateUuid();
        await sessionApi.set({ [WAVE7_SESSION_ID_KEY]: created });
        return created;
      } catch { /* Fallback to in-memory session ID when session storage is unavailable. */ }
    }
    return (fallbackSessionId ??= generateUuid());
  });
}

/** Reads `tmto:wave7State` (`schemaVersion: 1`), preserving unknown fields verbatim. */
export async function getWave7State(): Promise<Wave7StateEnvelope> {
  return parseWave7State((await chrome.storage.local.get(STORAGE_KEYS.local.wave7State))[STORAGE_KEYS.local.wave7State]);
}

/** Records unique session/day observations per `categoryKey::normalizedLabel`, pruning stale/excess entries. */
export async function recordSubcategoryObservations(
  observations: Array<{ categoryKey: string; subcategoryLabel: string; itemCount: number }>,
  nowMs: number = Date.now(), explicitSessionId?: string,
): Promise<Wave7StateEnvelope> {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const sessionId = explicitSessionId?.trim() || (await ensureWave7SessionId());
  const dayKey = new Date(now).toISOString().slice(0, 10);
  return mutateWave7State((current) => {
    const nextMap: Record<string, SubcategoryPersistenceEntry> = { ...current.persistence };
    for (const obs of observations) {
      const catKey = resolveCategoryKeyAlias(obs.categoryKey);
      if (!catKey || !normalizeSubgroupToken(obs.subcategoryLabel)) continue;
      const key = makePersistenceKey(catKey, obs.subcategoryLabel);
      const prev = nextMap[key];
      nextMap[key] = {
        sessionIds: appendUniqueTail(prev?.sessionIds ?? [], sessionId, 10),
        dayKeys: appendUniqueTail(prev?.dayKeys ?? [], dayKey, 14),
        lastCount: Math.max(0, Math.round(obs.itemCount)), lastSeenAt: now,
      };
    }
    const kept = Object.entries(nextMap)
      .filter(([, entry]) => now - entry.lastSeenAt <= PERSISTENCE_STALE_MS)
      .sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt || a[0].localeCompare(b[0]))
      .slice(0, PERSISTENCE_MAX_ENTRIES);
    return { ...current, persistence: Object.fromEntries(kept) };
  });
}

/** Adds `splitId` to `dismissedSplitIds` (and `keptSubgroupIds` when `keepAsSubgroup` is true). */
export const dismissSplitSuggestion = (splitId: string, keepAsSubgroup?: boolean): Promise<Wave7StateEnvelope> => {
  const trimmed = splitId.trim();
  if (!trimmed) return getWave7State();
  return mutateWave7State((c) => {
    const dismissedSplitIds = appendUniqueTail(c.dismissedSplitIds, trimmed, 100);
    if (!keepAsSubgroup) return { ...c, dismissedSplitIds };
    const existingKept = Array.isArray(c.keptSubgroupIds) ? cleanStrings(c.keptSubgroupIds, 100) : [];
    return { ...c, dismissedSplitIds, keptSubgroupIds: appendUniqueTail(existingKept, trimmed, 100) };
  });
};

/** Returns the normalized list of protected bookmark folder keys from `tmto:wave7State`. */
export async function getProtectedFolderKeys(): Promise<string[]> {
  return [...((await getWave7State()).protectedFolderKeys ?? [])];
}

/** Adds or removes `pathKey` in `tmto:wave7State.protectedFolderKeys` under the Wave 7 state lock. */
export async function toggleProtectedFolderKey(pathKey: string, isProtected: boolean): Promise<string[]> {
  const normalized = normalizeProtectedFolderKey(pathKey);
  if (!normalized) throw new Error('Invalid protected folder pathKey.');
  return runStateOp(async () => {
    const current = await getWave7State();
    const existing = current.protectedFolderKeys ?? [];
    if (existing.includes(normalized) === isProtected) return [...existing];
    const nextKeys = isProtected ? appendUniqueTail(existing, normalized, PROTECTED_FOLDER_KEYS_MAX) : existing.filter((k) => k !== normalized);
    await chrome.storage.local.set({ [STORAGE_KEYS.local.wave7State]: { ...current, protectedFolderKeys: nextKeys } });
    return [...nextKeys];
  });
}

/** Updates a category's tab/bookmark surface scopes in `tmto:taxonomy` via alias resolution. */
export async function updateCategoryScopes(categoryKey: string, appliesToTabs: boolean, appliesToBookmarks: boolean): Promise<TaxonomyEnvelope> {
  const canonicalKey = resolveCategoryKeyAlias(categoryKey).toLowerCase();
  return mutateTaxonomy((current) => {
    const migrated = migrateTaxonomyForWave7(current).taxonomy;
    const liveTabCount = migrated.categories.filter(isTabCategoryEnabled).length;
    let found = false;
    const categories = migrated.categories.map((cat) => {
      if (resolveCategoryKeyAlias(cat.categoryKey).toLowerCase() !== canonicalKey) return cat;
      found = true;
      if (appliesToTabs && !isTabCategoryEnabled(cat) && liveTabCount >= WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) {
        throw new Error(`Live Tabs category cap (${WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP}) reached. Turn off Live Tabs on another category first, or keep this one Bookmarks-only.`);
      }
      return applyCategoryScopePatch(cat, appliesToTabs, appliesToBookmarks);
    });
    if (!found) throw new Error(`Unknown taxonomy category "${categoryKey}".`);
    return { ...migrated, categories };
  });
}

const toHierarchyPrefs = (prefs: Preferences): HierarchyPrefs => {
  const n = normalizeWave7Prefs(prefs);
  const bounds = normalizeSubgroupBounds(n.minSubgroupItems, n.softMaxSubgroupItems);
  return {
    liveTabsMaxDepth: n.liveTabsMaxDepth ?? WAVE7_HIERARCHY.DEFAULT_LIVE_MAX_DEPTH,
    minSubgroupItems: bounds.minSubgroupItems,
    softMaxSubgroupItems: bounds.softMaxSubgroupItems,
    bookmarksMaxDepth: n.bookmarksMaxDepth ?? WAVE7_HIERARCHY.DEFAULT_BOOKMARKS_MAX_DEPTH,
  };
};

async function readHierarchyPrefs(): Promise<HierarchyPrefs> {
  const prefs = await getPreferences();
  const raw = (await chrome.storage.local.get(STORAGE_KEYS.local.preferences))[STORAGE_KEYS.local.preferences];
  return toHierarchyPrefs(isPlainObject(raw) ? {
    ...prefs,
    liveTabsMaxDepth: prefs.liveTabsMaxDepth ?? (raw.liveTabsMaxDepth as Preferences['liveTabsMaxDepth']),
    minSubgroupItems: prefs.minSubgroupItems ?? (raw.minSubgroupItems as Preferences['minSubgroupItems']),
    softMaxSubgroupItems: prefs.softMaxSubgroupItems ?? (raw.softMaxSubgroupItems as Preferences['softMaxSubgroupItems']),
    bookmarksMaxDepth: prefs.bookmarksMaxDepth ?? (raw.bookmarksMaxDepth as Preferences['bookmarksMaxDepth']),
  } : prefs);
}

/** Clamps and persists Wave 7 hierarchy depth and subgroup threshold preferences. */
export async function updateHierarchyPrefs(patch: Partial<HierarchyPrefs>): Promise<HierarchyPrefs> {
  const safePatch: Partial<HierarchyPrefs> = {};
  if (isPlainObject(patch)) {
    for (const [k, v] of Object.entries(patch)) {
      if (!FORBIDDEN_KEYS.has(k) && v !== undefined && (k === 'liveTabsMaxDepth' || k === 'minSubgroupItems' || k === 'softMaxSubgroupItems' || k === 'bookmarksMaxDepth')) {
        (safePatch as Record<string, unknown>)[k] = v;
      }
    }
  }
  const saved = await mutatePreferences((current) => {
    const cur = toHierarchyPrefs(current);
    const bounds = normalizeSubgroupBounds(
      safePatch.minSubgroupItems ?? cur.minSubgroupItems,
      safePatch.softMaxSubgroupItems ?? cur.softMaxSubgroupItems,
    );
    const clamped = toHierarchyPrefs({
      ...current,
      ...safePatch,
      minSubgroupItems: bounds.minSubgroupItems,
      softMaxSubgroupItems: bounds.softMaxSubgroupItems,
    });
    return { ...current, ...clamped };
  });
  return toHierarchyPrefs(saved);
}

const TMTO_EXCLUDED_SUBTREES = new Set([BOOKMARK_SAVED_ROOT_NAME.toLowerCase(), BOOKMARK_BACKUPS_ROOT_NAME.toLowerCase()]);
const SKIPPED_BOOKMARK_CONTAINERS = new Set(['bookmarks bar', 'other bookmarks', 'mobile bookmarks']);

function normalizePromotedKey(s: CategorySplitSuggestion): string {
  const rawProposed = s.proposedCategoryKey.trim().toLowerCase();
  if (FORBIDDEN_KEYS.has(rawProposed) || FORBIDDEN_KEYS.has(s.parentCategoryKey.trim().toLowerCase())) {
    throw new Error('Invalid category key.');
  }
  const slugged = slugifyCategoryKey(rawProposed || s.subcategoryLabel, new Set());
  const canonical = resolveCategoryKeyAlias(slugged).toLowerCase();
  if (FORBIDDEN_KEYS.has(canonical)) throw new Error('Invalid category key.');
  return canonical;
}

function buildPromotedCategory(
  migrated: TaxonomyEnvelope, s: CategorySplitSuggestion, categoryKey: string, safeDomains: string[],
): { entry: CategoryEntry; appliesToTabs: boolean } {
  if (migrated.categories.length >= WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES) {
    throw new Error(`Maximum taxonomy categories (${WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES}) reached.`);
  }
  let { appliesToTabs, appliesToBookmarks } = s;
  if (appliesToTabs && filterCategoriesByScope(migrated.categories, 'tabs').length >= WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP) {
    if (s.surface === 'tabs' || !appliesToBookmarks) throw new Error(`Live Tabs category cap (${WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP}) reached.`);
    appliesToTabs = false;
    appliesToBookmarks = true;
  }
  if (!appliesToTabs && !appliesToBookmarks) appliesToBookmarks = true;
  const label = s.subcategoryLabel.trim() || categoryKey;
  return {
    appliesToTabs,
    entry: {
      categoryKey, label, enabled: true, description: `Promoted from ${s.parentCategoryLabel} (${label}).`,
      excludeHints: [], color: nextUnusedTabGroupColor(migrated.categories),
      bookmarkFolderPath: `Other Bookmarks/${BOOKMARK_SAVED_ROOT_NAME}/${label}`,
      matchDomains: safeDomains,
      keywords: [label.toLowerCase()], lastActiveAt: new Date().toISOString(), appliesToTabs, appliesToBookmarks,
    },
  };
}

function migrateTabsToCategory(
  tree: VirtualTreeState, targetTabIds: Set<number>, categoryKey: string, parentCategoryKey: string,
): number {
  const expectedParent = resolveCategoryKeyAlias(parentCategoryKey).toLowerCase();
  let count = 0;
  const nowIso = new Date().toISOString();
  for (const win of Object.values(tree.windows)) {
    let winChanged = false;
    for (const tabId of targetTabIds) {
      const existing = win.assignments[String(tabId)];
      if (!existing || resolveCategoryKeyAlias(existing.categoryKey).toLowerCase() !== expectedParent) continue;
      win.assignments[String(tabId)] = { ...existing, categoryKey, subgroupId: null, assignedBy: 'user', updatedAt: nowIso };
      count += 1;
      winChanged = true;
    }
    if (winChanged) { pruneEmptySubgroups(win); win.updatedAt = nowIso; }
  }
  return count;
}

/** Promotes a Stage 2 subcategory split into a standing category, pinning safe domains and migrating parent-matched tabs. */
export async function promoteCategorySplit(
  suggestion: CategorySplitSuggestion,
): Promise<{ categoryKey: string; color: TabGroupColor; migratedTabs: number; migratedRules: number; alreadyPromoted?: boolean }> {
  const canonicalKey = normalizePromotedKey(suggestion);
  const normalizedLabel = suggestion.subcategoryLabel.trim().toLowerCase();
  const findExisting = (cats: readonly CategoryEntry[]): CategoryEntry | undefined =>
    cats.find((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === canonicalKey || (normalizedLabel.length > 0 && c.label.trim().toLowerCase() === normalizedLabel));

  const state = await getWave7State();
  if (state.dismissedSplitIds.includes(suggestion.id)) {
    const existing = findExisting(migrateTaxonomyForWave7(await getTaxonomy()).taxonomy.categories);
    return { categoryKey: existing?.categoryKey ?? canonicalKey, color: existing?.color ?? suggestion.proposedColor, migratedTabs: 0, migratedRules: 0, alreadyPromoted: true };
  }

  const hubs = await readCustomHubsSafe();
  const safeDomains = Array.from(new Set(
    suggestion.matchingDomains.map((d) => normalizeRuleDomain(d) ?? d.trim().toLowerCase())
      .filter((d) => Boolean(d) && !isChameleonHub(d, hubs) && !isNeutralLaunchpad(d) && !isAuthSink(d)),
  ));

  let createdKey = canonicalKey, createdColor: TabGroupColor = suggestion.proposedColor, finalAppliesToTabs = suggestion.appliesToTabs;
  let existingMatch: CategoryEntry | undefined;
  const updatedTaxonomy = await mutateTaxonomy((current) => {
    const migrated = migrateTaxonomyForWave7(current).taxonomy;
    existingMatch = findExisting(migrated.categories);
    if (existingMatch) {
      createdKey = existingMatch.categoryKey;
      createdColor = existingMatch.color;
      return current;
    }
    const built = buildPromotedCategory(migrated, suggestion, canonicalKey, safeDomains);
    createdKey = built.entry.categoryKey;
    createdColor = built.entry.color;
    finalAppliesToTabs = built.appliesToTabs;
    return { ...migrated, categories: [...migrated.categories, built.entry] };
  });
  if (existingMatch) {
    return { categoryKey: createdKey, color: createdColor, migratedTabs: 0, migratedRules: 0, alreadyPromoted: true };
  }

  let migratedRules = 0;
  for (const domain of safeDomains) {
    try { if ((await pinDomainRule(domain, createdKey, updatedTaxonomy)).ok) migratedRules += 1; } catch { /* ignore invalid/capped */ }
  }
  const targetTabIds = new Set(suggestion.matchingTabIds ?? []);
  const migratedTabs = targetTabIds.size > 0 && finalAppliesToTabs
    ? await mutateVirtualTree((t) => migrateTabsToCategory(t, targetTabIds, createdKey, suggestion.parentCategoryKey))
    : 0;
  await dismissSplitSuggestion(suggestion.id);
  return { categoryKey: createdKey, color: createdColor, migratedTabs, migratedRules };
}

async function readSafeBookmarkFolderNames(): Promise<Set<string>> {
  const names = new Set<string>();
  try {
    const stack = typeof chrome !== 'undefined' && typeof chrome.bookmarks?.getTree === 'function' ? [...(await chrome.bookmarks.getTree())] : [];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.url) continue;
      const title = node.title?.trim() ?? '';
      const norm = title.toLowerCase();
      if (TMTO_EXCLUDED_SUBTREES.has(norm)) continue;
      if (title && !SKIPPED_BOOKMARK_CONTAINERS.has(norm)) names.add(title);
      if (node.children?.length) stack.push(...node.children);
    }
  } catch { /* best-effort corroboration */ }
  return names;
}

function collectLiveSplitCandidates(tree: VirtualTreeState, tabCats: CategoryEntry[], liveTabs: chrome.tabs.Tab[]) {
  const labelByKey = new Map(tabCats.map((c) => [resolveCategoryKeyAlias(c.categoryKey), c.label]));
  const domainByTabId = new Map<number, string>();
  for (const t of liveTabs) {
    const d = typeof t.id === 'number' && t.url ? normalizeRuleDomain(t.url) : null;
    if (d && typeof t.id === 'number') domainByTabId.set(t.id, d);
  }
  const catBuckets = new Map<string, { itemCount: number; slices: Map<string, SplitSliceCandidate> }>();
  let totalAssigned = 0;
  for (const win of Object.values(tree.windows)) {
    for (const a of Object.values(win.assignments)) {
      const catKey = resolveCategoryKeyAlias(a.categoryKey);
      if (!labelByKey.has(catKey)) continue;
      totalAssigned += 1;
      const bucket = catBuckets.get(catKey) ?? { itemCount: 0, slices: new Map() };
      catBuckets.set(catKey, bucket);
      bucket.itemCount += 1;
      const subgroup = a.subgroupId ? win.subgroups[a.subgroupId] : undefined;
      const token = subgroup ? normalizeSubgroupToken(subgroup.title) : '';
      if (!subgroup || !token) continue;
      const slice = bucket.slices.get(token) ?? { label: subgroup.title, lens: 'subcategory', itemCount: 0, domains: [], tabIds: [] };
      bucket.slices.set(token, slice);
      slice.itemCount += 1;
      slice.tabIds!.push(a.tabId);
      const domain = domainByTabId.get(a.tabId);
      if (domain && !slice.domains.includes(domain)) slice.domains.push(domain);
      slice.lens = inferSubgroupLens({ surface: 'tabs', label: slice.label, domains: slice.domains });
    }
  }
  const categories: SplitCategoryCandidate[] = Array.from(catBuckets.entries()).map(([k, b]) => ({
    categoryKey: k, categoryLabel: labelByKey.get(k) ?? k, itemCount: b.itemCount, slices: Array.from(b.slices.values()),
  }));
  return { categories, totalAssigned };
}

/** Computes the current Wave 7 UI snapshot including Live Tabs Stage 2 split suggestions. */
export async function getWave7PanelSnapshot(): Promise<Wave7PanelSnapshot> {
  const safeTabs = async () => { try { return typeof chrome !== 'undefined' && typeof chrome.tabs?.query === 'function' ? await chrome.tabs.query({}) : []; } catch { return []; } };
  const [hierarchyPrefs, rawTax, state, tree, liveTabs, bookmarkFolderNames] = await Promise.all([
    readHierarchyPrefs(), getTaxonomy(), getWave7State(), getVirtualTree(), safeTabs(), readSafeBookmarkFolderNames(),
  ]);
  const taxonomy = migrateTaxonomyForWave7(rawTax).taxonomy;
  const tabCats = filterCategoriesByScope(taxonomy.categories, 'tabs');
  const { categories, totalAssigned } = collectLiveSplitCandidates(tree, tabCats, liveTabs);
  const splitSuggestions = evaluateCategorySplits({
    surface: 'tabs', totalEligibleItems: Math.max(liveTabs.length, totalAssigned), categories,
    activeTabsCategoryCount: tabCats.length, totalTaxonomyCategoryCount: taxonomy.categories.length,
    existingColors: taxonomy.categories.map((c) => c.color),
    existingKeys: new Set(taxonomy.categories.map((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase())),
    persistenceBySliceKey: state.persistence, bookmarkFolderNames, dismissedSplitIds: new Set(state.dismissedSplitIds),
  });
  return {
    hierarchyPrefs,
    splitSuggestions,
    liveTabsCategoryCount: tabCats.length,
    liveTabsCategoryCap: WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP,
    activeTabCount: liveTabs.length > 0 ? liveTabs.length : totalAssigned,
    protectedFolderKeys: state.protectedFolderKeys ? [...state.protectedFolderKeys] : [],
  };
}

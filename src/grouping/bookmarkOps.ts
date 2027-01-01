import { BOOKMARK_FOLDER_OPEN_MAX, GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN } from '../config/constants';
import type {
  CategoryEntry, DomainRule, ExternalLinkDropResult, OpenBookmarksResult, ProtectedConfig,
  SavedBundleUndoBackup, TaxonomyEnvelope, UndoTabRecord, VirtualSubgroup, VirtualTabAssignment, VirtualTreeWindowState,
} from '../models/types';
import type { AiEngineSource } from '../models/wave8Types';
import { consumeBookmarkItems, getBundleByFolderId, parseSavedBundleMeta } from '../bookmarks/bookmarkStore';
import { getBookmarkFolderItems, getSingleBookmarkItem } from '../bookmarks/bookmarkTree';
import { listDomainRules, matchDomainRuleSync } from '../storage/domainRuleStore';
import {
  acquireMutationLock, generateUuid, getPreferences, getProvenance, getTaxonomy,
  popUndoSnapshot, pushUndoSnapshot, releaseMutationLock,
} from '../storage/localStore';
import { scheduleDeviceSync } from '../storage/syncStore';
import { filterCategoriesByScope, getScopedCategoryKeys, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import {
  cloneVirtualTree, ensureWindowState, getVirtualTree, markExpectLooseTab,
  mutateVirtualTree, normalizeSubgroupTitle, pruneEmptySubgroups,
} from '../storage/virtualTreeStore';
import { extractUrlSignals } from '../utils/urlUtils';
import { matchTabToCategory } from './domainMatcher';
import { parseHttpUrl } from './messageValidators';
import { organizeWithPipeline } from './organizePipeline';
import { sortWindowTabsContiguously } from './reorderOps';

const LOCK_BUSY_MSG = 'Another tab operation is already in progress. Try again in a moment.';

const findCategoryLabel = (categories: readonly CategoryEntry[], key: string): string | undefined => {
  const canonical = resolveCategoryKeyAlias(key).toLowerCase();
  return categories.find((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === canonical)?.label;
};

const toUndoRecords = (tabs: readonly chrome.tabs.Tab[]): UndoTabRecord[] =>
  tabs.filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number')
    .map((t) => ({ windowId: t.windowId, tabId: t.id, index: t.index, groupId: typeof t.groupId === 'number' ? t.groupId : -1, title: null, color: null, collapsed: false }));

async function withLockOrThrow<T>(fn: () => Promise<T>): Promise<T> {
  const token = await acquireMutationLock();
  if (!token) throw new Error(LOCK_BUSY_MSG);
  try { return await fn(); } finally { await releaseMutationLock(token); }
}

const wakeCategory = (win: VirtualTreeWindowState, categoryKey: string): void => {
  win.collapsedCategories = win.collapsedCategories.filter((key) => key !== categoryKey);
};

function resolveSubgroupTitle(rawTitle: string, parentLabel?: string): string {
  const normalized = normalizeSubgroupTitle(rawTitle, parentLabel);
  if (normalized.length >= GROUP_TITLE_MIN_LEN) return normalized;
  const fallback = rawTitle.trim().replace(/\s+/g, ' ').slice(0, GROUP_TITLE_MAX_LEN).trim();
  return fallback.length >= GROUP_TITLE_MIN_LEN ? fallback : 'Bookmarks';
}

function findOrCreateSubgroup(win: VirtualTreeWindowState, categoryKey: string, title: string, nowIso: string): VirtualSubgroup {
  const existing = Object.values(win.subgroups).find((s) => s.parentCategoryKey === categoryKey && s.title.toLowerCase() === title.toLowerCase());
  if (existing) { existing.collapsed = false; return existing; }
  const subgroupId = generateUuid();
  const created: VirtualSubgroup = { subgroupId, parentCategoryKey: categoryKey, title, collapsed: false, createdAt: nowIso, origin: 'bookmark' };
  win.subgroups[subgroupId] = created;
  return created;
}

function prepareBookmarkBatch<T extends { title: string; url: string }>(
  items: readonly T[], initialSkipped = 0,
): { validItems: T[]; itemsToOpen: T[]; capped: boolean; skippedCount: number } {
  const validItems: T[] = [];
  let skippedCount = initialSkipped;
  for (const item of items) {
    const validUrl = parseHttpUrl(item.url);
    if (!validUrl) { skippedCount += 1; continue; }
    validItems.push({ ...item, url: validUrl });
  }
  return { validItems, itemsToOpen: validItems.slice(0, BOOKMARK_FOLDER_OPEN_MAX), capped: validItems.length > BOOKMARK_FOLDER_OPEN_MAX, skippedCount };
}

async function createBookmarkTabs<T extends { url: string }>(
  items: readonly T[], windowId: number, active: boolean,
): Promise<Array<{ item: T; tabId: number }>> {
  const opened: Array<{ item: T; tabId: number }> = [];
  for (const item of items) {
    try {
      const tab = await chrome.tabs.create({ windowId, url: item.url, active });
      if (typeof tab.id === 'number') opened.push({ item, tabId: tab.id });
    } catch { /* skip failed tab creation */ }
  }
  return opened;
}

function buildCapMessage(openedCount: number, capped: boolean, skippedCount: number): string | undefined {
  const parts: string[] = [];
  if (capped) parts.push(`Opened first ${openedCount} bookmarks (capped at ${BOOKMARK_FOLDER_OPEN_MAX}).`);
  if (skippedCount > 0) parts.push(`Skipped ${skippedCount} non-http(s) item(s).`);
  return parts.length > 0 ? parts.join(' ') : undefined;
}

function matchPinnedCategory(url: string, domainRules: readonly DomainRule[], enabledKeys: ReadonlySet<string>): string | null {
  const match = matchDomainRuleSync(url, domainRules.filter((r) => r.pinned), enabledKeys);
  return match?.confidence === 'pinned' ? match.rule.categoryKey : null;
}

async function capturePreOpenState(windowId: number) {
  const [taxonomy, domainRules, prevTreeRaw, previousProvenance, preTabs] = await Promise.all([
    getTaxonomy(), listDomainRules(), getVirtualTree(), getProvenance(), chrome.tabs.query({ windowId }),
  ]);
  return {
    taxonomy,
    domainRules,
    enabledKeys: getScopedCategoryKeys(taxonomy, 'tabs'),
    prevTree: cloneVirtualTree(prevTreeRaw),
    previousProvenance,
    preUndoTabs: toUndoRecords(preTabs),
  };
}

async function assignTabsAndSortWindow(params: {
  windowId: number; tabIds: readonly number[]; categoryKey: string; subgroupTitle?: string | null;
  explicitSubgroupId?: string | null; assignedBy: VirtualTabAssignment['assignedBy'];
  categoryOrder: readonly string[]; protectedTabs: ProtectedConfig; parentLabel?: string;
}): Promise<{ subgroupId: string | null; subgroupTitle: string | null }> {
  const nowIso = new Date().toISOString();
  let resolvedSubId: string | null = null;
  let resolvedSubTitle: string | null = null;
  const tabIdSet = new Set(params.tabIds);

  const savedTree = await mutateVirtualTree((tree) => {
    const win = ensureWindowState(tree, params.windowId);
    wakeCategory(win, params.categoryKey);
    tree.detachedTabIds = tree.detachedTabIds.filter((id) => !tabIdSet.has(id));
    if (params.explicitSubgroupId) {
      const sub = win.subgroups[params.explicitSubgroupId];
      if (sub && sub.parentCategoryKey === params.categoryKey) { sub.collapsed = false; resolvedSubId = sub.subgroupId; resolvedSubTitle = sub.title; }
    } else if (params.subgroupTitle && params.subgroupTitle.trim().length > 0) {
      const sub = findOrCreateSubgroup(win, params.categoryKey, resolveSubgroupTitle(params.subgroupTitle, params.parentLabel), nowIso);
      resolvedSubId = sub.subgroupId;
      resolvedSubTitle = sub.title;
    }
    for (const tabId of params.tabIds) {
      win.assignments[String(tabId)] = { tabId, windowId: params.windowId, categoryKey: params.categoryKey, subgroupId: resolvedSubId, assignedBy: params.assignedBy, updatedAt: nowIso };
    }
    win.updatedAt = nowIso;
    return cloneVirtualTree(tree);
  });
  await sortWindowTabsContiguously(params.windowId, savedTree, params.categoryOrder, params.protectedTabs);
  return { subgroupId: resolvedSubId, subgroupTitle: resolvedSubTitle };
}

async function markTabDetached(windowId: number, tabId: number): Promise<void> {
  await mutateVirtualTree((tree) => {
    if (!tree.detachedTabIds.includes(tabId)) tree.detachedTabIds.push(tabId);
    const win = tree.windows[String(windowId)];
    if (win?.assignments[String(tabId)]) { delete win.assignments[String(tabId)]; pruneEmptySubgroups(win); win.updatedAt = new Date().toISOString(); }
  });
}

/**
 * Resolves the best enabled category for a batch of bookmarks using majority vote:
 * pinned domain rule -> learned domain rule -> `matchTabToCategory`, tie-breaking by category order.
 */
export async function resolveBestCategoryForBookmarks(
  items: ReadonlyArray<{ title: string; url: string }>,
  categories: readonly CategoryEntry[],
  domainRules: readonly DomainRule[],
): Promise<string> {
  const enabledCats = filterCategoriesByScope([...categories], 'tabs');
  if (enabledCats.length === 0) return 'research';
  const validKeys = getScopedCategoryKeys({ categories: [...categories] } as TaxonomyEnvelope, 'tabs');
  const orderIndex = new Map(enabledCats.map((c, idx) => [resolveCategoryKeyAlias(c.categoryKey), idx]));
  const pinnedRules = domainRules.filter((r) => r.pinned);
  const learnedRules = domainRules.filter((r) => !r.pinned);
  const votes = new Map<string, number>();

  for (const item of items) {
    const ruleHit = matchDomainRuleSync(item.url, pinnedRules, validKeys) ?? matchDomainRuleSync(item.url, learnedRules, validKeys);
    if (ruleHit) { votes.set(ruleHit.rule.categoryKey, (votes.get(ruleHit.rule.categoryKey) ?? 0) + 1); continue; }
    const sig = extractUrlSignals(item.url);
    const catHit = matchTabToCategory({ title: item.title || item.url, subdomainHost: sig.subdomainHost, pathStem: sig.pathStem, registrableDomain: sig.registrableDomain }, enabledCats);
    if (catHit) {
      const catKey = resolveCategoryKeyAlias(catHit.categoryKey);
      if (validKeys.has(catKey)) votes.set(catKey, (votes.get(catKey) ?? 0) + 1);
    }
  }

  let bestKey = resolveCategoryKeyAlias(enabledCats[0]!.categoryKey);
  let bestVotes = 0;
  for (const [key, count] of votes.entries()) {
    const curOrder = orderIndex.get(key) ?? Number.MAX_SAFE_INTEGER;
    const bestOrder = orderIndex.get(bestKey) ?? Number.MAX_SAFE_INTEGER;
    if (count > bestVotes || (count === bestVotes && curOrder < bestOrder)) { bestKey = key; bestVotes = count; }
  }
  return bestKey;
}

interface BatchAsSubgroupParams<T extends { title: string; url: string }> {
  windowId: number;
  itemsToOpen: readonly T[];
  capped: boolean;
  skippedCount: number;
  subgroupRawTitle: string | null;
  undoLabel: string;
  resolveCategoryKey: (ctx: Awaited<ReturnType<typeof capturePreOpenState>>) => Promise<string>;
  buildBackup?: (ctx: Awaited<ReturnType<typeof capturePreOpenState>>, opened: Array<{ item: T; tabId: number }>) => SavedBundleUndoBackup | undefined;
  afterOpen?: (opened: Array<{ item: T; tabId: number }>) => Promise<void>;
}

async function runBatchAsSubgroupUnlocked<T extends { title: string; url: string }>(
  params: BatchAsSubgroupParams<T>,
): Promise<OpenBookmarksResult> {
  const ctx = await capturePreOpenState(params.windowId);
  const categoryKey = await params.resolveCategoryKey(ctx);
  const opened = await createBookmarkTabs(params.itemsToOpen, params.windowId, false);
  if (opened.length === 0) throw new Error('Could not open any bookmark tabs.');
  const restoredBundleBackup = params.buildBackup?.(ctx, opened);
  const openedTabIds = opened.map((o) => o.tabId);
  const parentLabel = findCategoryLabel(ctx.taxonomy.categories, categoryKey);
  const subgroupTitleInput = params.subgroupRawTitle === null ? null : (params.subgroupRawTitle.trim() || null);
  const { subgroupTitle } = await assignTabsAndSortWindow({
    windowId: params.windowId, tabIds: openedTabIds, categoryKey, subgroupTitle: subgroupTitleInput,
    assignedBy: 'bookmark', categoryOrder: ctx.taxonomy.categories.map((c) => c.categoryKey), protectedTabs: ctx.taxonomy.protectedTabs, parentLabel,
  });
  await pushUndoSnapshot({
    kind: 'wave4-open-bookmarks', label: params.undoLabel, createdAt: new Date().toISOString(),
    tabs: ctx.preUndoTabs, previousProvenance: ctx.previousProvenance, previousVirtualTree: ctx.prevTree,
    openedTabIds, ...(restoredBundleBackup ? { restoredBundleBackup } : {}),
  });
  if (params.afterOpen) {
    try {
      await params.afterOpen(opened);
    } catch (err) {
      await popUndoSnapshot().catch(() => undefined);
      throw err;
    }
  }
  await scheduleDeviceSync().catch(() => undefined);
  const message = buildCapMessage(openedTabIds.length, params.capped, params.skippedCount);
  return {
    openedTabIds, windowId: params.windowId, categoryKey, subgroupTitle,
    skippedCount: params.skippedCount, capped: params.capped, ...(message ? { message } : {}),
  };
}

async function openBatchAsSubgroup<T extends { title: string; url: string }>(
  params: BatchAsSubgroupParams<T>,
): Promise<OpenBookmarksResult> {
  return withLockOrThrow(() => runBatchAsSubgroupUnlocked(params));
}

async function openSavedBundleInternal(
  params: { folderId: string; windowId: number; categoryKey: string; selectedBookmarkIds?: string[] },
  clearAfterOpen: boolean,
): Promise<OpenBookmarksResult> {
  if (!params.categoryKey.trim()) throw new Error('Target categoryKey is required.');
  const selectedIdSet = params.selectedBookmarkIds !== undefined
    ? new Set(params.selectedBookmarkIds.map((id) => id.trim()).filter((id) => id.length > 0))
    : null;
  if (selectedIdSet && selectedIdSet.size === 0) {
    throw new Error('No matching bookmarks selected in saved bundle.');
  }

  return withLockOrThrow(async () => {
    const bundle = await getBundleByFolderId(params.folderId);
    if (!bundle) throw new Error('Saved bookmark bundle not found.');
    const targetItems = selectedIdSet
      ? bundle.items.filter((item) => selectedIdSet.has(item.bookmarkId))
      : bundle.items;
    if (selectedIdSet && targetItems.length === 0) {
      throw new Error('No matching bookmarks found in saved bundle.');
    }
    const { itemsToOpen, capped, skippedCount } = prepareBookmarkBatch(targetItems);
    if (itemsToOpen.length === 0) throw new Error('Saved bookmark bundle has no valid http(s) bookmarks.');
    const taxonomy = await getTaxonomy();
    const parentLabel = findCategoryLabel(taxonomy.categories, params.categoryKey) ?? params.categoryKey;
    const isDirect = parseSavedBundleMeta(bundle.title, parentLabel).isDirectCategory
      || (Boolean(bundle.categoryFolderTitle) && parseSavedBundleMeta(bundle.title, bundle.categoryFolderTitle!).isDirectCategory);

    const subgroupRawTitle = isDirect ? null : bundle.title.replace(/\s*\(\d{4}-\d{2}-\d{2}(?:\s+#?\d+)?\)(?:\s*\(\d+\))?\s*$/, '');
    return runBatchAsSubgroupUnlocked({
      windowId: params.windowId, itemsToOpen, capped, skippedCount, subgroupRawTitle,
      undoLabel: `${clearAfterOpen ? 'Open & Clear' : 'Open'} ${isDirect ? parentLabel : bundle.title}`,
      resolveCategoryKey: async () => params.categoryKey,
      buildBackup: clearAfterOpen ? (ctx, opened) => ({
        folderId: params.folderId, categoryKey: params.categoryKey,
        categoryLabel: findCategoryLabel(ctx.taxonomy.categories, params.categoryKey) ?? params.categoryKey,
        bundleTitle: bundle.title, tabs: opened.map(({ item: { title, url } }) => ({ title, url })),
      }) : undefined,
      afterOpen: clearAfterOpen ? async (opened) => {
        await consumeBookmarkItems(params.folderId, opened.map((o) => o.item.bookmarkId), true);
      } : undefined,
    });
  });
}

/** Opens a saved TMTO bookmark bundle into a Category subgroup while keeping the bookmark folder intact. */
export const openBookmarkBundleKeep = (params: {
  folderId: string; windowId: number; categoryKey: string; selectedBookmarkIds?: string[];
}): Promise<OpenBookmarksResult> => openSavedBundleInternal(params, false);

/** Opens a saved TMTO bookmark bundle into a Category subgroup and removes opened items (with Undo backup). */
export const openBookmarkBundleAndClear = (params: {
  folderId: string; windowId: number; categoryKey: string; selectedBookmarkIds?: string[];
}): Promise<OpenBookmarksResult> => openSavedBundleInternal(params, true);

async function openSingleUrlInternal(params: {
  windowId: number; url: string; label: string; explicitCategoryKey: string | null;
  subgroupTitle?: string | null; explicitSubgroupId?: string | null; explicitAssignedBy: VirtualTabAssignment['assignedBy'];
}): Promise<{ tabId: number; categoryKey: string | null; subgroupId: string | null; subgroupTitle: string | null; matchedRule: boolean }> {
  return withLockOrThrow(async () => {
    const { taxonomy, domainRules, enabledKeys, prevTree, previousProvenance, preUndoTabs } = await capturePreOpenState(params.windowId);
    const resolvedExplicit = params.explicitCategoryKey ? resolveCategoryKeyAlias(params.explicitCategoryKey) : null;
    const explicitKey = resolvedExplicit && enabledKeys.has(resolvedExplicit) ? resolvedExplicit : null;
    const pinnedKey = explicitKey ? null : matchPinnedCategory(params.url, domainRules, enabledKeys);
    const targetCategory = explicitKey ?? pinnedKey;
    const matchedRule = pinnedKey !== null;

    if (targetCategory === null) await markExpectLooseTab(params.windowId);
    const created = await chrome.tabs.create({ windowId: params.windowId, url: params.url, active: true });
    if (typeof created.id !== 'number') throw new Error('Failed to open tab.');
    const tabId = created.id;

    let subgroupId: string | null = null;
    let subgroupTitle: string | null = null;
    if (targetCategory !== null) {
      const parentLabel = findCategoryLabel(taxonomy.categories, targetCategory);
      ({ subgroupId, subgroupTitle } = await assignTabsAndSortWindow({
        windowId: params.windowId, tabIds: [tabId], categoryKey: targetCategory,
        subgroupTitle: params.subgroupTitle ?? null, explicitSubgroupId: explicitKey ? (params.explicitSubgroupId ?? null) : null,
        assignedBy: matchedRule ? 'rule' : params.explicitAssignedBy, categoryOrder: taxonomy.categories.map((c) => c.categoryKey),
        protectedTabs: taxonomy.protectedTabs, parentLabel,
      }));
    } else {
      await markTabDetached(params.windowId, tabId);
    }

    await pushUndoSnapshot({
      kind: 'wave4-open-bookmarks', label: `Open ${params.label}`, createdAt: new Date().toISOString(),
      tabs: preUndoTabs, previousProvenance, previousVirtualTree: prevTree, openedTabIds: [tabId],
    });
    await scheduleDeviceSync().catch(() => undefined);
    return { tabId, categoryKey: targetCategory, subgroupId, subgroupTitle, matchedRule };
  });
}

/** Opens a single bookmark item (`active: true`) into an explicit Category, pinned domain rule, or Loose Tabs. */
export async function openSingleBookmarkToTree(params: {
  bookmarkId: string; windowId: number; categoryKey?: string | null; subgroupTitle?: string | null;
}): Promise<OpenBookmarksResult> {
  const item = await getSingleBookmarkItem(params.bookmarkId);
  const validUrl = item ? parseHttpUrl(item.url) : null;
  if (!item || !validUrl) throw new Error('Bookmark not found or URL is not http(s).');
  const res = await openSingleUrlInternal({
    windowId: params.windowId, url: validUrl, label: item.title,
    explicitCategoryKey: params.categoryKey ?? null, subgroupTitle: params.subgroupTitle ?? null, explicitAssignedBy: 'bookmark',
  });
  return { openedTabIds: [res.tabId], windowId: params.windowId, categoryKey: res.categoryKey, subgroupTitle: res.subgroupTitle, skippedCount: 0, capped: false };
}

/** Opens a native Chrome bookmark folder as a named Subgroup in the chosen or best-matched Category. */
export async function openBookmarkFolderAsSubgroup(params: {
  folderId: string; windowId: number; targetCategoryKey?: string | null;
}): Promise<OpenBookmarksResult> {
  const folder = await getBookmarkFolderItems(params.folderId);
  const { itemsToOpen, capped, skippedCount } = prepareBookmarkBatch(folder.items, folder.skippedCount);
  if (itemsToOpen.length === 0) throw new Error('Bookmark folder has no valid http(s) bookmarks.');

  return openBatchAsSubgroup({
    windowId: params.windowId, itemsToOpen, capped, skippedCount,
    subgroupRawTitle: folder.folderTitle || 'Bookmarks',
    undoLabel: `Open ${folder.folderTitle || 'Bookmark folder'}`,
    resolveCategoryKey: async (ctx) => {
      const resolvedTarget = params.targetCategoryKey ? resolveCategoryKeyAlias(params.targetCategoryKey) : null;
      return resolvedTarget && ctx.enabledKeys.has(resolvedTarget)
        ? resolvedTarget
        : resolveBestCategoryForBookmarks(itemsToOpen, ctx.taxonomy.categories, ctx.domainRules);
    },
  });
}

/** Opens a native Chrome bookmark folder and auto-sorts only the newly opened tabs via `organizeWithPipeline`. */
export async function openBookmarkFolderAutoSort(params: {
  folderId: string; windowId: number; withIntents?: boolean;
  skipCloud?: boolean; engineSource?: AiEngineSource; notice?: string;
}): Promise<OpenBookmarksResult> {
  const folder = await getBookmarkFolderItems(params.folderId);
  const { itemsToOpen, capped, skippedCount } = prepareBookmarkBatch(folder.items, folder.skippedCount);
  if (itemsToOpen.length === 0) throw new Error('Bookmark folder has no valid http(s) bookmarks.');

  const prefs = await getPreferences();
  const blockCloud = Boolean(params.skipCloud) || (params.engineSource !== undefined && params.engineSource !== 'cloud') || prefs.aiEngineMode === 'builtin' || prefs.aiEngineMode === 'off';
  const opened = await withLockOrThrow(() => createBookmarkTabs(itemsToOpen, params.windowId, false));
  if (opened.length === 0) throw new Error('Could not open any tabs from bookmark folder.');
  const openedTabIds = opened.map((o) => o.tabId);
  const undoLabel = `Open & Auto-Sort ${folder.folderTitle || 'Bookmarks'}`;

  const pushFallbackUndo = () => {
    const snapshot = {
      kind: 'wave4-open-bookmarks' as const, label: undoLabel, createdAt: new Date().toISOString(),
      tabs: [], previousProvenance: {}, openedTabIds,
    };
    return withLockOrThrow(() => pushUndoSnapshot(snapshot))
      .catch(() => pushUndoSnapshot(snapshot))
      .catch(() => undefined);
  };

  let pipelineResult: Awaited<ReturnType<typeof organizeWithPipeline>>;
  try {
    pipelineResult = await organizeWithPipeline({
      scopeMode: 'clean_window', freedomMode: prefs.freedomMode, activeWindowId: params.windowId,
      tabIds: openedTabIds, withIntents: Boolean(params.withIntents), skipUndoPush: true,
      undoOverride: { kind: 'wave4-open-bookmarks', label: undoLabel, openedTabIds },
      activeRunKind: 'bookmark_autosort',
      skipCloud: blockCloud,
      ...(params.engineSource !== undefined ? { engineSource: params.engineSource } : {}),
      ...(params.notice !== undefined ? { notice: params.notice } : {}),
    });
  } catch (error) {
    await pushFallbackUndo();
    throw error;
  }

  const fallbackReason = pipelineResult.fallbackReason?.trim();
  if (fallbackReason?.toLowerCase().includes('already in progress') || pipelineResult.emptyReason) {
    await pushFallbackUndo();
  }

  const ruleMatches = pipelineResult.metrics?.localCount ?? (pipelineResult.engine === 'local' ? pipelineResult.groupedCount : 0);
  const aiCalls = pipelineResult.metrics?.aiCount ?? (pipelineResult.engine === 'ai' ? pipelineResult.groupedCount : 0);
  const capNote = buildCapMessage(openedTabIds.length, capped, skippedCount);
  const summary = fallbackReason
    ? (pipelineResult.groupedCount > 0
      ? `Opened ${openedTabIds.length} bookmark tab(s) with fallback (${ruleMatches} rule, ${aiCalls} AI): ${fallbackReason}`
      : `Opened ${openedTabIds.length} bookmark tab(s); auto-sort fell back: ${fallbackReason}`)
    : `Auto-sorted ${openedTabIds.length} bookmark tab(s) (${ruleMatches} rule, ${aiCalls} AI).`;
  return { openedTabIds, windowId: params.windowId, skippedCount, capped, ruleMatches, aiCalls, message: capNote ? `${summary} ${capNote}` : summary };
}

/** Validates an external dropped `http(s)` URL, opens it active, and routes to target, pinned rule, or Loose Tabs. */
export async function openExternalLinkToTree(params: {
  url: string; windowId: number; title?: string; categoryKey?: string | null; subgroupId?: string | null;
}): Promise<ExternalLinkDropResult> {
  const validUrl = parseHttpUrl(params.url);
  if (!validUrl) throw new Error('Only valid http(s) URLs can be dropped.');

  let explicitCategoryKey = params.categoryKey ?? null;
  if (!explicitCategoryKey && params.subgroupId) {
    const tree = await getVirtualTree();
    explicitCategoryKey = tree.windows[String(params.windowId)]?.subgroups[params.subgroupId]?.parentCategoryKey ?? null;
  }

  const res = await openSingleUrlInternal({
    windowId: params.windowId, url: validUrl, label: params.title?.trim() || validUrl,
    explicitCategoryKey, explicitSubgroupId: params.subgroupId ?? null, explicitAssignedBy: 'user',
  });
  return { tabId: res.tabId, windowId: params.windowId, categoryKey: res.categoryKey, subgroupId: res.subgroupId, matchedRule: res.matchedRule };
}

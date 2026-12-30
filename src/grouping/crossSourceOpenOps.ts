import { GROUP_TITLE_MIN_LEN } from '../config/constants';
import type { RestoreBookmarkResult, VirtualSubgroup, VirtualTabAssignment, VirtualTreeWindowState } from '../models/types';
import { isGroupableUrl } from '../utils/urlUtils';
import { consumeBookmarkItems, getBookmarkItemById, getBundleByFolderId, parseSavedBundleMeta } from '../bookmarks/bookmarkStore';
import { generateUuid, getTaxonomy } from '../storage/localStore';
import {
  cloneVirtualTree, ensureWindowState, markExpectLooseTab, mutateVirtualTree, normalizeSubgroupTitle, pruneEmptySubgroups,
} from '../storage/virtualTreeStore';
import { scheduleDeviceSync } from '../storage/syncStore';
import { sortWindowTabsContiguously } from './reorderOps';

function findOrCreateSubgroup(win: VirtualTreeWindowState, categoryKey: string, title: string, origin: VirtualSubgroup['origin'], nowIso: string) {
  const existing = Object.values(win.subgroups).find((s) => s.parentCategoryKey === categoryKey && s.title.toLowerCase() === title.toLowerCase());
  if (existing) return { subgroupId: existing.subgroupId, title: existing.title, created: false };
  const subgroupId = generateUuid();
  win.subgroups[subgroupId] = { subgroupId, parentCategoryKey: categoryKey, title, collapsed: false, createdAt: nowIso, origin };
  return { subgroupId, title, created: true };
}

async function createGroupableTabs<T extends { url: string }>(items: readonly T[], windowId: number): Promise<Array<{ item: T; tabId: number }>> {
  const opened: Array<{ item: T; tabId: number }> = [];
  for (const item of items) {
    if (!isGroupableUrl(item.url)) continue;
    try { const tab = await chrome.tabs.create({ windowId, url: item.url, active: false }); if (typeof tab.id === 'number') opened.push({ item, tabId: tab.id }); } catch { /* skip */ }
  }
  return opened;
}

async function assignOpenedTabsAndSort(
  windowId: number, items: Array<{ tabId: number; subgroupId: string | null }>, categoryKey: string, assignedBy: VirtualTabAssignment['assignedBy'],
  buildSubgroups?: (win: VirtualTreeWindowState, nowIso: string) => void, beforeSort?: () => Promise<void>,
): Promise<void> {
  const [taxonomy, updatedTree] = await Promise.all([
    getTaxonomy(),
    mutateVirtualTree((tree) => {
      const win = ensureWindowState(tree, windowId);
      const nowIso = new Date().toISOString();
      buildSubgroups?.(win, nowIso);
      for (const item of items) win.assignments[String(item.tabId)] = { tabId: item.tabId, windowId, categoryKey, subgroupId: item.subgroupId, assignedBy, updatedAt: nowIso };
      win.updatedAt = nowIso;
      return cloneVirtualTree(tree);
    }),
  ]);
  if (beforeSort) await beforeSort();
  await sortWindowTabsContiguously(windowId, updatedTree, taxonomy.categories.map((c) => c.categoryKey), taxonomy.protectedTabs);
  await scheduleDeviceSync();
}

/** Opens local copies of synced remote-device tabs and recreates shared subgroup if >= 2 items match. */
export async function openTabsFromOtherDevice(
  items: Array<{ title: string; url: string; subgroupTitle: string | null }>, targetWindowId: number, categoryKey: string,
): Promise<{ openedCount: number; createdSubgroupTitle: string | null }> {
  const opened = (await createGroupableTabs(items, targetWindowId)).map(({ item, tabId }) => ({ tabId, subTitle: item.subgroupTitle ? normalizeSubgroupTitle(item.subgroupTitle) : '' }));
  if (opened.length === 0) return { openedCount: 0, createdSubgroupTitle: null };
  const counts = new Map<string, number>();
  opened.forEach((e) => { if (e.subTitle.length >= GROUP_TITLE_MIN_LEN) counts.set(e.subTitle, (counts.get(e.subTitle) ?? 0) + 1); });
  let createdSubgroupTitle: string | null = null;
  const assignItems: Array<{ tabId: number; subgroupId: string | null }> = [];
  await assignOpenedTabsAndSort(targetWindowId, assignItems, categoryKey, 'user', (win, nowIso) => {
    const subMap = new Map<string, string>();
    for (const [title, count] of counts.entries()) if (count >= 2) { const res = findOrCreateSubgroup(win, categoryKey, title, 'user', nowIso); subMap.set(title.toLowerCase(), res.subgroupId); createdSubgroupTitle ??= res.title; }
    opened.forEach((e) => assignItems.push({ tabId: e.tabId, subgroupId: e.subTitle ? (subMap.get(e.subTitle.toLowerCase()) ?? null) : null }));
  });
  return { openedCount: opened.length, createdSubgroupTitle };
}

/** Restores a single saved bookmark item into `categoryKey` while leaving the Bookmark folder intact. */
export async function restoreBookmarkItemToTree(bookmarkId: string, windowId: number, categoryKey: string, subgroupTitle?: string | null): Promise<RestoreBookmarkResult> {
  const item = await getBookmarkItemById(bookmarkId);
  if (!item || !isGroupableUrl(item.url)) return { openedCount: 0, createdSubgroupTitle: null, clearedFolder: false };
  const tabId = (await chrome.tabs.create({ windowId, url: item.url, active: true })).id;
  if (typeof tabId !== 'number') return { openedCount: 0, createdSubgroupTitle: null, clearedFolder: false };
  const cleanSub = subgroupTitle ? normalizeSubgroupTitle(subgroupTitle) : '';
  let createdSubgroupTitle: string | null = null;
  const assignItems: Array<{ tabId: number; subgroupId: string | null }> = [];
  await assignOpenedTabsAndSort(windowId, assignItems, categoryKey, 'bookmark', (win, nowIso) => {
    let subgroupId: string | null = null;
    if (cleanSub.length >= GROUP_TITLE_MIN_LEN) { const res = findOrCreateSubgroup(win, categoryKey, cleanSub, 'bookmark', nowIso); subgroupId = res.subgroupId; if (res.created) createdSubgroupTitle = res.title; }
    assignItems.push({ tabId, subgroupId });
  });
  return { openedCount: 1, createdSubgroupTitle, clearedFolder: false };
}

/** Restores selected (or all) bookmarks from a saved bundle, creating a Subgroup if >= 2 open, and consumes them. */
export async function restoreAndClearBookmarkBundle(folderId: string, windowId: number, categoryKey: string, selectedBookmarkIds?: string[]): Promise<RestoreBookmarkResult> {
  const bundle = await getBundleByFolderId(folderId);
  if (!bundle) return { openedCount: 0, createdSubgroupTitle: null, clearedFolder: false };
  const selected = selectedBookmarkIds && selectedBookmarkIds.length > 0 ? new Set(selectedBookmarkIds) : null;
  const opened = await createGroupableTabs(selected ? bundle.items.filter((i) => selected.has(i.bookmarkId)) : bundle.items, windowId);
  if (opened.length === 0) return { openedCount: 0, createdSubgroupTitle: null, clearedFolder: false };
  const catLabel = (await getTaxonomy()).categories.find((c) => c.categoryKey === categoryKey)?.label ?? categoryKey;
  const isDirect = parseSavedBundleMeta(bundle.title, catLabel).isDirectCategory
    || (Boolean(bundle.categoryFolderTitle) && parseSavedBundleMeta(bundle.title, bundle.categoryFolderTitle!).isDirectCategory);
  const subTitle = isDirect ? '' : normalizeSubgroupTitle(bundle.title.replace(/\s*\(\d{4}-\d{2}-\d{2}(?:\s+#?\d+)?\)(?:\s*\(\d+\))?\s*$/, ''), catLabel);
  let createdSubgroupTitle: string | null = null, clearedFolder = false;
  const assignItems: Array<{ tabId: number; subgroupId: string | null }> = [];
  await assignOpenedTabsAndSort(windowId, assignItems, categoryKey, 'bookmark', (win, nowIso) => {
    let subgroupId: string | null = null;
    if (!isDirect && opened.length >= 2 && subTitle.length >= GROUP_TITLE_MIN_LEN) { const res = findOrCreateSubgroup(win, categoryKey, subTitle, 'bookmark', nowIso); subgroupId = res.subgroupId; createdSubgroupTitle = res.title; }
    opened.forEach(({ tabId }) => assignItems.push({ tabId, subgroupId }));
  }, async () => { clearedFolder = await consumeBookmarkItems(folderId, opened.map(({ item }) => item.bookmarkId), true); });
  return { openedCount: opened.length, createdSubgroupTitle, clearedFolder };
}

/** Flattens any legacy native Chrome tab groups in `windowId` without closing tabs. */
export async function ungroupNativeStrip(windowId: number): Promise<{ ungroupedCount: number }> {
  const groupedIds = (await chrome.tabs.query({ windowId })).filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number' && typeof t.groupId === 'number' && t.groupId !== -1).map((t) => t.id);
  if (groupedIds.length === 0) return { ungroupedCount: 0 };
  await chrome.tabs.ungroup(groupedIds as [number, ...number[]]);
  return { ungroupedCount: groupedIds.length };
}

/** Opens a new loose tab in `windowId` guarded against opener inheritance and marked detached. */
export async function openLooseTab(windowId: number): Promise<number | null> {
  await markExpectLooseTab(windowId);
  const tabId = (await chrome.tabs.create({ windowId, active: true })).id ?? null;
  if (tabId !== null) {
    await mutateVirtualTree((tree) => {
      if (!tree.detachedTabIds.includes(tabId)) tree.detachedTabIds.push(tabId);
      const win = tree.windows[String(windowId)];
      if (win?.assignments[String(tabId)]) { delete win.assignments[String(tabId)]; pruneEmptySubgroups(win); win.updatedAt = new Date().toISOString(); }
    });
  }
  return tabId;
}

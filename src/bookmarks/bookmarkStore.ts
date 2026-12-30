/**
 * Chrome Bookmarks persistence for saved tab bundles under:
 * `Other Bookmarks / TMTO Saved / <CategoryLabel> / <BundleTitle>`.
 */

import { BOOKMARK_SAVED_ROOT_NAME, GROUP_TITLE_MAX_LEN } from '../config/constants';
import type { CategoryEntry, SavedBookmarkBundle, SavedBookmarkItem, VirtualSubgroup } from '../models/types';
import { resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { isGroupableUrl, slugifyCategoryKey } from '../utils/urlUtils';

export interface SaveTabInput {
  title: string;
  url: string;
}

export interface SaveTabsBundleOptions {
  categoryLabel: string;
  bundleTitle: string;
  tabs: SaveTabInput[];
}

export interface SaveCategoryWithSubgroupsOptions {
  categoryLabel: string;
  directTabs: SaveTabInput[];
  subgroups: Array<{ subgroup: VirtualSubgroup; tabs: SaveTabInput[] }>;
}

export type BookmarksApi = typeof chrome.bookmarks;

export function getBookmarksApi(): BookmarksApi | null {
  return typeof chrome !== 'undefined' && chrome.bookmarks ? chrome.bookmarks : null;
}

function requireBookmarksApi(): BookmarksApi {
  const api = getBookmarksApi();
  if (!api) throw new Error('Chrome bookmarks API is unavailable.');
  return api;
}

export function isFolderNode(node: chrome.bookmarks.BookmarkTreeNode): boolean {
  return node.url === undefined;
}

/** Validates an `http:` or `https:` URL string, rejecting non-strings and any whitespace. */
export function isHttpUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || /\s/.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeFolderTitle(rawTitle: string, fallback: string): string {
  const normalized = rawTitle.trim().replace(/\s+/g, ' ');
  return normalized.length > 0 ? normalized : fallback;
}

function truncateWithSuffix(base: string, suffix: string, maxLen: number): string {
  if (base.length + suffix.length <= maxLen) return `${base}${suffix}`;
  const headLimit = Math.max(1, maxLen - suffix.length);
  const clippedHead = base.slice(0, headLimit).trimEnd() || base.slice(0, headLimit);
  return `${clippedHead}${suffix}`;
}

function formatLocalDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function toSavedBookmarkItems(nodes: readonly chrome.bookmarks.BookmarkTreeNode[]): SavedBookmarkItem[] {
  const items: SavedBookmarkItem[] = [];
  for (const node of nodes) {
    if (typeof node.url !== 'string' || node.url.length === 0) continue;
    items.push({ bookmarkId: node.id, title: node.title || node.url, url: node.url });
  }
  return items;
}

async function findChildFolderByTitle(
  api: typeof chrome.bookmarks,
  parentId: string,
  title: string,
): Promise<chrome.bookmarks.BookmarkTreeNode | null> {
  const children = await api.getChildren(parentId);
  const targetLower = title.trim().toLowerCase();
  return children.find((node) => isFolderNode(node) && node.title.trim().toLowerCase() === targetLower) ?? null;
}

async function ensureChildFolder(api: typeof chrome.bookmarks, parentId: string, title: string): Promise<string> {
  const cleanTitle = normalizeFolderTitle(title, 'Saved');
  const existing = await findChildFolderByTitle(api, parentId, cleanTitle);
  if (existing) return existing.id;
  return (await api.create({ parentId, title: cleanTitle })).id;
}

async function createUniqueBundleFolder(
  api: typeof chrome.bookmarks,
  categoryFolderId: string,
  rawBundleTitle: string,
): Promise<{ folderId: string; title: string }> {
  const baseTitle = truncateWithSuffix(normalizeFolderTitle(rawBundleTitle, 'Saved Tabs'), '', GROUP_TITLE_MAX_LEN);
  const siblings = await api.getChildren(categoryFolderId);
  const existingLower = new Set(siblings.filter(isFolderNode).map((n) => n.title.trim().toLowerCase()));

  let candidate = baseTitle;
  if (existingLower.has(candidate.toLowerCase())) {
    let suffixNum = 2;
    while (true) {
      const next = truncateWithSuffix(baseTitle, ` (${suffixNum})`, GROUP_TITLE_MAX_LEN);
      if (!existingLower.has(next.toLowerCase())) {
        candidate = next;
        break;
      }
      suffixNum += 1;
    }
  }
  const created = await api.create({ parentId: categoryFolderId, title: candidate });
  return { folderId: created.id, title: created.title || candidate };
}

async function findOtherBookmarksRootIdWithApi(api: typeof chrome.bookmarks): Promise<string> {
  const tree = await api.getTree();
  const children = tree[0]?.children ?? [];

  const target =
    children.find((node) => isFolderNode(node) && node.folderType === 'other') ??
    children.find((node) => isFolderNode(node) && node.title.trim().toLowerCase() === 'other bookmarks') ??
    children.find((node) => isFolderNode(node) && node.id === '2') ??
    children[1] ??
    children[0];

  if (!target) throw new Error('Could not locate Chrome Other Bookmarks folder.');
  return target.id;
}

/** Locates Chrome's Other Bookmarks folder without blindly hardcoding ID `'2'`. */
export async function findOtherBookmarksRootId(): Promise<string> {
  return findOtherBookmarksRootIdWithApi(requireBookmarksApi());
}

/** Locates `Other Bookmarks / TMTO Saved` folder ID if present, or returns `null`. */
export async function findSavedRootId(api: BookmarksApi): Promise<string | null> {
  try {
    const otherRootId = await findOtherBookmarksRootIdWithApi(api);
    const savedRoot = await findChildFolderByTitle(api, otherRootId, BOOKMARK_SAVED_ROOT_NAME);
    return savedRoot?.id ?? null;
  } catch {
    return null;
  }
}

/** Returns `true` iff `nodeId` is a descendant of `Other Bookmarks / TMTO Saved`. */
export async function isUnderSavedRoot(
  api: typeof chrome.bookmarks,
  nodeId: string,
): Promise<boolean> {
  if (!nodeId) return false;
  const savedRootId = await findSavedRootId(api);
  if (!savedRootId || nodeId === savedRootId) return false;

  const visited = new Set<string>();
  let currentId: string | undefined = nodeId;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    try {
      const nodes: chrome.bookmarks.BookmarkTreeNode[] = await api.get(currentId);
      const node = nodes[0];
      if (!node?.parentId) return false;
      if (node.parentId === savedRootId) return true;
      currentId = node.parentId;
    } catch {
      return false;
    }
  }
  return false;
}

/** Lazily ensures `Other Bookmarks / TMTO Saved / <CategoryLabel>` exists and returns its folder ID. */
export async function ensureSavedCategoryFolder(categoryLabel: string): Promise<string> {
  const api = requireBookmarksApi();
  const otherRootId = await findOtherBookmarksRootIdWithApi(api);
  const savedRootId = await ensureChildFolder(api, otherRootId, BOOKMARK_SAVED_ROOT_NAME);
  return ensureChildFolder(api, savedRootId, normalizeFolderTitle(categoryLabel, 'Category'));
}

/** Saves groupable tabs into a unique bundle subfolder, removing the folder if 0 tabs save. */
export async function saveTabsAsBundle(
  options: SaveTabsBundleOptions,
): Promise<{ folderId: string; title: string; savedCount: number; savedUrls: string[]; failedTabs: SaveTabInput[] }> {
  const api = requireBookmarksApi();
  const eligibleTabs = options.tabs.filter((tab) => isGroupableUrl(tab.url));
  const fallbackTitle = truncateWithSuffix(normalizeFolderTitle(options.bundleTitle, 'Saved Tabs'), '', GROUP_TITLE_MAX_LEN);
  if (eligibleTabs.length === 0) {
    return { folderId: '', title: fallbackTitle, savedCount: 0, savedUrls: [], failedTabs: [] };
  }

  const categoryFolderId = await ensureSavedCategoryFolder(options.categoryLabel);
  const { folderId, title } = await createUniqueBundleFolder(api, categoryFolderId, options.bundleTitle);

  const savedUrls: string[] = [];
  const failedTabs: SaveTabInput[] = [];
  for (const tab of eligibleTabs) {
    try {
      await api.create({ parentId: folderId, title: tab.title.trim() || tab.url, url: tab.url });
      savedUrls.push(tab.url);
    } catch {
      failedTabs.push({ title: tab.title, url: tab.url });
    }
  }

  if (savedUrls.length === 0) {
    await removeBookmarkFolders([folderId]);
    return { folderId: '', title, savedCount: 0, savedUrls: [], failedTabs };
  }
  return { folderId, title, savedCount: savedUrls.length, savedUrls, failedTabs };
}

/** Saves direct category tabs as `<CategoryLabel> (YYYY-MM-DD)` plus each non-empty subgroup bundle. */
export async function saveCategoryWithSubgroups(
  options: SaveCategoryWithSubgroupsOptions,
): Promise<{ folderIds: string[]; savedCount: number; savedUrls: string[] }> {
  requireBookmarksApi();
  const pendingBundles: Array<{ bundleTitle: string; tabs: SaveTabInput[] }> = [];

  if (options.directTabs.length > 0) {
    const datedTitle = truncateWithSuffix(
      normalizeFolderTitle(options.categoryLabel, 'Category'),
      ` (${formatLocalDate()})`,
      GROUP_TITLE_MAX_LEN,
    );
    pendingBundles.push({ bundleTitle: datedTitle, tabs: options.directTabs });
  }
  for (const entry of options.subgroups) {
    if (entry.tabs.length > 0) {
      pendingBundles.push({ bundleTitle: entry.subgroup.title, tabs: entry.tabs });
    }
  }

  const folderIds: string[] = [];
  const savedUrls: string[] = [];
  let savedCount = 0;
  for (const bundle of pendingBundles) {
    const res = await saveTabsAsBundle({
      categoryLabel: options.categoryLabel,
      bundleTitle: bundle.bundleTitle,
      tabs: bundle.tabs,
    });
    if (res.savedCount > 0 && res.folderId) {
      folderIds.push(res.folderId);
      savedCount += res.savedCount;
      savedUrls.push(...res.savedUrls);
    }
  }
  return { folderIds, savedCount, savedUrls };
}

/** Deletes saved bundle folders (used for Undo), ignoring already-removed or non-TMTO IDs. */
export async function removeBookmarkFolders(folderIds: string[]): Promise<void> {
  const api = getBookmarksApi();
  if (!api || folderIds.length === 0) return;

  for (const folderId of new Set(folderIds)) {
    if (!folderId || !(await isUnderSavedRoot(api, folderId))) continue;
    try {
      await api.removeTree(folderId);
    } catch {
      // Folder may already have been deleted by the user.
    }
  }
}

export interface ParsedSavedBundleMeta { isDirectCategory: boolean; savedDate: string | null; sequence: number | null; }
const NON_DIRECT_META: ParsedSavedBundleMeta = { isDirectCategory: false, savedDate: null, sequence: null };
const DIRECT_META_RE = /^(.+?)\s+(\(\s*(\d{4}-\d{2}-\d{2})(?:\s+(?:#\s*)?(\d+))?\s*\)(?:\s*\(\s*(\d+)\s*\))?)$/;

/** Validates a `YYYY-MM-DD` calendar date using UTC round-trip verification. */
export function isValidCalendarDate(isoDate: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/** Parses whether a bundle title represents direct Category tabs (with optional date/sequence). */
export function parseSavedBundleMeta(bundleTitle: string, categoryLabel: string): ParsedSavedBundleMeta {
  const [normCat, normTitle] = [normalizeFolderTitle(categoryLabel, '').toLowerCase(), normalizeFolderTitle(bundleTitle, '').toLowerCase()];
  if (!normCat || !normTitle) return NON_DIRECT_META;
  if (normTitle === normCat) return { isDirectCategory: true, savedDate: null, sequence: null };
  const [, rawPrefix, suffixBody, savedDate, innerRaw, outerRaw] = normTitle.match(DIRECT_META_RE) ?? [];
  if (!rawPrefix || !suffixBody || !savedDate) return NON_DIRECT_META;
  const [innerSeq, outerSeq] = [innerRaw !== undefined ? Number(innerRaw) : null, outerRaw !== undefined ? Number(outerRaw) : null];
  if (!isValidCalendarDate(savedDate) || (innerSeq !== null && innerSeq < 1) || (outerSeq !== null && outerSeq < 1)) return NON_DIRECT_META;
  const [fullSuffix, dateSuffix] = [` ${suffixBody}`, ` (${savedDate})`];
  const matches = rawPrefix === normCat || truncateWithSuffix(normCat, fullSuffix, GROUP_TITLE_MAX_LEN) === `${rawPrefix}${fullSuffix}` || truncateWithSuffix(normCat, dateSuffix, GROUP_TITLE_MAX_LEN) === `${rawPrefix}${dateSuffix}`;
  return matches ? { isDirectCategory: true, savedDate, sequence: outerSeq ?? innerSeq } : NON_DIRECT_META;
}

/** Lists non-empty saved bookmark bundles under `TMTO Saved`, keyed by `categoryKey`. */
export async function listSavedBundles(
  categories: readonly CategoryEntry[],
): Promise<Record<string, SavedBookmarkBundle[]>> {
  const api = getBookmarksApi();
  if (!api) return {};

  let otherRootId: string;
  try { otherRootId = await findOtherBookmarksRootId(); } catch { return {}; }

  const savedRoot = await findChildFolderByTitle(api, otherRootId, BOOKMARK_SAVED_ROOT_NAME);
  if (!savedRoot) return {};

  const categoryByLabel = new Map<string, CategoryEntry>();
  const categoryByKey = new Map<string, CategoryEntry>();
  for (const cat of categories) {
    categoryByLabel.set(cat.label.trim().toLowerCase(), cat);
    categoryByKey.set(resolveCategoryKeyAlias(cat.categoryKey).toLowerCase(), cat);
  }

  const bundlesByKey: Record<string, SavedBookmarkBundle[]> = {};
  const categoryFolders = (await api.getChildren(savedRoot.id)).filter(isFolderNode);

  for (const catFolder of categoryFolders) {
    const canonicalFolderKey = resolveCategoryKeyAlias(slugifyCategoryKey(catFolder.title));
    const matched = categoryByLabel.get(catFolder.title.trim().toLowerCase()) ?? categoryByKey.get(canonicalFolderKey.toLowerCase());
    const categoryKey = matched ? resolveCategoryKeyAlias(matched.categoryKey) : canonicalFolderKey;
    const categoryLabel = matched ? matched.label : catFolder.title;
    const bundleFolders = (await api.getChildren(catFolder.id)).filter(isFolderNode);

    for (const bundleFolder of bundleFolders) {
      const items = toSavedBookmarkItems(await api.getChildren(bundleFolder.id));
      if (items.length === 0) continue;
      const primaryMeta = parseSavedBundleMeta(bundleFolder.title, categoryLabel);
      const meta = primaryMeta.isDirectCategory ? primaryMeta : parseSavedBundleMeta(bundleFolder.title, catFolder.title);
      (bundlesByKey[categoryKey] ??= []).push({
        folderId: bundleFolder.id,
        categoryKey,
        categoryLabel,
        title: bundleFolder.title,
        createdAt: bundleFolder.dateAdded ?? 0,
        items,
        isDirectCategory: meta.isDirectCategory,
        ...(meta.savedDate ? { savedDate: meta.savedDate } : {}),
      });
    }
  }

  for (const list of Object.values(bundlesByKey)) {
    list.sort((a, b) => b.createdAt - a.createdAt);
  }
  return bundlesByKey;
}

/** Fetches a single saved bookmark item by ID, or `null` if missing, a folder, or outside TMTO Saved. */
export async function getBookmarkItemById(bookmarkId: string): Promise<SavedBookmarkItem | null> {
  const api = getBookmarksApi();
  if (!api || !bookmarkId || !(await isUnderSavedRoot(api, bookmarkId))) return null;

  try {
    const [node] = await api.get(bookmarkId);
    if (!node || !node.url) return null;
    return { bookmarkId: node.id, title: node.title || node.url, url: node.url };
  } catch {
    return null;
  }
}

/** Removes specified bookmark nodes and optionally deletes the folder if zero children remain. */
export async function consumeBookmarkItems(
  folderId: string,
  bookmarkIdsToDelete: string[],
  deleteFolderIfEmpty = true,
): Promise<boolean> {
  const api = getBookmarksApi();
  if (!api || !folderId || !(await isUnderSavedRoot(api, folderId))) return false;

  for (const bookmarkId of new Set(bookmarkIdsToDelete)) {
    if (!bookmarkId || !(await isUnderSavedRoot(api, bookmarkId))) continue;
    try {
      await api.remove(bookmarkId);
    } catch {
      // Ignore items already deleted by the user.
    }
  }

  try {
    const remaining = await api.getChildren(folderId);
    if (remaining.length === 0 && deleteFolderIfEmpty) {
      await api.removeTree(folderId);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Reads a bundle folder's title, items, and optional parent category folder title by ID, or `null` if missing/outside TMTO Saved. */
export async function getBundleByFolderId(
  folderId: string,
): Promise<{ title: string; items: SavedBookmarkItem[]; categoryFolderTitle?: string } | null> {
  const api = getBookmarksApi();
  if (!api || !folderId || !(await isUnderSavedRoot(api, folderId))) return null;

  try {
    const [folder] = await api.get(folderId);
    if (!folder || !isFolderNode(folder)) return null;
    const children = await api.getChildren(folderId);
    let parent: chrome.bookmarks.BookmarkTreeNode | undefined;
    if (folder.parentId) {
      try { parent = (await api.get(folder.parentId))[0]; } catch { parent = undefined; }
    }
    const isRoot = !parent?.parentId || parent.parentId === '0' || Boolean(parent.folderType);
    const isSavedRoot = parent?.title.trim().toLowerCase() === BOOKMARK_SAVED_ROOT_NAME.toLowerCase();
    const categoryFolderTitle = parent && isFolderNode(parent) && !isRoot && !isSavedRoot && parent.title ? parent.title : undefined;
    return { title: folder.title, items: toSavedBookmarkItems(children), ...(categoryFolderTitle ? { categoryFolderTitle } : {}) };
  } catch {
    return null;
  }
}

export interface RestoreBundleItemsOptions {
  folderId?: string;
  categoryLabel: string;
  bundleTitle: string;
  tabs: Array<{ title: string; url: string }>;
}

function normalizeHttpHref(rawUrl: unknown): string | null {
  if (!isHttpUrl(rawUrl)) return null;
  return new URL(rawUrl).href;
}

async function restoreIntoExistingSavedFolder(
  api: BookmarksApi,
  folderId: string,
  validTabs: Array<{ title: string; url: string }>,
): Promise<{ restoredCount: number; failedTabs: Array<{ title: string; url: string }> } | null> {
  if (!(await isUnderSavedRoot(api, folderId))) return null;
  try {
    const [folderNode] = await api.get(folderId);
    if (!folderNode || !isFolderNode(folderNode)) return null;
    const existingChildren = await api.getChildren(folderId);
    const existingCounts = new Map<string, number>();
    for (const child of existingChildren) {
      const normalized = normalizeHttpHref(child.url);
      if (!normalized) continue;
      existingCounts.set(normalized, (existingCounts.get(normalized) ?? 0) + 1);
    }

    let restoredCount = 0;
    const failedTabs: Array<{ title: string; url: string }> = [];
    for (const tab of validTabs) {
      const normalized = normalizeHttpHref(tab.url);
      if (!normalized) continue;
      const remaining = existingCounts.get(normalized) ?? 0;
      if (remaining > 0) {
        existingCounts.set(normalized, remaining - 1);
        continue;
      }
      try {
        await api.create({ parentId: folderId, title: tab.title.trim() || tab.url, url: tab.url });
        restoredCount += 1;
      } catch {
        failedTabs.push({ title: tab.title, url: tab.url });
      }
    }
    return { restoredCount, failedTabs };
  } catch {
    return null;
  }
}

/** Restores valid `http(s)` bundle items into an existing saved folder (skipping duplicates) or creates a new bundle. */
export async function restoreBundleItemsToFolder(
  options: RestoreBundleItemsOptions,
): Promise<{ folderId: string; restoredCount: number; failedTabs: Array<{ title: string; url: string }> }> {
  const api = getBookmarksApi();
  const validTabs = options.tabs.filter((tab) => isHttpUrl(tab.url));
  if (!api || validTabs.length === 0) return { folderId: '', restoredCount: 0, failedTabs: [] };

  if (options.folderId) {
    const existingRes = await restoreIntoExistingSavedFolder(api, options.folderId, validTabs);
    if (existingRes !== null) {
      return { folderId: options.folderId, ...existingRes };
    }
  }

  const saved = await saveTabsAsBundle({
    categoryLabel: options.categoryLabel,
    bundleTitle: options.bundleTitle,
    tabs: validTabs,
  });
  return { folderId: saved.folderId, restoredCount: saved.savedCount, failedTabs: saved.failedTabs };
}

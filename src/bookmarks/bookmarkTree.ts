/**
 * Chrome bookmark tree reader, TMTO-managed root exclusion, item extraction,
 * and search filtering for the Side Panel Bookmark Explorer.
 */

import { BOOKMARK_BACKUPS_ROOT_NAME, BOOKMARK_SAVED_ROOT_NAME } from '../config/constants';
import type {
  BookmarkTreeRootKind,
  ChromeBookmarkRoot,
  ChromeBookmarkTreeItem,
} from '../models/types';
import { findSavedRootId, getBookmarksApi, isFolderNode, isHttpUrl } from './bookmarkStore';
import { normalizeFolderSegment } from './unifiedBookmarkTree';

interface RootSpec {
  kind: BookmarkTreeRootKind;
  titleLower: string;
  canonicalId: string;
  defaultTitle: string;
}

const ROOT_SPECS: readonly RootSpec[] = [
  { kind: 'bookmarks-bar', titleLower: 'bookmarks bar', canonicalId: '1', defaultTitle: 'Bookmarks Bar' },
  { kind: 'mobile', titleLower: 'mobile bookmarks', canonicalId: '3', defaultTitle: 'Mobile Bookmarks' },
  { kind: 'other', titleLower: 'other bookmarks', canonicalId: '2', defaultTitle: 'Other Bookmarks' },
];

type BookmarkTreeNode = chrome.bookmarks.BookmarkTreeNode;

function resolveRootNodes(topLevel: readonly BookmarkTreeNode[]): Map<BookmarkTreeRootKind, BookmarkTreeNode> {
  const matched = new Map<BookmarkTreeRootKind, BookmarkTreeNode>();
  const usedIds = new Set<string>();

  const claimMatches = (predicate: (node: BookmarkTreeNode, spec: RootSpec) => boolean) => {
    for (const spec of ROOT_SPECS) {
      if (matched.has(spec.kind)) continue;
      const found = topLevel.find((node) => !usedIds.has(node.id) && predicate(node, spec));
      if (found) {
        matched.set(spec.kind, found);
        usedIds.add(found.id);
      }
    }
  };

  claimMatches((node, spec) => node.folderType === spec.kind);
  claimMatches((node, spec) => node.title.trim().toLowerCase() === spec.titleLower);
  claimMatches((node, spec) => node.id === spec.canonicalId);
  return matched;
}

/** Returns `true` when `title` (whitespace- and case-insensitive) matches an internal TMTO root folder under `Other Bookmarks`. */
export function isExcludedTmtoFolderTitle(title: string): boolean {
  const key = normalizeFolderSegment(title);
  return (
    key === normalizeFolderSegment(BOOKMARK_SAVED_ROOT_NAME) ||
    key === normalizeFolderSegment(BOOKMARK_BACKUPS_ROOT_NAME)
  );
}

function buildFolderChildren(
  nodes: readonly BookmarkTreeNode[],
  parentId: string,
  excludedFolderId: string | null,
  excludeSavedTitle: boolean,
): { items: ChromeBookmarkTreeItem[]; directCount: number; totalCount: number } {
  const items: ChromeBookmarkTreeItem[] = [];
  let directCount = 0;
  let totalCount = 0;

  for (const [rawIdx, node] of nodes.entries()) {
    const index = typeof node.index === 'number' ? node.index : rawIdx;
    if (isFolderNode(node)) {
      const isExcluded =
        (excludedFolderId !== null && node.id === excludedFolderId) ||
        (excludeSavedTitle && isExcludedTmtoFolderTitle(node.title));
      if (isExcluded) continue;

      const sub = buildFolderChildren(node.children ?? [], node.id, null, false);
      items.push({
        kind: 'folder',
        id: node.id,
        parentId: node.parentId ?? parentId,
        title: node.title,
        index,
        ...(node.dateAdded !== undefined ? { dateAdded: node.dateAdded } : {}),
        directBookmarkCount: sub.directCount,
        totalBookmarkCount: sub.totalCount,
        children: sub.items,
      });
      totalCount += sub.totalCount;
      continue;
    }

    if (!isHttpUrl(node.url)) continue;
    items.push({
      kind: 'bookmark',
      id: node.id,
      parentId: node.parentId ?? parentId,
      title: node.title || node.url,
      url: node.url,
      index,
      ...(node.dateAdded !== undefined ? { dateAdded: node.dateAdded } : {}),
    });
    directCount += 1;
    totalCount += 1;
  }

  return { items, directCount, totalCount };
}

/**
 * Lists Chrome's native bookmark roots (`bookmarks-bar`, `mobile`, `other`),
 * excluding `Other Bookmarks / TMTO Saved`, `Other Bookmarks / TMTO Backups`,
 * and non-`http(s)` leaf bookmarks.
 */
export async function listChromeBookmarkRootsExcludingSaved(): Promise<ChromeBookmarkRoot[]> {
  const api = getBookmarksApi();
  if (!api) return [];

  let tree: BookmarkTreeNode[];
  try {
    tree = await api.getTree();
  } catch {
    return [];
  }

  const topLevel = (tree[0]?.children ?? []).filter(isFolderNode);
  if (topLevel.length === 0) return [];

  const rootMap = resolveRootNodes(topLevel);
  const savedRootId = await findSavedRootId(api);
  const roots: ChromeBookmarkRoot[] = [];

  for (const spec of ROOT_SPECS) {
    const node = rootMap.get(spec.kind);
    if (!node) continue;

    const isOther = spec.kind === 'other';
    const built = buildFolderChildren(
      node.children ?? [],
      node.id,
      isOther ? savedRootId : null,
      isOther,
    );
    if (spec.kind === 'mobile' && built.totalCount === 0) continue;

    roots.push({
      kind: spec.kind,
      id: node.id,
      title: node.title || spec.defaultTitle,
      totalBookmarkCount: built.totalCount,
      children: built.items,
    });
  }
  return roots;
}

/** Returns direct valid `http(s)` child bookmarks in `folderId` and counts skipped non-`http(s)` bookmarks. */
export async function getBookmarkFolderItems(
  folderId: string,
): Promise<{ folderTitle: string; items: Array<{ id: string; title: string; url: string }>; skippedCount: number }> {
  const api = getBookmarksApi();
  if (!api || !folderId) return { folderTitle: '', items: [], skippedCount: 0 };

  try {
    const [folder] = await api.get(folderId);
    if (!folder || !isFolderNode(folder)) {
      return { folderTitle: '', items: [], skippedCount: 0 };
    }

    const children = await api.getChildren(folderId);
    const items: Array<{ id: string; title: string; url: string }> = [];
    let skippedCount = 0;

    for (const child of children) {
      if (isFolderNode(child)) continue;
      if (isHttpUrl(child.url)) {
        items.push({ id: child.id, title: child.title || child.url, url: child.url });
      } else {
        skippedCount += 1;
      }
    }
    return { folderTitle: folder.title, items, skippedCount };
  } catch {
    return { folderTitle: '', items: [], skippedCount: 0 };
  }
}

/** Fetches a single valid `http(s)` bookmark item by ID, returning `null` for folders or non-`http(s)` URLs. */
export async function getSingleBookmarkItem(
  bookmarkId: string,
): Promise<{ id: string; title: string; url: string } | null> {
  const api = getBookmarksApi();
  if (!api || !bookmarkId) return null;

  try {
    const [node] = await api.get(bookmarkId);
    if (!node || !isHttpUrl(node.url)) return null;
    return { id: node.id, title: node.title || node.url, url: node.url };
  } catch {
    return null;
  }
}

function matchesBookmarkQuery(title: string, url: string, lowerQuery: string): boolean {
  if (title.toLowerCase().includes(lowerQuery)) return true;
  if (url.toLowerCase().includes(lowerQuery)) return true;
  try {
    return new URL(url).hostname.toLowerCase().includes(lowerQuery);
  } catch {
    return false;
  }
}

function filterTreeItems(
  items: readonly ChromeBookmarkTreeItem[],
  lowerQuery: string,
): { items: ChromeBookmarkTreeItem[]; directCount: number; totalCount: number } {
  const kept: ChromeBookmarkTreeItem[] = [];
  let directCount = 0;
  let totalCount = 0;

  for (const item of items) {
    if (item.kind === 'bookmark') {
      if (!matchesBookmarkQuery(item.title, item.url, lowerQuery)) continue;
      kept.push(item);
      directCount += 1;
      totalCount += 1;
      continue;
    }

    if (item.title.toLowerCase().includes(lowerQuery)) {
      kept.push(item);
      totalCount += item.totalBookmarkCount;
      continue;
    }

    const sub = filterTreeItems(item.children, lowerQuery);
    if (sub.items.length === 0) continue;
    kept.push({
      ...item,
      directBookmarkCount: sub.directCount,
      totalBookmarkCount: sub.totalCount,
      children: sub.items,
    });
    totalCount += sub.totalCount;
  }

  return { items: kept, directCount, totalCount };
}

/**
 * Filters bookmark roots case-insensitively by folder title, bookmark title, or URL/hostname.
 * Preserves full subtrees of matching folders and drops empty non-matching branches.
 */
export function filterBookmarkRoots(
  roots: readonly ChromeBookmarkRoot[],
  query: string,
): ChromeBookmarkRoot[] {
  const lowerQuery = query.trim().toLowerCase();
  if (!lowerQuery) return [...roots];

  const filtered: ChromeBookmarkRoot[] = [];
  for (const root of roots) {
    const sub = filterTreeItems(root.children, lowerQuery);
    if (sub.items.length === 0) continue;
    filtered.push({
      ...root,
      totalBookmarkCount: sub.totalCount,
      children: sub.items,
    });
  }
  return filtered;
}

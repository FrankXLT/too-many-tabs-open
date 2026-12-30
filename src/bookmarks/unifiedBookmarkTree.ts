/**
 * Unified Bookmark Tree builder and search filter.
 * Merges `Bookmarks Bar` and `Other Bookmarks` by normalized folder path while
 * preserving `Mobile Bookmarks` separately and keeping true toolbar metadata.
 */

import type {
  ChromeBookmarkFolderNode,
  ChromeBookmarkLeafNode,
  ChromeBookmarkRoot,
  ChromeBookmarkTreeItem,
  SplitBookmarkSections,
  ToolbarPresence,
  UnifiedBookmarkFolderNode,
  UnifiedBookmarkLeafNode,
  UnifiedBookmarkTree,
  UnifiedBookmarkTreeItem,
} from '../models/types';

type BookmarkSourceRoot = 'bookmarks-bar' | 'other' | 'mobile';
type SplitSectionKey = 'bar' | 'other' | 'mobile';

interface FolderAccumulator {
  barTitle: string | null;
  otherTitle: string | null;
  dateAdded?: number;
  barFolderIds: string[];
  otherFolderIds: string[];
  barLeaves: ChromeBookmarkLeafNode[];
  otherLeaves: ChromeBookmarkLeafNode[];
  subfolderOrder: string[];
  subfolders: Map<string, FolderAccumulator>;
}

interface FolderSliceMeta {
  barBookmarkIds: string[];
  otherBookmarkIds: string[];
  barFolderIds: string[];
  otherFolderIds: string[];
}

interface CrossRootIndex {
  barRoot: ChromeBookmarkRoot | undefined;
  otherRoot: ChromeBookmarkRoot | undefined;
  mobileRoot: ChromeBookmarkRoot | undefined;
  topFolderOrder: string[];
  topFolders: Map<string, FolderAccumulator>;
  looseBarLeaves: UnifiedBookmarkLeafNode[];
  looseOtherLeaves: UnifiedBookmarkLeafNode[];
}

interface FilteredChildrenResult {
  items: UnifiedBookmarkTreeItem[];
  directCount: number;
  totalCount: number;
}

const UNIFIED_ROOT_PARENT_ID = 'unified:root';

/** Normalizes a bookmark folder segment for case- and whitespace-insensitive path matching. */
export function normalizeFolderSegment(title: string): string {
  return title.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Builds a normalized, URI-encoded folder color key from root-relative folder segments. */
export function buildFolderColorKey(path: readonly string[], namespace?: 'mobile'): string {
  const encoded = path.map(normalizeFolderSegment).filter(Boolean).map(encodeURIComponent).join('/');
  if (!encoded) return '';
  return namespace === 'mobile' ? `mobile:${encoded}` : encoded;
}

/** Computes toolbar presence (`'full' | 'partial' | 'none'`) from Bar and Other item counts. */
export function computeToolbarState(barCount: number, otherCount: number): ToolbarPresence {
  if (barCount > 0 && otherCount > 0) return 'partial';
  return barCount > 0 ? 'full' : 'none';
}

function createFolderAccumulator(): FolderAccumulator {
  return { barTitle: null, otherTitle: null, barFolderIds: [], otherFolderIds: [], barLeaves: [], otherLeaves: [], subfolderOrder: [], subfolders: new Map() };
}

function pickEarliestDate(current: number | undefined, candidate: number | undefined): number | undefined {
  if (candidate === undefined) return current;
  return current === undefined ? candidate : Math.min(current, candidate);
}

function getOrCreateSubfolder(order: string[], map: Map<string, FolderAccumulator>, rawTitle: string): FolderAccumulator {
  const key = normalizeFolderSegment(rawTitle);
  let acc = map.get(key);
  if (!acc) {
    acc = createFolderAccumulator();
    map.set(key, acc);
    order.push(key);
  }
  return acc;
}

function ingestFolderIntoAccumulator(
  folder: ChromeBookmarkFolderNode,
  source: 'bookmarks-bar' | 'other',
  acc: FolderAccumulator,
): void {
  acc.dateAdded = pickEarliestDate(acc.dateAdded, folder.dateAdded);
  if (source === 'bookmarks-bar') {
    if (acc.barTitle === null && folder.title) acc.barTitle = folder.title;
    acc.barFolderIds.push(folder.id);
  } else {
    if (acc.otherTitle === null && folder.title) acc.otherTitle = folder.title;
    acc.otherFolderIds.push(folder.id);
  }

  for (const child of folder.children) {
    if (child.kind === 'folder') {
      ingestFolderIntoAccumulator(child, source, getOrCreateSubfolder(acc.subfolderOrder, acc.subfolders, child.title));
    } else if (source === 'bookmarks-bar') {
      acc.barLeaves.push(child);
    } else {
      acc.otherLeaves.push(child);
    }
  }
}

function toUnifiedLeaf(leaf: ChromeBookmarkLeafNode, sourceRoot: BookmarkSourceRoot, folderPath: string[]): UnifiedBookmarkLeafNode {
  return {
    kind: 'bookmark',
    id: leaf.id,
    parentId: leaf.parentId,
    title: leaf.title,
    url: leaf.url,
    ...(leaf.dateAdded !== undefined ? { dateAdded: leaf.dateAdded } : {}),
    ...(typeof leaf.index === 'number' ? { index: leaf.index } : {}),
    sourceRoot,
    toolbarState: sourceRoot === 'bookmarks-bar' ? 'full' : 'none',
    folderPath,
  };
}

function buildUnifiedFolderId(path: readonly string[], prefix = 'unified:'): string {
  return `${prefix}${path.map((s) => encodeURIComponent(normalizeFolderSegment(s))).join('/')}`;
}

function finalizeFolderAccumulator(
  acc: FolderAccumulator,
  parentPath: readonly string[],
  parentId: string,
): UnifiedBookmarkFolderNode {
  const title = acc.barTitle ?? acc.otherTitle ?? 'Untitled';
  const path = [...parentPath, title];
  const id = buildUnifiedFolderId(path);
  const childFolders = acc.subfolderOrder.map((key) => finalizeFolderAccumulator(acc.subfolders.get(key)!, path, id));
  const barLeaves = acc.barLeaves.map((leaf) => toUnifiedLeaf(leaf, 'bookmarks-bar', path));
  const otherLeaves = acc.otherLeaves.map((leaf) => toUnifiedLeaf(leaf, 'other', path));

  const directBookmarkCount = barLeaves.length + otherLeaves.length;
  const totalBookmarkCount = directBookmarkCount + childFolders.reduce((sum, f) => sum + f.totalBookmarkCount, 0);
  const barBookmarkIds = [...barLeaves.map((l) => l.id), ...childFolders.flatMap((f) => f.barBookmarkIds)];
  const otherBookmarkIds = [...otherLeaves.map((l) => l.id), ...childFolders.flatMap((f) => f.otherBookmarkIds)];

  const toolbarState =
    barBookmarkIds.length > 0 || otherBookmarkIds.length > 0
      ? computeToolbarState(barBookmarkIds.length, otherBookmarkIds.length)
      : computeToolbarState(acc.barFolderIds.length, acc.otherFolderIds.length);

  return {
    kind: 'folder',
    id,
    parentId,
    title,
    path,
    ...(acc.dateAdded !== undefined ? { dateAdded: acc.dateAdded } : {}),
    directBookmarkCount,
    totalBookmarkCount,
    toolbarState,
    barBookmarkIds,
    otherBookmarkIds,
    barFolderIds: [...acc.barFolderIds],
    otherFolderIds: [...acc.otherFolderIds],
    children: [...childFolders, ...barLeaves, ...otherLeaves],
  };
}

function convertMobileFolder(
  items: readonly ChromeBookmarkTreeItem[],
  id: string,
  parentId: string,
  title: string,
  path: string[],
  dateAdded?: number,
): UnifiedBookmarkFolderNode {
  const childFolders: UnifiedBookmarkFolderNode[] = [];
  const childLeaves: UnifiedBookmarkLeafNode[] = [];

  for (const item of items) {
    if (item.kind === 'folder') {
      const subPath = [...path, item.title];
      const subId = buildUnifiedFolderId(subPath, 'unified:mobile:');
      childFolders.push(convertMobileFolder(item.children, subId, id, item.title, subPath, item.dateAdded));
    } else {
      childLeaves.push(toUnifiedLeaf(item, 'mobile', path));
    }
  }

  const directBookmarkCount = childLeaves.length;
  const totalBookmarkCount = directBookmarkCount + childFolders.reduce((sum, f) => sum + f.totalBookmarkCount, 0);

  return {
    kind: 'folder',
    id,
    parentId,
    title,
    path,
    ...(dateAdded !== undefined ? { dateAdded } : {}),
    directBookmarkCount,
    totalBookmarkCount,
    toolbarState: 'none',
    barBookmarkIds: [],
    otherBookmarkIds: [],
    barFolderIds: [],
    otherFolderIds: [],
    children: [...childFolders, ...childLeaves],
  };
}

function countItemsBookmarks(items: readonly UnifiedBookmarkTreeItem[]): number {
  return items.reduce((sum, item) => sum + (item.kind === 'folder' ? item.totalBookmarkCount : 1), 0);
}

function buildCrossRootIndex(roots: readonly ChromeBookmarkRoot[]): CrossRootIndex {
  const barRoot = roots.find((root) => root.kind === 'bookmarks-bar');
  const otherRoot = roots.find((root) => root.kind === 'other');
  const mobileRoot = roots.find((root) => root.kind === 'mobile');
  const topFolderOrder: string[] = [];
  const topFolders = new Map<string, FolderAccumulator>();
  const looseBarLeaves: UnifiedBookmarkLeafNode[] = [];
  const looseOtherLeaves: UnifiedBookmarkLeafNode[] = [];

  const ingestRoot = (root: ChromeBookmarkRoot | undefined, source: 'bookmarks-bar' | 'other') => {
    for (const item of root?.children ?? []) {
      if (item.kind === 'folder') {
        ingestFolderIntoAccumulator(item, source, getOrCreateSubfolder(topFolderOrder, topFolders, item.title));
      } else {
        (source === 'bookmarks-bar' ? looseBarLeaves : looseOtherLeaves).push(toUnifiedLeaf(item, source, []));
      }
    }
  };

  ingestRoot(barRoot, 'bookmarks-bar');
  ingestRoot(otherRoot, 'other');
  return { barRoot, otherRoot, mobileRoot, topFolderOrder, topFolders, looseBarLeaves, looseOtherLeaves };
}

/**
 * Merges `bookmarks-bar` and `other` roots by normalized folder path into a single
 * unified tree, keeping `mobile` separate as `mobileRoot` when non-empty.
 */
export function buildUnifiedBookmarkTree(roots: readonly ChromeBookmarkRoot[]): UnifiedBookmarkTree {
  const index = buildCrossRootIndex(roots);
  const mergedFolders = index.topFolderOrder.map((key) => finalizeFolderAccumulator(index.topFolders.get(key)!, [], UNIFIED_ROOT_PARENT_ID));
  const items: UnifiedBookmarkTreeItem[] = [...mergedFolders, ...index.looseBarLeaves, ...index.looseOtherLeaves];
  const mobile = index.mobileRoot;
  const mobileRoot =
    mobile && mobile.totalBookmarkCount > 0
      ? convertMobileFolder(mobile.children, buildUnifiedFolderId([mobile.title], 'unified:mobile:'), UNIFIED_ROOT_PARENT_ID, mobile.title, [mobile.title])
      : null;

  return { items, mobileRoot, totalBookmarkCount: countItemsBookmarks(items) + (mobileRoot?.totalBookmarkCount ?? 0) };
}

interface SectionProjectionContext {
  section: SplitSectionKey;
  sourceRoot: BookmarkSourceRoot;
  sliceCache: WeakMap<FolderAccumulator, FolderSliceMeta>;
  seenIds: Set<string>;
}

function getSliceMeta(acc: FolderAccumulator, cache: WeakMap<FolderAccumulator, FolderSliceMeta>): FolderSliceMeta {
  const cached = cache.get(acc);
  if (cached) return cached;
  const childMetas = acc.subfolderOrder.map((key) => getSliceMeta(acc.subfolders.get(key)!, cache));
  const meta: FolderSliceMeta = {
    barBookmarkIds: [...new Set([...acc.barLeaves.map((l) => l.id), ...childMetas.flatMap((m) => m.barBookmarkIds)])],
    otherBookmarkIds: [...new Set([...acc.otherLeaves.map((l) => l.id), ...childMetas.flatMap((m) => m.otherBookmarkIds)])],
    barFolderIds: [...new Set(acc.barFolderIds)],
    otherFolderIds: [...new Set(acc.otherFolderIds)],
  };
  cache.set(acc, meta);
  return meta;
}

function claimUniqueId(base: string, seen: Set<string>): string {
  let candidate = base;
  for (let suffix = 2; seen.has(candidate); suffix += 1) candidate = `${base}:${suffix}`;
  seen.add(candidate);
  return candidate;
}

function projectSectionItems(
  items: readonly ChromeBookmarkTreeItem[],
  parentPath: readonly string[],
  parentId: string,
  accMap: ReadonlyMap<string, FolderAccumulator> | undefined,
  ctx: SectionProjectionContext,
): UnifiedBookmarkTreeItem[] {
  const projected: UnifiedBookmarkTreeItem[] = [];
  for (const item of items) {
    if (item.kind === 'bookmark') {
      if (ctx.seenIds.has(item.id)) continue;
      ctx.seenIds.add(item.id);
      projected.push(toUnifiedLeaf(item, ctx.sourceRoot, [...parentPath]));
      continue;
    }

    const path = [...parentPath, item.title];
    const id = claimUniqueId(`sec:${ctx.section}:${item.id}`, ctx.seenIds);
    const acc = accMap?.get(normalizeFolderSegment(item.title));
    const slice = acc ? getSliceMeta(acc, ctx.sliceCache) : null;
    const children = projectSectionItems(item.children, path, id, acc?.subfolders, ctx);
    const toolbarState: ToolbarPresence =
      ctx.section === 'bar'
        ? 'full'
        : ctx.section === 'other' && slice && slice.barBookmarkIds.length > 0
          ? 'partial'
          : 'none';

    projected.push({
      kind: 'folder',
      id,
      parentId,
      chromeFolderId: item.id,
      chromeParentId: item.parentId,
      title: item.title,
      path,
      ...(item.dateAdded !== undefined ? { dateAdded: item.dateAdded } : {}),
      ...(typeof item.index === 'number' ? { index: item.index } : {}),
      directBookmarkCount: children.filter((child) => child.kind === 'bookmark').length,
      totalBookmarkCount: countItemsBookmarks(children),
      toolbarState,
      barBookmarkIds: slice ? [...slice.barBookmarkIds] : [],
      otherBookmarkIds: slice ? [...slice.otherBookmarkIds] : [],
      barFolderIds: slice ? [...slice.barFolderIds] : [],
      otherFolderIds: slice ? [...slice.otherFolderIds] : [],
      children,
    });
  }
  return projected;
}

function projectRootSection(
  root: ChromeBookmarkRoot | undefined,
  section: SplitSectionKey,
  sourceRoot: BookmarkSourceRoot,
  accMap: ReadonlyMap<string, FolderAccumulator> | undefined,
  sliceCache: WeakMap<FolderAccumulator, FolderSliceMeta>,
): UnifiedBookmarkTreeItem[] {
  if (!root) return [];
  return projectSectionItems(root.children, [], `sec:${section}:root`, accMap, {
    section,
    sourceRoot,
    sliceCache,
    seenIds: new Set<string>(),
  });
}

/**
 * Projects physical `bookmarks-bar`, `other`, and `mobile` roots into split sections
 * while preserving cross-root toolbar slice metadata from the `FolderAccumulator` index.
 */
export function buildSplitBookmarkSections(roots: readonly ChromeBookmarkRoot[]): SplitBookmarkSections {
  const index = buildCrossRootIndex(roots);
  const sliceCache = new WeakMap<FolderAccumulator, FolderSliceMeta>();
  const barItems = projectRootSection(index.barRoot, 'bar', 'bookmarks-bar', index.topFolders, sliceCache);
  const otherItems = projectRootSection(index.otherRoot, 'other', 'other', index.topFolders, sliceCache);
  const mobileItems = projectRootSection(index.mobileRoot, 'mobile', 'mobile', undefined, sliceCache);

  return {
    barItems,
    barTotalCount: countItemsBookmarks(barItems),
    otherItems,
    otherTotalCount: countItemsBookmarks(otherItems),
    mobileItems,
    mobileTotalCount: countItemsBookmarks(mobileItems),
  };
}

function matchesLeafQuery(leaf: UnifiedBookmarkLeafNode, lowerQuery: string): boolean {
  if (leaf.title.toLowerCase().includes(lowerQuery)) return true;
  if (leaf.url.toLowerCase().includes(lowerQuery)) return true;
  try {
    return new URL(leaf.url).hostname.toLowerCase().includes(lowerQuery);
  } catch {
    return false;
  }
}

function filterFolderNode(
  folder: UnifiedBookmarkFolderNode,
  lowerQuery: string,
): UnifiedBookmarkFolderNode | null {
  if (folder.title.toLowerCase().includes(lowerQuery)) {
    return folder;
  }

  const filtered = filterUnifiedItems(folder.children, lowerQuery);
  if (filtered.items.length === 0) return null;

  return {
    ...folder,
    directBookmarkCount: filtered.directCount,
    totalBookmarkCount: filtered.totalCount,
    children: filtered.items,
  };
}

function filterUnifiedItems(
  items: readonly UnifiedBookmarkTreeItem[],
  lowerQuery: string,
): FilteredChildrenResult {
  const kept: UnifiedBookmarkTreeItem[] = [];
  let directCount = 0;
  let totalCount = 0;

  for (const item of items) {
    if (item.kind === 'bookmark') {
      if (!matchesLeafQuery(item, lowerQuery)) continue;
      kept.push(item);
      directCount += 1;
      totalCount += 1;
      continue;
    }

    const filteredFolder = filterFolderNode(item, lowerQuery);
    if (!filteredFolder) continue;
    kept.push(filteredFolder);
    totalCount += filteredFolder.totalBookmarkCount;
  }

  return { items: kept, directCount, totalCount };
}

/**
 * Case-insensitively filters a unified bookmark tree by folder title, bookmark title,
 * URL, or hostname while preserving true folder toolbar metadata (`toolbarState` and IDs).
 */
export function filterUnifiedBookmarkTree(
  tree: UnifiedBookmarkTree,
  query: string,
): UnifiedBookmarkTree {
  const lowerQuery = query.trim().toLowerCase();
  if (!lowerQuery) return tree;

  const filteredItems = filterUnifiedItems(tree.items, lowerQuery);
  const filteredMobile = tree.mobileRoot ? filterFolderNode(tree.mobileRoot, lowerQuery) : null;
  const totalBookmarkCount =
    filteredItems.totalCount + (filteredMobile?.totalBookmarkCount ?? 0);

  return {
    items: filteredItems.items,
    mobileRoot: filteredMobile,
    totalBookmarkCount,
  };
}

/**
 * Case-insensitively filters `barItems`, `otherItems`, and `mobileItems` independently
 * while preserving true bookmark IDs, slice IDs, folder paths, and recomputed counts.
 */
export function filterSplitBookmarkSections(
  sections: SplitBookmarkSections,
  query: string,
): SplitBookmarkSections {
  const lowerQuery = query.trim().toLowerCase();
  if (!lowerQuery) return sections;

  const bar = filterUnifiedItems(sections.barItems, lowerQuery);
  const other = filterUnifiedItems(sections.otherItems, lowerQuery);
  const mobile = filterUnifiedItems(sections.mobileItems, lowerQuery);

  return {
    barItems: bar.items,
    barTotalCount: bar.totalCount,
    otherItems: other.items,
    otherTotalCount: other.totalCount,
    mobileItems: mobile.items,
    mobileTotalCount: mobile.totalCount,
  };
}

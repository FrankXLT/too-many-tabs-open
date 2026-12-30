/**
 * Pure, deterministic Bookmarks Bar root-retention classifier and dry-run
 * partition/flip helpers. Zero `chrome.*` runtime dependencies.
 */
import type {
  ReorgProposal, ReorgProposalBookmark, ReorgProposalFolder, RetainedToolbarItem, ToolbarPresence,
} from '../models/wave5Types';

/** Summary of folder positions on the Bookmarks Bar root. */
export interface ToolbarRootBarMeta { lastFolderIndex: number; barFolderCount: number; }

/** Deterministic retention classification for a direct Bookmarks Bar leaf bookmark. */
export interface ToolbarRootClassification {
  decision: 'retain_at_root' | 'file_into_category';
  score: number;
  reason: string;
}

/** Metadata snapshot used to classify or annotate a Bookmarks Bar root leaf. */
export interface ToolbarRootCandidateMeta {
  originToolbarRoot?: boolean;
  rootIndex?: number;
  lastFolderIndex?: number;
  hasFollowingFolder?: boolean;
  isAfterLastFolder?: boolean;
  isPinnedTab?: boolean;
}

const APP_OR_MONITOR_SUBDOMAIN_RE = /^(?:mail|messages|chat|calendar|drive|keep|meet)\./i;
const MONITOR_HOST_OR_PATH_RE =
  /(?:^|\.)(?:chart|roads|sha|mdot)\.maryland\.gov(?=\/|$)|(?:^|[./_-])(?:511|traffic|weather|wunderground)(?:$|[./_-])/i;
const PRIVATE_LAN_HOST_RE = /^(?:localhost|.+\.(?:localhost|lan|local|internal))$/i;
const IPV4_HOST_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const GMAIL_APP_ROOT_PATH_RE = /^\/(?:(?:mail|chat|calendar|drive|keep|meet)\/)?u\/\d+(?:\/|$)/i;
const DEEP_PRODUCT_OR_ARTICLE_PATH_RE =
  /(?:^|\/)(?:dp|gp|products?|items?|p|blog|articles?|posts?|guide|wiki)(?:\/|$)|\/how-i-/i;
const SKU_QUERY_PARAM_RE = /^(?:sku|asin|pid|productid|item)$/i;
const RETAIN_SCORE_THRESHOLD = 0.5;

const normTitle = (value: string): string => value.trim().toLowerCase();

/** Computes the highest folder index and total folder count on the Bookmarks Bar root. */
export function computeToolbarBarMeta(
  children: ReadonlyArray<{ kind: 'folder' | 'bookmark' }>,
): ToolbarRootBarMeta {
  let lastFolderIndex = -1;
  let barFolderCount = 0;
  for (let i = 0; i < children.length; i += 1) {
    if (children[i]?.kind === 'folder') {
      lastFolderIndex = i;
      barFolderCount += 1;
    }
  }
  return { lastFolderIndex, barFolderCount };
}

/** Builds positional metadata for a direct Bookmarks Bar leaf at `index`. */
export function buildToolbarLeafMeta(index: number, meta: ToolbarRootBarMeta) {
  return {
    originToolbarRoot: true as const,
    rootIndex: index,
    lastFolderIndex: meta.lastFolderIndex,
    hasFollowingFolder: meta.lastFolderIndex >= 0 && index < meta.lastFolderIndex,
    isAfterLastFolder: meta.lastFolderIndex < 0 ? index > 10 : index > meta.lastFolderIndex,
  };
}

function analyzeUrlSignals(rawUrl: string): { isAppOrPortal: boolean; isDeepProductOrArticle: boolean } {
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { return { isAppOrPortal: false, isDeepProductOrArticle: false }; }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname || '/';
  const segments = pathname.split('/').filter(Boolean);
  const isGmailAppRoot = GMAIL_APP_ROOT_PATH_RE.test(pathname);
  const hasProductOrArticlePath = DEEP_PRODUCT_OR_ARTICLE_PATH_RE.test(pathname);

  let paramCount = 0;
  let hasSkuParam = false;
  for (const key of parsed.searchParams.keys()) {
    paramCount += 1;
    if (SKU_QUERY_PARAM_RE.test(key)) hasSkuParam = true;
  }

  const isDeepProductOrArticle =
    hasProductOrArticlePath || hasSkuParam || paramCount >= 3 || (segments.length >= 3 && !isGmailAppRoot);
  const isShallowPath =
    isGmailAppRoot || segments.length === 0 || (segments.length === 1 && (segments[0]?.length ?? 0) <= 24 && !hasProductOrArticlePath);
  const isPrivateOrLan = PRIVATE_LAN_HOST_RE.test(host) || IPV4_HOST_RE.test(host);

  return {
    isAppOrPortal:
      isShallowPath || isPrivateOrLan || APP_OR_MONITOR_SUBDOMAIN_RE.test(host) || MONITOR_HOST_OR_PATH_RE.test(`${host}${pathname}`),
    isDeepProductOrArticle,
  };
}

function formatRetentionReason(flags: {
  decision: 'retain_at_root' | 'file_into_category';
  isPinnedTab: boolean;
  isFront: boolean;
  hasFollowingFolder: boolean;
  isAppOrPortal: boolean;
  isConciseTitle: boolean;
  isTrailing: boolean;
  isDeepProductOrArticle: boolean;
  isLongTitle: boolean;
}): string {
  if (flags.decision === 'retain_at_root') {
    if (flags.isPinnedTab && flags.isFront) return 'Pinned quick-launch near front';
    if (flags.hasFollowingFolder && flags.isAppOrPortal) return 'Interleaved portal link';
    if (flags.hasFollowingFolder) return 'Interleaved before toolbar folders';
    if (flags.isAppOrPortal && (flags.isFront || flags.isConciseTitle)) return 'Quick-launch app/portal near front';
    if (flags.isPinnedTab) return 'Pinned quick-launch bookmark';
    return flags.isAppOrPortal ? 'Quick-launch portal URL' : 'Front-positioned concise link';
  }
  if (flags.isTrailing && flags.isDeepProductOrArticle) return 'Trailing product/article save';
  if (flags.isTrailing && flags.isLongTitle) return 'Trailing long-title overflow save';
  if (flags.isTrailing) return 'Trailing overflow tail';
  return flags.isDeepProductOrArticle ? 'Deep product/article URL' : 'Long-title saved page';
}

/**
 * Classifies a direct Bookmarks Bar leaf bookmark into `retain_at_root` or
 * `file_into_category` using deterministic positional, URL-shape, and title signals.
 */
export function classifyToolbarRootLeaf(item: {
  title: string;
  url: string;
  rootIndex?: number;
  lastFolderIndex?: number;
  hasFollowingFolder?: boolean;
  isAfterLastFolder?: boolean;
  isPinnedTab?: boolean;
}): ToolbarRootClassification {
  let score = 0;
  const trimmedTitle = item.title.trim();
  const rootIndex = item.rootIndex;
  const hasFollowingFolder = item.hasFollowingFolder === true;
  const lastFolderIndex = item.lastFolderIndex ?? -1;
  const isTrailing =
    item.isAfterLastFolder === true ||
    (item.isAfterLastFolder === undefined &&
      rootIndex !== undefined &&
      (lastFolderIndex >= 0 ? rootIndex > lastFolderIndex : rootIndex > 10));

  if (hasFollowingFolder) score += 3;
  if (rootIndex !== undefined && rootIndex <= 2) score += 2;
  if (rootIndex !== undefined && rootIndex <= 5 && !isTrailing) score += 1;

  const { isAppOrPortal, isDeepProductOrArticle } = analyzeUrlSignals(item.url);
  if (isAppOrPortal) score += 2;

  const isConciseTitle = trimmedTitle.length > 0 && trimmedTitle.length <= 28;
  if (isConciseTitle) score += 1.5;
  if (item.isPinnedTab === true) score += 2;

  if (isTrailing) score -= 3.5;
  if (rootIndex !== undefined && rootIndex > 10 && !hasFollowingFolder) score -= 1;
  if (isDeepProductOrArticle) score -= 2.5;

  const isLongTitle = trimmedTitle.length > 35;
  if (isLongTitle) score -= 2;
  if (trimmedTitle.length > 55) score -= 0.5;

  const decision = score >= RETAIN_SCORE_THRESHOLD ? 'retain_at_root' : 'file_into_category';
  const isFront = hasFollowingFolder || (rootIndex !== undefined && rootIndex <= 5 && !isTrailing);
  const reason = formatRetentionReason({
    decision, isPinnedTab: item.isPinnedTab === true, isFront, hasFollowingFolder,
    isAppOrPortal, isConciseTitle, isTrailing, isDeepProductOrArticle, isLongTitle,
  });

  return { decision, score, reason };
}

function computeFolderToolbarState(
  children: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>,
): ToolbarPresence {
  let total = 0;
  let promoted = 0;
  const walk = (nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>) => {
    for (const node of nodes) {
      if (node.kind === 'bookmark') { total += 1; if (node.toolbarPromoted) promoted += 1; }
      else walk(node.children);
    }
  };
  walk(children);
  return total === 0 || promoted === 0 ? 'none' : promoted === total ? 'full' : 'partial';
}

interface ToolbarPositionFields {
  lastFolderIndex?: number;
  hasFollowingFolder?: boolean;
  isAfterLastFolder?: boolean;
}

function pickPositionFields(source?: ToolbarPositionFields): ToolbarPositionFields {
  if (!source) return {};
  return {
    ...(source.lastFolderIndex !== undefined ? { lastFolderIndex: source.lastFolderIndex } : {}),
    ...(source.hasFollowingFolder !== undefined ? { hasFollowingFolder: source.hasFollowingFolder } : {}),
    ...(source.isAfterLastFolder !== undefined ? { isAfterLastFolder: source.isAfterLastFolder } : {}),
  };
}

function buildRetainedEntry(
  item: { bookmarkId: string; title: string; url: string; rootIndex?: number } & ToolbarPositionFields,
  predictedCategoryKey: string | null,
  predictedFolderPath: string[],
  reason: string,
): RetainedToolbarItem {
  return {
    bookmarkId: item.bookmarkId, title: item.title, url: item.url, sourceRoot: 'bookmarks-bar',
    rootIndex: item.rootIndex ?? 0, ...pickPositionFields(item), predictedCategoryKey, predictedFolderPath, reason,
  };
}

function cloneRetainedList(items: readonly RetainedToolbarItem[], excludeBookmarkId?: string): RetainedToolbarItem[] {
  return items
    .filter((item) => item.bookmarkId !== excludeBookmarkId)
    .map((item) => ({ ...item, predictedFolderPath: [...item.predictedFolderPath] }));
}

/**
 * Partitions direct Bookmarks Bar leaves out of `rootFolders` into `retainedToolbarItems`
 * when classified as `retain_at_root`, pruning emptied folders without mutating inputs.
 */
export function partitionToolbarRootItems(
  rootFolders: ReorgProposalFolder[],
  candidatesById: ReadonlyMap<string, ToolbarRootCandidateMeta>,
): { rootFolders: ReorgProposalFolder[]; retainedToolbarItems: RetainedToolbarItem[] } {
  const retainedToolbarItems: RetainedToolbarItem[] = [];

  const visitFolder = (
    folder: ReorgProposalFolder,
    topCategoryKey: string | null,
    folderPath: string[],
  ): ReorgProposalFolder | null => {
    const nextChildren: Array<ReorgProposalFolder | ReorgProposalBookmark> = [];
    for (const child of folder.children) {
      if (child.kind === 'folder') {
        const sub = visitFolder(child, topCategoryKey, [...folderPath, child.title]);
        if (sub) nextChildren.push(sub);
        continue;
      }

      const cand = candidatesById.get(child.bookmarkId);
      if (cand?.originToolbarRoot === true) {
        const classification = classifyToolbarRootLeaf({
          title: child.title,
          url: child.url,
          rootIndex: cand.rootIndex,
          lastFolderIndex: cand.lastFolderIndex,
          hasFollowingFolder: cand.hasFollowingFolder,
          isAfterLastFolder: cand.isAfterLastFolder,
          isPinnedTab: cand.isPinnedTab,
        });
        if (classification.decision === 'retain_at_root') {
          retainedToolbarItems.push(
            buildRetainedEntry(
              { bookmarkId: child.bookmarkId, title: child.title, url: child.url, ...cand },
              topCategoryKey,
              folderPath,
              classification.reason,
            ),
          );
          continue;
        }
        nextChildren.push({
          ...child,
          originToolbarRoot: true,
          ...(cand.rootIndex !== undefined ? { rootIndex: cand.rootIndex } : {}),
          ...pickPositionFields(cand),
        });
        continue;
      }

      nextChildren.push({ ...child });
    }

    if (nextChildren.length === 0) return null;
    return {
      ...folder,
      toolbarState: computeFolderToolbarState(nextChildren),
      children: nextChildren,
    };
  };

  const nextRootFolders: ReorgProposalFolder[] = [];
  for (const rootFolder of rootFolders) {
    const visited = visitFolder(rootFolder, rootFolder.categoryKey ?? null, [rootFolder.title]);
    if (visited) nextRootFolders.push(visited);
  }

  retainedToolbarItems.sort((a, b) => a.rootIndex - b.rootIndex);
  return { rootFolders: nextRootFolders, retainedToolbarItems };
}

function cloneProposalFolder(folder: ReorgProposalFolder): ReorgProposalFolder {
  const children = folder.children.map((child) =>
    child.kind === 'folder' ? cloneProposalFolder(child) : { ...child },
  );
  return { ...folder, toolbarState: computeFolderToolbarState(children), children };
}

function recomputeProposalStats(
  proposal: ReorgProposal,
  rootFolders: readonly ReorgProposalFolder[],
  retainedToolbarItems: readonly RetainedToolbarItem[],
) {
  let movedCount = 0;
  let createdFolders = 0;
  let promotedCount = 0;
  let renamedFolders = 0;

  const walk = (nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>) => {
    for (const node of nodes) {
      if (node.kind === 'folder') {
        if (node.action === 'create') createdFolders += 1;
        else if (node.action === 'rename') renamedFolders += 1;
        walk(node.children);
        continue;
      }
      if (node.action === 'move') movedCount += 1;
      if (node.toolbarPromoted && node.sourceRoot !== 'bookmarks-bar') promotedCount += 1;
    }
  };

  walk(rootFolders);
  return {
    movedCount,
    createdFolders,
    dedupedCount: Math.max(0, proposal.removedDuplicateIds.length),
    promotedCount,
    renamedFolders,
    retainedCount: retainedToolbarItems.length,
  };
}

function folderTreeHasBookmark(
  nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>,
  bookmarkId: string,
): boolean {
  for (const node of nodes) {
    if (node.kind === 'bookmark' && node.bookmarkId === bookmarkId) return true;
    if (node.kind === 'folder' && folderTreeHasBookmark(node.children, bookmarkId)) return true;
  }
  return false;
}

function fileRetainedItemIntoFolders(
  proposal: ReorgProposal,
  existingRetained: readonly RetainedToolbarItem[],
  bookmarkId: string,
): ReorgProposal {
  const target = existingRetained.find((item) => item.bookmarkId === bookmarkId);
  if (!target) return proposal;

  const nextRetained = cloneRetainedList(existingRetained, bookmarkId);
  const nextFolders = proposal.rootFolders.map(cloneProposalFolder);
  if (!folderTreeHasBookmark(nextFolders, bookmarkId)) {
    const cleanedPath = target.predictedFolderPath.map((s) => s.trim()).filter(Boolean);
    const pathSegments =
      cleanedPath.length > 0 ? cleanedPath : [target.predictedCategoryKey?.trim() || 'Unsorted'];

    let levelChildren: Array<ReorgProposalFolder | ReorgProposalBookmark> = nextFolders;
    let targetFolder: ReorgProposalFolder | null = null;
    for (const segment of pathSegments) {
      let match = levelChildren.find(
        (node): node is ReorgProposalFolder =>
          node.kind === 'folder' && normTitle(node.title) === normTitle(segment),
      );
      if (!match) {
        match = {
          kind: 'folder',
          title: segment,
          categoryKey: target.predictedCategoryKey,
          toolbarState: 'none',
          action: 'create',
          children: [],
        };
        levelChildren.push(match);
      }
      targetFolder = match;
      levelChildren = match.children;
    }

    if (targetFolder) {
      targetFolder.children.push({
        kind: 'bookmark',
        bookmarkId: target.bookmarkId,
        title: target.title,
        url: target.url,
        categoryKey: target.predictedCategoryKey,
        toolbarPromoted: true,
        sourceRoot: 'bookmarks-bar',
        action: 'move',
        originToolbarRoot: true,
        rootIndex: target.rootIndex,
        ...pickPositionFields(target),
      });
    }
  }

  const refreshedFolders = nextFolders.map(cloneProposalFolder);
  return {
    ...proposal,
    rootFolders: refreshedFolders,
    retainedToolbarItems: nextRetained,
    stats: recomputeProposalStats(proposal, refreshedFolders, nextRetained),
  };
}

function retainProposalLeafToToolbar(
  proposal: ReorgProposal,
  existingRetained: readonly RetainedToolbarItem[],
  bookmarkId: string,
): ReorgProposal {
  let removedLeaf: ReorgProposalBookmark | null = null;
  let predictedCategoryKey: string | null = null;
  let predictedFolderPath: string[] = [];

  const stripFromFolder = (
    folder: ReorgProposalFolder,
    topCatKey: string | null,
    path: string[],
  ): ReorgProposalFolder | null => {
    const nextChildren: Array<ReorgProposalFolder | ReorgProposalBookmark> = [];
    for (const child of folder.children) {
      if (child.kind === 'folder') {
        const sub = stripFromFolder(child, topCatKey, [...path, child.title]);
        if (sub) nextChildren.push(sub);
      } else if (child.bookmarkId === bookmarkId && child.originToolbarRoot === true) {
        if (!removedLeaf) {
          removedLeaf = { ...child };
          predictedCategoryKey = topCatKey;
          predictedFolderPath = path;
        }
      } else {
        nextChildren.push({ ...child });
      }
    }
    if (nextChildren.length === 0) return null;
    return { ...folder, toolbarState: computeFolderToolbarState(nextChildren), children: nextChildren };
  };

  const nextFolders: ReorgProposalFolder[] = [];
  for (const rootFolder of proposal.rootFolders) {
    const stripped = stripFromFolder(rootFolder, rootFolder.categoryKey ?? null, [rootFolder.title]);
    if (stripped) nextFolders.push(stripped);
  }
  if (!removedLeaf) return proposal;

  const nextRetained = cloneRetainedList(existingRetained, bookmarkId);
  nextRetained.push(
    buildRetainedEntry(removedLeaf, predictedCategoryKey, predictedFolderPath, 'Kept on Bookmarks Bar by user'),
  );
  nextRetained.sort((a, b) => a.rootIndex - b.rootIndex);

  return {
    ...proposal,
    rootFolders: nextFolders,
    retainedToolbarItems: nextRetained,
    stats: recomputeProposalStats(proposal, nextFolders, nextRetained),
  };
}

/**
 * Immutably flips a single Bookmarks Bar root item between `retainedToolbarItems`
 * (`retain === true`) and its predicted category folder inside `rootFolders` (`retain === false`).
 */
export function flipToolbarRootRetention(
  proposal: ReorgProposal,
  bookmarkId: string,
  retain: boolean,
): ReorgProposal {
  const existingRetained = proposal.retainedToolbarItems ?? [];
  return retain
    ? retainProposalLeafToToolbar(proposal, existingRetained, bookmarkId)
    : fileRetainedItemIntoFolders(proposal, existingRetained, bookmarkId);
}


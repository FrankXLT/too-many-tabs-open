/**
 * Wave 5 domain types for Unified Bookmarks Tree, Toolbar slicing,
 * AI Bookmark Reorganization proposals, and undo/backup records.
 */

import type { TabGroupColor, WithUnknownFields } from './types';
import type { CategorySplitSuggestion, DepthLevel } from './wave7Types';

/** Display mode for the Bookmarks panel. */
export type BookmarksViewMode = 'unified' | 'roots';

/** Whether a folder or bookmark is mirrored/present on the Bookmarks Bar. */
export type ToolbarPresence = 'full' | 'partial' | 'none';

/** Reorganization strategy mode. */
export type BookmarkReorgMode = 'existing' | 'category' | 'category_purpose';

/** User-configurable scope toggles for bookmark reorganization. */
export interface BookmarkReorgScopeOptions {
  drainLoose: boolean;
  mergeDuplicates: boolean;
  purposeSubfolders: boolean;
  renameExisting: boolean;
  includeBookmarksBar: boolean;
  includeMobile: boolean;
  retainToolbarQuickLaunch?: boolean;
  maxDepth?: DepthLevel;
  minSubgroupItems?: number;
  softMaxSubgroupItems?: number;
}

/** Snapshot of a bookmark or folder location for undo restoration. */
export interface BookmarkUndoNode {
  id: string;
  parentId: string;
  index: number;
  title: string;
  url?: string;
}

/** Record required to revert a Wave 5 bookmark mutation. */
export interface BookmarkUndoRecord {
  rootNodes: BookmarkUndoNode[];
  createdFolderIds: string[];
  createdBookmarkIds?: string[];
  backupFolderId?: string;
  moveMeta?: { bookmarkId: string; previousParentId: string; previousIndex: number; newParentId: string; newIndex: number; title: string };
  restoredBundleBackup?: {
    folderTitle: string;
    parentId: string;
    index: number;
    categoryKey: string;
    items: Array<{ title: string; url: string; subgroupName?: string | null; originalIndex: number }>;
  };
  reason: string;
}

/** Leaf bookmark item in the unified bookmarks tree. */
export interface UnifiedBookmarkLeafNode {
  kind: 'bookmark';
  id: string;
  parentId: string;
  title: string;
  url: string;
  index?: number;
  dateAdded?: number;
  sourceRoot: 'bookmarks-bar' | 'other' | 'mobile';
  toolbarState: 'full' | 'none';
  folderPath: string[];
}

/** Merged folder node in the unified bookmarks tree. */
export interface UnifiedBookmarkFolderNode {
  kind: 'folder';
  id: string;
  parentId: string;
  chromeFolderId?: string;
  chromeParentId?: string;
  title: string;
  path: string[];
  index?: number;
  dateAdded?: number;
  directBookmarkCount: number;
  totalBookmarkCount: number;
  toolbarState: ToolbarPresence;
  barBookmarkIds: string[];
  otherBookmarkIds: string[];
  barFolderIds: string[];
  otherFolderIds: string[];
  children: UnifiedBookmarkTreeItem[];
}

/** Union of nodes inside a unified bookmark tree. */
export type UnifiedBookmarkTreeItem = UnifiedBookmarkLeafNode | UnifiedBookmarkFolderNode;

/** Complete unified bookmarks tree model. */
export interface UnifiedBookmarkTree {
  items: UnifiedBookmarkTreeItem[];
  mobileRoot: UnifiedBookmarkFolderNode | null;
  totalBookmarkCount: number;
}

/** Root-split bookmark tree sections for Bookmarks Bar, Other, and Mobile roots. */
export interface SplitBookmarkSections {
  barItems: UnifiedBookmarkTreeItem[];
  barTotalCount: number;
  otherItems: UnifiedBookmarkTreeItem[];
  otherTotalCount: number;
  mobileItems: UnifiedBookmarkTreeItem[];
  mobileTotalCount: number;
}

/** Proposed bookmark placement within a reorganization preview. */
export interface ReorgProposalBookmark {
  kind: 'bookmark';
  bookmarkId: string;
  title: string;
  url: string;
  categoryKey: string | null;
  toolbarPromoted: boolean;
  sourceRoot: 'bookmarks-bar' | 'other' | 'mobile';
  action: 'keep' | 'move';
  originToolbarRoot?: boolean;
  rootIndex?: number;
  lastFolderIndex?: number;
  isAfterLastFolder?: boolean;
  hasFollowingFolder?: boolean;
}

/** Loose quick-launch bookmark retained on the Bookmarks Bar root during reorganization. */
export interface RetainedToolbarItem {
  bookmarkId: string;
  title: string;
  url: string;
  sourceRoot: 'bookmarks-bar';
  rootIndex: number;
  lastFolderIndex?: number;
  hasFollowingFolder?: boolean;
  isAfterLastFolder?: boolean;
  predictedCategoryKey: string | null;
  predictedFolderPath: string[];
  reason: string;
}

/** Proposed folder structure within a reorganization preview. */
export interface ReorgProposalFolder {
  kind: 'folder';
  title: string;
  originalTitle?: string;
  categoryKey: string | null;
  toolbarState: ToolbarPresence;
  isPurposeSubfolder?: boolean;
  action: 'keep' | 'create' | 'rename';
  children: Array<ReorgProposalFolder | ReorgProposalBookmark>;
}

/** Summary counts for a reorganization proposal. */
export interface ReorgProposalStats {
  movedCount: number;
  createdFolders: number;
  dedupedCount: number;
  promotedCount: number;
  renamedFolders: number;
  retainedCount?: number;
}

/** Complete AI/local bookmark reorganization proposal. */
export interface ReorgProposal {
  proposalId: string;
  mode: BookmarkReorgMode;
  scope: BookmarkReorgScopeOptions;
  guidance: string;
  engine: 'local' | 'ai';
  modelId: string;
  tweaked: boolean;
  stats: ReorgProposalStats;
  rootFolders: ReorgProposalFolder[];
  retainedToolbarItems?: RetainedToolbarItem[];
  removedDuplicateIds: string[];
  excludedCount: number;
  elapsedMs: number;
  fallbackReason?: string;
  createdAt: string;
  splitSuggestions?: CategorySplitSuggestion[];
  maxDepth?: DepthLevel;
  minSubgroupItems?: number;
  softMaxSubgroupItems?: number;
}

/** Progress phase for the reorganization workflow UI. */
export type ReorgProgressPhase =
  | 'idle'
  | 'local_rules'
  | 'sending'
  | 'waiting'
  | 'proposed'
  | 'tweaked'
  | 'error';

/** Request payload to promote/demote a folder or bookmark on the Bookmarks Bar. */
export interface ToolbarSliceRequest {
  targetKind: 'folder' | 'bookmark';
  bookmarkId?: string;
  barBookmarkIds?: string[];
  otherBookmarkIds?: string[];
  barFolderIds?: string[];
  otherFolderIds?: string[];
  path?: string[];
  title?: string;
  promote: boolean;
}

/** Result of a toolbar promotion/demotion slice operation. */
export interface ToolbarSliceResult {
  promoted: boolean;
  affectedCount: number;
  toolbarState: ToolbarPresence;
  undoLabel: string;
}

/** Result of applying a reorganization proposal. */
export interface ReorgAcceptResult {
  appliedMoves: number;
  createdFolders: number;
  removedDuplicates: number;
  promotedCount: number;
  backupFolderId?: string;
  undoLabel: string;
}

/** Versioned persisted map of bookmark folder path keys to TabGroupColor overrides. */
export type BookmarkFolderColorsEnvelope = WithUnknownFields<{
  schemaVersion: 1;
  revision: number;
  updatedAt: string;
  originDeviceId: string;
  colors: Record<string, TabGroupColor>;
}>;

/** Default scope toggles for bookmark reorganization. */
export const DEFAULT_REORG_SCOPE: BookmarkReorgScopeOptions = {
  drainLoose: true,
  mergeDuplicates: true,
  purposeSubfolders: true,
  renameExisting: false,
  includeBookmarksBar: false,
  includeMobile: false,
  retainToolbarQuickLaunch: true,
};

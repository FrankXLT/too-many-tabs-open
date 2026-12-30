/**
 * Wave 2 virtual two-level tab tree, Bookmark bundle, per-device sync,
 * and cross-source Side Panel data contracts.
 */

import type { ProvenanceEntry, TabGroupColor, UndoTabRecord } from './types';
import type { BookmarkUndoRecord } from './wave5Types';

/** Virtual Intent Subgroup nested inside a Level-1 Category (per-window). */
export interface VirtualSubgroup {
  subgroupId: string;
  parentCategoryKey: string;
  title: string;
  collapsed: boolean;
  purposeNote?: string;
  createdAt: string;
  origin: 'ai' | 'local' | 'bookmark' | 'user';
  sortOrder?: number;
}

/** Per-tab assignment inside the virtual two-level tab tree. */
export interface VirtualTabAssignment {
  tabId: number;
  windowId: number;
  categoryKey: string;
  subgroupId: string | null;
  assignedBy: 'rule' | 'ai' | 'user' | 'opener' | 'bookmark' | 'rehydrated';
  updatedAt: string;
}

/** Per-window virtual two-level tree container (`tmto:virtualTree`). */
export interface VirtualTreeWindowState {
  windowId: number;
  subgroups: Record<string, VirtualSubgroup>;
  collapsedCategories: string[];
  assignments: Record<string, VirtualTabAssignment>;
  /** Strictly local Chrome tabGroupId map keyed by scopeKey (never synced). */
  mobileGroups?: Record<string, number>;
  updatedAt: string;
}

/** Session-persisted virtual two-level tab tree across all open Chrome windows. */
export interface VirtualTreeState {
  schemaVersion: 1;
  windows: Record<string, VirtualTreeWindowState>;
  detachedTabIds: number[];
}

/** Captured closed-tab descriptor enabling full tab reopening on Undo. */
export interface ClosedTabUndoRecord {
  url: string;
  title: string;
  windowId: number;
  index: number;
  pinned: boolean;
  categoryKey: string | null;
  subgroup: VirtualSubgroup | null;
  assignedBy?: 'rule' | 'ai' | 'user' | 'opener' | 'bookmark' | 'rehydrated';
}

/** Discriminator for snapshots inside the 5-step Undo ring buffer. */
export type UndoSnapshotKind =
  | 'wave1-group'
  | 'wave2-organize'
  | 'wave2-split'
  | 'wave2-dissolve'
  | 'wave2-close-tab'
  | 'wave2-close-group'
  | 'wave2-save-close'
  | 'wave2-move'
  | 'wave4-split'
  | 'wave4-open-bookmarks'
  | 'wave5-bookmark-edit'
  | 'wave7-mobile-push'
  | 'wave7-mobile-dissolve';

/** Captured Mobile Group push/dissolve descriptor enabling Undo restoration. */
export interface MobileGroupUndoRecord {
  action: 'push' | 'dissolve';
  windowId: number;
  categoryKey: string;
  subgroupId: string | null;
  scopeKey: string;
  groupId: number;
  title: string;
  color: TabGroupColor;
  tabIds: number[];
}

/** Saved bundle backup captured for Undo restoration after Open & Clear. */
export interface SavedBundleUndoBackup {
  folderId?: string;
  categoryKey: string;
  categoryLabel: string;
  bundleTitle: string;
  tabs: Array<{ title: string; url: string }>;
}

/** Snapshot stored in the 5-step Undo ring buffer (`tmto:undoStack`). */
export interface UndoSnapshot {
  kind: UndoSnapshotKind;
  label?: string;
  createdAt: string;
  tabs: UndoTabRecord[];
  previousProvenance: Record<string, ProvenanceEntry>;
  previousVirtualTree?: VirtualTreeState;
  closedTabs?: ClosedTabUndoRecord[];
  createdBookmarkFolderIds?: string[];
  createdBookmarkTitle?: string;
  previousCategoryOrder?: string[];
  openedTabIds?: number[];
  restoredBundleBackup?: SavedBundleUndoBackup;
  bookmarkUndo?: BookmarkUndoRecord;
  mobileUndo?: MobileGroupUndoRecord;
}

/** Single bookmark entry inside a saved bundle folder (`Other Bookmarks/TMTO Saved/<Category>/<Bundle>`). */
export interface SavedBookmarkItem {
  bookmarkId: string;
  title: string;
  url: string;
}

/** Bookmark bundle subfolder grouped under a Category. */
export interface SavedBookmarkBundle {
  folderId: string;
  categoryKey: string;
  categoryLabel: string;
  title: string;
  createdAt: number;
  items: SavedBookmarkItem[];
  /** True when the bundle holds direct Category tabs saved without a real Intent Subgroup. */
  isDirectCategory?: boolean;
  /** Parsed YYYY-MM-DD date string when saved from a direct Category bundle. */
  savedDate?: string;
}

/** Redacted, compact tab record stored per device in `chrome.storage.sync`. */
export interface SyncDeviceTab {
  u: string;
  t: string;
  c: string;
  s: string | null;
}

/** Reassembled per-device snapshot read from `tmto:sync:dev:<deviceId>:*`. */
export interface DeviceSyncSnapshot {
  schemaVersion: 1;
  deviceId: string;
  deviceLabel: string;
  updatedAt: string;
  tabs: SyncDeviceTab[];
}

/** Live tab descriptor from another local Chrome window for cherry-picking. */
export interface OtherWindowTabMatch {
  tabId: number;
  windowId: number;
  windowLabel: string;
  title: string;
  url: string;
  favIconUrl?: string;
  categoryKey: string;
  subgroupTitle: string | null;
}

/** Remote tab descriptor from another synced computer for cherry-picking. */
export interface OtherDeviceTabMatch {
  deviceId: string;
  deviceLabel: string;
  title: string;
  url: string;
  categoryKey: string;
  subgroupTitle: string | null;
}

/** Aggregated cross-window, cross-device, and saved-bookmark matches for one Category. */
export interface CrossSourceCategoryMatches {
  categoryKey: string;
  otherWindowTabs: OtherWindowTabMatch[];
  otherDeviceTabs: OtherDeviceTabMatch[];
  savedBundles: SavedBookmarkBundle[];
  totalCount: number;
}

/** Compact view of one live tab inside the Side Panel tree. */
export interface PanelTabItem {
  tabId: number;
  windowId: number;
  index: number;
  title: string;
  url: string;
  favIconUrl?: string;
  active: boolean;
  audible: boolean;
  muted: boolean;
  pinned: boolean;
  protected: boolean;
  assignedBy?: 'rule' | 'ai' | 'user' | 'opener' | 'bookmark' | 'rehydrated';
  nativeGroupId?: number;
}

/** Root bucket identifier for Chrome's bookmark tree roots. */
export type BookmarkTreeRootKind = 'bookmarks-bar' | 'mobile' | 'other';

/** Leaf bookmark node inside the Chrome bookmark browser tree. */
export interface ChromeBookmarkLeafNode {
  id: string;
  parentId: string;
  title: string;
  url: string;
  index?: number;
  dateAdded?: number;
}

/** Folder node inside the Chrome bookmark browser tree with recursive bookmark counts. */
export interface ChromeBookmarkFolderNode {
  id: string;
  parentId: string;
  title: string;
  index?: number;
  dateAdded?: number;
  directBookmarkCount: number;
  totalBookmarkCount: number;
  children: ChromeBookmarkTreeItem[];
}

/** Discriminated item inside a Chrome bookmark folder tree. */
export type ChromeBookmarkTreeItem =
  | ({ kind: 'bookmark' } & ChromeBookmarkLeafNode)
  | ({ kind: 'folder' } & ChromeBookmarkFolderNode);

/** Top-level Chrome bookmark root exposed to the Side Panel bookmark explorer. */
export interface ChromeBookmarkRoot {
  kind: BookmarkTreeRootKind;
  id: string;
  title: string;
  totalBookmarkCount: number;
  children: ChromeBookmarkTreeItem[];
}

/** Result returned after opening bookmarks or a bookmark folder into a window. */
export interface OpenBookmarksResult {
  openedTabIds: number[];
  windowId: number;
  categoryKey?: string | null;
  subgroupTitle?: string | null;
  skippedCount?: number;
  capped?: boolean;
  ruleMatches?: number;
  aiCalls?: number;
  message?: string;
}

/** Result returned after dropping an external link into the Side Panel tree. */
export interface ExternalLinkDropResult {
  tabId: number;
  windowId: number;
  categoryKey: string | null;
  subgroupId: string | null;
  matchedRule: boolean;
}

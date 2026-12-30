/**
 * Wave 7F TypeScript data contracts for direct bookmark CRUD, folder protection,
 * live tab/group actions, and sync-mobile bookmark folder restoration.
 * Leaf module: zero runtime code and zero imports.
 */

/** Metadata recorded so a bookmark drag/move can be undone cleanly. */
export type BookmarkMoveUndoMeta = {
  bookmarkId: string;
  previousParentId: string;
  previousIndex: number;
  newParentId: string;
  newIndex: number;
  title: string;
};

/** Discriminated Wave 7F request messages sent from UI surfaces to background. */
export type Wave7fMessageRequest =
  | { type: 'tmto:moveBookmark'; id: string; parentId: string; index: number }
  | { type: 'tmto:createBookmark'; parentId: string; index?: number; title: string; url: string }
  | { type: 'tmto:updateBookmark'; id: string; title?: string; url?: string }
  | { type: 'tmto:createBookmarkFolder'; parentId: string; title: string; index?: number }
  | { type: 'tmto:deleteBookmark'; id: string }
  | { type: 'tmto:deleteBookmarkFolder'; folderId: string }
  | { type: 'tmto:deleteSavedBundle'; folderId: string; categoryKey: string }
  | { type: 'tmto:bookmarkLiveTab'; windowId: number; tabId: number; categoryKey: string | null }
  | { type: 'tmto:toggleProtectedFolder'; pathKey: string; isProtected: boolean }
  | { type: 'tmto:openTabInTarget'; windowId: number; categoryKey: string | null; subgroupId: string | null; insertIndex?: number }
  | { type: 'tmto:moveGroupToNewWindow'; windowId: number; categoryKey: string; subgroupId: string | null }
  | { type: 'tmto:closeOtherTabsInGroup'; windowId: number; tabId: number; categoryKey: string; subgroupId: string | null }
  | { type: 'tmto:openBookmarkFolderSyncMobile'; folderId: string; windowId: number; targetCategoryKey?: string | null };

/** Standard result payload returned by Wave 7F background action handlers. */
export type Wave7fActionResult = {
  ok: boolean;
  error?: string;
  bookmarkId?: string;
  folderId?: string;
  tabId?: number;
  windowId?: number;
  index?: number;
  title?: string;
  url?: string;
  isProtected?: boolean;
  pathKey?: string;
  closedCount?: number;
  openedCount?: number;
  undoAvailable?: boolean;
  message?: string;
  categoryKey?: string;
  mobileGroupId?: number | null;
};

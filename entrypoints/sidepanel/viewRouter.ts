/**
 * @module entrypoints/sidepanel/viewRouter
 * Manages exclusive view mode routing (`tabs` | `bookmarks` | `settings`),
 * per-mode search query preservation, and hierarchical Escape key handling.
 */

export type PanelViewMode = 'tabs' | 'bookmarks' | 'settings';

export interface ViewRouterElements {
  shell: HTMLElement;
  btnBookmarks: HTMLButtonElement;
  btnBookmarksBack: HTMLButtonElement;
  btnSettings: HTMLButtonElement;
  viewTree: HTMLElement;
  viewBookmarks: HTMLElement;
  viewSettings: HTMLElement;
  searchOverlay: HTMLElement;
  searchInput: HTMLInputElement;
  btnSearchToggle: HTMLButtonElement;
  bookmarksOrgSlot?: HTMLElement;
}

export interface ViewRouterCallbacks {
  onViewChange: (mode: PanelViewMode, searchQuery: string) => void;
  onCloseSearch: () => void;
  hasOpenBookmarkPicker: () => boolean;
  closeBookmarkPicker: () => void;
  hasOpenOrganizeMenu: () => boolean;
  closeOrganizeMenu: () => void;
  hasOpenReorgSheet?: () => boolean;
  closeReorgSheet?: () => void;
  hasOpenGraduationBanner?: () => boolean;
  closeGraduationBanner?: () => void;
  hasOpenContextMenu?: () => boolean;
  closeContextMenu?: () => void;
}

export interface ViewRouter {
  getMode: () => PanelViewMode;
  getSearchQuery: () => string;
  setSearchQuery: (query: string) => void;
  setMode: (mode: PanelViewMode) => void;
  toggleBookmarks: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  returnToTabs: () => void;
  handleEscape: (event: KeyboardEvent) => boolean;
}

function syncViewElements(
  el: ViewRouterElements,
  next: PanelViewMode,
  query: string,
  searchOverlayVisible?: boolean,
): void {
  el.shell.dataset.view = next;
  el.btnBookmarks.setAttribute('aria-pressed', String(next === 'bookmarks'));
  el.btnBookmarksBack.hidden = next !== 'bookmarks';
  if (el.bookmarksOrgSlot) el.bookmarksOrgSlot.hidden = next !== 'bookmarks';
  el.viewTree.hidden = next !== 'tabs';
  el.viewBookmarks.hidden = next !== 'bookmarks';
  el.viewSettings.hidden = next !== 'settings';
  el.searchInput.placeholder =
    next === 'bookmarks' ? 'Filter saved groups or bookmarks…' : 'Filter tabs or categories…';
  el.searchInput.value = query;
  if (searchOverlayVisible !== undefined) {
    el.searchOverlay.hidden = !searchOverlayVisible;
    el.btnSearchToggle.setAttribute('aria-expanded', String(searchOverlayVisible));
  }
}

/**
 * Creates a view router coordinating mutually exclusive side-panel views,
 * per-view search filter persistence, and Escape-key dismissal order.
 */
export function createViewRouter(el: ViewRouterElements, cb: ViewRouterCallbacks): ViewRouter {
  let mode: PanelViewMode = 'tabs';
  let previousNonSettingsMode: 'tabs' | 'bookmarks' = 'tabs';
  let tabsSearchQuery = '';
  let bookmarksSearchQuery = '';
  let searchOverlayWasOpen = false;

  const getSearchQuery = (): string => {
    if (mode === 'bookmarks') return bookmarksSearchQuery;
    if (mode === 'tabs') return tabsSearchQuery;
    return '';
  };

  const setSearchQuery = (query: string): void => {
    if (mode === 'bookmarks') bookmarksSearchQuery = query;
    else if (mode === 'tabs') tabsSearchQuery = query;
  };

  const applyMode = (next: PanelViewMode, wasSettings: boolean): void => {
    const query = getSearchQuery();
    let searchOverlayVisible: boolean | undefined;
    if (next === 'settings') {
      searchOverlayVisible = false;
    } else if (wasSettings) {
      searchOverlayVisible = searchOverlayWasOpen || query.length > 0;
      searchOverlayWasOpen = false;
    }
    syncViewElements(el, next, query, searchOverlayVisible);
    cb.onViewChange(next, query);
  };

  const setMode = (next: PanelViewMode): void => {
    const wasSettings = mode === 'settings';
    if (next === 'settings') {
      if (mode !== 'settings') {
        previousNonSettingsMode = mode;
        searchOverlayWasOpen = !el.searchOverlay.hidden;
      }
    } else {
      previousNonSettingsMode = next;
    }
    mode = next;
    applyMode(next, wasSettings);
  };

  const toggleBookmarks = (): void => setMode(mode === 'bookmarks' ? 'tabs' : 'bookmarks');
  const openSettings = (): void => setMode('settings');
  const closeSettings = (): void => setMode(previousNonSettingsMode);
  const returnToTabs = (): void => setMode('tabs');

  const handleEscape = (event: KeyboardEvent): boolean => {
    if (typeof Element !== 'undefined' && event.target instanceof Element && event.target.closest('.rename-input')) {
      return false;
    }
    if (cb.hasOpenContextMenu?.()) { event.preventDefault(); cb.closeContextMenu?.(); return true; }
    if (cb.hasOpenOrganizeMenu()) { event.preventDefault(); cb.closeOrganizeMenu(); return true; }
    if (mode === 'bookmarks' && cb.hasOpenReorgSheet?.()) { event.preventDefault(); cb.closeReorgSheet?.(); return true; }
    if (mode === 'bookmarks' && cb.hasOpenBookmarkPicker()) {
      event.preventDefault();
      cb.closeBookmarkPicker();
      return true;
    }
    if (mode !== 'settings' && !el.searchOverlay.hidden) {
      event.preventDefault();
      cb.onCloseSearch();
      el.btnSearchToggle.focus();
      return true;
    }
    if (cb.hasOpenGraduationBanner?.()) {
      event.preventDefault();
      cb.closeGraduationBanner?.();
      return true;
    }
    if (mode === 'settings') { event.preventDefault(); closeSettings(); el.btnSettings.focus(); return true; }
    if (mode === 'bookmarks') { event.preventDefault(); returnToTabs(); el.btnBookmarks.focus(); return true; }
    return false;
  };

  return {
    getMode: () => mode,
    getSearchQuery,
    setSearchQuery,
    setMode,
    toggleBookmarks,
    openSettings,
    closeSettings,
    returnToTabs,
    handleEscape,
  };
}

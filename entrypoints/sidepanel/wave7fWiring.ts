/**
 * Wave 7F Side Panel wiring controller: connects semantic context menus,
 * bookmark drag-drop lifecycle/CRUD, tree spring-load expand persistence,
 * and bookmark-aware Undo toast formatting to `main.ts`.
 */
import { buildSplitBookmarkSections } from '../../src/bookmarks/unifiedBookmarkTree';
import { getMobileGroupId as resolveMobileGroupId, mobileScopeKey } from '../../src/grouping/mobileGroupBridge';
import type { BackgroundRequest, SplitBookmarkSections, UnifiedBookmarkTreeItem } from '../../src/models/types';
import { setCategoryCollapsed, setSubgroupCollapsed } from '../../src/storage/virtualTreeStore';
import { getActiveBookmarkDrag, setBookmarkDragLifecycleCallbacks } from './bookmarkDragDrop';
import type { BookmarksViewCallbacks } from './bookmarksView';
import {
  buildBookmarkFolderMenuEntries, buildBookmarkItemMenuEntries,
  buildLiveGroupMenuEntries, buildLiveTabMenuEntries, buildSavedBundleMenuEntries,
  type ContextMenuHostDeps,
} from './contextMenuActions';
import { createContextMenuController, type ContextMenuController, type ContextMenuEntry } from './contextMenuView';
import type { PanelData } from './panelState';
import { setTreeSpringExpandCallbacks } from './treeDragDrop';

export interface Wave7fWiringHost {
  getData: () => PanelData | null;
  getWindowId: () => number;
  getTabs: () => chrome.tabs.Tab[];
  sendBg: (msg: BackgroundRequest) => Promise<Record<string, unknown>>;
  showToast: (message: string, opts?: { undoAvailable?: boolean; tone?: 'neutral' | 'error' | 'success' }) => void;
  refreshPanel: () => Promise<void>;
  flushPendingBookmarksRender: () => void;
  openSettingsCategory: (categoryKey: string) => void;
  toggleGroupExpanded: (kind: 'category' | 'subgroup', id: string) => void;
  treeEl: HTMLElement;
  bookmarksEl: HTMLElement;
}

export interface Wave7fController {
  hasOpenContextMenu(): boolean;
  closeContextMenu(): void;
  isBookmarksRenderBlocked(): boolean;
  getBookmarksCallbacks(): Pick<BookmarksViewCallbacks, 'onMoveBookmark' | 'onCreateExternalBookmark'>;
  formatUndoToast(result: Record<string, unknown>): string;
  dispose(): void;
}

type Anchor = { x: number; y: number };
type ResolvedMenu = { targetEl: HTMLElement; anchor: Anchor; entries: ContextMenuEntry[] };
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function readAttr(el: HTMLElement, kebab: string, camel: string): string | null {
  const byAttr = typeof el.getAttribute === 'function' ? el.getAttribute(kebab) : null;
  if (byAttr !== null && byAttr !== undefined) return byAttr;
  const byData = el.dataset?.[camel];
  return typeof byData === 'string' ? byData : null;
}

function closestEl(el: HTMLElement | null, selector: string): HTMLElement | null {
  return el && typeof el.closest === 'function' ? (el.closest(selector) as HTMLElement | null) : null;
}

function isNativeEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
  return Boolean(closestEl(el, 'input, textarea, select, [contenteditable], .rename-input'));
}

function extractBgResult(raw: Record<string, unknown>): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (raw?.ok === false) return { ok: false, error: typeof raw.error === 'string' && raw.error ? raw.error : 'Action failed.' };
  const inner = isRecord(raw?.data) ? raw.data : (raw ?? {});
  if (inner.ok === false) return { ok: false, error: typeof inner.error === 'string' && inner.error ? inner.error : 'Action failed.' };
  return { ok: true, data: inner };
}

function formatUndoToastMessage(result: Record<string, unknown>): string {
  const label = typeof result.label === 'string' && result.label.trim() ? result.label.trim() : '';
  const restoredTabs = typeof result.restoredTabs === 'number' ? result.restoredTabs : 0;
  if (result.isBookmarkAction === true) {
    const count = typeof result.restoredCount === 'number' ? result.restoredCount : restoredTabs;
    return label ? `Undid "${label}" (${plural(count, 'item')})` : `Restored ${plural(count, 'item')}`;
  }
  return label ? `Undid "${label}" (${plural(restoredTabs, 'tab')})` : 'Nothing to undo';
}

function collectFolderOptions(data: PanelData | null, excludeChromeId?: string): Array<{ id: string; label: string; depth: number }> {
  if (!data) return [];
  const rawUnified = (data as unknown as { unifiedBookmarks?: SplitBookmarkSections }).unifiedBookmarks;
  const sections = rawUnified ?? buildSplitBookmarkSections(data.bookmarkRoots ?? []);
  const out: Array<{ id: string; label: string; depth: number }> = [];
  const walk = (items: readonly UnifiedBookmarkTreeItem[], depth: number): void => {
    for (const item of items) {
      if (item.kind !== 'folder' || (excludeChromeId && item.chromeFolderId === excludeChromeId)) continue;
      if (item.chromeFolderId) out.push({ id: item.chromeFolderId, label: item.title, depth });
      walk(item.children, depth + 1);
    }
  };
  walk(sections.barItems ?? [], 0); walk(sections.otherItems ?? [], 0); walk(sections.mobileItems ?? [], 0);
  return out;
}

function triggerSubgroupRename(treeEl: HTMLElement, subgroupId: string): void {
  const headers = Array.from(treeEl.querySelectorAll?.('.subgroup-header') ?? []) as HTMLElement[];
  const header = headers.find((h) => readAttr(h, 'data-subgroup-id', 'subgroupId') === subgroupId);
  const titleEl = header?.querySelector?.('.subgroup-title') as HTMLElement | null | undefined;
  if (titleEl && typeof MouseEvent !== 'undefined') titleEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
}

function buildContextDeps(host: Wave7fWiringHost, menu: ContextMenuController): ContextMenuHostDeps {
  const windowId = host.getWindowId();
  return {
    menu, windowId,
    getTabById: (tabId) => host.getTabs().find((t) => t.id === tabId),
    getCategories: () => host.getData()?.taxonomy.categories ?? [],
    getLiveCategoryKeyForTab: (tabId) => {
      const a = host.getData()?.tree?.windows?.[String(windowId)]?.assignments?.[String(tabId)];
      return a ? { categoryKey: a.categoryKey, subgroupId: a.subgroupId } : null;
    },
    getDomainRuleForHost: (hostname) => {
      const data = host.getData();
      const pinned = data?.pinnedDomains?.get(hostname);
      if (pinned) return { ruleId: hostname, categoryKey: pinned };
      const rule = data?.domainRules?.rules.find((r) => r.domain === hostname && r.pinned);
      return rule ? { ruleId: rule.domain, categoryKey: rule.categoryKey } : null;
    },
    getMobileGroupId: (categoryKey, subgroupId) => {
      const data = host.getData();
      const fromWin = resolveMobileGroupId(data?.tree?.windows?.[String(windowId)], categoryKey, subgroupId);
      if (fromWin !== null) return fromWin;
      const fallback = data?.activeWindowMobileGroups?.[mobileScopeKey(categoryKey, subgroupId)];
      return typeof fallback === 'number' && Number.isInteger(fallback) && fallback >= 0 ? fallback : null;
    },
    getFolderColor: (pathKey) => host.getData()?.bookmarkFolderColors?.[pathKey] ?? null,
    isFolderProtected: (pathKey) => Boolean(host.getData()?.wave7?.protectedFolderKeys?.includes(pathKey)),
    getFolderPickerOptions: (excludeChromeId) => collectFolderOptions(host.getData(), excludeChromeId),
    getActiveTabInWindow: () => {
      const tabs = host.getTabs();
      return tabs.find((t) => t.active && (t.windowId === undefined || t.windowId === windowId)) ?? tabs.find((t) => t.active);
    },
    sendBg: host.sendBg, showToast: host.showToast,
    openCategorySettings: (categoryKey) => host.openSettingsCategory(categoryKey),
    toggleGroupExpanded: (kind, id) => host.toggleGroupExpanded(kind, id),
    triggerSubgroupRename: (subgroupId) => triggerSubgroupRename(host.treeEl, subgroupId),
    refreshPanel: host.refreshPanel,
  };
}

function resolveLiveTarget(originEl: HTMLElement, host: Wave7fWiringHost, deps: ContextMenuHostDeps, anchorOf: (el: HTMLElement) => Anchor): ResolvedMenu | null {
  const tabRow = closestEl(originEl, '.tab-row');
  if (tabRow) {
    const tabId = Number(readAttr(tabRow, 'data-tab-id', 'tabId'));
    if (!Number.isInteger(tabId) || tabId <= 0) return null;
    const loc = deps.getLiveCategoryKeyForTab(tabId), tab = deps.getTabById(tabId);
    return {
      targetEl: tabRow, anchor: anchorOf(tabRow),
      entries: buildLiveTabMenuEntries({
        tabId, categoryKey: readAttr(tabRow, 'data-category-key', 'categoryKey') ?? loc?.categoryKey ?? null,
        subgroupId: readAttr(tabRow, 'data-subgroup-id', 'subgroupId') ?? loc?.subgroupId ?? null,
        index: typeof tab?.index === 'number' ? tab.index : 0,
      }, deps),
    };
  }
  const subHdr = closestEl(originEl, '.subgroup-header');
  if (subHdr) {
    const subgroupId = readAttr(subHdr, 'data-subgroup-id', 'subgroupId');
    if (!subgroupId) return null;
    const win = host.getData()?.tree?.windows?.[String(deps.windowId)], sub = win?.subgroups?.[subgroupId];
    const parentGrp = closestEl(subHdr, '.group-section')?.querySelector?.('.group-header') as HTMLElement | null | undefined;
    const categoryKey = readAttr(subHdr, 'data-category-key', 'categoryKey') ?? sub?.parentCategoryKey ?? (parentGrp ? readAttr(parentGrp, 'data-category-key', 'categoryKey') : null) ?? '';
    const countRaw = Number(subHdr.querySelector?.('.group-count')?.textContent);
    const tabCount = Number.isFinite(countRaw) ? countRaw : Object.values(win?.assignments ?? {}).filter((a) => a.subgroupId === subgroupId).length;
    const title = sub?.title ?? subHdr.querySelector?.('.subgroup-title')?.textContent?.trim() ?? 'Subgroup';
    return { targetEl: subHdr, anchor: anchorOf(subHdr), entries: buildLiveGroupMenuEntries({ kind: 'subgroup', categoryKey, subgroupId, title, tabCount, expanded: !subHdr.classList?.contains?.('is-collapsed') }, deps) };
  }
  const grpHdr = closestEl(originEl, '.group-header');
  if (!grpHdr) return null;
  const categoryKey = readAttr(grpHdr, 'data-category-key', 'categoryKey');
  if (!categoryKey) return null;
  const data = host.getData(), win = data?.tree?.windows?.[String(deps.windowId)];
  const cat = data?.taxonomy.categories.find((c) => c.categoryKey === categoryKey);
  const countRaw = Number(grpHdr.querySelector?.('.group-count')?.textContent);
  const tabCount = Number.isFinite(countRaw) ? countRaw : Object.values(win?.assignments ?? {}).filter((a) => a.categoryKey === categoryKey).length;
  const title = cat?.label ?? grpHdr.querySelector?.('.group-title')?.textContent?.trim() ?? categoryKey;
  return { targetEl: grpHdr, anchor: anchorOf(grpHdr), entries: buildLiveGroupMenuEntries({ kind: 'category', categoryKey, subgroupId: null, title, tabCount, expanded: !grpHdr.classList?.contains?.('is-collapsed') }, deps) };
}

function resolveBookmarkTarget(originEl: HTMLElement, restoreFocusEl: HTMLElement | null, deps: ContextMenuHostDeps, anchorOf: (el: HTMLElement) => Anchor): ResolvedMenu | null {
  const bundleEl = closestEl(originEl, '.bm-bundle-header, .bm-bundle');
  if (bundleEl) {
    const folderId = readAttr(bundleEl, 'data-bundle-folder-id', 'bundleFolderId') ?? readAttr(bundleEl, 'data-folder-id', 'folderId');
    const categoryKey = readAttr(bundleEl, 'data-category-key', 'categoryKey');
    if (!folderId || !categoryKey) return null;
    const title = readAttr(bundleEl, 'data-bundle-title', 'bundleTitle') ?? bundleEl.querySelector?.('.bm-title')?.textContent?.trim() ?? 'Saved group';
    return { targetEl: bundleEl, anchor: anchorOf(bundleEl), entries: buildSavedBundleMenuEntries({ folderId, categoryKey, title }, deps) };
  }
  const leafEl = closestEl(originEl, '.bm-leaf-row');
  if (leafEl) {
    const chromeId = readAttr(leafEl, 'data-bookmark-id', 'bookmarkId');
    if (!chromeId) return null;
    const anchor = anchorOf(leafEl), idx = Number(readAttr(leafEl, 'data-bookmark-index', 'bookmarkIndex') ?? '0');
    const title = readAttr(leafEl, 'data-bookmark-title', 'bookmarkTitle') ?? leafEl.querySelector?.('.bm-title')?.textContent?.trim() ?? '';
    return { targetEl: leafEl, anchor, entries: buildBookmarkItemMenuEntries({ chromeId, parentId: readAttr(leafEl, 'data-parent-id', 'parentId') ?? '', index: Number.isFinite(idx) ? idx : 0, title, url: readAttr(leafEl, 'data-bookmark-url', 'bookmarkUrl') ?? '' }, anchor, restoreFocusEl, deps) };
  }
  const folderEl = closestEl(originEl, '.bm-folder-row');
  if (!folderEl) return null;
  const chromeFolderId = readAttr(folderEl, 'data-chrome-folder-id', 'chromeFolderId');
  if (!chromeFolderId) return null;
  const anchor = anchorOf(folderEl), countRaw = Number(readAttr(folderEl, 'data-bookmark-count', 'bookmarkCount') ?? '0');
  const title = readAttr(folderEl, 'data-folder-title', 'folderTitle') ?? folderEl.querySelector?.('.bm-title')?.textContent?.trim() ?? 'Folder';
  return { targetEl: folderEl, anchor, entries: buildBookmarkFolderMenuEntries({ chromeFolderId, title, pathKey: readAttr(folderEl, 'data-folder-path-key', 'folderPathKey') ?? '', bookmarkCount: Number.isFinite(countRaw) ? countRaw : 0 }, anchor, restoreFocusEl, deps) };
}

/** Creates and wires Wave 7F context menu, bookmark DnD/CRUD, spring-load expand, and Undo formatting. */
export function createWave7fController(host: Wave7fWiringHost): Wave7fController {
  const contextMenu = createContextMenuController();
  setBookmarkDragLifecycleCallbacks({ onEnd: () => host.flushPendingBookmarksRender() });
  setTreeSpringExpandCallbacks({
    onExpandCategory: (k) => { void setCategoryCollapsed(host.getWindowId(), k, false); },
    onExpandSubgroup: (id) => { void setSubgroupCollapsed(host.getWindowId(), id, false); },
  });

  const openFromEvent = (origin: EventTarget | null, ev: Event, anchorOf: (targetEl: HTMLElement) => Anchor): void => {
    if (!origin || typeof origin !== 'object' || isNativeEditableTarget(origin)) return;
    const originEl = origin as HTMLElement;
    if (closestEl(originEl, '.bm-section-header, .closed-windows-section')) return;
    const deps = buildContextDeps(host, contextMenu);
    const restoreFocusEl = closestEl(originEl, 'button, [tabindex]') ?? originEl;
    const resolved = resolveLiveTarget(originEl, host, deps, anchorOf) ?? resolveBookmarkTarget(originEl, restoreFocusEl, deps, anchorOf);
    if (!resolved || resolved.entries.length === 0) return;
    ev.preventDefault(); ev.stopPropagation();
    contextMenu.open(resolved.anchor, resolved.entries, restoreFocusEl);
  };

  const onContextMenu = (ev: Event): void => {
    const me = ev as MouseEvent;
    openFromEvent(ev.target, ev, () => ({ x: me.clientX ?? 16, y: me.clientY ?? 40 }));
  };
  const onKeyDown = (ev: Event): void => {
    const ke = ev as KeyboardEvent;
    if (!(ke.key === 'ContextMenu' || (ke.key === 'F10' && ke.shiftKey && !ke.ctrlKey && !ke.metaKey && !ke.altKey))) return;
    openFromEvent(ev.target, ev, (targetEl) => {
      const rect = typeof targetEl.getBoundingClientRect === 'function' ? targetEl.getBoundingClientRect() : { left: 4, top: 40, height: 24 };
      return { x: rect.left + 12, y: rect.top + rect.height };
    });
  };
  for (const el of [host.treeEl, host.bookmarksEl]) { el?.addEventListener?.('contextmenu', onContextMenu); el?.addEventListener?.('keydown', onKeyDown); }

  const runBookmarkBg = async (msg: BackgroundRequest, fmt: (d: Record<string, unknown>) => { msg: string; undo?: boolean }): Promise<void> => {
    try {
      const res = extractBgResult(await host.sendBg(msg));
      if (!res.ok) { host.showToast(res.error, { tone: 'error' }); await host.refreshPanel(); return; }
      const notice = fmt(res.data);
      host.showToast(notice.msg, { undoAvailable: Boolean(notice.undo) });
      await host.refreshPanel();
    } catch (err) {
      host.showToast(err instanceof Error && err.message ? err.message : 'Action failed.', { tone: 'error' });
      await host.refreshPanel();
    }
  };

  return {
    hasOpenContextMenu: () => contextMenu.isOpen(),
    closeContextMenu: () => contextMenu.close(true),
    isBookmarksRenderBlocked: () => getActiveBookmarkDrag() !== null,
    getBookmarksCallbacks: () => ({
      onMoveBookmark: (id, parentId, index) => {
        void runBookmarkBg({ type: 'tmto:moveBookmark', id, parentId, index }, (d) => {
          const title = typeof d.title === 'string' && d.title.trim() ? d.title.trim() : '';
          const msg = typeof d.message === 'string' && d.message.trim() ? d.message.trim() : (title ? `Moved "${title}"` : 'Moved bookmark');
          return { msg, undo: d.undoAvailable !== false };
        });
      },
      onCreateExternalBookmark: (link, parentId, index) => {
        const idx = index !== undefined && index >= 0 ? index : undefined;
        void runBookmarkBg({ type: 'tmto:createBookmark', parentId, index: idx, title: link.title || link.url, url: link.url }, () => ({ msg: 'Added bookmark', undo: true }));
      },
    }),
    formatUndoToast: formatUndoToastMessage,
    dispose: () => {
      contextMenu.dispose();
      for (const el of [host.treeEl, host.bookmarksEl]) { el?.removeEventListener?.('contextmenu', onContextMenu); el?.removeEventListener?.('keydown', onKeyDown); }
      setBookmarkDragLifecycleCallbacks({}); setTreeSpringExpandCallbacks({});
    },
  };
}

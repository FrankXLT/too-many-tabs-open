/**
 * Wave 7F semantic context-menu entry builders and inline dialog launchers
 * for live tabs, live groups, bookmark items, bookmark folders, and saved bundles.
 */
import { BOOKMARK_FOLDER_OPEN_MAX } from '../../src/config/constants';
import { isNeutralLaunchpad } from '../../src/grouping/chameleonHubs';
import type { BackgroundRequest, CategoryEntry, TabGroupColor } from '../../src/models/types';
import { normalizeRuleDomain } from '../../src/storage/domainRuleStore';
import { isTabCategoryEnabled } from '../../src/storage/taxonomyMigration';
import type { ContextMenuController, ContextMenuEntry } from './contextMenuView';

/** Host callbacks and state selectors required by Wave 7F context menu builders. */
export interface ContextMenuHostDeps {
  menu: ContextMenuController;
  windowId: number;
  getTabById: (tabId: number) => chrome.tabs.Tab | undefined;
  getCategories: () => CategoryEntry[];
  getLiveCategoryKeyForTab: (tabId: number) => { categoryKey: string; subgroupId: string | null } | null;
  getDomainRuleForHost: (hostname: string) => { ruleId: string; categoryKey: string } | null;
  getMobileGroupId: (categoryKey: string, subgroupId: string | null) => number | null;
  getFolderColor: (pathKey: string) => TabGroupColor | null;
  isFolderProtected: (pathKey: string) => boolean;
  getFolderPickerOptions: (excludeChromeId?: string) => Array<{ id: string; label: string; depth: number }>;
  getActiveTabInWindow: () => chrome.tabs.Tab | undefined;
  sendBg: (msg: BackgroundRequest) => Promise<Record<string, unknown>>;
  showToast: (message: string, opts?: { undoAvailable?: boolean; tone?: 'neutral' | 'error' | 'success' }) => void;
  openCategorySettings: (categoryKey: string) => void;
  toggleGroupExpanded: (kind: 'category' | 'subgroup', id: string) => void;
  triggerSubgroupRename: (subgroupId: string) => void;
  refreshPanel: () => Promise<void>;
}

type ToastOpts = { undoAvailable?: boolean; tone?: 'neutral' | 'error' | 'success' };
type ActionOpts = { fallbackMsg?: string; undo?: boolean; tone?: 'neutral' | 'error' | 'success'; formatMessage?: (d: Record<string, unknown>) => string | null };
type BgOutcome = { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

const DIVIDER: ContextMenuEntry = { kind: 'divider' };
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const strField = (obj: Record<string, unknown>, key: string): string | null =>
  typeof obj[key] === 'string' && (obj[key] as string).trim() ? (obj[key] as string) : null;
const act = (id: string, label: string, onSelect: () => void, extra?: { danger?: boolean; disabled?: boolean }): ContextMenuEntry =>
  ({ kind: 'action', id, label, onSelect, ...extra });

function parseHttpUrl(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /\s|[\x00-\x1f\x7f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch { return null; }
}

function isLiveTabCategory(cat: CategoryEntry): boolean {
  if (!isTabCategoryEnabled(cat)) return false;
  const scope = (cat as Record<string, unknown>).scope;
  return scope === undefined || scope === 'both' || scope === 'tabs';
}

function collectSubtreeHttpUrls(node: chrome.bookmarks.BookmarkTreeNode, out: string[]): void {
  if (Array.isArray(node.children)) { node.children.forEach((c) => collectSubtreeHttpUrls(c, out)); return; }
  const safe = parseHttpUrl(node.url);
  if (safe) out.push(safe);
}

async function callBg(deps: ContextMenuHostDeps, msg: BackgroundRequest): Promise<BgOutcome> {
  try {
    const raw = await deps.sendBg(msg);
    if (raw?.ok === false) return { ok: false, error: strField(raw, 'error') ?? 'Action failed.' };
    const inner = isRecord(raw?.data) ? raw.data : (raw ?? {});
    if (inner.ok === false) return { ok: false, error: strField(inner, 'error') ?? 'Action failed.' };
    return { ok: true, data: inner };
  } catch (err) {
    return { ok: false, error: err instanceof Error && err.message ? err.message : 'Action failed.' };
  }
}

async function runBgAction(deps: ContextMenuHostDeps, msg: BackgroundRequest, opts: ActionOpts = {}): Promise<boolean> {
  const res = await callBg(deps, msg);
  if (!res.ok) { deps.showToast(res.error, { tone: 'error' }); return false; }
  await deps.refreshPanel();
  const text = opts.formatMessage ? opts.formatMessage(res.data) : (strField(res.data, 'message') ?? strField(res.data, 'undoLabel') ?? opts.fallbackMsg ?? null);
  if (text) {
    const rawUndo = typeof res.data.undoAvailable === 'boolean' ? res.data.undoAvailable : Boolean(opts.undo || res.data.undoLabel);
    deps.showToast(text, { undoAvailable: res.data.closedCount === 0 ? false : rawUndo, tone: opts.tone ?? 'neutral' });
  }
  return true;
}

async function submitDialogBg(deps: ContextMenuHostDeps, msg: BackgroundRequest, successMsg: string, toastOpts?: ToastOpts): Promise<string | null> {
  const res = await callBg(deps, msg);
  if (!res.ok) return res.error;
  await deps.refreshPanel();
  deps.showToast(successMsg, toastOpts);
  return null;
}

const formatCloseResult = (fallback: string) => (data: Record<string, unknown>): string | null => {
  const explicit = strField(data, 'message') ?? strField(data, 'undoLabel');
  if (explicit) return explicit;
  const skipped = typeof data.skippedProtected === 'number' ? data.skippedProtected : 0;
  if (data.closedCount === 0 && skipped > 0) return skipped === 1 ? 'Protected tab kept open.' : `Kept ${skipped} protected tabs open.`;
  return fallback;
};

async function runDirectChromeOp(deps: ContextMenuHostDeps, fn: () => Promise<unknown>, fallbackError: string): Promise<void> {
  try { await fn(); await deps.refreshPanel(); } catch (err) {
    deps.showToast(err instanceof Error && err.message ? err.message : fallbackError, { tone: 'error' });
  }
}

async function openFolderUrlsInNewWindow(deps: ContextMenuHostDeps, folderId: string): Promise<void> {
  if (!chrome.bookmarks?.getSubTree || !chrome.windows?.create) { deps.showToast('Chrome Bookmarks or Windows API unavailable.', { tone: 'error' }); return; }
  try {
    const [root] = await chrome.bookmarks.getSubTree(folderId);
    const urls: string[] = [];
    if (root) collectSubtreeHttpUrls(root, urls);
    const capped = urls.slice(0, BOOKMARK_FOLDER_OPEN_MAX);
    if (capped.length === 0) { deps.showToast('No valid http(s) bookmarks to open.', { tone: 'error' }); return; }
    await chrome.windows.create({ url: capped });
    await deps.refreshPanel();
  } catch (err) {
    deps.showToast(err instanceof Error && err.message ? err.message : 'Could not open in new window.', { tone: 'error' });
  }
}

/** Builds context menu entries for a live browser tab row. */
export function buildLiveTabMenuEntries(
  target: { tabId: number; categoryKey: string | null; subgroupId: string | null; index: number },
  deps: ContextMenuHostDeps,
): ContextMenuEntry[] {
  const tab = deps.getTabById(target.tabId);
  const loc = deps.getLiveCategoryKeyForTab(target.tabId);
  const categoryKey = target.categoryKey ?? loc?.categoryKey ?? null;
  const subgroupId = target.subgroupId ?? loc?.subgroupId ?? null;
  const insertIndex = (typeof tab?.index === 'number' ? tab.index : target.index) + 1;
  const isPinned = Boolean(tab?.pinned);
  const isMuted = Boolean(tab?.mutedInfo?.muted);
  const categories = deps.getCategories().filter(isLiveTabCategory);
  const httpUrl = parseHttpUrl(tab?.url ?? tab?.pendingUrl);
  const hostname = httpUrl ? normalizeRuleDomain(httpUrl) : null;

  const entries: ContextMenuEntry[] = [
    act('tab-new-below', 'New tab below', () => void runBgAction(deps, { type: 'tmto:openTabInTarget', windowId: deps.windowId, categoryKey, subgroupId, insertIndex })),
    act('tab-reload', 'Reload', () => void runDirectChromeOp(deps, () => chrome.tabs.reload(target.tabId), 'Could not reload tab.')),
    act('tab-duplicate', 'Duplicate', () => void runDirectChromeOp(deps, () => chrome.tabs.duplicate(target.tabId), 'Could not duplicate tab.')),
    act('tab-toggle-pin', isPinned ? 'Unpin tab' : 'Pin tab', () => void runDirectChromeOp(deps, () => chrome.tabs.update(target.tabId, { pinned: !isPinned }), 'Could not update tab pin state.')),
    act('tab-toggle-mute', isMuted ? 'Unmute tab' : 'Mute tab', () => void runDirectChromeOp(deps, () => chrome.tabs.update(target.tabId, { muted: !isMuted }), 'Could not update tab mute state.')),
    DIVIDER,
    {
      kind: 'expandable', id: 'tab-move-category', label: 'Move to category',
      items: categories.map((cat) => ({
        id: `move-cat-${cat.categoryKey}`, label: cat.label, color: cat.color,
        current: cat.categoryKey === categoryKey, meta: cat.categoryKey === categoryKey ? 'Current' : undefined,
        onSelect: () => void runBgAction(deps, { type: 'tmto:moveTab', windowId: deps.windowId, tabId: target.tabId, categoryKey: cat.categoryKey, subgroupId: null }, { fallbackMsg: `Moved to ${cat.label}`, undo: true }),
      })),
    },
  ];

  if (httpUrl && hostname && !isNeutralLaunchpad(httpUrl) && categoryKey !== null) {
    const catLabel = categories.find((c) => c.categoryKey === categoryKey)?.label ?? categoryKey;
    const rule = deps.getDomainRuleForHost(hostname);
    const checked = Boolean(rule && rule.categoryKey === categoryKey);
    entries.push({
      kind: 'checkbox', id: 'tab-always-open-domain', label: `Always open ${hostname} in ${catLabel}`, checked,
      onSelect: () => void (checked
        ? runBgAction(deps, { type: 'tmto:removeDomainRule', domain: hostname }, { fallbackMsg: `Unpinned ${hostname}` })
        : runBgAction(deps, { type: 'tmto:pinDomainRule', domain: hostname, categoryKey }, { fallbackMsg: `Always open ${hostname} in ${catLabel}`, tone: 'success' })),
    });
  }

  entries.push(
    act('tab-bookmark', 'Bookmark tab', () => void runBgAction(deps, { type: 'tmto:bookmarkLiveTab', windowId: deps.windowId, tabId: target.tabId, categoryKey }, { fallbackMsg: 'Bookmarked tab.', undo: true, tone: 'success' })),
    DIVIDER,
    act('tab-close', 'Close', () => void runBgAction(deps, { type: 'tmto:closeTab', windowId: deps.windowId, tabId: target.tabId }, { undo: true, formatMessage: formatCloseResult('Closed tab.') })),
  );

  if (categoryKey !== null) {
    entries.push(act('tab-close-others', 'Close other tabs in group', () =>
      void runBgAction(deps, { type: 'tmto:closeOtherTabsInGroup', windowId: deps.windowId, tabId: target.tabId, categoryKey, subgroupId }, { undo: true, formatMessage: formatCloseResult('Closed other tabs in group.') })));
  }
  return entries;
}

/** Builds context menu entries for a live category or subgroup header. */
export function buildLiveGroupMenuEntries(
  target: { kind: 'category' | 'subgroup'; categoryKey: string; subgroupId: string | null; title: string; tabCount: number; expanded: boolean },
  deps: ContextMenuHostDeps,
): ContextMenuEntry[] {
  const mobileGroupId = deps.getMobileGroupId(target.categoryKey, target.subgroupId);
  const isSubgroup = target.kind === 'subgroup' && target.subgroupId !== null;
  const entries: ContextMenuEntry[] = [
    act('group-new-tab', 'New tab in group', () => void runBgAction(deps, { type: 'tmto:openTabInTarget', windowId: deps.windowId, categoryKey: target.categoryKey, subgroupId: target.subgroupId })),
    act('group-toggle-expand', target.expanded ? 'Collapse' : 'Expand', () => deps.toggleGroupExpanded(target.kind, isSubgroup ? target.subgroupId! : target.categoryKey)),
    isSubgroup
      ? act('group-rename-subgroup', 'Rename subgroup...', () => deps.triggerSubgroupRename(target.subgroupId!))
      : act('group-edit-category', 'Edit category...', () => deps.openCategorySettings(target.categoryKey)),
    mobileGroupId !== null
      ? act('group-mobile-toggle', 'Ungroup from Chrome & Mobile', () => void runBgAction(deps, { type: 'tmto:dissolveMobileGroup', windowId: deps.windowId, categoryKey: target.categoryKey, subgroupId: target.subgroupId }, { fallbackMsg: 'Ungrouped from Chrome & Mobile', undo: true }))
      : act('group-mobile-toggle', 'Sync to Mobile (Chrome Group)', () => void runBgAction(deps, { type: 'tmto:pushToMobileGroup', windowId: deps.windowId, categoryKey: target.categoryKey, subgroupId: target.subgroupId }, { fallbackMsg: 'Synced to Mobile (Chrome Group)', undo: true })),
  ];

  if (target.kind === 'category' && target.tabCount >= 3) {
    entries.push(act('group-split-intents', 'Split into Intents', () => void runBgAction(deps, { type: 'tmto:splitCategory', windowId: deps.windowId, categoryKey: target.categoryKey }, {
      undo: true, formatMessage: (d) => { const n = typeof d.subgroupsCreated === 'number' ? d.subgroupsCreated : 0; return n > 0 ? `Split into ${n} subgroup${n === 1 ? '' : 's'}` : (strField(d, 'fallbackReason') ?? 'No distinct subgroups found'); },
    })));
  }
  if (isSubgroup) {
    entries.push(act('group-dissolve-subgroup', 'Dissolve subgroup up', () => void runBgAction(deps, { type: 'tmto:dissolveSubgroup', windowId: deps.windowId, subgroupId: target.subgroupId! }, {
      undo: true, formatMessage: (d) => `Dissolved into ${strField(d, 'parentLabel') ?? 'parent category'}`,
    })));
  }

  entries.push(
    act('group-save-close', 'Save and close group', () => void runBgAction(deps, { type: 'tmto:saveAndCloseGroup', windowId: deps.windowId, categoryKey: target.categoryKey, subgroupId: target.subgroupId }, { undo: true, tone: 'success', formatMessage: formatCloseResult(`Saved and closed ${target.title}.`) })),
    act('group-move-new-window', 'Move group to new window', () => void runBgAction(deps, { type: 'tmto:moveGroupToNewWindow', windowId: deps.windowId, categoryKey: target.categoryKey, subgroupId: target.subgroupId }, { fallbackMsg: `Moved ${target.title} to new window.` })),
    DIVIDER,
    act('group-close-all', 'Close all tabs in group', () => void runBgAction(deps, { type: 'tmto:closeGroup', windowId: deps.windowId, categoryKey: target.categoryKey, subgroupId: target.subgroupId }, { undo: true, formatMessage: formatCloseResult(`Closed ${target.title}.`) }), { danger: true }),
  );
  return entries;
}

/** Builds context menu entries and dialog launchers for an individual bookmark item. */
export function buildBookmarkItemMenuEntries(
  target: { chromeId: string; parentId: string; index: number; title: string; url: string },
  anchor: { x: number; y: number },
  restoreFocusEl: HTMLElement | null,
  deps: ContextMenuHostDeps,
): ContextMenuEntry[] {
  const safeUrl = parseHttpUrl(target.url);
  const openUrl = (fn: (url: string) => Promise<unknown>, errMsg: string): void => {
    if (!safeUrl) { deps.showToast('Cannot open unsafe or invalid URL.', { tone: 'error' }); return; }
    void runDirectChromeOp(deps, () => fn(safeUrl), errMsg);
  };

  return [
    act('bm-open-new-tab', 'Open in new tab', () => openUrl((url) => chrome.tabs.create({ windowId: deps.windowId, url, active: true }), 'Could not open bookmark.'), { disabled: !safeUrl }),
    act('bm-open-bg-tab', 'Open in background tab', () => openUrl((url) => chrome.tabs.create({ windowId: deps.windowId, url, active: false }), 'Could not open bookmark.'), { disabled: !safeUrl }),
    act('bm-open-new-window', 'Open in new window', () => openUrl((url) => chrome.windows.create({ url }), 'Could not open bookmark in new window.'), { disabled: !safeUrl }),
    DIVIDER,
    act('bm-edit', 'Edit...', () => deps.menu.openDialog(anchor, {
      title: 'Edit bookmark', confirmLabel: 'Save',
      fields: [{ name: 'title', label: 'Name', value: target.title }, { name: 'url', label: 'URL', value: target.url, type: 'url' }],
      onSubmit: async (values) => {
        const title = (values.title ?? '').trim(), validUrl = parseHttpUrl(values.url);
        if (!title) return 'Bookmark name cannot be empty.';
        if (!validUrl) return 'Enter a valid http:// or https:// URL.';
        return submitDialogBg(deps, { type: 'tmto:updateBookmark', id: target.chromeId, title, url: validUrl }, 'Bookmark updated.', { tone: 'success' });
      },
    }, restoreFocusEl)),
    act('bm-copy-url', 'Copy URL', () => {
      if (!navigator.clipboard?.writeText) { deps.showToast('Clipboard unavailable.', { tone: 'error' }); return; }
      void navigator.clipboard.writeText(target.url).then(() => deps.showToast('URL copied.')).catch(() => deps.showToast('Could not copy URL.', { tone: 'error' }));
    }),
    act('bm-move-folder', 'Move to folder...', () => deps.menu.openDialog(anchor, {
      title: 'Move bookmark to folder', confirmLabel: 'Move',
      folderOptions: deps.getFolderPickerOptions().map((o) => ({ ...o, current: o.id === target.parentId })),
      onSubmit: async ({ folderId }) => (!folderId ? 'Select a destination folder.' : submitDialogBg(deps, { type: 'tmto:moveBookmark', id: target.chromeId, parentId: folderId, index: -1 }, 'Bookmark moved.', { undoAvailable: true })),
    }, restoreFocusEl)),
    DIVIDER,
    act('bm-delete', 'Delete', () => void runBgAction(deps, { type: 'tmto:deleteBookmark', id: target.chromeId }, { fallbackMsg: 'Deleted bookmark.', undo: true }), { danger: true }),
  ];
}

/** Builds context menu entries and dialog launchers for a bookmark folder. */
export function buildBookmarkFolderMenuEntries(
  target: { chromeFolderId: string; title: string; pathKey: string; bookmarkCount: number },
  anchor: { x: number; y: number },
  restoreFocusEl: HTMLElement | null,
  deps: ContextMenuHostDeps,
): ContextMenuEntry[] {
  const activeTab = deps.getActiveTabInWindow();
  const activeUrl = parseHttpUrl(activeTab?.url ?? activeTab?.pendingUrl);
  const isProtected = deps.isFolderProtected(target.pathKey);

  return [
    act('folder-open-all', `Open all (${target.bookmarkCount})`, () => void runBgAction(deps, { type: 'tmto:openBookmarkFolderAsSubgroup', folderId: target.chromeFolderId, windowId: deps.windowId }, { fallbackMsg: `Opened ${target.title}`, undo: true })),
    act('folder-open-new-window', 'Open all in new window', () => void openFolderUrlsInNewWindow(deps, target.chromeFolderId)),
    act('folder-open-sync-mobile', 'Open all & Sync to Mobile', () => void runBgAction(deps, { type: 'tmto:openBookmarkFolderSyncMobile', folderId: target.chromeFolderId, windowId: deps.windowId }, { fallbackMsg: `Opened & synced ${target.title}`, tone: 'success' })),
    DIVIDER,
    act('folder-rename', 'Rename...', () => deps.menu.openDialog(anchor, {
      title: 'Rename folder', confirmLabel: 'Save', fields: [{ name: 'title', label: 'Name', value: target.title }],
      onSubmit: async (values) => {
        const title = (values.title ?? '').trim();
        return !title ? 'Folder name cannot be empty.' : submitDialogBg(deps, { type: 'tmto:updateBookmark', id: target.chromeFolderId, title }, 'Folder renamed.', { tone: 'success' });
      },
    }, restoreFocusEl)),
    act('folder-new-subfolder', 'New folder...', () => deps.menu.openDialog(anchor, {
      title: 'New folder', confirmLabel: 'Create', fields: [{ name: 'title', label: 'Name', value: '', placeholder: 'Folder name' }],
      onSubmit: async (values) => {
        const title = (values.title ?? '').trim();
        return !title ? 'Folder name cannot be empty.' : submitDialogBg(deps, { type: 'tmto:createBookmarkFolder', parentId: target.chromeFolderId, title }, 'Folder created.', { tone: 'success' });
      },
    }, restoreFocusEl)),
    act('folder-add-current-tab', 'Add current tab here', () => {
      if (!activeUrl) return;
      void runBgAction(deps, { type: 'tmto:createBookmark', parentId: target.chromeFolderId, title: (activeTab?.title ?? '').trim() || activeUrl, url: activeUrl }, { fallbackMsg: 'Added bookmark.', tone: 'success' });
    }, { disabled: !activeUrl }),
    {
      kind: 'color-row', id: 'folder-color', label: 'Folder color', selectedColor: deps.getFolderColor(target.pathKey),
      onSelect: (color) => void runBgAction(deps, { type: 'tmto:setBookmarkFolderColor', pathKey: target.pathKey, color }, { fallbackMsg: color ? `Folder color set to ${color}.` : 'Folder color reset.' }),
    },
    {
      kind: 'checkbox', id: 'folder-protect', label: 'Protect from Reorganize', checked: isProtected,
      onSelect: () => void runBgAction(deps, { type: 'tmto:toggleProtectedFolder', pathKey: target.pathKey, isProtected: !isProtected }, { fallbackMsg: !isProtected ? 'Folder protected from Reorganize.' : 'Folder protection removed.' }),
    },
    DIVIDER,
    act('folder-delete', 'Delete folder', () => void runBgAction(deps, { type: 'tmto:deleteBookmarkFolder', folderId: target.chromeFolderId }, { fallbackMsg: 'Deleted folder.', undo: true }), { danger: true }),
  ];
}

/** Builds context menu entries for a TMTO saved bookmark bundle. */
export function buildSavedBundleMenuEntries(
  target: { folderId: string; categoryKey: string; title: string },
  deps: ContextMenuHostDeps,
): ContextMenuEntry[] {
  return [
    act('bundle-restore', 'Restore tabs', () => void runBgAction(deps, { type: 'tmto:openBookmarkBundleKeep', folderId: target.folderId, windowId: deps.windowId, categoryKey: target.categoryKey }, { fallbackMsg: `Restored ${target.title}`, undo: true })),
    act('bundle-restore-new-window', 'Restore in new window', () => void openFolderUrlsInNewWindow(deps, target.folderId)),
    act('bundle-restore-sync-mobile', 'Restore & Sync to Mobile', () => void runBgAction(deps, { type: 'tmto:openBookmarkFolderSyncMobile', folderId: target.folderId, windowId: deps.windowId, targetCategoryKey: target.categoryKey }, { fallbackMsg: `Restored & synced ${target.title}`, tone: 'success' })),
    DIVIDER,
    act('bundle-delete', 'Delete saved group', () => void runBgAction(deps, { type: 'tmto:deleteSavedBundle', folderId: target.folderId, categoryKey: target.categoryKey }, { fallbackMsg: 'Deleted saved group.', undo: true }), { danger: true }),
  ];
}

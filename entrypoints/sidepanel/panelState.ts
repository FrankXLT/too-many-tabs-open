import type {
  ActiveRunState, ActivityEntry, BackgroundRequest, BackgroundResponse, CategoryEntry,
  ChromeBookmarkRoot, ClosedWindowSnapshot, CrossSourceCategoryMatches, DeviceInfo,
  DomainRulesSummary, ModelCache, PanelTabItem, Preferences, SavedBookmarkBundle,
  SecretsStore, TabGroupColor, TaxonomyEnvelope, VirtualTreeState, Wave7PanelSnapshot,
} from '../../src/models/types';
import type { Wave6SettingsSnapshot } from '../../src/models/wave6Types';
import { listSavedBundles } from '../../src/bookmarks/bookmarkStore';
import { listChromeBookmarkRootsExcludingSaved } from '../../src/bookmarks/bookmarkTree';
import { buildCrossSourceMatches, getUnopenedRollupCategories } from '../../src/grouping/crossSourceMatcher';
import { isTabProtected } from '../../src/grouping/groupExecutor';
import { hasNonMobileNativeGroups } from '../../src/grouping/mobileGroupBridge';
import { getActiveRun, getActivityLog } from '../../src/storage/activityLog';
import { getWave6SettingsSnapshot } from '../../src/storage/correctionTracker';
import { getDomainRulesSummary } from '../../src/storage/domainRuleStore';
import { getBookmarkFolderColors } from '../../src/storage/folderColorStore';
import {
  ensureDeviceInfo, getModelCache, getPreferences, getSecrets, getTaxonomy, peekUndoStack,
} from '../../src/storage/localStore';
import { readAllDeviceSnapshots } from '../../src/storage/syncStore';
import { getVirtualTree } from '../../src/storage/virtualTreeStore';
import { getWave7PanelSnapshot } from '../../src/storage/wave7Store';
import { listRecentlyClosedWindows } from '../../src/storage/windowPersistence';

/** Full snapshot of extension state rendered by the Side Panel UI. */
export interface PanelData {
  currentWindowId: number;
  device: DeviceInfo;
  taxonomy: TaxonomyEnvelope;
  secrets: SecretsStore;
  modelCache: ModelCache | null;
  preferences: Preferences;
  tree: VirtualTreeState;
  currentTabs: PanelTabItem[];
  allTabsCount: number;
  nativeGroupCount: number;
  hasNativeGroups: boolean;
  crossSourceByCategory: Record<string, CrossSourceCategoryMatches>;
  savedBundlesByCategory: Record<string, SavedBookmarkBundle[]>;
  bookmarkRoots: ChromeBookmarkRoot[];
  unopenedRollup: CategoryEntry[];
  undoCount: number;
  undoTopLabel: string | null;
  activeRun: ActiveRunState;
  activityLog: ActivityEntry[];
  remoteDeviceCount: number;
  domainRules: DomainRulesSummary | null;
  closedWindows: ClosedWindowSnapshot[];
  pinnedDomains: Map<string, string>;
  activeWindowMobileGroups: Record<string, number>;
  bookmarkFolderColors: Record<string, TabGroupColor>;
  wave6: Wave6SettingsSnapshot | null;
  wave7: Wave7PanelSnapshot | null;
}

/** UI interaction callbacks for the two-level virtual tab tree. */
export interface TreeCallbacks {
  onFocusTab: (tabId: number, windowId: number) => void;
  onCloseTab: (tabId: number) => void;
  onToggleMute: (tabId: number, nextMuted: boolean) => void;
  onToggleCategory: (categoryKey: string) => void;
  onToggleSubgroup: (subgroupId: string) => void;
  onExpandCategory?: (categoryKey: string) => void;
  onExpandSubgroup?: (subgroupId: string) => void;
  onSplitCategory: (categoryKey: string) => void;
  onSaveCloseCategory: (categoryKey: string) => void;
  onCloseCategory: (categoryKey: string) => void;
  onDissolveSubgroup: (subgroupId: string) => void;
  onSaveCloseSubgroup: (categoryKey: string, subgroupId: string) => void;
  onCloseSubgroup: (categoryKey: string, subgroupId: string) => void;
  onRenameSubgroup: (subgroupId: string, nextTitle: string) => void;
  onMoveTab: (
    tabId: number, categoryKey: string | null, subgroupId: string | null, targetIndex?: number,
  ) => void;
  onReorderCategories: (orderedCategoryKeys: string[]) => void;
  onReorderSubgroup: (subgroupId: string, targetCategoryKey: string, targetIndex: number) => void;
  onTogglePinDomain: (url: string, categoryKey: string, currentlyPinnedToCat: boolean) => void;
  onToggleMobileGroup: (categoryKey: string, subgroupId: string | null, isActive: boolean) => void;
}

/** UI interaction callbacks for cross-window, cross-device, and bookmark sources. */
export interface CrossSourceCallbacks {
  onPullTabs: (tabIds: number[], categoryKey: string) => void;
  onFocusWindowTab: (windowId: number, tabId: number) => void;
  onOpenDeviceTabs: (
    items: Array<{ title: string; url: string; subgroupTitle: string | null }>, categoryKey: string,
  ) => void;
  onRestoreItem: (bookmarkId: string, categoryKey: string, subgroupTitle?: string | null) => void;
  onRestoreAndClear: (folderId: string, categoryKey: string, selectedIds?: string[]) => void;
}

/** Creates an HTML element with optional class name and plain-text content. */
export function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K, className?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Formats an ISO timestamp string as a compact local time label. */
export function formatActivityTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Formats an ISO timestamp string as a concise relative time label. */
export function formatRelativeTime(iso: string, nowMs = Date.now()): string {
  const date = new Date(iso);
  const ts = date.getTime();
  if (Number.isNaN(ts)) return '';
  const diffMs = nowMs - ts;
  if (diffMs < -60_000) {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  const diffSec = Math.max(0, Math.floor(diffMs / 1000));
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${Math.max(1, diffMin)}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** Splits an activity message into a bold summary and muted detail line. */
export function splitActivityMessage(message: string): { summary: string; detail: string } {
  const cleaned = message.trim().replace(/^\[\d{1,2}:\d{2}(?::\d{2})?[^\]]*\]\s*/, '').trim();
  let bestIdx = -1;
  let bestLen = 0;
  for (const sep of [' — ', ': '] as const) {
    const idx = cleaned.indexOf(sep);
    if (idx > 0 && (bestIdx === -1 || idx < bestIdx)) { bestIdx = idx; bestLen = sep.length; }
  }
  if (bestIdx > 0) {
    return { summary: cleaned.slice(0, bestIdx).trim(), detail: cleaned.slice(bestIdx + bestLen).trim() };
  }
  const parenIdx = /\)\.?$/.test(cleaned) ? cleaned.lastIndexOf(' (') : cleaned.indexOf(' (');
  if (parenIdx <= 0) return { summary: cleaned, detail: '' };
  return {
    summary: cleaned.slice(0, parenIdx).trim(),
    detail: cleaned.slice(parenIdx + 2).trim().replace(/\)\.?$/, '').trim(),
  };
}

/** Extracts a single uppercase fallback monogram from a URL hostname or tab title. */
export function getHostnameInitial(url: string, title: string): string {
  try {
    const ch = new URL(url).hostname.replace(/^www\./i, '').match(/[a-z0-9]/i)?.[0];
    if (ch) return ch.toUpperCase();
  } catch { /* fallback to title */ }
  return title.trim().match(/[a-z0-9]/i)?.[0]?.toUpperCase() ?? '?';
}

/** Sends a typed request to the background service worker with safe error wrapping. */
export async function sendBg<T>(request: BackgroundRequest): Promise<BackgroundResponse<T>> {
  try {
    const res = await chrome.runtime.sendMessage<BackgroundRequest, BackgroundResponse<T>>(request);
    if (!res || typeof res.ok !== 'boolean') {
      return { ok: false, error: 'No response from background service worker.' };
    }
    return res;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Background request failed.' };
  }
}

async function resolveCurrentWindowId(): Promise<number> {
  try {
    const current = await chrome.windows.getCurrent();
    if (typeof current.id === 'number') return current.id;
  } catch { /* fallback to getLastFocused */ }
  try {
    const focused = await chrome.windows.getLastFocused();
    if (typeof focused.id === 'number') return focused.id;
  } catch { /* ignore when no browser window is focused */ }
  return -1;
}

async function queryLiveTabGroups(windowId: number): Promise<chrome.tabGroups.TabGroup[]> {
  if (windowId < 0 || !chrome.tabGroups?.query) return [];
  try { return await chrome.tabGroups.query({ windowId }); } catch { return []; }
}

function buildPinnedDomainsMap(domainRules: DomainRulesSummary | null): Map<string, string> {
  const map = new Map<string, string>();
  for (const rule of domainRules?.rules ?? []) {
    if (rule.pinned) map.set(rule.domain, rule.categoryKey);
  }
  return map;
}

function buildCurrentTabItems(
  allTabs: chrome.tabs.Tab[], windowId: number, taxonomy: TaxonomyEnvelope, tree: VirtualTreeState,
): { currentTabs: PanelTabItem[]; openCounts: Record<string, number> } {
  const winState = tree.windows[String(windowId)];
  const currentTabs = allTabs
    .filter((t): t is chrome.tabs.Tab & { id: number } => t.windowId === windowId && typeof t.id === 'number')
    .sort((a, b) => a.index - b.index)
    .map((t) => ({
      tabId: t.id, windowId: t.windowId, index: t.index,
      title: t.title || t.url || 'Untitled', url: t.url || t.pendingUrl || '',
      favIconUrl: t.favIconUrl, active: Boolean(t.active), audible: Boolean(t.audible),
      muted: Boolean(t.mutedInfo?.muted),
      pinned: Boolean(t.pinned), protected: isTabProtected(t, taxonomy.protectedTabs),
      assignedBy: winState?.assignments[String(t.id)]?.assignedBy,
      ...(typeof t.groupId === 'number' && t.groupId >= 0 ? { nativeGroupId: t.groupId } : {}),
    }));
  const openCounts: Record<string, number> = {};
  for (const tab of currentTabs) {
    const key = winState?.assignments[String(tab.tabId)]?.categoryKey;
    if (key) openCounts[key] = (openCounts[key] ?? 0) + 1;
  }
  return { currentTabs, openCounts };
}

/** Loads all Chrome, local, session, sync, and bookmark state needed for the Side Panel. */
export async function loadPanelData(): Promise<PanelData> {
  const currentWindowId = await resolveCurrentWindowId();
  const [
    allTabs, liveTabGroups, device, taxonomy, secrets, modelCache,
    preferences, tree, undoStack, activeRun, activityLog, closedWindows,
  ] = await Promise.all([
    chrome.tabs.query({}), queryLiveTabGroups(currentWindowId), ensureDeviceInfo(),
    getTaxonomy(), getSecrets(), getModelCache(), getPreferences(),
    getVirtualTree(), peekUndoStack(), getActiveRun(), getActivityLog(),
    listRecentlyClosedWindows().catch(() => []),
  ]);
  const [remoteSnapshots, savedBundlesByCategory, bookmarkRoots, domainRules, bookmarkFolderColors, wave6, wave7] = await Promise.all([
    readAllDeviceSnapshots(device.deviceId), listSavedBundles(taxonomy.categories),
    listChromeBookmarkRootsExcludingSaved().catch(() => []),
    getDomainRulesSummary(taxonomy).catch(() => null),
    getBookmarkFolderColors().catch(() => ({})),
    getWave6SettingsSnapshot(taxonomy).catch(() => null),
    getWave7PanelSnapshot().catch(() => null),
  ]);
  const { currentTabs, openCounts } = buildCurrentTabItems(allTabs, currentWindowId, taxonomy, tree);
  const crossSourceByCategory = buildCrossSourceMatches({
    currentWindowId, allLocalTabs: allTabs, tree, categories: taxonomy.categories,
    remoteSnapshots, savedBundlesByCategory: {}, localDeviceId: device.deviceId,
    protectedTabs: taxonomy.protectedTabs,
  });
  const activeWinState = tree.windows[String(currentWindowId)];
  const topUndo = undoStack.length > 0 ? undoStack[undoStack.length - 1] : undefined;
  return {
    currentWindowId, device, taxonomy, secrets, modelCache, preferences, tree,
    currentTabs, allTabsCount: allTabs.length, nativeGroupCount: liveTabGroups.length,
    hasNativeGroups: hasNonMobileNativeGroups(activeWinState, liveTabGroups),
    crossSourceByCategory, savedBundlesByCategory, bookmarkRoots,
    unopenedRollup: getUnopenedRollupCategories(taxonomy.categories, openCounts, crossSourceByCategory),
    undoCount: undoStack.length, undoTopLabel: topUndo?.label ?? null,
    activeRun, activityLog, remoteDeviceCount: remoteSnapshots.length,
    domainRules, closedWindows, pinnedDomains: buildPinnedDomainsMap(domainRules),
    activeWindowMobileGroups: { ...(activeWinState?.mobileGroups ?? {}) },
    bookmarkFolderColors,
    wave6,
    wave7,
  };
}

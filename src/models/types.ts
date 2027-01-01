/**
 * Canonical TypeScript data contracts for Too Many Tabs Open (TMTO).
 * Leaf module: zero runtime code and pure type contracts.
 */

import type { ActiveRunPhase, OrganizeTimingMetrics } from './wave3Types';
import type {
  BookmarkReorgMode,
  BookmarkReorgScopeOptions,
  ReorgProposal,
  ToolbarSliceRequest,
} from './wave5Types';
import type { GraduationAction, ScopedRuleKind } from './wave6Types';
import type { Wave7MessageRequest } from './wave7Types';
import type { Wave7fMessageRequest } from './wave7fTypes';
import type { AiEngineMode, Wave8MessageRequest } from './wave8Types';
export type { BookmarkMoveUndoMeta, Wave7fActionResult, Wave7fMessageRequest } from './wave7fTypes';

/** Chrome native tab group colors (`chrome.tabGroups.ColorEnum`). */
export type TabGroupColor =
  | 'grey'
  | 'blue'
  | 'red'
  | 'yellow'
  | 'green'
  | 'pink'
  | 'purple'
  | 'cyan'
  | 'orange';

/** Controls how freely the AI/local grouper may invent new topic groups. */
export type FreedomMode = 'strict' | 'balanced' | 'flexible';

/** Controls which tabs/windows participate in an organize run. */
export type ScopeMode = 'organize_ungrouped' | 'clean_window' | 'clean_all_windows';

/**
 * Preserves unknown top-level or item-level JSON properties across client versions
 * during envelope read-modify-write cycles.
 */
export type WithUnknownFields<T> = T & Record<string, unknown>;

/** Protected-tab guard configuration (never passed to AI, never moved, never closed). */
export interface ProtectedConfig {
  ignorePinned: boolean;
  ignoreAudible: boolean;
  protectedDomains: string[];
}

/** Standing category configuration stored inside the taxonomy envelope. */
export type CategoryEntry = WithUnknownFields<{
  categoryKey: string;
  label: string;
  enabled: boolean;
  description: string;
  excludeHints: string[];
  color: TabGroupColor;
  bookmarkFolderPath: string;
  matchDomains: string[];
  keywords: string[];
  lastActiveAt: string | null;
  appliesToTabs?: boolean;
  appliesToBookmarks?: boolean;
}>;

/** Versioned taxonomy document (`tmto:taxonomy` / `TMTO/tmto-taxonomy.json`). */
export type TaxonomyEnvelope = WithUnknownFields<{
  schemaVersion: 1;
  revision: number;
  updatedAt: string;
  originDeviceId: string;
  protectedTabs: ProtectedConfig;
  categories: CategoryEntry[];
  wave7eNewsSeeded?: boolean;
}>;

/** Wave 5 manual-drag correction ledger entry (dormant in Waves 1-4). */
export type CorrectionEntry = WithUnknownFields<{
  domain: string;
  pathPrefix: string;
  titleTokens: string[];
  openerQuery: string;
  fromCategoryKey: string;
  toCategoryKey: string;
  count: number;
  lastSeenAt: string;
  graduatedToRule: boolean;
}>;

/** Versioned correction ledger document (`tmto:correctionLedger` / `TMTO/tmto-corrections.json`). */
export type CorrectionLedgerEnvelope = WithUnknownFields<{
  schemaVersion: 1;
  revision: number;
  updatedAt: string;
  originDeviceId: string;
  correctionLedger: CorrectionEntry[];
}>;

/** Single parked tab snapshot inside `tmto-park-<groupUuid>.json` (Wave 3+). */
export type ParkedTabRecord = WithUnknownFields<{
  tabUuid: string;
  url: string;
  title: string;
  searchQuery: string | null;
  openerTabUuid: string | null;
  dwellMs: number;
  viewed: boolean;
  thumbInline: string | null;
  thumbRef: string | null;
}>;

/** Lightweight parked-group summary inside `tmto-index.json` (Wave 3+). */
export type ParkedGroupSummary = WithUnknownFields<{
  groupUuid: string;
  fileId: string;
  parentCategoryKey: string;
  title: string;
  color: TabGroupColor;
  purposeNote: string;
  tabCount: number;
  previewThumbRefs: string[];
  windowProfile: string | null;
  lastActiveAt: string;
  parkedAt: string;
  restoredAt: string | null;
  originDeviceLabel: string;
}>;

/** Immutable/versioned per-group parked snapshot (`tmto-park-<groupUuid>.json`, Wave 3+). */
export type ParkedGroupFile = WithUnknownFields<{
  schemaVersion: 1;
  groupUuid: string;
  parentCategoryKey: string;
  title: string;
  color: TabGroupColor;
  purposeNote: string;
  windowProfile: string | null;
  lastActiveAt: string;
  originDeviceId: string;
  originDeviceLabel: string;
  parkedAt: string;
  tabs: ParkedTabRecord[];
}>;

/** Offline Drive sync queue state (`tmto:syncQueue`, Wave 2+). */
export interface SyncQueueState {
  pendingParkUuids: string[];
  taxonomyDirty: boolean;
}

/** Machine-local device identity metadata (`tmto:device`). */
export interface DeviceInfo {
  deviceId: string;
  deviceLabel: string;
  windowProfile: string | null;
}

/** Machine-local secrets (`tmto:secrets`, never synced to Drive). */
export interface SecretsStore {
  geminiApiKey?: string;
  geminiModel?: string;
}

/** Verified Gemini model entry cached locally (`tmto:modelCache`). */
export interface CachedModelEntry {
  id: string;
  displayName: string;
  isFastTier: boolean;
}

/** Locally cached list of verified `generateContent` Gemini models (`tmto:modelCache`). */
export interface ModelCache {
  verifiedAt: string;
  models: CachedModelEntry[];
}

/** User organize preferences (`tmto:preferences`). */
export interface Preferences {
  freedomMode: FreedomMode;
  scopeMode: ScopeMode;
  organizeWithIntents?: boolean;
  organizeScopeAll?: boolean;
  learnFromDrags?: boolean;
  liveTabsMaxDepth?: 1 | 2;
  minSubgroupItems?: number;
  softMaxSubgroupItems?: number;
  bookmarksMaxDepth?: 1 | 2 | 3;
  aiEngineMode?: AiEngineMode;
}

/** Per-tab assignment provenance tracked in `chrome.storage.session` (`tmto:provenance`). */
export interface ProvenanceEntry {
  assignedBy: 'rule' | 'ai' | 'user';
  assignedGroupKey: string;
  updatedAt: string;
}

/** Pre-mutation state of a single tab captured for Undo restore. */
export interface UndoTabRecord {
  windowId: number;
  tabId: number;
  index: number;
  groupId: number;
  title: string | null;
  color: TabGroupColor | null;
  collapsed: boolean;
}

export type {
  BookmarkTreeRootKind,
  ChromeBookmarkFolderNode,
  ChromeBookmarkLeafNode,
  ChromeBookmarkRoot,
  ChromeBookmarkTreeItem,
  ClosedTabUndoRecord,
  CrossSourceCategoryMatches,
  DeviceSyncSnapshot,
  ExternalLinkDropResult,
  OpenBookmarksResult,
  OtherDeviceTabMatch,
  OtherWindowTabMatch,
  PanelTabItem,
  SavedBookmarkBundle,
  SavedBookmarkItem,
  SavedBundleUndoBackup,
  SyncDeviceTab,
  UndoSnapshot,
  UndoSnapshotKind,
  VirtualSubgroup,
  VirtualTabAssignment,
  VirtualTreeState,
  VirtualTreeWindowState,
} from './treeTypes';

export * from './wave3Types';
export * from './wave5Types';
export * from './wave6Types';
export * from './wave7Types';
export * from './wave8Types';

/** Short-lived session lock guarding listeners during batch tab mutations (`tmto:mutationLock`). */
export interface MutationLock {
  token: string;
  expiresAt: number;
}

/** Four-signal redacted structural payload sent per eligible tab to AI grouping. */
export interface TabSignalContext {
  i: number;
  title: string;
  subdomainHost: string;
  pathStem: string;
  currentGroup: string | null;
  parentOpenerGroup: string | null;
  stripIndex: number;
  leftNeighborGroup: string | null;
  leftNeighborDomain: string | null;
  rightNeighborGroup: string | null;
  rightNeighborDomain: string | null;
  isBaseline: boolean;
  tetherGroupId?: string;
  parentSearchQuery?: string;
  coDwellPeerIndex?: number;
  isChameleonHub?: boolean;
  isLaunchpad?: boolean;
  entityTokens?: string[];
}

/** Existing user-created manual tab group exposed as a first-class grouping target. */
export interface ManualGroupTarget {
  title: string;
  color: TabGroupColor;
  groupId?: number;
  windowId?: number;
}

/** Enabled category summary passed inside `GroupPlanInput`. */
export interface PromptCategoryInput {
  categoryKey: string;
  label: string;
  description: string;
  excludeHints: string[];
}

/** Canonical AI grouping/splitting request payload (`GroupPlan` / `SplitPlan`). */
export interface GroupPlanInput {
  mode: 'group' | 'split';
  scopeMode: ScopeMode;
  freedomMode: FreedomMode;
  parentCategoryKey: string | null;
  categories: PromptCategoryInput[];
  existingManualGroups: Array<{ title: string; color: TabGroupColor }>;
  recentCorrections: CorrectionEntry[];
  tabs: TabSignalContext[];
  minSubgroupItems?: number;
  softMaxSubgroupItems?: number;
}

/** Single group entry returned by the AI or deterministic grouper. */
export interface GroupProposal {
  categoryKey: string;
  title: string;
  isStandingBase: boolean;
  purposeNote: string;
  tabIndices: number[];
}

/** Validated grouping/splitting output plan. */
export interface GroupingPlan {
  groups: GroupProposal[];
}

/** Raw model metadata returned by Gemini `GET /v1beta/models`. */
export interface GeminiRawModel {
  name?: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
}

/** Thinking level supported for Gemini 4 organize requests. */
export type GeminiThinkingLevel = 'MINIMAL' | 'LOW';

/** Summary returned to UI callers after running an organize or clean action. */
export interface OrganizeRunResult {
  engine: 'ai' | 'local';
  scopeMode: ScopeMode;
  freedomMode: FreedomMode;
  groupedCount: number;
  skippedProtectedCount: number;
  unchangedCount: number;
  newGroupsCreated: number;
  fallbackReason?: string;
  modelUsed?: string;
  thinkingLevel?: GeminiThinkingLevel;
  elapsedMs?: number;
  emptyReason?: string;
  metrics?: OrganizeTimingMetrics;
}

/** Summary returned after closing or saving-and-closing a virtual category or subgroup. */
export interface CloseGroupResult {
  closedCount: number;
  skippedProtected: number;
  bookmarkFolderIds?: string[];
  undoLabel: string;
}

/** Summary returned after splitting a category into nested intent subgroups. */
export interface SplitCategoryResult {
  engine: 'ai' | 'local';
  subgroupsCreated: number;
  movedTabs: number;
  fallbackReason?: string;
  modelUsed?: string;
  thinkingLevel?: GeminiThinkingLevel;
}

/** Summary returned after restoring a saved Bookmark bundle or single item. */
export interface RestoreBookmarkResult {
  openedCount: number;
  createdSubgroupTitle: string | null;
  clearedFolder: boolean;
}

/** Enriched tab descriptor produced after protected-tab filtering and URL normalization. */
export interface EligibleTabInfo {
  tabId: number;
  windowId: number;
  index: number;
  url: string;
  title: string;
  groupId: number;
  openerTabId?: number;
  currentGroupTitle: string | null;
  currentGroupColor: TabGroupColor | null;
  currentGroupKey: string | null;
  isManualGroup: boolean;
  subdomainHost: string;
  pathStem: string;
  registrableDomain: string;
  signal: TabSignalContext;
}

/** Severity tone for live extension activity log entries. */
export type ActivityTone = 'info' | 'success' | 'warning' | 'error';

/** Single timestamped activity entry stored in `chrome.storage.session` (`tmto:activityLog`). */
export type ActivityEntry = {
  id: string;
  at: string;
  tone: ActivityTone;
  message: string;
};

/** Kind of background operation currently running in the service worker. */
export type ActiveRunKind =
  | 'organize'
  | 'organize_intents'
  | 'split'
  | 'undo'
  | 'verify_models'
  | 'close'
  | 'save_close'
  | 'sync'
  | 'mobile'
  | 'rehydrate'
  | 'bookmark_autosort'
  | 'bookmark_reorg';

/** Live background execution state stored in `chrome.storage.session` (`tmto:activeRun`). */
export type ActiveRunState = {
  running: boolean;
  kind: ActiveRunKind | null;
  startedAt: string | null;
  phase?: ActiveRunPhase;
  startedAtMs?: number | null;
  completedElapsedMs?: number | null;
  phaseMessage?: string | null;
};

/** Discriminated request messages sent from UI surfaces to the background service worker. */
export type BackgroundRequest =
  | { type: 'tmto:organize'; scopeMode: ScopeMode; freedomMode: FreedomMode; activeWindowId?: number; withIntents?: boolean }
  | { type: 'tmto:splitCategory'; windowId: number; categoryKey: string }
  | { type: 'tmto:dissolveSubgroup'; windowId: number; subgroupId: string }
  | { type: 'tmto:renameSubgroup'; windowId: number; subgroupId: string; title: string }
  | { type: 'tmto:reorderCategories'; windowId: number; orderedCategoryKeys: string[] }
  | { type: 'tmto:reorderSubgroup'; windowId: number; subgroupId: string; targetCategoryKey: string; targetIndex: number }
  | { type: 'tmto:moveTab'; windowId: number; tabId: number; categoryKey: string | null; subgroupId: string | null; targetIndex?: number }
  | { type: 'tmto:closeTab'; windowId: number; tabId: number }
  | { type: 'tmto:closeGroup'; windowId: number; categoryKey: string; subgroupId: string | null }
  | { type: 'tmto:saveAndCloseGroup'; windowId: number; categoryKey: string; subgroupId: string | null }
  | { type: 'tmto:pullTabs'; sourceTabIds: number[]; targetWindowId: number; categoryKey: string; subgroupId: string | null }
  | { type: 'tmto:openDeviceTabs'; items: Array<{ title: string; url: string; subgroupTitle: string | null }>; targetWindowId: number; categoryKey: string }
  | { type: 'tmto:restoreBookmarkItem'; bookmarkId: string; windowId: number; categoryKey: string; subgroupTitle?: string | null }
  | { type: 'tmto:restoreAndClearBundle'; folderId: string; windowId: number; categoryKey: string; selectedBookmarkIds?: string[] }
  | { type: 'tmto:openBookmarkBundleKeep'; folderId: string; windowId: number; categoryKey: string }
  | { type: 'tmto:openSingleBookmark'; bookmarkId: string; windowId: number; categoryKey?: string | null; subgroupTitle?: string | null }
  | { type: 'tmto:openBookmarkFolderAsSubgroup'; folderId: string; windowId: number; targetCategoryKey?: string | null }
  | { type: 'tmto:openBookmarkFolderAutoSort'; folderId: string; windowId: number; withIntents?: boolean }
  | { type: 'tmto:openExternalLink'; url: string; windowId: number; title?: string; categoryKey?: string | null; subgroupId?: string | null }
  | { type: 'tmto:ungroupNativeStrip'; windowId: number }
  | { type: 'tmto:openLooseTab'; windowId: number }
  | { type: 'tmto:pinDomainRule'; domain: string; categoryKey: string }
  | { type: 'tmto:removeDomainRule'; domain: string }
  | { type: 'tmto:clearLearnedDomainRules' }
  | { type: 'tmto:getDomainRules' }
  | { type: 'tmto:focusWindowTab'; windowId: number; tabId: number }
  | { type: 'tmto:pushToMobileGroup'; windowId: number; categoryKey: string; subgroupId: string | null }
  | { type: 'tmto:dissolveMobileGroup'; windowId: number; categoryKey: string; subgroupId: string | null }
  | { type: 'tmto:reopenClosedWindow'; snapshotId: string }
  | { type: 'tmto:openClosedWindowTab'; snapshotId: string; tabIndex: number; targetWindowId: number }
  | { type: 'tmto:dismissClosedWindow'; snapshotId: string }
  | { type: 'tmto:rehydrateWindow'; windowId: number; snapshotId?: string }
  | { type: 'tmto:syncNow' }
  | { type: 'tmto:undo' }
  | { type: 'tmto:verifyModels' }
  | { type: 'tmto:getStatus' }
  | ({ type: 'tmto:setBookmarkToolbarState' } & ToolbarSliceRequest)
  | { type: 'tmto:previewBookmarkReorg'; mode: BookmarkReorgMode; scope: BookmarkReorgScopeOptions; guidance: string }
  | { type: 'tmto:tweakBookmarkReorg'; proposal: ReorgProposal; instruction: string }
  | { type: 'tmto:acceptBookmarkReorg'; proposal: ReorgProposal }
  | { type: 'tmto:getWave6State' }
  | { type: 'tmto:pinScopedRule'; hubHost: string; scopeKind: ScopedRuleKind; scopeValue: string; categoryKey: string }
  | { type: 'tmto:removeScopedRule'; hubHost: string; scopeKind: ScopedRuleKind; scopeValue: string }
  | { type: 'tmto:setLearnFromDrags'; enabled: boolean }
  | { type: 'tmto:clearPendingCorrections' }
  | { type: 'tmto:resolveGraduation'; signatureKey: string; action: GraduationAction }
  | { type: 'tmto:addCustomChameleonHub'; hubHost: string }
  | { type: 'tmto:removeCustomChameleonHub'; hubHost: string }
  | { type: 'tmto:setBookmarkFolderColor'; pathKey: string; color: TabGroupColor | null }
  | Wave7MessageRequest
  | Wave7fMessageRequest
  | Wave8MessageRequest;

/** Standard response envelope returned by the background service worker. */
export type BackgroundResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; kind?: string };

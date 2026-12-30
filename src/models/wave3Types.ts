/**
 * Wave 3 TypeScript data contracts for domain rules, combined one-pass intent
 * grouping, live status phases, window fingerprint rehydration, and mobile
 * tab-group strip export. Leaf module: zero runtime code and zero imports.
 */

/** Compact 5-element tuple stored in `DomainRulesEnvelope` for sync-safe packing. */
export type DomainRuleTuple = [
  domain: string,
  categoryKey: string,
  hitCount: number,
  lastUsedEpochMin: number,
  pinnedFlag: 0 | 1,
];

/** Hydrated domain-to-category rule entry used by local and UI callers. */
export type DomainRule = {
  domain: string;
  categoryKey: string;
  hitCount: number;
  lastUsedEpochMin: number;
  pinned: boolean;
};

/** Versioned local/synced domain rules store (`tmto:domainRules`). */
export type DomainRulesEnvelope = {
  schemaVersion: 1;
  updatedAt: string;
  rules: DomainRuleTuple[];
  [key: string]: unknown;
};

/** Match result returned when classifying a tab against learned or pinned rules. */
export type DomainRuleMatch = {
  rule: DomainRule;
  confidence: 'pinned' | 'high' | 'learned';
};

/** Result returned after pinning a domain rule (or rejecting when pinned cap is reached). */
export type DomainRulePinResult =
  | { ok: true; rule: DomainRule; evictedDomain: string | null }
  | { ok: false; capped: true; error: string };

/** Summary payload returned to UI callers displaying domain rules and sync budget usage. */
export type DomainRulesSummary = {
  totalCount: number;
  pinnedCount: number;
  learnedCount: number;
  maxRules: number;
  shardCount: number;
  totalSyncBytes: number;
  rules: DomainRule[];
};

/** Organize execution mode: categories only or combined category + intent split. */
export type OrganizeMode = 'group' | 'group_and_split';

/** Live execution phase reported by `ActiveRunState` for the top status indicator. */
export type ActiveRunPhase = 'idle' | 'local_rules' | 'sending' | 'waiting' | 'complete' | 'error';

/** Per-stage timing and routing metrics attached to `OrganizeRunResult`. */
export type OrganizeTimingMetrics = {
  localRulesMs: number;
  geminiMs: number;
  totalMs: number;
  localCount: number;
  aiCount: number;
  modelId: string;
  mode: OrganizeMode;
};

/** Intent subgroup proposal nested inside a `CombinedCategoryProposal`. */
export type CombinedIntentProposal = {
  label: string;
  tabs: number[];
};

/** Category proposal with optional nested intent subgroups from combined one-pass AI output. */
export type CombinedCategoryProposal = {
  target: string;
  tabs: number[];
  intents: CombinedIntentProposal[];
};

/** Validated combined grouping + intent splitting plan produced in a single AI pass. */
export type CombinedGroupingPlan = {
  groups: CombinedCategoryProposal[];
  droppedNotes: string[];
};

/** Normalized tab entry recorded inside a window fingerprint or closed-window snapshot. */
export type WindowFingerprintTab = {
  urlSig: string;
  reopenUrl: string;
  title: string;
  position: number;
  categoryKey: string | null;
  subgroupKey: string | null;
  pinned: boolean;
};

/** Normalized subgroup descriptor recorded inside a window fingerprint. */
export type WindowFingerprintSubgroup = {
  key: string;
  categoryKey: string;
  title: string;
  sortOrder: number;
  collapsed: boolean;
  origin: 'ai' | 'local' | 'bookmark' | 'user';
};

/** Active Chrome window structural fingerprint for restart/re-open rehydration. */
export type WindowFingerprint = {
  windowId: number;
  updatedAt: string;
  collapsedCategories: string[];
  subgroups: WindowFingerprintSubgroup[];
  tabs: WindowFingerprintTab[];
};

/** Snapshot of a recently closed organized Chrome window retained for one-click reopen. */
export type ClosedWindowSnapshot = {
  snapshotId: string;
  closedAt: string;
  collapsedCategories: string[];
  subgroups: WindowFingerprintSubgroup[];
  tabs: WindowFingerprintTab[];
  categoryKeys: string[];
  tabCount: number;
};

/** Versioned local window fingerprint & closed-window archive (`tmto:windowFingerprints`). */
export type WindowFingerprintsEnvelope = {
  schemaVersion: 1;
  updatedAt: string;
  active: Record<string, WindowFingerprint>;
  closed: ClosedWindowSnapshot[];
  [key: string]: unknown;
};

/** Target virtual category or subgroup scope for on-demand Mobile Group strip export. */
export type MobileGroupScope = {
  windowId: number;
  categoryKey: string;
  subgroupId: string | null;
};

/** Summary returned after pushing a virtual category or subgroup to Chrome's native tab strip. */
export type MobileGroupPushResult = {
  groupId: number;
  tabCount: number;
  scopeKey: string;
  title: string;
  undoLabel?: string;
};

/** Summary returned after dissolving a Mobile Group back out of Chrome's native tab strip. */
export type MobileGroupDissolveResult = {
  dissolvedCount: number;
  scopeKey: string;
  undoLabel?: string;
};

/** Summary returned after reopening a recently closed window snapshot. */
export type ReopenClosedWindowResult = {
  windowId: number;
  tabCount: number;
  subgroupCount: number;
};

/** Summary returned after focusing a tab in another window (restoring minimized windows if needed). */
export type FocusWindowTabResult = {
  focused: boolean;
  restoredFromMinimized: boolean;
};

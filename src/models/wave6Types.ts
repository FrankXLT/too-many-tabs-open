/**
 * Wave 6 TypeScript data contracts for scoped chameleon-hub rules, live dwell &
 * search-tether provenance, session drag locks, drag-learning graduation, and
 * 4-tier classification precedence. Leaf module: zero runtime code and zero runtime imports.
 */

import type { DomainRuleTuple } from './wave3Types';

/** Scope discriminator for chameleon-hub rules: path, resource, hostport, or title. */
export type ScopedRuleKind = 'p' | 'r' | 'h' | 't';

/** Compact 7-element tuple stored in `DomainRulesEnvelope` for scoped chameleon-hub rules. */
export type ScopedRuleTuple = [
  hubHost: string,
  categoryKey: string,
  hitCount: number,
  lastUsedEpochMin: number,
  pinnedFlag: 0 | 1,
  scopeKind: ScopedRuleKind,
  scopeValue: string,
];

/** Union of domain-level and scoped chameleon-hub rule tuples. */
export type AnyRuleTuple = DomainRuleTuple | ScopedRuleTuple;

/** Hydrated scoped chameleon-hub rule entry exposed to local callers and UI surfaces. */
export type ScopedRule = {
  hubHost: string;
  categoryKey: string;
  scopeKind: ScopedRuleKind;
  scopeValue: string;
  hitCount: number;
  lastUsedEpochMin: number;
  pinned: boolean;
  displayLabel: string;
};

/** Built-in or user-defined chameleon hub classification kind. */
export type ChameleonHubKind =
  | 'drive'
  | 'code'
  | 'forum'
  | 'media'
  | 'shopping'
  | 'wiki'
  | 'notes'
  | 'lan_port'
  | 'custom';

/** Descriptor identifying a recognized chameleon hub host and its UI label. */
export type ChameleonHubDescriptor = {
  hubHost: string;
  shortLabel: string;
  kind: ChameleonHubKind;
  isCustom: boolean;
};

/** In-session manual drag lock pinning a tab to a user-chosen category/subgroup. */
export type SessionDragLock = {
  categoryKey: string;
  subgroupId: string | null;
  lockedAtMs: number;
  lockedDomain: string;
  lockedTokens: string[];
};

/** Per-tab live provenance record tracking dwell, search tether, opener, and drag locks. */
export type TabProvenanceRecord = {
  tabId: number;
  windowId: number;
  url: string;
  registrableDomain: string;
  title: string;
  entityTokens: string[];
  activatedAtMs: number | null;
  lastQualifiedAtMs: number | null;
  openerTabId: number | null;
  openerTokens: string[];
  searchEpochId: string | null;
  searchQuery: string | null;
  activeSearchEpochId: string | null;
  activeSearchQuery: string | null;
  isLaunchpad: boolean;
  isAuthSink: boolean;
  isChameleonHub: boolean;
  sessionDragLock: SessionDragLock | null;
};

/** Co-dwell association linking two tabs frequently visited in sequence around shared tokens. */
export type CoDwellBond = {
  bondId: string;
  windowId: number;
  tabIds: [number, number];
  sharedTokens: string[];
  updatedAtMs: number;
  expiresAtMs: number;
};

/** Recent tab activation sample used to detect co-dwell transitions within a window. */
export type DwellSwitchEntry = {
  tabId: number;
  atMs: number;
  isLaunchpad: boolean;
  isAuthSink: boolean;
  isChameleonHub: boolean;
};

/** Session-persisted dwell & tether provenance state (`chrome.storage.session`). */
export type DwellProvenanceState = {
  schemaVersion: 1;
  activeTabByWindow: Record<string, { tabId: number; activatedAtMs: number }>;
  focusedWindowId: number | null;
  tabs: Record<string, TabProvenanceRecord>;
  recentSwitchesByWindow: Record<string, DwellSwitchEntry[]>;
  bonds: Record<string, CoDwellBond>;
  updatedAtMs: number;
};

/** User decision action for a pending drag-learning graduation prompt. */
export type GraduationAction = 'save_scoped' | 'save_host' | 'dismiss';

/** Aggregated manual drag pattern eligible for graduation into a durable rule. */
export type GraduationSignature = {
  signatureKey: string;
  isChameleonHub: boolean;
  hubLabel: string;
  host: string;
  scopeKind: ScopedRuleKind | null;
  scopeValue: string | null;
  displayPattern: string;
  fromCategoryKey: string | null;
  toCategoryKey: string;
  toCategoryLabel: string;
  count: number;
  lastSeenAt: string;
  dismissed: boolean;
  graduatedToRule: boolean;
};

/** Optional Wave 6 provenance hints attached to redacted tab signals for AI grouping. */
export type Wave6ProvenanceHint = {
  tetherGroupId?: string;
  parentSearchQuery?: string;
  coDwellPeerIndex?: number;
  isChameleonHub?: boolean;
  isLaunchpad?: boolean;
  entityTokens?: string[];
};

/** Settings & graduation status snapshot returned to the UI for Wave 6 controls. */
export type Wave6SettingsSnapshot = {
  learnFromDrags: boolean;
  customChameleonHubs: string[];
  scopedRules: ScopedRule[];
  pendingGraduation: GraduationSignature | null;
  pendingDragCount: number;
};

/** Precedence tier (1 = strongest local/user signal, 4 = AI/fallback). */
export type PrecedenceTier = 1 | 2 | 3 | 4;

/** Deterministic local classification decision resolved prior to AI grouping. */
export type PrecedenceDecision = {
  tabId: number;
  tier: PrecedenceTier;
  categoryKey: string;
  subgroupId: string | null;
  reason: string;
  assignedBy: 'rule' | 'user' | 'opener';
  pinned: boolean;
  tetherGroupId?: string;
};

/** Versioned store of user-configured custom chameleon hub hosts. */
export type Wave6ChameleonHubsEnvelope = {
  schemaVersion: 1;
  hubs: string[];
  [extra: string]: unknown;
};

/** Extracted scoped rule candidate derived from a chameleon-hub tab URL/title. */
export type ScopedCandidate = {
  hubHost: string;
  scopeKind: ScopedRuleKind;
  scopeValue: string;
  displayLabel: string;
};

/** Result returned after resolving a drag-learning graduation action. */
export type Wave6GraduationResult = {
  ok: boolean;
  savedRuleLabel?: string;
  error?: string;
};

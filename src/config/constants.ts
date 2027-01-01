import type {
  CategoryEntry,
  CorrectionLedgerEnvelope,
  Preferences,
  ProtectedConfig,
  TabGroupColor,
  TaxonomyEnvelope,
} from '../models/types';

/** Current persisted envelope schema version. */
export const SCHEMA_VERSION = 1 as const;

/** Maximum snapshots retained in the session Undo ring buffer. */
export const UNDO_STACK_MAX = 5;

/** Maximum entries retained in the correction ledger. */
export const CORRECTION_LEDGER_MAX = 100;

/** Minimum active dwell time (ms) before recording tab context/thumbnails. */
export const DWELL_MS = 1500;

/** Soft cap (6 MB) for locally cached tab thumbnails in `chrome.storage.local`. */
export const THUMB_LRU_MAX_BYTES = 6 * 1024 * 1024;

/** TTL (ms) for the session mutation lock guarding batch tab moves. */
export const MUTATION_LOCK_TTL_MS = 30_000;

/** Gemini REST API base URL (v1beta). */
export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/** Default Gemini 4 model used when no model is explicitly selected. */
export const DEFAULT_GEMINI_MODEL = 'gemini-4-helium';

/** Hard timeout (ms) for Gemini REST calls before falling back to local rules. */
export const GEMINI_TIMEOUT_MS = 25_000;

/** Maximum entries retained in the session activity log. */
export const ACTIVITY_LOG_MAX = 60;

/** Group title and purpose note validation bounds. */
export const GROUP_TITLE_MIN_LEN = 2;
export const GROUP_TITLE_MAX_LEN = 36;
export const PURPOSE_NOTE_MAX_LEN = 120;

/** Canonical `chrome.storage.local`, `chrome.storage.session`, and `chrome.storage.sync` keys. */
export const STORAGE_KEYS = {
  local: {
    device: 'tmto:device',
    secrets: 'tmto:secrets',
    modelCache: 'tmto:modelCache',
    preferences: 'tmto:preferences',
    taxonomy: 'tmto:taxonomy',
    correctionLedger: 'tmto:correctionLedger',
    syncQueue: 'tmto:syncQueue',
    domainRules: 'tmto:domainRules',
    windowFingerprints: 'tmto:windowFingerprints',
    chameleonHubs: 'tmto:chameleonHubs',
    bookmarkFolderColors: 'tmto:bookmarkFolderColors',
    wave7State: 'tmto:wave7State',
  },
  session: {
    provenance: 'tmto:provenance',
    undoStack: 'tmto:undoStack',
    mutationLock: 'tmto:mutationLock',
    activityLog: 'tmto:activityLog',
    activeRun: 'tmto:activeRun',
    virtualTree: 'tmto:virtualTree',
    looseTabWindow: 'tmto:looseTabWindow',
    dwellProvenance: 'tmto:dwellProvenance',
  },
  sync: {
    taxonomy: 'tmto:sync:taxonomy',
    taxonomyMeta: 'tmto:sync:taxonomy:meta',
    taxonomyChunkPrefix: 'tmto:sync:taxonomy:c',
    devicePrefix: 'tmto:sync:dev:',
    rulesMeta: 'tmto:sync:rules:meta',
    rulesChunkPrefix: 'tmto:sync:rules:c',
    bookmarkFolderColors: 'tmto:sync:folderColors',
  },
} as const;

/** Named Chrome alarms (MV3 service-worker-safe debouncing). */
export const ALARM_NAMES = {
  syncFlush: 'tmto:syncFlush',
  rulesSyncFlush: 'tmto:rulesSyncFlush',
} as const;

/** Chrome Bookmarks hierarchy root under "Other Bookmarks". */
export const BOOKMARK_SAVED_ROOT_NAME = 'TMTO Saved';
/** Chrome Bookmarks backup root under "Other Bookmarks" (hidden from UI tree & AI reorg). */
export const BOOKMARK_BACKUPS_ROOT_NAME = 'TMTO Backups';
/** Maximum rolling backup folders retained under TMTO Backups. */
export const BOOKMARK_BACKUPS_MAX = 2;
/** Minimum links sharing a durable purpose before creating a Level-2 Purpose subfolder. */
export const BOOKMARK_REORG_PURPOSE_MIN = 3;

/** Chrome `chrome.storage.sync` hard limits and safe per-device budgets. */
export const SYNC_QUOTA_BYTES = 102_400;
export const SYNC_ITEM_MAX_BYTES = 8_192;
export const SYNC_CHUNK_SAFE_BYTES = 7_600;
export const SYNC_DEVICE_MAX_TABS = 80;
export const SYNC_TITLE_MAX_LEN = 80;
export const SYNC_URL_MAX_LEN = 300;
export const SYNC_DEBOUNCE_MINUTES = 0.5;
export const LOOSE_TAB_GUARD_TTL_MS = 4_000;

/** Wave 3 learned/pinned domain rules, window rehydration, and status indicator bounds. */
export const DOMAIN_RULES_MAX = 350;
export const DOMAIN_RULES_MAX_SHARDS = 3;
export const WINDOW_FINGERPRINTS_ACTIVE_MAX = 12;
export const CLOSED_WINDOWS_MAX = 3;
export const WINDOW_REHYDRATE_OVERLAP_MIN = 0.6;
export const STATUS_COMPLETE_HOLD_MS = 5_000;
/** Maximum number of bookmark tabs opened at once when opening a bookmark folder. */
export const BOOKMARK_FOLDER_OPEN_MAX = 40;
/** Maximum persisted bookmark folder color overrides. */
export const BOOKMARK_FOLDER_COLORS_MAX = 128;

/** Wave 6 (v0.6.0) Chameleon Hubs, drag-graduation, and co-dwell provenance bounds. */
export const CO_DWELL_WINDOW_MS = 600_000;
export const CO_DWELL_MAX_SWITCHES = 24;
export const DRAG_GRADUATION_THRESHOLD = 3;
export const CUSTOM_HUBS_MAX = 64;
export const PROVENANCE_MAX_TABS = 250;
export const PROVENANCE_MAX_BONDS = 64;
export const WAVE6_QUALIFIED_DWELL_MS = DWELL_MS;

/** Wave 7 hierarchy depth, subgroup density, and category count bounds. */
export const WAVE7_HIERARCHY = {
  MIN_SUBGROUP_FLOOR: 3,
  MIN_SUBGROUP_MAX: 8,
  DEFAULT_MIN_SUBGROUP_ITEMS: 3,
  SOFT_MAX_SUBGROUP_OPTIONS: [8, 10, 12, 15, 20] as const,
  DEFAULT_SOFT_MAX_SUBGROUP_ITEMS: 12,
  SOFT_MAX_SUBGROUP_MIN: 8,
  SOFT_MAX_SUBGROUP_MAX: 20,
  DEFAULT_LIVE_MAX_DEPTH: 2 as const,
  DEFAULT_BOOKMARKS_MAX_DEPTH: 2 as const,
  LIVE_TABS_CATEGORY_CAP: 12,
  MAX_TAXONOMY_CATEGORIES: 24,
} as const;

/** Wave 7 two-stage guardrail thresholds for category splitting. */
export const CATEGORY_SPLIT_GUARDRAIL = {
  STAGE1_LIVE_OVERFLOW: 9,
  STAGE1_BOOKMARK_OVERFLOW: 12,
  STAGE2_LIVE_MIN_CAT_ITEMS: 15,
  STAGE2_BOOKMARK_MIN_CAT_ITEMS: 30,
  STAGE2_MIN_TOTAL_SHARE: 0.35,
  STAGE2_LIVE_MIN_SLICE_ITEMS: 5,
  STAGE2_BOOKMARK_MIN_SLICE_ITEMS: 10,
  STAGE2_MIN_SLICE_SHARE: 0.25,
  STAGE2_MIN_SESSIONS: 2,
} as const;

/** Generic subgroup labels rejected during Wave 7 hierarchy pruning and normalization. */
export const JUNK_SUBGROUP_LABELS: ReadonlySet<string> = new Set([
  'misc',
  'miscellaneous',
  'other',
  'others',
  'general',
  'various',
  'assorted',
  'stuff',
  'uncategorized',
  'unsorted',
]);

/** All 9 valid Chrome tab group colors (`chrome.tabGroups.ColorEnum`). */
export const TAB_GROUP_COLORS: readonly TabGroupColor[] = [
  'grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange',
] as const;

/** Authentic Chrome daylight Material hex swatches for each tab group color. */
export const TAB_GROUP_COLOR_HEX: Record<TabGroupColor, string> = {
  grey: '#5F6368',
  blue: '#1A73E8',
  red: '#D93025',
  yellow: '#F9AB00',
  green: '#1E8E3E',
  pink: '#E52592',
  purple: '#9334E6',
  cyan: '#12B5CB',
  orange: '#E8710A',
};

/** Default protected-tab rules applied before any grouping or cleanup. */
export const DEFAULT_PROTECTED_TABS: ProtectedConfig = {
  ignorePinned: true,
  ignoreAudible: true,
  protectedDomains: ['router.lan', 'ha-dev.lan', '*.internal'],
};

/** Default Wave 8 AI engine mode (`'auto' | 'builtin' | 'cloud' | 'off'`). */
export const DEFAULT_AI_ENGINE_MODE = 'auto' as const;

/** Maximum tab/bookmark items eligible for automatic Chrome built-in AI routing. */
export const BUILT_IN_AI_AUTO_MAX_ITEMS = 40;

/** Maximum items sent per Chrome built-in AI prompt batch. */
export const BUILT_IN_AI_BATCH_CAP = 25;

/** Activity log label recorded when tabs/bookmarks are grouped via Chrome local AI. */
export const BUILT_IN_AI_ACTIVITY_LABEL = 'Grouped with Chrome local AI';

/** Default freedom, scope, Wave 6 (v0.6.0) drag-learning, and Wave 8 AI engine preferences. */
export const DEFAULT_PREFERENCES: Preferences = {
  freedomMode: 'balanced',
  scopeMode: 'organize_ungrouped',
  learnFromDrags: true,
  aiEngineMode: DEFAULT_AI_ENGINE_MODE,
};

const DEFAULT_CATEGORY_SPECS: ReadonlyArray<
  readonly [
    key: string,
    label: string,
    color: TabGroupColor,
    enabled: boolean,
    desc: string,
    excludeHints: readonly string[],
  ]
> = [
  ['productivity', 'Productivity', 'blue', true, 'Documents, spreadsheets, slides, cloud drives, notes, AI assistants, dashboards, dev or admin consoles, and workspace apps.', ['email inboxes', 'social feeds', 'store checkouts']],
  ['inbox', 'Inbox', 'cyan', true, 'Email, calendars, team chat, calls, and direct messaging portals including social-media DMs and Messenger.', ['social feeds', 'public forums', 'discussion threads']],
  ['social', 'Social', 'pink', true, 'Social media feeds, posts, comments, community forums, Reddit, and discussion threads.', ['email inboxes', 'direct-message portals']],
  ['shopping', 'Shopping', 'orange', true, 'Store listings, marketplaces, price checks, carts, buyer reviews, and order or package tracking.', []],
  ['finance', 'Finance', 'green', true, 'Banking, budgets, bills, taxes, insurance, employee benefits, healthcare or pharmacy portals, and government or licensing portals.', []],
  ['research', 'Research', 'purple', true, 'Long-form articles, wikis, tutorials, reference guides, recipes, and how-to lookups.', ['breaking news', 'daily news headlines', 'weather forecasts', 'live traffic alerts']],
  ['news', 'News', 'grey', true, 'Breaking, national, local, and world news, tech and industry news digests, weather forecasts and radar, live traffic or transit alerts, and daily sports scores.', ['deep technical documentation', 'how-to tutorials', 'reference manuals', 'two-way discussion forums']],
  ['entertainment', 'Entertainment', 'red', true, 'Streaming video, music, podcasts, gaming, live sports, and entertainment.', []],
  ['travel', 'Travel', 'yellow', true, 'Maps, flights, hotels, transit, restaurants, event tickets, and local outings.', []],
];

/** Nine universal starter categories shipped by default. */
export const DEFAULT_CATEGORIES: readonly CategoryEntry[] = DEFAULT_CATEGORY_SPECS.map(
  ([categoryKey, label, color, enabled, description, excludeHints]) => ({
    categoryKey,
    label,
    enabled,
    description,
    excludeHints: [...excludeHints],
    color,
    bookmarkFolderPath: `Other Bookmarks/${BOOKMARK_SAVED_ROOT_NAME}/${label}`,
    matchDomains: [],
    keywords: [],
    lastActiveAt: null,
  }),
);

/** Legacy category keys mapped to their canonical replacement key during migration. */
export const LEGACY_CATEGORY_KEY_ALIASES: Readonly<Record<string, string>> = {
  media: 'entertainment',
};

/** Default per-category surface scopes; omitted keys default to both tabs and bookmarks enabled. */
export const DEFAULT_CATEGORY_SCOPES: Readonly<
  Record<string, { appliesToTabs: boolean; appliesToBookmarks: boolean }>
> = {
  inbox: { appliesToTabs: true, appliesToBookmarks: false },
};

/** Creates a fresh deep copy of the default taxonomy envelope for the given device ID. */
export function createDefaultTaxonomy(deviceId: string): TaxonomyEnvelope {
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 1,
    updatedAt: new Date().toISOString(),
    originDeviceId: deviceId,
    protectedTabs: {
      ignorePinned: DEFAULT_PROTECTED_TABS.ignorePinned,
      ignoreAudible: DEFAULT_PROTECTED_TABS.ignoreAudible,
      protectedDomains: [...DEFAULT_PROTECTED_TABS.protectedDomains],
    },
    categories: DEFAULT_CATEGORIES.map((category) => ({
      ...category,
      excludeHints: [...category.excludeHints],
      matchDomains: [...category.matchDomains],
      keywords: [...category.keywords],
    })),
    wave7eNewsSeeded: true,
  };
}

/** Creates a fresh default correction ledger envelope for the given device ID. */
export function createDefaultCorrectionLedger(deviceId: string): CorrectionLedgerEnvelope {
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 1,
    updatedAt: new Date().toISOString(),
    originDeviceId: deviceId,
    correctionLedger: [],
  };
}

# Pillar 4 — Technical Specifications

Formal Manifest V3 contracts, wave-tagged WXT module budgets, local/session/sync storage schemas, deterministic virtual-tree, domain-rule, window-rehydration, mobile-bridge, bookmark-explorer, and Wave 5 unified-bookmark / guided-reorg algorithms, and structured AI output contracts for **TMTO - Tab Manager** (`Too Many Tabs Open` / `TMTO`). Baseline **Wave 1 (`v0.1.0`, commit `5ee7c1b`)**, **Wave 2–4 (`v0.2.0`–`v0.4.0`)** advance in **Wave 5 (`v0.5.0`)** with **`Unified` | `Roots`** merged bookmark trees (`unifiedBookmarkTree`), Option A zero-duplicate toolbar slicing (`toolbarSliceOps`), dry-run AI/local bookmark reorganization (`bookmarkReorgSchema`, `bookmarkReorgPlanner`, `bookmarkReorgExecutor`, `reorgSheetView`), rolling `TMTO Backups` (`2`), and `wave5-bookmark-edit` Undo—with zero new MV3 permissions.

---

## 1. Formal Manifest V3 Contract (Progressive by Wave)

### 1.1 Declared `permissions` & Action Surface

| Permission / Key | Wave | Purpose | Scope & Constraints |
| --- | --- | --- | --- |
| `name` / `short_name` | **W2C+** | Manifest identity (`name: "TMTO - Tab Manager"`, `short_name: "TMTO"`) | Applied to `wxt.config.ts` (`version: "0.4.0"`) and `entrypoints/sidepanel/index.html` `<title>` |
| `action.default_title` | **W2C+** | Toolbar action tooltip (`"TMTO - Tab Manager"`) | Paired with `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`; zero `default_popup` |
| `tabs` | **W1+** | Read `url`, `title`, `favIconUrl`, `pinned`, `audible`, `mutedInfo`, `openerTabId`; move/create/close/mute/activate tabs | Core for virtual tree strip ordering, `0 ms` pinned auto-route, `focusWindowTab`, `Save and Close`, `Pull here`, `tmto:closeTab`, `reopenClosedWindow`, bookmark/external-link opens, and Undo reopen |
| `tabGroups` | **W1–W5** | In W2: one-click `Ungroup Native Strip` migration helper. In W3+: also powers on-demand **`Send to Mobile`** (`pushToMobileGroup` / `dissolveMobileGroup` / `onRemoved` reconciliation) | Normal desktop organization never calls `chrome.tabs.group()`; `Send to Mobile` creates a collapsed native group only on user click and ungroups via `chrome.tabs.ungroup()` while open (zero closed Saved Tab Group zombie chips) |
| `storage` | **W1+** | Persist `chrome.storage.local`, `chrome.storage.session`, and `chrome.storage.sync` state | Local secrets/taxonomy/rules/window fingerprints, session virtual tree/Undo/activity, anti-fractured sync |
| `sidePanel` | **W2+** | Register Left-dockable Side Panel (`side_panel.default_path: "sidepanel.html"`) | Opens `"TMTO - Tab Manager"` Side Panel on toolbar click or `Alt+Shift+G` |
| `bookmarks` | **W2–W5** | Manage `Other Bookmarks / TMTO Saved`, `Other Bookmarks / TMTO Backups`, and `Unified` \| `Roots` trees across `Bookmarks Bar` / `Mobile Bookmarks` / `Other Bookmarks` | Powers `Save and Close`, `Open & Keep` / `Open & Clear`, `Subgroup` / `Auto-Sort`, Option A toolbar slicing, guided bookmark reorganization, Undo folder/backup restore, and live bookmark listeners |
| `alarms` | **W2+** | Service-worker-safe debounced sync flushes (`tmto:syncFlush`, `tmto:rulesSyncFlush` at `0.5 min` / `30s`) | Replaces ephemeral `setTimeout` timers across MV3 worker suspensions |
| `favicon` | **W2B+** | Serve local Chrome `/_favicon/?pageUrl=...&size=32` site icons (`src/ui/favicon.ts`) | Zero user install warning; falls back to monochrome wireframe globe (zero letter-circle avatars) |
| `optional_host_permissions` (`["<all_urls>"]`) | **W4+** | Deferred opt-in automatic `captureVisibleTab` dwell thumbnails | Zero install-time host warning; omitted in `v0.4.0`–`v0.5.0` manifests |

> **Zero New Permissions in Wave 3–5:** Declared permissions remain strictly `["tabs", "tabGroups", "storage", "sidePanel", "bookmarks", "alarms", "favicon"]`. `identity`, Google Cloud `oauth2`, `drive.file`, `activeTab`, `scripting`, `<all_urls>` install-time host permissions, and `action.default_popup` remain excluded.

### 1.2 Host Permissions & External API Scope

- **Wave 1–5 `host_permissions`:** `["https://generativelanguage.googleapis.com/*"]` only.
- **Deferred Thumbnail `optional_host_permissions`:** `["<all_urls>"]` requested strictly behind an explicit Settings opt-in for automatic `1500 ms` dwell thumbnails (`captureVisibleTab`); title, URL, opener staging, Bookmark Explorer, Unified Bookmarks, and external link drops operate with zero host grant.

### 1.3 Hard Chrome MV3 Limits, Commands & Sync Constants

- **Top-level `commands` (`v0.4.0`):** `_execute_action` (`Alt+Shift+G` for `default` and `mac`) toggles the TMTO Side Panel. Chrome docks the panel on the left via **Settings -> Appearance -> Side panel position**.
- **`chrome.tabGroups.ColorEnum` (`TAB_GROUP_COLOR_HEX`):** `grey` (`#5F6368`), `blue` (`#1A73E8`), `red` (`#D93025`), `yellow` (`#F9AB00`), `green` (`#1E8E3E`), `pink` (`#E52592`), `purple` (`#9334E6`), `cyan` (`#12B5CB`), `orange` (`#E8710A`). Used for Variant A1 full-across Category pills, `25%` translucent Subgroup pills, Option A trunk/branch lines, Settings category pills, CR2023 bookmark Category dots, and `Send to Mobile` native group colors.
- **`chrome.storage.sync` Hard Quotas & Anti-Fracturing Constants (`src/config/constants.ts`):**
  - `SYNC_QUOTA_BYTES = 102_400` (Chrome `QUOTA_BYTES`)
  - `SYNC_ITEM_MAX_BYTES = 8_192` (Chrome `QUOTA_BYTES_PER_ITEM`)
  - `SYNC_CHUNK_SAFE_BYTES = 7_600` (UTF-8 safe per-key payload ceiling)
  - `SYNC_DEVICE_MAX_TABS = 80`, `SYNC_TITLE_MAX_LEN = 80`, `SYNC_URL_MAX_LEN = 300`
  - `SYNC_DEBOUNCE_MINUTES = 0.5` (`30s` debounce via `ALARM_NAMES.syncFlush` and `ALARM_NAMES.rulesSyncFlush`)
- **Wave 3–5 Rules, Rehydration, Status & Bookmark Constants (`src/config/constants.ts`, `src/ui/statusFooter.ts`):**
  - `DOMAIN_RULES_MAX = 350`, `DOMAIN_RULES_MAX_SHARDS = 3` (max `3 × 7,600 B` UTF-8 sync chunks)
  - `WINDOW_FINGERPRINTS_ACTIVE_MAX = 12`, `CLOSED_WINDOWS_MAX = 3`, `WINDOW_REHYDRATE_OVERLAP_MIN = 0.6` (`60%`)
  - `STATUS_COMPLETE_HOLD_MS = 5_000`, `STATUS_ERROR_HOLD_MS = 7_000`, `TICK_INTERVAL_MS = 100` (`0.1s`), `BOOKMARK_FOLDER_OPEN_MAX = 40`
  - `BOOKMARK_BACKUPS_ROOT_NAME = "TMTO Backups"`, `BOOKMARK_BACKUPS_MAX = 2`, `BOOKMARK_REORG_PURPOSE_MIN = 3`
- **Runtime Guard & Retention Constants (`src/config/constants.ts`):**
  - `SCHEMA_VERSION = 1`, `UNDO_STACK_MAX = 5`, `ACTIVITY_LOG_MAX = 60`, `CORRECTION_LEDGER_MAX = 100`
  - `MUTATION_LOCK_TTL_MS = 30_000`, `LOOSE_TAB_GUARD_TTL_MS = 4_000`
  - `GROUP_TITLE_MIN_LEN = 2`, `GROUP_TITLE_MAX_LEN = 36`, `PURPOSE_NOTE_MAX_LEN = 120`
  - `DEFAULT_GEMINI_MODEL = "gemini-4-helium"`, `GEMINI_TIMEOUT_MS = 25_000`
- **Wave 4 Deferred Thumbnail & Capture Limits:** `DWELL_MS = 1500`, `THUMB_LRU_MAX_BYTES = 6 * 1024 * 1024` (`6 MB` within `chrome.storage.local` `10 MB` quota), global `captureVisibleTab` rate `<= 1 call/sec`, WebP `<= 320px` wide at quality `0.62`.
- **Wave 1–4 Live Model Verification & Cache:** Queries `GET https://generativelanguage.googleapis.com/v1beta/models` (`x-goog-api-key` header, following `nextPageToken`), filters strictly to **Gemini 4 text-generation models** supporting `"generateContent"` (Helium, Hydrogen, Carbon, Neon; excluding Gemini 1.x/2.x/3.x, deprecated `gemini-4-argon`, non-Gemini families, media/live/vision/robotics/computer-use/research/tuning variants, and duplicate `-latest`/dated aliases; re-filtered on cache read), sorts fastest-first (`Helium -> Hydrogen -> Carbon -> Neon`), caches in `tmto:modelCache`, and auto-migrates legacy non-Gemini-4 selections to `gemini-4-helium`.

---

## 2. WXT Plain-TypeScript Module Budget (Zero Vue, Zero WebLLM)

Every source file targets **`<= 500 lines`** (`650L` hard ceiling); every function targets **`<= 100 lines`**. Stack: **WXT + strict TypeScript + plain semantic HTML/CSS** (zero Vue, zero React, zero Tailwind runtime, zero WebLLM/WASM). Wave 1 `entrypoints/popup/` is superseded by `entrypoints/sidepanel/`.

| Path | Wave | Responsibility | Budget | Imports Allowed |
| --- | --- | --- | --- | --- |
| `wxt.config.ts` | W1–W4 | MV3 manifest `0.4.0` (`name: "TMTO - Tab Manager"`, `short_name: "TMTO"`, `action.default_title: "TMTO - Tab Manager"`), unchanged 7 permissions, `_execute_action` (`Alt+Shift+G`), Gemini host grant | `<= 140` | WXT config only |
| `entrypoints/background.ts` | W1–W4 | Service worker bootstrap: `openPanelOnActionClick`, `tabs`/`windows`/`tabGroups`/`alarms` listeners, `tmto:syncFlush`, `tmto:rulesSyncFlush`, opener inheritance, `maybeAutoRoutePinnedTab`, `tryRehydrateWindow`, `recordWindowClosed`, `reconcileMobileGroups` | `<= 260` | `src/*` |
| `entrypoints/sidepanel/index.html` | **W2–W5** | `TMTO - Tab Manager` DOM shell: `42px` header (`Organize`, Bookmarks toggle, `Reorganize ▾`, search, Undo, `+`, Gear), `#search-overlay`, `#view-tree`, `#view-bookmarks`, `#rollup-bar`, `#view-settings`, status strip, `#undo-toast` | `<= 260` | None |
| `entrypoints/sidepanel/styles.css` | **W2–W4** | CR2023 `light-dark()` tokens, `42px` header & `#search-overlay`, Variant A1 pills, Option A lines, `2px` drag indicators, `On Mobile` badge, `Domain Rules`, `Recently Closed Windows`, live status strip (`tabular-nums`), snackbar | `<= 500` | None |
| `entrypoints/sidepanel/bookmarks.css` | **W4–W5** | Bookmark Explorer & CR2023 right-edge layout: `Unified`\|`Roots` segmented toggle, `22×22px` toolbar slot, `7px` hover-expanding Category dot, saved bundle cards, category picker, `.external-drop-over` | `<= 420` | None |
| `entrypoints/sidepanel/reorgSheet.css` | **W5** | Menu-only `Reorganize ▾` scope sheet, 3 mode radios, 6 scope checkboxes, `Guidance...` input, dry-run proposal tree, `Accept · Tweak · Reject` action bar | `<= 460` | None |
| `entrypoints/sidepanel/panelState.ts` | **W2–W5** | Side Panel reactive state store, `TreeCallbacks` (pin, mobile group, external drop), runtime messaging client, `formatRelativeTime`, `splitActivityMessage`, `Restore selected (N)` count | `<= 320` | `src/models/*`, `src/config/*`, `src/ui/*` |
| `entrypoints/sidepanel/viewRouter.ts` | **W4–W5** | Exclusive `tabs \| bookmarks \| settings` view mode switcher, per-mode search query persistence, hierarchical `Escape` dismissal (incl. `Reorganize ▾` sheet) | `<= 180` | None |
| `entrypoints/sidepanel/externalDrop.ts` | **W4** | External `http:`/`https:` link drag-and-drop parser (`text/uri-list`, `text/plain`) and zone binder ignoring active internal tree drags | `<= 140` | `treeDragDrop` |
| `entrypoints/sidepanel/treeDragDrop.ts` | **W2C** | Isolated HTML5 drag-and-drop engine for Tab rows, Subgroup pills (intra- and cross-category re-parenting), Category pills, and Settings Category rows (`2px` midpoint insertion lines + `#tree-live-region` ARIA announcements) | `<= 320` | `src/models/*`, `panelState` |
| `entrypoints/sidepanel/treeView.ts` | **W2–W4** | Variant A1 virtual tree DOM renderer: loose tabs, full-across Category pills (`16×16` caret tile), `25%` Subgroup pills (`compareSubgroups`), `_favicon/` + globe fallback, hover Pin & Send to Mobile toggles, `On Mobile` badge, click-to-flip `Window N`, external drop zones, rollup | `<= 500` | `src/models/*`, `src/config/*`, `src/ui/*`, `panelState`, `treeDragDrop`, `externalDrop`, `closedWindowsView` |
| `entrypoints/sidepanel/bookmarksView.ts` | **W4–W5** | Side Panel Bookmark Explorer renderer: `Saved and Unloaded Groups`, `Unified` \| `Roots` toggle, CR2023 `22×22px` toolbar icon & `7px` expanding Category dot, clean system roots, `Subgroup`/`Open in`/`Auto-Sort` | `<= 500` | `src/bookmarks/*`, `src/config/*`, `src/models/*`, `src/storage/domainRuleStore`, `src/ui/*`, `closedWindowsView`, `panelState` |
| `entrypoints/sidepanel/reorgSheetView.ts` | **W5** | Pure DOM renderer for `Reorganize ▾` scope sheet (3 modes, 6 checkboxes, `Guidance...`, `Preview`), read-only proposed tree, inline `Tweak` loop, and `Accept · Reject` bar | `<= 380` | `src/models/*`, `src/ui/*`, `panelState` |
| `entrypoints/sidepanel/wave5Wiring.ts` | **W5** | Side Panel Wave 5 controller wiring `Reorganize ▾` menu/sheet, toolbar-slice toggles, `Unified`\|`Roots` state, and dry-run `Accept · Tweak · Reject` messaging | `<= 260` | `src/models/*`, `panelState`, `reorgSheetView`, `bookmarksView` |
| `entrypoints/sidepanel/domainRulesView.ts` | **W3** | Pure DOM renderer for Settings **Domain Rules** (`Always Open Here` pinned list, domain + category add form, collapsible learned rules with hit counts & `Clear learned`, 350-pinned cap notice) | `<= 240` | `src/config/*`, `src/models/*`, `src/ui/*`, `panelState` |
| `entrypoints/sidepanel/closedWindowsView.ts` | **W3** | Pure DOM renderer for **Recently Closed Windows** drawer (`Reopen window`, per-tab `Open here`, `Dismiss`) | `<= 220` | `src/config/*`, `src/models/*`, `src/ui/*`, `panelState` |
| `entrypoints/sidepanel/settingsView.ts` | **W2–W3** | `Settings \| Activity` controller: Device Label, API key `Show`/`Verify`/`Clear`, Gemini 4 model labels, draggable `28px` Category pills (`N of M`, `+ Add`/`Reset`), Domain Rules, Protected Tabs, 2-line Activity rows | `<= 500` | `src/models/*`, `src/config/*`, `panelState`, `treeDragDrop`, `domainRulesView` |
| `entrypoints/sidepanel/wave3Menu.ts` | **W3** | 4-option `Organize` split-button popover controller (`Organize`, `Organize + Intents`, `Organize All`, `Organize All + Intents`) and Wave 3 callback wiring | `<= 280` | `src/models/*`, `src/storage/domainRuleStore`, `closedWindowsView`, `domainRulesView`, `panelState` |
| `entrypoints/sidepanel/main.ts` | **W2–W5** | Side Panel entry controller: `viewRouter`, `bookmarksView`, `wave3Menu`, `wave5Wiring`, search overlay, `Ctrl+Z`/`Cmd+Z` Undo, `statusFooter` wiring, live `tabs`/`tabGroups`/`bookmarks` refresh | `<= 500` | `src/*`, `entrypoints/sidepanel/*` |
| `src/config/constants.ts` | W1–W5 | Default 8 categories, sync/alarm constants, Wave 3–5 bounds (`350` rules, `3` shards, `BOOKMARK_FOLDER_OPEN_MAX = 40`, `BOOKMARK_BACKUPS_ROOT_NAME`, `BOOKMARK_BACKUPS_MAX = 2`, `BOOKMARK_REORG_PURPOSE_MIN = 3`), colors | `<= 220` | `src/models/*` (type-only) |
| `src/models/types.ts` | W1–W5 | Core contracts (`TaxonomyEnvelope`, `GroupPlanInput`, `GroupingPlan`, `ActiveRunKind` incl. `bookmark_autosort` & `bookmark_reorg`, `ActiveRunState`, `OrganizeRunResult`, `BackgroundRequest` for W1–W5) | `<= 450` | `src/models/treeTypes`, `src/models/wave3Types`, `src/models/wave5Types` |
| `src/models/treeTypes.ts` | **W2–W5** | Virtual tree, Undo & sync contracts (`VirtualSubgroup`, `VirtualTreeWindowState` with `mobileGroups`, `UndoSnapshot` incl. `wave4-open-bookmarks` & `wave5-bookmark-edit`, `bookmarkUndo`, `DeviceSyncSnapshot`) | `<= 260` | `src/models/wave5Types` |
| `src/models/wave3Types.ts` | **W3** | Wave 3 leaf contracts (`DomainRuleTuple`, `DomainRule`, `DomainRulesEnvelope`, `DomainRulePinResult`, `OrganizeMode`, `ActiveRunPhase`, `OrganizeTimingMetrics`, `CombinedGroupingPlan`, `WindowFingerprintsEnvelope`, `MobileGroupScope`) | `<= 200` | None |
| `src/models/wave5Types.ts` | **W5** | Wave 5 leaf contracts (`BookmarksViewMode`, `ToolbarPresence`, `BookmarkReorgMode`, `BookmarkReorgScopeOptions`, `BookmarkUndoRecord`, `UnifiedBookmarkTree`, `ReorgProposal`, `ToolbarSliceRequest`, `ReorgAcceptResult`) | `<= 220` | None |
| `src/utils/urlUtils.ts` | W1–W2 | `eTLD+1`, `subdomainHost`, `pathStem`, query/fragment/userinfo secret & email scrubbing, protected-domain matcher | `<= 360` | None |
| `src/storage/envelope.ts` | W1 | `schemaVersion: 1` serializer preserving unknown fields on read-modify-write | `<= 160` | `models`, `config` |
| `src/storage/localStore.ts` | W1–W5 | Typed `chrome.storage.local`/`session` accessors (`tmto:device`, `tmto:secrets`, `tmto:modelCache`, `tmto:taxonomy`, `tmto:undoStack` incl. `wave4-open-bookmarks` & `wave5-bookmark-edit`, `tmto:mutationLock`) | `<= 500` | `config`, `models`, `envelope`, `utils` |
| `src/storage/activityLog.ts` | W1–W4 | Session activity feed (`tmto:activityLog`, FIFO `<= 60`) and `tmto:activeRun` phase tracker under `navigator.locks` | `<= 220` | `config`, `models` |
| `src/storage/virtualTreeStore.ts` | **W2–W2C** | Typed `chrome.storage.session` virtual two-level tree (`tmto:virtualTree`), `tmto:looseTabWindow` guard, `compareSubgroups` (`sortOrder`), `computeContiguousTabOrder`, prune/reconcile helpers | `<= 400` | `config`, `models`, `storage/envelope` |
| `src/storage/syncStore.ts` | **W2** | Anti-fracturing `chrome.storage.sync` chunker (`<= 7,600 B` UTF-8), taxonomy & per-device open-tab sync, `30s` alarm scheduler | `<= 500` | `config`, `models`, `storage/localStore`, `storage/virtualTreeStore`, `utils` |
| `src/storage/domainRuleStore.ts` | **W3** | Synced 350-rule LFU+LRU domain cache (`tmto:domainRules`), max `3 × 7,600 B` sync shards (`tmto:sync:rules:meta`, `c0..c2`), `normalizeRuleDomain`, `pinDomainRule` (350-pinned cap), `recordDomainLearn`, `matchDomainRuleSync` | `<= 500` | `config`, `models`, `storage/envelope`, `storage/syncStore` |
| `src/storage/windowPersistence.ts` | **W3** | Local window fingerprint & closed-window archive (`tmto:windowFingerprints`, 12 active + 3 closed), `buildUrlSignature` (`origin+pathname`), `greedyMatchTabs`, `tryRehydrateWindow`, `reopenClosedWindow`, `openTabFromClosedWindow` | `<= 500` | `config`, `models`, `utils`, `storage/envelope`, `storage/syncStore`, `storage/virtualTreeStore` |
| `src/bookmarks/bookmarkStore.ts` | **W2** | `Other Bookmarks / TMTO Saved / <Category> / <Bundle>` CRUD, `Save and Close` export, `Restore` / `Restore and clear`, Undo folder delete | `<= 400` | `config`, `models`, `utils` |
| `src/bookmarks/bookmarkTree.ts` | **W4–W5** | Native Chrome bookmarks tree reader (`Bookmarks Bar`, `Mobile Bookmarks`, `Other Bookmarks`) excluding `TMTO Saved` and `TMTO Backups`, item extraction, search filter | `<= 280` | `config`, `bookmarks/bookmarkStore` |
| `src/bookmarks/unifiedBookmarkTree.ts` | **W5** | Merges matching normalized folder paths across `Bookmarks Bar` and `Other Bookmarks` into `UnifiedBookmarkTree` (`full` / `partial` / `none` `toolbarState`, `Mobile Bookmarks` separate, zero duplicate items) | `<= 380` | `config`, `models`, `bookmarks/bookmarkTree` |
| `src/bookmarks/toolbarSliceOps.ts` | **W5** | Option A zero-duplicate toolbar slicer (`setBookmarkToolbarState`), matched folder path creation/pruning, `captureBookmarkSubtreeUndo`, `restoreBookmarkEditUndo` (`wave5-bookmark-edit`) | `<= 450` | `config`, `models`, `storage/localStore`, `bookmarks/bookmarkTree` |
| `src/grouping/domainMatcher.ts` | W1–W2 | Protected-tab filter, deterministic fast-rule lookup, local domain/title fallback clustering | `<= 400` | `models`, `utils` |
| `src/grouping/groupExecutor.ts` | W1–W2 | Protected-tab guard, Current-Group Gravity, contiguous tab strip mover, provenance updates | `<= 500` | `models`, `storage`, `utils` |
| `src/grouping/organizePipeline.ts` | **W3** | Rules-first `organizeWithPipeline` (0ms Gemini skip on all-matched standard Organize, single-call `withIntents`, stage `OrganizeTimingMetrics`), `maybeAutoRoutePinnedTab` (`0 ms` auto-route) | `<= 500` | `config`, `models`, `utils`, `ai/*`, `storage/*`, `grouping/*` |
| `src/grouping/mobileGroupBridge.ts` | **W3** | On-demand `Send to Mobile` collapsed native group bridge (`pushToMobileGroup`, open-ungroup `dissolveMobileGroup`, `hasNonMobileNativeGroups`, `reconcileMobileGroups`) and `focusWindowTab` | `<= 220` | `config`, `models`, `storage/*`, `grouping/groupExecutor` |
| `src/grouping/virtualTreeOps.ts` | **W2–W2B** | Virtual tree mutations (`splitCategory`, `dissolveSubgroup`, `renameSubgroup`, `moveTab`, `pullTabs`, `openDeviceTabs`, `restoreBookmark`, `ungroupNativeStrip`) | `<= 500` | `config`, `models`, `storage/*`, `bookmarks/*`, `grouping/*`, `ai/*` |
| `src/grouping/bookmarkOps.ts` | **W4** | `http:`/`https:`-validated Wave 4 openers (`openBookmarkBundleKeep`, `openBookmarkBundleAndClear`, `openSingleBookmarkToTree`, `openBookmarkFolderAsSubgroup`, `openBookmarkFolderAutoSort` capped at `40`, `openExternalLinkToTree`) | `<= 400` | `config`, `models`, `bookmarks/*`, `storage/*`, `utils`, `grouping/*` |
| `src/grouping/reorderOps.ts` | **W2C** | Contiguous tab-strip sorting (`sortWindowTabsContiguously`), `reorderCategories`, intra-/cross-category `reorderSubgroup` with `tmto:mutationLock` & Undo snapshots | `<= 240` | `config`, `models`, `storage/*`, `grouping/groupExecutor` |
| `src/grouping/crossSourceMatcher.ts` | **W2** | Aggregates other local windows, other synced devices, and `TMTO Saved` bundles by Category and live search query | `<= 280` | `models`, `storage/*`, `bookmarks/*`, `utils` |
| `src/grouping/undoOpenTabs.ts` | **W4** | Reverses `wave4-open-bookmarks` Undo snapshots: closes unpinned/inaudible `openedTabIds`, restores tree/strip/provenance, recreates `restoredBundleBackup` bookmarks | `<= 180` | `models`, `bookmarks/bookmarkStore`, `storage/*` |
| `src/grouping/undoReopen.ts` | **W2–W5** | 5-step Undo executor: restores virtual tree, `previousCategoryOrder`, and strip indices; reopens `closedTabs`; deletes Undo folders; delegates `wave4-open-bookmarks` (`undoOpenTabs`) and `wave5-bookmark-edit` (`restoreBookmarkEditUndo`) | `<= 500` | `config`, `models`, `storage/*`, `bookmarks/*`, `grouping/reorderOps`, `grouping/undoOpenTabs` |
| `src/grouping/bookmarkReorgPlanner.ts` | **W5** | Dry-run in-memory planner (`previewBookmarkReorganization`, `tweakBookmarkReorganization`) applying local domain rules (`0 ms`), Gemini 4 proposals, `BOOKMARK_REORG_PURPOSE_MIN = 3`, and local fallback | `<= 360` | `config`, `models`, `ai/bookmarkReorgSchema`, `ai/geminiAdapter`, `bookmarks/*`, `storage/*` |
| `src/grouping/bookmarkReorgExecutor.ts` | **W5** | Transactional `acceptBookmarkReorganization`: creates rolling `TMTO Backups` (`BOOKMARK_BACKUPS_MAX = 2`) for full rebuilds, applies moves/dedup/toolbar slices under `tmto:mutationLock`, pushes `wave5-bookmark-edit` Undo | `<= 340` | `config`, `models`, `bookmarks/toolbarSliceOps`, `storage/localStore` |
| `src/grouping/messageValidators.ts` | **W4** | Strict runtime request parameter validators (`parseWindowId`, `parseTabId`, `parseHttpUrl` `http:`/`https:`-only non-whitespace check, `invalidReq`) | `<= 120` | `models`, `storage/envelope` |
| `src/grouping/wave4MessageHandler.ts` | **W4** | Isolated handler for Wave 4 bookmark bundle/folder/single opens and external link drops with secret-redacted error logging | `<= 200` | `models`, `ai/geminiAdapter`, `storage/*`, `grouping/*` |
| `src/grouping/wave5MessageHandler.ts` | **W5** | Isolated handler for Wave 5 toolbar slicing and dry-run/accept bookmark reorganization (`tmto:setBookmarkToolbarState`, `tmto:previewBookmarkReorg`, `tmto:tweakBookmarkReorg`, `tmto:acceptBookmarkReorg`) | `<= 260` | `models`, `ai/geminiAdapter`, `bookmarks/toolbarSliceOps`, `storage/*`, `grouping/*` |
| `src/grouping/backgroundRunner.ts` | W1–W5 | Background command router for W1–W3 `tmto:*` messages; delegates validation to `messageValidators`, Wave 4 to `wave4MessageHandler`, and Wave 5 to `wave5MessageHandler` | `<= 500` | `config`, `models`, `storage/*`, `grouping/*`, `ai/*` |
| `src/ai/promptBuilder.ts` | W1–W2 | Four-signal redacted prompt builder (`GroupPlan` & `SplitPlan`), payload hygiene, `validateGroupPlan`, `validateSplitPlan` | `<= 500` | `config`, `models`, `utils` |
| `src/ai/geminiAdapter.ts` | W1–W3 | Live `models.list` verification + Gemini 4 REST client (`25s` timeout, `MINIMAL -> LOW` / plain-JSON HTTP 400 fallback, phase callbacks) | `<= 500` | `config`, `models`, `ai/promptBuilder` |
| `src/ai/combinedIntentSchema.ts` | **W3** | `COMBINED_GROUP_AND_SPLIT_SCHEMA`, `buildCombinedSystemInstruction`, `requestCombinedGroupingPlan`, `buildLocalCombinedPlan` fallback | `<= 450` | `config`, `models`, `grouping/domainMatcher`, `ai/geminiAdapter`, `ai/promptBuilder` |
| `src/ai/bookmarkReorgSchema.ts` | **W5** | Dry-run reorg JSON schema (`buildReorgJsonSchema`), redacted prompts (`buildReorgPromptText`, `buildTweakPromptText`), duplicate detection, `validateAndMaterializeFolders` (`BOOKMARK_REORG_PURPOSE_MIN = 3`) | `<= 380` | `config`, `models`, `utils`, `storage/domainRuleStore` |
| `src/ui/icons.ts` | **W2–W5** | Custom `16px` inline SVG hover & UI icons plus Wave 5 `22×22px` monochrome browser-window toolbar-slice icons (`full` / `partial` / `none`) | `<= 320` | None |
| `src/ui/favicon.ts` | **W2B** | Chrome `/_favicon/` local cache URL resolver and monochrome wireframe globe fallback (zero letter-circle avatars) | `<= 100` | None |
| `src/ui/toastTimer.ts` | **W2B** | Floating bottom snackbar `6000 ms` auto-dismiss timer with hover and keyboard-focus pause/resume | `<= 100` | None |
| `src/ui/statusFooter.ts` | **W3–W5** | Live bottom status strip controller (`PHASE_LABELS` incl. `Here is the proposed` / `Tweaked`, `formatElapsedTenths`, `100 ms` `0.1s` ticker, `5_000 ms` complete hold, `7_000 ms` error hold) | `<= 260` | `config`, `models` |
| `src/capture/dwellTracker.ts` | **W4+** | Deferred `1500 ms` dwell timer, search-query parser, opener-chain recorder | `<= 300` | `config`, `models`, `storage`, `utils` |
| `src/capture/thumbnailer.ts` | **W4+** | Deferred global `<= 1/s` `captureVisibleTab` + `OffscreenCanvas` WebP resizer | `<= 220` | `config`, `models`, `storage` |
| `src/ai/nanoAdapter.ts` | **W4+** | Deferred Chrome Built-in `LanguageModel` `availability()` probe, gesture guard, `responseConstraint` | `<= 200` | `models`, `ai/promptBuilder` |
| `src/grouping/correctionTracker.ts` | **W5+** | Deferred opt-in manual-drag diffing, `correctionLedger` upsert, 3-repeat rule graduation helper | `<= 240` | `models`, `storage`, `utils` |
| `tests/*.test.ts` | W1–W5 | Vitest suites (W1–W4 modules plus Wave 5 `unifiedBookmarkTree`, `toolbarSliceOps`, `bookmarkReorgSchema`, `bookmarkReorgPlanner`, `bookmarkReorgExecutor`, `wave5MessageHandler`, `reorgSheetView`, `wave5Wiring`) | `<= 500` ea | `src/*` |

```mermaid
flowchart LR
    Config["src/config/constants.ts"] --> Models["src/models/* (types, treeTypes, wave3Types, wave5Types)"]
    Models --> Utils["src/utils/urlUtils.ts & src/storage/envelope.ts"]
    Utils --> Storage["src/storage/* (localStore, activityLog, virtualTreeStore, syncStore, domainRuleStore, windowPersistence)"]
    Utils --> Bookmarks["src/bookmarks/* (bookmarkStore, bookmarkTree, unifiedBookmarkTree, toolbarSliceOps)"]
    Storage --> Grouping["src/grouping/* (organizePipeline, mobileGroupBridge, virtualTreeOps, bookmarkOps, bookmarkReorgPlanner, bookmarkReorgExecutor, undoOpenTabs, undoReopen)"]
    Bookmarks --> Grouping
    Models --> AI["src/ai/* (promptBuilder, geminiAdapter, combinedIntentSchema, bookmarkReorgSchema)"]
    AI --> Grouping
    Grouping --> Runner["src/grouping/backgroundRunner.ts & wave4/wave5MessageHandler.ts"]
    Runner --> Entry["entrypoints/background.ts & entrypoints/sidepanel/* (viewRouter, bookmarksView, reorgSheetView, wave5Wiring)"]
    UI["src/ui/* (icons, favicon, toastTimer, statusFooter)"] --> Entry
```

---

## 3. Storage, Bookmarks & Anti-Fracturing Sync Schemas

**Unknown-Field Preservation Rule:** Every persisted JSON document carries `"schemaVersion": 1`. `src/storage/envelope.ts` retains unknown top-level and array-item properties verbatim so older clients never strip newer fields across devices.

**Secret & PII Scrubbing Rule:** Before writing to `chrome.storage.sync`, `tmto:windowFingerprints`, or Gemini REST payloads, `src/utils/urlUtils.ts` and `windowPersistence.ts` strip URL `user:pass@` userinfo, sensitive query parameters (`access_token`, `token`, `code`, `api_key`, `key`, `sig`, `session`, `auth`, plus `email`, `e`, `password`, `secret`, `id_token`, `refresh_token`, `state`, `nonce`, `client_secret`), OAuth/token/JWT/API-key hash fragments, and email addresses in titles (replaced with `redacted`). `tmto:secrets`, `tmto:modelCache`, and `tmto:windowFingerprints` remain strictly inside `chrome.storage.local` and are never written to `chrome.storage.sync`.

### 3.1 `tmto:taxonomy` (8 All-Enabled One-Word Default Categories)

```json
{
  "schemaVersion": 1,
  "revision": 1,
  "updatedAt": "2026-12-27T23:00:00Z",
  "originDeviceId": "ws-linux-a1b2c3",
  "protectedTabs": {
    "ignorePinned": true,
    "ignoreAudible": true,
    "protectedDomains": ["router.lan", "ha-dev.lan", "*.internal"]
  },
  "categories": [
    {
      "categoryKey": "productivity",
      "label": "Productivity",
      "enabled": true,
      "description": "Documents, spreadsheets, slides, cloud drives, notes, AI assistants, dashboards, dev or admin consoles, and workspace apps.",
      "excludeHints": ["email inboxes", "social feeds", "store checkouts"],
      "color": "blue",
      "bookmarkFolderPath": "Other Bookmarks/TMTO Saved/Productivity",
      "matchDomains": [],
      "keywords": [],
      "lastActiveAt": null
    }
  ]
}
```

| `categoryKey` | Label | Color | `enabled` | `bookmarkFolderPath` | Description | `excludeHints` |
| --- | --- | --- | --- | --- | --- | --- |
| `productivity` | Productivity | `blue` | `true` | `Other Bookmarks/TMTO Saved/Productivity` | Documents, spreadsheets, slides, cloud drives, notes, AI assistants, dashboards, dev or admin consoles, and workspace apps. | `["email inboxes", "social feeds", "store checkouts"]` |
| `inbox` | Inbox | `cyan` | `true` | `Other Bookmarks/TMTO Saved/Inbox` | Email, calendars, team chat, calls, and direct messaging portals including social-media DMs and Messenger. | `["social feeds", "public forums", "discussion threads"]` |
| `social` | Social | `pink` | `true` | `Other Bookmarks/TMTO Saved/Social` | Social media feeds, posts, comments, community forums, Reddit, and discussion threads. | `["email inboxes", "direct-message portals"]` |
| `shopping` | Shopping | `orange` | `true` | `Other Bookmarks/TMTO Saved/Shopping` | Store listings, marketplaces, price checks, carts, buyer reviews, and order or package tracking. | `[]` |
| `finance` | Finance | `green` | `true` | `Other Bookmarks/TMTO Saved/Finance` | Banking, budgets, bills, taxes, insurance, employee benefits, healthcare or pharmacy portals, and government or licensing portals. | `[]` |
| `research` | Research | `purple` | `true` | `Other Bookmarks/TMTO Saved/Research` | News, long-form articles, wikis, tutorials, reference guides, recipes, and how-to lookups. | `[]` |
| `media` | Media | `red` | `true` | `Other Bookmarks/TMTO Saved/Media` | Streaming video, music, podcasts, gaming, live sports, and entertainment. | `[]` |
| `travel` | Travel | `yellow` | `true` | `Other Bookmarks/TMTO Saved/Travel` | Maps, flights, hotels, transit, restaurants, event tickets, and local outings. | `[]` |

### 3.2 Chrome Bookmarks Hierarchy (`TMTO Saved`, `TMTO Backups` & Unified Tree)

`src/bookmarks/bookmarkStore.ts` stores archived tabs under `Other Bookmarks / TMTO Saved` (`BOOKMARK_SAVED_ROOT_NAME = "TMTO Saved"`), `src/grouping/bookmarkReorgExecutor.ts` retains rolling rebuild snapshots under `Other Bookmarks / TMTO Backups` (`BOOKMARK_BACKUPS_ROOT_NAME = "TMTO Backups"`, max `BOOKMARK_BACKUPS_MAX = 2`), and `bookmarkTree.ts` / `unifiedBookmarkTree.ts` read `Bookmarks Bar`, `Mobile Bookmarks`, and `Other Bookmarks` excluding both internal roots:

- Root / Category / Bundle folders: `Other Bookmarks / TMTO Saved / <CategoryLabel> / <BundleTitle>` (created on `Save and Close`; contains `SavedBookmarkItem[]` `{ bookmarkId, title, url }`).
- **Restore / `Open & Keep` vs. `Open & Clear` vs. Folder Open & Option A Slicing:**
  - `Open & Keep` opens `http:`/`https:` items into the target Category without removing bookmarks; `Open & Clear` removes consumed bookmarks and captures `restoredBundleBackup` for `wave4-open-bookmarks` Undo.
  - Native folder open (`Subgroup`, `Auto-Sort`) skips non-`http(s)` URLs and caps batch creation at `BOOKMARK_FOLDER_OPEN_MAX = 40`. Option A toolbar slicing (`toolbarSliceOps.ts`) moves physical nodes between matched `Bookmarks Bar` and `Other Bookmarks` paths with `wave5-bookmark-edit` Undo.

### 3.3 Anti-Fracturing `chrome.storage.sync` Layout

To prevent multi-machine overwrite collisions under Chrome's `8,192 B` `QUOTA_BYTES_PER_ITEM` and `102,400 B` `QUOTA_BYTES` limits, `src/storage/syncStore.ts` and `src/storage/domainRuleStore.ts` separate shared taxonomy, sharded domain rules, and per-device open-tab snapshots:

- **Shared Taxonomy:**
  - Primary key: `tmto:sync:taxonomy` (stripped of `tmto:secrets`, `tmto:modelCache`, and machine-local `tmto:device` metadata; resolved by `updatedAt` / `revision`).
  - Overflow chunk keys (when serialized UTF-8 exceeds `SYNC_CHUNK_SAFE_BYTES = 7,600`): `tmto:sync:taxonomy:meta` (`{ schemaVersion: 1, chunks: number, updatedAt: string }`) + `tmto:sync:taxonomy:c0..cN`.
- **Synced 350-Rule Domain Cache (`tmto:sync:rules:*`, *Wave 3*):**
  - Manifest key: `tmto:sync:rules:meta` (`{ schemaVersion: 1, updatedAt: string, shardCount: number, ruleCount: number }`).
  - Shard keys: `tmto:sync:rules:c0` .. `tmto:sync:rules:c2` (`DOMAIN_RULES_MAX_SHARDS = 3`), each a JSON string array of `DomainRuleTuple` (`[domain, categoryKey, hitCount, lastUsedEpochMin, pinnedFlag]`), strictly `<= 7,600 B` UTF-8 (`SYNC_CHUNK_SAFE_BYTES`), flushed via `ALARM_NAMES.rulesSyncFlush = "tmto:rulesSyncFlush"` (`0.5 min` / `30s` debounce).
  - Conflict resolution (`mergeDomainRuleTuples`): pinned (`pinnedFlag === 1`) always beats unpinned (`0`); pinned ties pick newer `lastUsedEpochMin`; unpinned ties pick higher `hitCount`, then newer `lastUsedEpochMin`. Stale shards beyond `shardCount` are deleted on write, and total write stays inside remaining `SYNC_QUOTA_BYTES`.
- **Per-Device Open-Tab Snapshots (`tmto:sync:dev:<deviceId>:*`):**
  - Manifest key: `tmto:sync:dev:<deviceId>:meta` (`{ schemaVersion: 1, deviceId, deviceLabel, updatedAt, chunks }`).
  - Chunk keys: `tmto:sync:dev:<deviceId>:c0..cN`, each strictly `<= 7,600 B` UTF-8 (`SYNC_CHUNK_SAFE_BYTES`).
  - Reassembled payload (`DeviceSyncSnapshot`):

```json
{
  "schemaVersion": 1,
  "deviceId": "ws-linux-a1b2c3",
  "deviceLabel": "Workstation",
  "updatedAt": "2026-12-27T23:10:00Z",
  "tabs": [
    {
      "u": "https://example.com/12v-solar-panel-kit",
      "t": "12V 20W Solar Panel Kit",
      "c": "shopping",
      "s": "12V Solar Panel"
    }
  ]
}
```

- **Truncation & Debounce Guarantees:** Max `SYNC_DEVICE_MAX_TABS = 80` tabs per device, `u` secret-scrubbed and capped at `300` chars (`SYNC_URL_MAX_LEN`), `t` email-scrubbed and capped at `80` chars (`SYNC_TITLE_MAX_LEN`), flushed via `chrome.alarms` (`ALARM_NAMES.syncFlush = "tmto:syncFlush"`, `0.5 min` / `30s` debounce).

### 3.4 Session Storage Keys (`chrome.storage.session` — Ephemeral Machine-Local)

Integer Chrome `tabId` / `windowId` / `groupId` values expire on browser restart and remain strictly inside `chrome.storage.session`:

- **`tmto:virtualTree`** (`VirtualTreeState`):

```json
{
  "schemaVersion": 1,
  "windows": {
    "42": {
      "windowId": 42,
      "subgroups": {
        "sg-1": {
          "subgroupId": "sg-1",
          "parentCategoryKey": "shopping",
          "title": "12V Solar Panel",
          "collapsed": false,
          "purposeNote": "Comparing 10W vs 20W solar kits",
          "createdAt": "2026-12-27T23:05:00Z",
          "origin": "ai",
          "sortOrder": 0
        }
      },
      "collapsedCategories": [],
      "assignments": {
        "108": {
          "tabId": 108,
          "windowId": 42,
          "categoryKey": "shopping",
          "subgroupId": "sg-1",
          "assignedBy": "ai",
          "updatedAt": "2026-12-27T23:05:00Z"
        }
      },
      "mobileGroups": {
        "cat:shopping": 912
      },
      "updatedAt": "2026-12-27T23:05:00Z"
    }
  },
  "detachedTabIds": []
}
```

- **`VirtualTabAssignment.assignedBy`:** `"rule" | "ai" | "user" | "opener" | "bookmark" | "rehydrated"`.
- **`VirtualTreeWindowState.mobileGroups?: Record<string, number>` *(Wave 3)*:** Strictly local map of active Chrome native `tabGroupId` values keyed by `cat:<categoryKey>` or `sub:<subgroupId>` (never synced), reconciled on `chrome.tabGroups.onRemoved`.
- **`VirtualSubgroup.sortOrder?: number`:** Optional non-negative integer (`Number.isInteger(sortOrder) && sortOrder >= 0` enforced by `normalizeSubgroups` in `src/storage/virtualTreeStore.ts`; invalid values are dropped on normalization). `compareSubgroups(a, b)` sorts by ascending `sortOrder` (defaulting omitted values to `Number.MAX_SAFE_INTEGER`), breaking ties by `createdAt` then `title`.
- **`tmto:undoStack`** (`UndoSnapshot[]`, ring cap `UNDO_STACK_MAX = 5`):
  - Allowed `kind` values (`UndoSnapshotKind`): `"wave1-group" | "wave2-organize" | "wave2-split" | "wave2-dissolve" | "wave2-close-tab" | "wave2-close-group" | "wave2-save-close" | "wave2-move" | "wave4-split" | "wave4-open-bookmarks" | "wave5-bookmark-edit"`.
  - Fields: `kind`, `label`, `createdAt`, `tabs: UndoTabRecord[]`, `previousProvenance`, optional `previousVirtualTree`, `closedTabs`, `createdBookmarkFolderIds`, `createdBookmarkTitle`, `previousCategoryOrder`, `openedTabIds`, `restoredBundleBackup`, and `bookmarkUndo: BookmarkUndoRecord` (`{ rootNodes, createdFolderIds, backupFolderId?, reason }`).
- **`tmto:provenance`** — `Record<string, { assignedBy: "rule" | "ai" | "user"; assignedGroupKey: string; updatedAt: string }>` keyed by `tabId`.
- **`tmto:mutationLock`** — `{ token: string, expiresAt: number }` (`MUTATION_LOCK_TTL_MS = 30_000`) guarding `tabs` event listeners during batch strip moves.
- **`tmto:activityLog`** — `ActivityEntry[]` (`{ id, at, tone: "info" | "success" | "warning" | "error", message }`), FIFO capped at `ACTIVITY_LOG_MAX = 60` under `navigator.locks.request('tmto:activityLog')`.
- **`tmto:activeRun`** (`ActiveRunState`) — `{ running: boolean, kind: "organize" | "organize_intents" | "split" | "undo" | "verify_models" | "close" | "save_close" | "sync" | "mobile" | "rehydrate" | "bookmark_autosort" | "bookmark_reorg" | null, startedAt: string | null, phase?: "idle" | "local_rules" | "sending" | "waiting" | "complete" | "error", startedAtMs?: number | null, completedElapsedMs?: number | null, phaseMessage?: string | null }` powering `statusFooter`.
- **`tmto:looseTabWindow`** — `{ windowId: number, expiresAt: number }` (`LOOSE_TAB_GUARD_TTL_MS = 4_000`) suppressing `openerTabId` virtual-tree inheritance when a tab is created via the top-bar `+` button.
- **`tmto:stagedTabs`** *(Wave 4 deferred)* — `Record<string, StagedTab>` keyed by local `tabId` (dwell metadata, search query, opener UUID).

### 3.5 Local Durable Storage Keys (`chrome.storage.local`)

- `tmto:device` — `{ deviceId: string, deviceLabel: string, windowProfile: string | null }` (editable `deviceLabel` surfaced in Settings and `DeviceSyncSnapshot`).
- `tmto:secrets` — `{ geminiApiKey?: string, geminiModel?: string }` (strictly machine-local; never synced).
- `tmto:modelCache` — `{ verifiedAt: string, models: { id: string, displayName: string, isFastTier: boolean }[] }` (strictly machine-local; never synced).
- `tmto:preferences` — `{ freedomMode: "strict" | "balanced" | "flexible", scopeMode: "organize_ungrouped" | "clean_window" | "clean_all_windows", organizeWithIntents?: boolean }`.
- `tmto:taxonomy` — authoritative local mirror of §3.1 (`TaxonomyEnvelope`), synced via §3.3.
- `tmto:domainRules` *(Wave 3)* — local mirror of synced domain rules (`DomainRulesEnvelope`: `{ schemaVersion: 1, updatedAt: string, rules: DomainRuleTuple[] }`), serialized under `navigator.locks.request('tmto:domainRules')`, capped at `DOMAIN_RULES_MAX = 350`.
  - Tuple contract: `[domain, categoryKey, hitCount, lastUsedEpochMin, pinnedFlag]` (`pinnedFlag: 0 | 1`).
  - `normalizeRuleDomain` accepts `http://` / `https://` URLs or raw hosts (`<= 120` chars), strips scheme, credentials, port, path, query, fragment, leading `www.`, and trailing `.`, and rejects non-http(s) schemes, emails, spaces, and IPv6 brackets.
  - Retention scoring (`scoreDomainRule`): pinned rules return `Infinity` (never evicted by unpinned rules; pinning a new domain when `350` rules are pinned returns `{ ok: false, capped: true, error }`); unpinned rules score `hitCount + 2 / (1 + ageDays / 7)` (LFU + 7-day LRU decay).
- `tmto:windowFingerprints` *(Wave 3)* — strictly machine-local structural snapshot store (`WindowFingerprintsEnvelope`: `{ schemaVersion: 1, updatedAt: string, active: Record<string, WindowFingerprint>, closed: ClosedWindowSnapshot[] }`), serialized under `navigator.locks.request('tmto:windowFingerprints')`, never synced:
  - `active`: capped at `WINDOW_FINGERPRINTS_ACTIVE_MAX = 12` (oldest by `updatedAt` pruned on overflow), storing redacted `urlSig` (`origin.toLowerCase() + pathname` without trailing slashes), secret-scrubbed `reopenUrl` (`<= 2048` chars), `title`, `position`, `categoryKey`, `subgroupKey`, `pinned`, plus `subgroups` and `collapsedCategories`.
  - `closed`: capped at `CLOSED_WINDOWS_MAX = 3` (newest first), recorded when a closed window had `>= 2` grouped tabs.
- `tmto:correctionLedger` — `CorrectionLedgerEnvelope` (`max 100` entries; dormant in Waves 1–4, active in Wave 5).
- `tmto:syncQueue` — pending dirty flags / retry state for `chrome.storage.sync`.
- `tmto:thumbs:<thumbKey>` *(Wave 4)* — `{ dataUrl, bytes, lastAccessAt }` (`6 MB` LRU eviction cap).

### 3.6 Internal Runtime Message Protocol (`TmtoRuntimeMessage` / `BackgroundRequest`)

`src/grouping/backgroundRunner.ts` handles typed `tmto:*` messages from `entrypoints/sidepanel/` (rejecting non-extension or tab senders and validating all parameters before execution):

- **Wave 1–2C Messages:**
  `tmto:organize` (`{ scopeMode, freedomMode, activeWindowId?, withIntents?: boolean }`), `tmto:splitCategory`, `tmto:dissolveSubgroup`, `tmto:renameSubgroup`, `tmto:reorderCategories`, `tmto:reorderSubgroup`, `tmto:moveTab`, `tmto:closeTab`, `tmto:closeGroup`, `tmto:saveAndCloseGroup`, `tmto:pullTabs`, `tmto:openDeviceTabs`, `tmto:restoreBookmarkItem`, `tmto:restoreAndClearBundle`, `tmto:ungroupNativeStrip`, `tmto:openLooseTab`, `tmto:syncNow`, `tmto:undo`, `tmto:verifyModels`, `tmto:getStatus`.
- **Wave 3 Messages & Validation Invariants (`backgroundRunner.ts`):**
  - `tmto:pinDomainRule`: `{ domain` (or `urlOrDomain`)`, categoryKey }` -> `DomainRulePinResult`; normalizes hostname and enforces enabled category + 350-pinned cap.
  - `tmto:removeDomainRule`: `{ domain }` -> `boolean`.
  - `tmto:clearLearnedDomainRules`: `{}` -> `number` (clears all unpinned rules while preserving all pinned rules).
  - `tmto:getDomainRules`: `{}` -> `DomainRulesSummary` (`totalCount`, `pinnedCount`, `learnedCount`, `maxRules`, `shardCount`, `totalSyncBytes`, `rules`).
  - `tmto:focusWindowTab`: `{ windowId: positive int, tabId: positive int }` -> `{ focused: boolean, restoredFromMinimized: boolean }`.
  - `tmto:pushToMobileGroup` / `tmto:dissolveMobileGroup`: `{ windowId: non-negative int, categoryKey: string, subgroupId?: string | null }` -> `MobileGroupPushResult` / `MobileGroupDissolveResult`.
  - `tmto:reopenClosedWindow`: `{ snapshotId: string }` -> `ReopenClosedWindowResult` (`{ windowId, tabCount, subgroupCount }`).
  - `tmto:openClosedWindowTab`: `{ snapshotId: string, tabIndex: non-negative int, targetWindowId: positive int }` -> `{ tabId, categoryKey }`.
  - `tmto:dismissClosedWindow`: `{ snapshotId: string }` -> `boolean`.
  - `tmto:rehydrateWindow`: `{ windowId: positive int }` -> `{ rehydrated: boolean, matchedCount: number, source: "closed" | "active" | null }`.
- **Wave 4 Messages & Validation Invariants (`wave4MessageHandler.ts`, `messageValidators.ts`):**
  - `tmto:openBookmarkBundleKeep`: `{ folderId: string, windowId: non-negative int, categoryKey: string }` -> `OpenBookmarksResult` (opens `http:`/`https:` bundle tabs while keeping bookmarks).
  - `tmto:openSingleBookmark`: `{ bookmarkId: string, windowId: non-negative int, categoryKey?: string | null, subgroupTitle?: string | null }` -> `OpenBookmarksResult`.
  - `tmto:openBookmarkFolderAsSubgroup`: `{ folderId: string, windowId: non-negative int, targetCategoryKey?: string | null }` -> `OpenBookmarksResult` (max `BOOKMARK_FOLDER_OPEN_MAX = 40` valid `http:`/`https:` tabs).
  - `tmto:openBookmarkFolderAutoSort`: `{ folderId: string, windowId: non-negative int, withIntents?: boolean }` -> `OpenBookmarksResult` (executes under `ActiveRunKind = "bookmark_autosort"`).
  - `tmto:openExternalLink`: `{ url: string, windowId: non-negative int, title?: string, categoryKey?: string | null, subgroupId?: string | null }` -> `ExternalLinkDropResult` (`parseHttpUrl` rejects non-`http:`/`https:` schemes and whitespace).
- **Wave 5 Messages & Validation Invariants (`wave5MessageHandler.ts`, `messageValidators.ts`):**
  - `tmto:setBookmarkToolbarState`: `{ targetKind: "folder" | "bookmark", promote: boolean, bookmarkId?, barBookmarkIds?, otherBookmarkIds?, barFolderIds?, otherFolderIds?, path?, title? }` -> `ToolbarSliceResult` (Option A slice move + `wave5-bookmark-edit` Undo).
  - `tmto:previewBookmarkReorg`: `{ mode: "existing" | "category" | "category_purpose", scope: BookmarkReorgScopeOptions, guidance: string }` (`guidance.length <= 500`) -> `ReorgProposal` (dry-run under `ActiveRunKind = "bookmark_reorg"`).
  - `tmto:tweakBookmarkReorg`: `{ proposal: ReorgProposal, instruction: string }` (`instruction.length <= 500`) -> `ReorgProposal` (dry-run refinement).
  - `tmto:acceptBookmarkReorg`: `{ proposal: ReorgProposal }` -> `ReorgAcceptResult` (transactional execution with rolling `TMTO Backups` `<= 2` + `wave5-bookmark-edit` Undo).

---

## 4. Protected-Tab Filter, Rules-First Pipeline, Rehydration, Mobile Bridge & Bookmark Explorer

0. **Protected-Tab Guard (`domainMatcher.ts`, runs first):** Exclude any tab where `(ignorePinned && tab.pinned)`, `(ignoreAudible && tab.audible)`, or `hostname` matches `protectedDomains` (exact or `*.suffix` wildcard). Protected tabs are never passed to Gemini, never auto-routed, never wrapped into `On Mobile` groups, never moved, and never closed during `organize`, `splitCategory`, `saveAndCloseGroup`, `closeGroup`, or `closeTab` (`tmto:closeTab` also skips blank new tabs before pushing an Undo entry).
1. **Hostname & Path Normalization (`urlUtils.ts`, `domainRuleStore.ts`):** Lowercase hostname, extract `subdomainHost` and secret-scrubbed `pathStem` (`<= 4` segments, `<= 80` chars, zero query/fragment/userinfo), plus registrable `eTLD+1`. Domain rule keys strip `www.` and trailing `.` via `normalizeRuleDomain`.
2. **Rules-First Pipeline & `0 ms` Pinned Auto-Route (`organizePipeline.ts`):**
   - On `tabs.onCreated` / `tabs.onUpdated`, `maybeAutoRoutePinnedTab` matches `http(s)` URLs against `pinned` rules (`0 ms`, zero AI tokens), assigns the tab to `rule.categoryKey` (waking empty Categories), and sorts the window contiguously—respecting protected/detached tabs and skipping override when `assignedBy === "user"` unless `urlChanged` is true.
   - During `organizeWithPipeline({ scopeMode, freedomMode, activeWindowId, withIntents })`:
     1. Run `classifyRulesForTabs` (`pinned` and `high` confidence where `hitCount >= 2`).
     2. If `!withIntents` and `unmatchedTabs.length === 0`, skip Gemini completely in `0 ms` (`engine: "local"`, `modelId: "local-rules"`, `geminiMs: 0`).
     3. If `withIntents`, run single-call `requestCombinedGroupingPlan` (unless `unmatchedTabs.length === 0 && !hasLargeLocalBucket`), falling back to `buildLocalCombinedPlan` offline or without an API key.
     4. Under `tmto:mutationLock`, mutate `tmto:virtualTree`, push `UndoSnapshot` (`label: "Organize + Intents"` when `withIntents`), sort contiguously, save window fingerprint, record learned domain rules (`+1` hit per `organize`, `max(prev + 1, 2)` on manual `drag`), and append Activity with `OrganizeTimingMetrics`: `localRulesMs`, `geminiMs`, `totalMs`, `localCount`, `aiCount`, `modelId`, `mode`.
3. **Live Bottom Status Strip (`statusFooter.ts`):**
   - `PHASE_LABELS`: `local_rules: "Local domain rules"`, `sending: "Sending to Gemini"`, `waiting: "Waiting"`, `complete: "Received complete"`, `error: "Could not finish"`, `idle: ""`.
   - Ticks every `100 ms` (`0.1s` `tabular-nums`), holds `"Received complete"` for `STATUS_COMPLETE_HOLD_MS = 5_000 ms` (`STATUS_ERROR_HOLD_MS = 7_000 ms` on error), avoids redundant writes to `label.textContent`, and separates `aria-live="polite"` phase label from `aria-hidden="true"` timer.
4. **Window Restart Rehydration (`windowPersistence.ts`):**
   - `scheduleWindowFingerprintSave` (`250 ms` debounce) persists redacted `urlSig` (`origin+pathname`) fingerprints; `recordWindowClosed` archives closed windows with `>= 2` grouped tabs (max `3`).
   - `tryRehydrateWindow` leaves Chrome `Continue where you left off` and `Ctrl+Shift+T` untouched; `greedyMatchTabs` matches `closed` (newest first) then stale `active` fingerprints by closest strip position, rehydrating when `(matchedPairs >= 2 && matchedPairs / max(liveHttp, snapHttp) >= 0.6)` or exact single-tab grouped match (`snapHttp === 1 && liveHttp === 1 && matched === 1 && categoryKey !== null`).
5. **Click-to-Flip Focus & On-Demand Mobile Group Bridge (`mobileGroupBridge.ts`):**
   - `focusWindowTab(windowId, tabId)` inspects `chrome.windows.get(windowId)`, restores `state === "minimized"` to `{ state: "normal", focused: true }`, and activates `tabId`.
   - `pushToMobileGroup(scope)` wraps non-protected open tabs in `scope` (`cat:<categoryKey>` or `sub:<subgroupId>`) via `chrome.tabs.group()` + `chrome.tabGroups.update({ title, color, collapsed: true })` and stores `groupId` in `win.mobileGroups`.
   - `dissolveMobileGroup(scope)` calls `chrome.tabs.ungroup()` while the native group is open (leaving virtual tree assignments intact and preventing Chrome Saved Tab Group zombie chips) and deletes `win.mobileGroups[scopeKey]`.
   - `hasNonMobileNativeGroups(win, liveTabGroups)` returns `true` only when a live native group ID is absent from `win.mobileGroups`, keeping the `Ungroup Native Strip` migration banner hidden when only intentional `On Mobile` groups exist.
6. **Contiguous Virtual-Tree Strip Ordering & Cross-Source Matching (`virtualTreeOps.ts`, `reorderOps.ts`, `crossSourceMatcher.ts`):**
   - Without creating native groups during desktop organization, sort unpinned non-protected Chrome tabs via `computeContiguousTabOrder` and `sortWindowTabsContiguously`: `pinned` -> loose tabs -> enabled Categories in taxonomy order (with nested `VirtualSubgroup` tabs ordered by `compareSubgroups`).
   - `crossSourceMatcher.ts` aggregates `otherWindowTabs` (`Window N` click-to-flip + `Pull here`), `otherDeviceTabs`, and `savedBundles`.
7. **Bookmark Explorer, External Link Drop & `http:`/`https:` Validation (`bookmarkTree.ts`, `bookmarkOps.ts`, `externalDrop.ts`, `main.ts`):**
   - `main.ts` registers live `chrome.bookmarks` listeners (`onCreated`, `onRemoved`, `onChanged`, `onMoved`, `onChildrenReordered`, `onImportEnded`) alongside `tabs`/`tabGroups` to refresh `bookmarksView.ts` and `viewRouter.ts` (`tabs | bookmarks | settings`).
   - Both `parseHttpUrl` (`messageValidators.ts` / `bookmarkOps.ts`) and `parseExternalDropData` (`externalDrop.ts`, checking `text/uri-list` ignoring `#` lines then `text/plain`) enforce `http:`/`https:`-only URLs without whitespace—skipping non-`http(s)` bookmarks (counted in `skippedCount` before `BOOKMARK_FOLDER_OPEN_MAX = 40`), rejecting `javascript:`/`file:`/`chrome:`/prose drops, and ignoring active internal tree drags.
8. **Full Tab-Reopen & Bookmark Edit Undo Invariant (`undoReopen.ts`, `undoOpenTabs.ts`, `toolbarSliceOps.ts`):**
   - Acquire `tmto:mutationLock`, push `UndoSnapshot` (`max 5`), execute mutations, release lock in `finally`. On `tmto:undo`, restore `previousVirtualTree`, `previousCategoryOrder`, strip indices, reopen `closedTabs` into exact `categoryKey`/`subgroup`, remove Undo-created Bookmark folders, delegate `wave4-open-bookmarks` to `undoOpenTabs`, and delegate `wave5-bookmark-edit` to `restoreBookmarkEditUndo` (`bookmarkUndo`).
9. **Wave 5 Unified Tree, Reorg & Deferred Extensions:** `unifiedBookmarkTree.ts` merges matching normalized paths across `Bookmarks Bar` and `Other Bookmarks`; `bookmarkReorgPlanner.ts` + `bookmarkReorgSchema.ts` build dry-run `ReorgProposal` trees (`BOOKMARK_REORG_PURPOSE_MIN = 3`); `bookmarkReorgExecutor.ts` applies `Accept` with rolling `TMTO Backups` (`BOOKMARK_BACKUPS_MAX = 2`). Follow-on extensions cover `dwellTracker.ts`, `nanoAdapter.ts`, and `correctionTracker.ts`.

---

## 5. Structured JSON Schema Contracts for AI Grouping

### 5.1 Four-Signal `GroupPlan` (`organize`) & `SplitPlan` (`splitCategory`)

Every eligible tab transmits four zero-scraping structural signals (`TabSignalContext`):
1. `title` (email addresses scrubbed to `redacted`; omitted when duplicating `subdomainHost` ignoring leading `www.`)
2. `subdomainHost`, `pathStem`
3. `currentGroup`, `parentOpenerGroup`
4. `stripIndex`, `leftNeighborGroup`, `leftNeighborDomain`, `rightNeighborGroup`, `rightNeighborDomain` (neighbor domains omitted when adjacent to the preceding/following prompt row in the same window)

`GroupPlan` (`mode: "group"`) uses `CompactGroupPlanSchema` (`{ groups: [{ target, tabs }] }`, `additionalProperties: false`).
`SplitPlan` (`mode: "split"`, used in **Wave 2–3** `Split into Intents` and **Wave 4** local/cloud splits) uses `GroupingPlanSchema`:

```json
{
  "type": "object",
  "properties": {
    "groups": {
      "type": "array",
      "minItems": 1,
      "maxItems": 20,
      "items": {
        "type": "object",
        "properties": {
          "categoryKey": { "type": "string" },
          "title": { "type": "string" },
          "isStandingBase": { "type": "boolean" },
          "purposeNote": { "type": "string" },
          "tabIndices": { "type": "array", "minItems": 1, "items": { "type": "integer", "minimum": 0 } }
        },
        "required": ["categoryKey", "title", "isStandingBase", "purposeNote", "tabIndices"],
        "additionalProperties": false
      }
    }
  },
  "required": ["groups"],
  "additionalProperties": false
}
```

### 5.2 Single-Call `CombinedGroupAndSplitPlan` (`Organize + Intents`, *Wave 3*)

`src/ai/combinedIntentSchema.ts` combines Category filing and multi-tab Intent subgrouping into one Gemini 4 Helium (`MINIMAL` thinking) JSON request via `COMBINED_GROUP_AND_SPLIT_SCHEMA` (1-based tab indices `1..N`, max `20` category groups, max `8` intent subgroups per category, `intents: []` when `< 4` tabs or single topic):

```json
{
  "type": "object",
  "properties": {
    "groups": {
      "type": "array",
      "minItems": 1,
      "maxItems": 20,
      "items": {
        "type": "object",
        "properties": {
          "target": { "type": "string" },
          "tabs": { "type": "array", "items": { "type": "integer", "minimum": 1 } },
          "intents": {
            "type": "array",
            "maxItems": 8,
            "items": {
              "type": "object",
              "properties": {
                "label": { "type": "string" },
                "tabs": { "type": "array", "minItems": 1, "items": { "type": "integer", "minimum": 1 } }
              },
              "required": ["label", "tabs"],
              "additionalProperties": false
            }
          }
        },
        "required": ["target", "tabs", "intents"],
        "additionalProperties": false
      }
    }
  },
  "required": ["groups"],
  "additionalProperties": false
}
```

**Client-Side Post-Validators (`promptBuilder.ts`, `combinedIntentSchema.ts`):**
- `validateGroupPlan`: normalizes `{ target, tabs }` into canonical `GroupingPlan`, enforces disjoint indices covering `0..N-1`, `title.length` in `2..36`, `purposeNote.length <= 120`, and `freedomMode` limits (`"strict"`: `0` invented groups; `"balanced"`: `<= 2` invented groups of `>= 3` tabs; `"flexible"`: invented groups of `>= 2` tabs).
- `validateSplitPlan`: caps to `<= 8` groups, enforces `categoryKey === parentCategoryKey`, guarantees a single `isStandingBase: true` group, routes unassigned indices to standing base, and normalizes subgroup titles to `2..36` chars.
- `validateCombinedPlan` *(Wave 3)*: enforces `pinnedByTabId` constraints verbatim, resolves `target` by `categoryKey` or `label`, deduplicates 1-based indices across `intents` and `tabs`, promotes single-tab intent leftovers to unclustered `tabs`, normalizes intent labels to `2..36` chars, and assigns any omitted tab deterministically via local rules (`buildLocalCombinedPlan`).

### 5.3 Gemini 4 REST API Adapter (`geminiAdapter.ts`, *Wave 1–3+*)

- **Default Model:** `DEFAULT_GEMINI_MODEL = "gemini-4-helium"` (`Fastest default · Minimal thinking`), ordered `Helium -> Hydrogen -> Carbon -> Neon`.
- **Endpoint & Thinking Config:** `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` (`x-goog-api-key` header) with `generationConfig.responseMimeType: "application/json"`, `generationConfig.responseJsonSchema`, and `generationConfig.thinkingConfig: { thinkingLevel: "MINIMAL" | "LOW", includeThoughts: false }` (`"MINIMAL"` for Helium; `"LOW"` for Hydrogen/Carbon/Neon/other Gemini 4).
- **HTTP 400 Fallback State Machine (`25_000 ms` `AbortController`, max 3 attempts):**
  1. Attempt 1: initial `thinkingLevel` (`"MINIMAL"` or `"LOW"`) + `responseJsonSchema`.
  2. Attempt 2 (on HTTP `400` from `"MINIMAL"`): retry with `thinkingLevel: "LOW"` + `responseJsonSchema`.
  3. Attempt 3 (on HTTP `400` with `responseJsonSchema` attached): retry with `responseMimeType: "application/json"` and omit `responseJsonSchema`.
  - Zero retries on `401`, `403`, `429`, timeout, or network errors (immediate local-rule fallback).

### 5.4 Chrome Built-in Prompt API Adapter (`nanoAdapter.ts`, *Wave 4*)

Chrome's `LanguageModel` API is volatile and single-browser; Wave 4 gates every call behind `LanguageModel.availability(opts)` (`'available'`, `'downloadable'` / `'downloading'` requiring user gesture, or `'unavailable'` -> immediate Gemini 4 / local fallback), passes `responseConstraint: GROUPING_PLAN_SCHEMA`, and calls `session.destroy()` in `finally`.

---

## 6. Release Gate (`v0.1.0` -> `v0.2.0` -> `v0.3.0` -> `v0.4.0` -> `v0.5.0`)

- [x] **Wave 1 Baseline (`v0.1.0`, `5ee7c1b`):** Core storage envelope, URL scrubber, domain matcher, four-signal prompt builder, Gemini 4 REST adapter (`MINIMAL -> LOW` / plain-JSON fallback), `tmto:activityLog` (`<= 60`), `tmto:activeRun`, and Vitest suites.
- [x] **Wave 2 / 2B / 2C Left Side Panel (`v0.2.0`):** `wxt.config.ts` (`sidePanel`, `bookmarks`, `alarms`, `favicon`, `Alt+Shift+G`, zero `<all_urls>`, zero OAuth/`identity`, zero `default_popup`), `virtualTreeStore.ts`, `syncStore.ts`, `bookmarkStore.ts`, `virtualTreeOps.ts`, `reorderOps.ts`, `crossSourceMatcher.ts`, `undoReopen.ts`, `icons.ts`, `favicon.ts`, `toastTimer.ts`, `treeDragDrop.ts`, and `entrypoints/sidepanel/*` CR2023 UI verified across `390px` / `900px` / `1440px`.
- [x] **Wave 3 (`v0.3.0`):** `domainRuleStore.ts` (`350` rules, max `3 × 7,600 B` sync shards, LFU+LRU eviction, `0 ms` pinned auto-route), `combinedIntentSchema.ts` & `organizePipeline.ts` (0ms standard Organize short-circuit, single-call `Organize + Intents`, stage `OrganizeTimingMetrics`), `statusFooter.ts` (exact phase labels, `0.1s` `tabular-nums` timer, `5s` hold, separate `aria-live="polite"` vs `aria-hidden="true"`), `windowPersistence.ts` (`12` active + `3` closed, `>= 60%` / `>= 2` or 1-tab grouped rehydration, `Recently Closed Windows`), `mobileGroupBridge.ts` (`focusWindowTab`, `pushToMobileGroup`, open-ungroup `dissolveMobileGroup`, `hasNonMobileNativeGroups` banner suppression), `domainRulesView.ts`, `closedWindowsView.ts`, and zero new MV3 permissions.
- [x] **Wave 4 (`v0.4.0`):** `wxt.config.ts` (`0.4.0`, unchanged 7 permissions), `viewRouter.ts` (`tabs | bookmarks | settings`), `bookmarkTree.ts` + `bookmarksView.ts` + `bookmarks.css`, `bookmarkOps.ts` (`BOOKMARK_FOLDER_OPEN_MAX = 40`, `http:`/`https:`-only validation), `messageValidators.ts` + `wave4MessageHandler.ts` (5 new `tmto:*` requests, `bookmark_autosort`), `undoOpenTabs.ts` (`wave4-open-bookmarks`, `openedTabIds`, `restoredBundleBackup`), `externalDrop.ts` (`http:`/`https:` link drops), and live `chrome.bookmarks.onChildrenReordered` / `onImportEnded` listeners.
- [x] **Wave 5 (`v0.5.0`):** `wave5Types.ts`, `unifiedBookmarkTree.ts` (`Unified` \| `Roots` merge), `toolbarSliceOps.ts` (`wave5-bookmark-edit` Undo), `bookmarkReorgSchema.ts` + `bookmarkReorgPlanner.ts` + `bookmarkReorgExecutor.ts` (`BOOKMARK_BACKUPS_ROOT_NAME`, `BOOKMARK_BACKUPS_MAX = 2`, `BOOKMARK_REORG_PURPOSE_MIN = 3`), `wave5MessageHandler.ts` (4 `tmto:*` contracts), `reorgSheetView.ts` + `reorgSheet.css` + `wave5Wiring.ts`, and CR2023 right-edge `22×22px` toolbar / `7px` Category dot styling.
- [ ] **Follow-On Waves:** Scope `optional_host_permissions: ["<all_urls>"]`, `captureVisibleTab`, `dwellTracker.ts`, `nanoAdapter.ts`, and `correctionTracker.ts` to post-Wave 5 follow-on releases.

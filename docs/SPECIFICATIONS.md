# Pillar 4 — Technical Specifications

Formal Manifest V3 contracts, wave-tagged WXT module budgets, local/session/sync storage schemas, deterministic virtual-tree, domain/scoped-rule, provenance-tether, 4-tier precedence, window-rehydration, mobile-bridge, bookmark-explorer, unified-bookmark/reorg, and Wave 7/7E taxonomy/hierarchy/clustering/retention algorithms, plus structured AI contracts for **TMTO - Tab Manager** (`Too Many Tabs Open` / `TMTO`). **Wave 1–6B (`v0.1.0`–`v0.6.x`)** shipped Multi-Topic Site 7-tuple scoped rules (`scopedRuleStore`), dwell/search-epoch/co-dwell provenance (`provenanceTracker`), 4-tier precedence (`precedenceResolver`), and 3-drag graduation (`correctionTracker`). **Wave 7–7E (`v0.7.0`–`v0.7.x`, active)** adds `News` (`wave7eNewsSeeded`), `Entertainment` (`LEGACY_CATEGORY_KEY_ALIASES: { media: 'entertainment' }`), `CategoryEntry` surface scopes, `HierarchyPrefs` (`softMaxSubgroupItems`), `tmto:wave7State`, 3-part `categorySplitAdvisor` (`LIVE_TABS_CATEGORY_CAP = 12`), `bookmarkReorgClustering.ts`, `combinedIntentLocalPlanner.ts`, `toolbarRootRetention.ts`, `unloadedCategoryDropView.ts`, and `tabMovePopover.ts`. **Wave 8 (`v0.8.0`, next)** covers offline Chrome Built-in AI (`LanguageModel` via `nanoAdapter`) and deferred `captureVisibleTab` dwell thumbnails.

---

## 1. Formal Manifest V3 Contract (Progressive by Wave)

### 1.1 Declared `permissions` & Action Surface

| Permission / Key | Wave | Purpose | Scope & Constraints |
| --- | --- | --- | --- |
| `name` / `short_name` | **W2C+** | Manifest identity (`name: "TMTO - Tab Manager"`, `short_name: "TMTO"`) | Applied to `wxt.config.ts` (`version: "0.7.0"`) and `entrypoints/sidepanel/index.html` `<title>` |
| `action.default_title` | **W2C+** | Toolbar action tooltip (`"TMTO - Tab Manager"`) | Paired with `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`; zero `default_popup` |
| `tabs` | **W1+** | Read `url`, `title`, `favIconUrl`, `pinned`, `audible`, `mutedInfo`, `openerTabId`; move/create/close/mute/activate tabs | Virtual tree strip ordering, `0 ms` pinned/scoped auto-route, `focusWindowTab`, `Save and Close`, `Pull here`, `tmto:closeTab`, `reopenClosedWindow`, bookmark/external-link opens, Undo reopen, Wave 6 provenance events |
| `tabGroups` | **W1–W7B** | In W2: `Ungroup Native Strip`. In W3+: on-demand **`Sync to Mobile (Chrome Group)`** (`pushToMobileGroup` / `dissolveMobileGroup` / `rebindMobileGroupsInWindow` / `reconcileMobileGroups` / `restoreMobileGroupUndo`) | Desktop organization never calls `chrome.tabs.group()`; `Sync to Mobile (Chrome Group)` creates a collapsed native group on user click (`Mobile ×`), `Ungroup from Chrome & Mobile` ungroups via `chrome.tabs.ungroup()` while open, and both support 5-step Undo |
| `storage` | **W1+** | Persist `chrome.storage.local`, `chrome.storage.session`, and `chrome.storage.sync` state | Local secrets/taxonomy/rules/hubs/fingerprints/`tmto:wave7State`, session virtual tree/Undo/activity/dwell provenance, anti-fractured sync |
| `sidePanel` | **W2+** | Register Left-dockable Side Panel (`side_panel.default_path: "sidepanel.html"`) | Opens `"TMTO - Tab Manager"` Side Panel on toolbar click or `Alt+Shift+G` |
| `bookmarks` | **W2–W7** | Manage `Other Bookmarks / TMTO Saved`, `Other Bookmarks / TMTO Backups`, and `Unified` \| `Roots` trees across `Bookmarks Bar` / `Mobile Bookmarks` / `Other Bookmarks` | `Save and Close`, `Open & Keep` / `Open & Clear`, `Subgroup` / `Auto-Sort`, Option A toolbar slicing, guided bookmark reorg, Undo restore, live bookmark listeners |
| `alarms` | **W2+** | Service-worker-safe debounced sync flushes (`tmto:syncFlush`, `tmto:rulesSyncFlush` at `0.5 min` / `30s`) | Replaces ephemeral `setTimeout` timers across MV3 worker suspensions |
| `favicon` | **W2B+** | Serve local Chrome `/_favicon/?pageUrl=...&size=32` site icons (`src/ui/favicon.ts`) | Zero install warning; falls back to monochrome wireframe globe (zero letter-circle avatars) |
| `optional_host_permissions` (`["<all_urls>"]`) | **W8+** | Deferred opt-in automatic `captureVisibleTab` dwell thumbnails | Zero install-time host warning; omitted in `v0.4.0`–`v0.7.0` manifests |

> **Unchanged Permissions in Wave 3–7:** Declared `permissions` remain strictly `["tabs", "tabGroups", "storage", "sidePanel", "bookmarks", "alarms", "favicon"]`. `identity`, Google Cloud `oauth2`, `drive.file`, `activeTab`, `scripting`, `<all_urls>` install-time host permissions, and `action.default_popup` remain excluded.

### 1.2 Host Permissions & External API Scope

- **Wave 1–7 `host_permissions`:** `["https://generativelanguage.googleapis.com/*"]` only.
- **Deferred Thumbnail `optional_host_permissions` (Wave 8+):** `["<all_urls>"]` requested strictly behind an explicit Settings opt-in for automatic `1500 ms` dwell thumbnails (`captureVisibleTab`); title, URL, opener/search-epoch provenance, Bookmark Explorer, Unified Bookmarks, and external link drops operate with zero `<all_urls>` host grant.

### 1.3 Hard Chrome MV3 Limits, Commands & Sync Constants

- **Top-level `commands` (`v0.4.0+`):** `_execute_action` (`Alt+Shift+G` for `default` and `mac`) toggles the TMTO Side Panel. Chrome docks the panel on the left via **Settings -> Appearance -> Side panel position**.
- **`chrome.tabGroups.ColorEnum` (`TAB_GROUP_COLOR_HEX`):** `grey` (`#5F6368`), `blue` (`#1A73E8`), `red` (`#D93025`), `yellow` (`#F9AB00`), `green` (`#1E8E3E`), `pink` (`#E52592`), `purple` (`#9334E6`), `cyan` (`#12B5CB`), `orange` (`#E8710A`).
- **`chrome.storage.sync` Hard Quotas & Anti-Fracturing Constants (`src/config/constants.ts`):** `SYNC_QUOTA_BYTES = 102_400`, `SYNC_ITEM_MAX_BYTES = 8_192`, `SYNC_CHUNK_SAFE_BYTES = 7_600`, `SYNC_DEVICE_MAX_TABS = 80`, `SYNC_TITLE_MAX_LEN = 80`, `SYNC_URL_MAX_LEN = 300`, `SYNC_DEBOUNCE_MINUTES = 0.5` (`ALARM_NAMES.syncFlush`, `ALARM_NAMES.rulesSyncFlush`).
- **Wave 3–6B Rules, Rehydration, Status & Bookmark Constants (`src/config/constants.ts`, `src/ui/statusFooter.ts`):**
  - `DOMAIN_RULES_MAX = 350` (shared across 5-tuple host and 7-tuple scoped rules), `DOMAIN_RULES_MAX_SHARDS = 3` (`3 × 7,600 B` UTF-8 sync chunks)
  - `WINDOW_FINGERPRINTS_ACTIVE_MAX = 12`, `CLOSED_WINDOWS_MAX = 3`, `WINDOW_REHYDRATE_OVERLAP_MIN = 0.6` (`60%`)
  - `STATUS_COMPLETE_HOLD_MS = 5_000`, `STATUS_ERROR_HOLD_MS = 7_000`, `TICK_INTERVAL_MS = 100` (`0.1s`), `BOOKMARK_FOLDER_OPEN_MAX = 40`
  - `BOOKMARK_BACKUPS_ROOT_NAME = "TMTO Backups"`, `BOOKMARK_BACKUPS_MAX = 2`, `BOOKMARK_REORG_PURPOSE_MIN = 3`, `BOOKMARK_FOLDER_COLORS_MAX = 128`
- **Wave 6 Multi-Topic Site, Provenance & Drag-Graduation Constants (`src/config/constants.ts`):**
  - `CO_DWELL_WINDOW_MS = 600_000` (`10 min`), `CO_DWELL_MAX_SWITCHES = 24`, `DRAG_GRADUATION_THRESHOLD = 3`, `CUSTOM_HUBS_MAX = 64`
  - `WAVE6_QUALIFIED_DWELL_MS = 1_500` (`DWELL_MS`), `PROVENANCE_MAX_TABS = 250`, `PROVENANCE_MAX_BONDS = 64`, `DEFAULT_PREFERENCES.learnFromDrags = true`
- **Wave 7 Hierarchy, Split Guardrail & Migration Constants (`src/config/constants.ts`):**
  - `WAVE7_HIERARCHY`: `MIN_SUBGROUP_FLOOR = 3`, `MIN_SUBGROUP_MAX = 8`, `DEFAULT_MIN_SUBGROUP_ITEMS = 3`, `SOFT_MAX_OPTIONS = [8, 10, 12, 15, 20]`, `DEFAULT_SOFT_MAX_SUBGROUP_ITEMS = 12` (invariant `softMaxSubgroupItems >= 2 * minSubgroupItems`), `DEFAULT_LIVE_MAX_DEPTH = 2`, `DEFAULT_BOOKMARKS_MAX_DEPTH = 2`, `LIVE_TABS_CATEGORY_CAP = 12`, `MAX_TAXONOMY_CATEGORIES = 24`
  - `CATEGORY_SPLIT_GUARDRAIL`: `STAGE1_LIVE_OVERFLOW = 9`, `STAGE1_BOOKMARK_OVERFLOW = 12`, `STAGE2_LIVE_MIN_CAT_ITEMS = 15`, `STAGE2_BOOKMARK_MIN_CAT_ITEMS = 30`, `STAGE2_MIN_TOTAL_SHARE = 0.35`, `STAGE2_LIVE_MIN_SLICE_ITEMS = 5`, `STAGE2_BOOKMARK_MIN_SLICE_ITEMS = 10`, `STAGE2_MIN_SLICE_SHARE = 0.25`, `STAGE2_MIN_SESSIONS = 2`
  - `LEGACY_CATEGORY_KEY_ALIASES = { media: "entertainment" }`, `DEFAULT_CATEGORY_SCOPES = { inbox: { appliesToTabs: true, appliesToBookmarks: false } }`, `JUNK_SUBGROUP_LABELS` (rejecting `Misc`, `Other`, `General`, and numbered catch-all folders)
- **Runtime Guard & Retention Constants (`src/config/constants.ts`):** `SCHEMA_VERSION = 1`, `UNDO_STACK_MAX = 5`, `ACTIVITY_LOG_MAX = 60`, `CORRECTION_LEDGER_MAX = 100`, `MUTATION_LOCK_TTL_MS = 30_000`, `LOOSE_TAB_GUARD_TTL_MS = 4_000`, `GROUP_TITLE_MIN_LEN = 2`, `GROUP_TITLE_MAX_LEN = 36`, `PURPOSE_NOTE_MAX_LEN = 120`, `DEFAULT_GEMINI_MODEL = "gemini-4-helium"`, `GEMINI_TIMEOUT_MS = 25_000`.
- **Wave 8 Deferred Thumbnail & Capture Limits:** `DWELL_MS = 1500`, `THUMB_LRU_MAX_BYTES = 6 * 1024 * 1024` (`6 MB`), `captureVisibleTab <= 1 call/sec`, WebP `<= 320px` wide at quality `0.62`.
- **Live Model Verification & Cache:** Queries `GET https://generativelanguage.googleapis.com/v1beta/models` (`x-goog-api-key` header, following `nextPageToken`), filters strictly to **Gemini 4 text-generation models** supporting `"generateContent"` (Helium, Hydrogen, Carbon, Neon; excluding Gemini 1.x/2.x/3.x, deprecated `gemini-4-argon`, non-Gemini families, media/live/vision/robotics/computer-use/research/tuning variants, and duplicate `-latest`/dated aliases; re-filtered on cache read), sorts fastest-first (`Helium -> Hydrogen -> Carbon -> Neon`), caches in `tmto:modelCache`, and auto-migrates legacy non-Gemini-4 selections to `gemini-4-helium`.

---

## 2. WXT Plain-TypeScript Module Budget (Zero Vue, Zero WebLLM)

Every source file targets **`<= 500 lines`** (`650L` hard ceiling); every function targets **`<= 100 lines`**. Stack: **WXT + strict TypeScript + plain semantic HTML/CSS** (zero Vue, zero React, zero Tailwind runtime, zero WebLLM/WASM). Wave 1 `entrypoints/popup/` is superseded by `entrypoints/sidepanel/`.

| Path | Wave | Responsibility | Budget | Imports Allowed |
| --- | --- | --- | --- | --- |
| `wxt.config.ts` | W1–W7 | MV3 manifest `0.7.0` (`name: "TMTO - Tab Manager"`, `short_name: "TMTO"`), unchanged 7 permissions, `_execute_action` (`Alt+Shift+G`), Gemini host grant | `<= 140` | WXT config only |
| `entrypoints/background.ts` | W1–W7 | Service worker bootstrap: `openPanelOnActionClick`, `tabs`/`windows`/`tabGroups`/`alarms` listeners, Wave 7 taxonomy migration, `maybeAutoRoutePinnedTab`, provenance hooks, rehydration, mobile reconciliation | `<= 320` | `src/*` |
| `entrypoints/sidepanel/index.html` | **W2–W7** | `TMTO - Tab Manager` DOM shell: `42px` header, `#search-overlay`, `#view-tree`, `#view-bookmarks`, `#rollup-bar`, `#view-settings`, Wave 7 split banner slot, status strip, `#undo-toast` | `<= 260` | None |
| `entrypoints/sidepanel/styles.css` | **W2–W7B** | CR2023 `light-dark()` tokens, `42px` header (`1px solid var(--border)` bottom border), `26px` row rhythm, Option A lines (`top: 12px`), `2px` drag lines, `.mobile-pill-btn.is-mobile-active` inside `.header-actions` (`.mobile-pill-x`), `Domain Rules`, status strip, snackbar | `<= 500` | None |
| `entrypoints/sidepanel/bookmarks.css` | **W4–W6B** | 4-section Bookmarks View (`26px` tonal headers, divider rules, `6px 5px` padding), stepped greyscale folder pills (`1px` inset rings) + color swatches, `22×22` toolbar slot, leaf `7px` Category dot, `.external-drop-over` | `<= 420` | None |
| `entrypoints/sidepanel/reorgSheet.css` | **W5–W7D** | Single `.reorg-sheet` container (`0px` overflow at `320px`), CR2023 rounded segmented Mode switch (`appearance: none`, `border-radius: 999px`, `var(--search-bg)` track, elevated `var(--bg)` active pill), `Max depth`/`Min`/`Soft max`, 6 scope checkboxes, `Guidance...`, dry-run tree, `Accept · Tweak · Reject` | `<= 460` | None |
| `entrypoints/sidepanel/wave6.css` | **W6** | Graduation suggestion banner, scoped rule chip pills, flattened custom Multi-Topic Site row, flattened `Learn from manual drags` toggle styling | `<= 220` | None |
| `entrypoints/sidepanel/wave7.css` | **W7–W7D** | Wave 7D Quiet UI Settings styling: flat hairline Categories list (`N active` muted text, ghost `+ Add`/`Reset`, solid Chrome Tab Group pills, muted `Tabs only`/`Bookmarks only`/`Off` text, expanded editor `Applies to` switches, 9-dot swatches, domain chips, learned disclosure), paired `Subgroup size` (`Min` + `Soft max`), split banner | `<= 450` | None |
| `entrypoints/sidepanel/wave7e.css` | **W7E** | Styling for drag-time `Drop into` shelf pills, row hover `Move to` popover (`Current` / `Empty`, `Always open this site here`), `Kept on Toolbar Root` section, and `Toolbar root` badges | `<= 450` | None |
| `entrypoints/sidepanel/panelState.ts` | **W2–W7B** | Side Panel reactive state store (`PanelTabItem.nativeGroupId?: number` from `t.groupId >= 0`, `toolbarSectionCollapsed`, `otherSectionCollapsed`, `mobileSectionCollapsed`, `bookmarkFolderColors`), `TreeCallbacks`, runtime messaging, `formatRelativeTime` | `<= 320` | `src/models/*`, `src/config/*`, `src/ui/*` |
| `entrypoints/sidepanel/viewRouter.ts` | **W4–W5** | Exclusive `tabs \| bookmarks \| settings` view mode switcher, per-mode search query persistence, hierarchical `Escape` dismissal | `<= 180` | None |
| `entrypoints/sidepanel/externalDrop.ts` | **W4** | External `http:`/`https:` link drag-and-drop parser (`text/uri-list`, `text/plain`) and zone binder ignoring active internal tree drags | `<= 140` | `treeDragDrop` |
| `entrypoints/sidepanel/treeDragDrop.ts` | **W2C–W7E** | HTML5 drag-and-drop engine for Tab rows, Subgroup pills (intra/cross-category), Category pills, Settings Category rows (`2px` midpoint lines, drag start/end/cancel callbacks, `#tree-live-region`) | `<= 320` | `src/models/*`, `panelState` |
| `entrypoints/sidepanel/unloadedCategoryDropView.ts` | **W7E** | Drag-time `Drop into` shelf controller (`totalOpenCount === 0` enabled Live-Tabs categories, hides on `dragend`/`drop`/`Escape`, zero resting height) | `<= 250` | `src/models/*` |
| `entrypoints/sidepanel/tabMovePopover.ts` | **W7E** | Row hover `Move to` popover (`Current` / `Empty` states across all enabled Live-Tabs categories + one-step `Always open this site here` toggle) | `<= 450` | `src/models/*` |
| `entrypoints/sidepanel/treeView.ts` | **W2–W7E** | Variant A1 virtual tree DOM renderer: loose tabs, scope-filtered Category pills (`totalOpenCount` snapshot), `25%` Subgroup pills, `_favicon/` + globe, hover `Move to` / Pin & `Sync to Mobile (Chrome Group)` / `.mobile-pill-btn.is-mobile-active` via `hasLiveMobileGroup`, `Window N`, drop zones, rollup | `<= 500` | `src/models/*`, `src/config/*`, `src/ui/*`, `panelState`, `treeDragDrop`, `externalDrop`, `closedWindowsView` |
| `entrypoints/sidepanel/savedSectionView.ts` | **W6B** | Pure DOM renderer for **Saved & Unloaded** section: `formatSavedBundleDisplay` (`<CategoryLabel>` + muted `Dec 29` / `Dec 29 #2`), `Open (Keep)` / `Open & Clear` / `Open`, **Recently Closed Windows** | `<= 400` | `src/bookmarks/*`, `src/models/*`, `src/ui/*`, `closedWindowsView`, `panelState` |
| `entrypoints/sidepanel/bookmarkFolderView.ts` | **W6B** | Pure DOM renderer for bookmark folders/leaves: stepped greyscale pills, explicit `Folder color` swatch row (`Grey (default)` reset) inside `Open in`, leaf `7px` Category dot, `22×22` toolbar slot | `<= 450` | `src/bookmarks/*`, `src/config/*`, `src/models/*`, `src/storage/domainRuleStore`, `src/ui/*`, `panelState` |
| `entrypoints/sidepanel/bookmarksView.ts` | **W4–W6B** | Four-section Bookmarks View coordinator (**Saved & Unloaded**, **Bookmarks Toolbar**, **Other Bookmarks**, **Mobile Bookmarks** collapsed by default), search auto-expand, `Reorganize ▾` preview delegation | `<= 400` | `src/bookmarks/*`, `src/config/*`, `src/models/*`, `savedSectionView`, `bookmarkFolderView`, `panelState` |
| `entrypoints/sidepanel/reorgToolbarRootView.ts` | **W7E** | Pure DOM renderer for `Kept on Toolbar Root` top section (`File` action) and `Toolbar root` badges (`Keep on bar` action) in dry-run preview | `<= 140` | `src/models/wave5Types` |
| `entrypoints/sidepanel/reorgSheetView.ts` | **W5–W7E** | Pure DOM renderer for single-container `.reorg-sheet` (`Reorganize ▾`), rounded segmented Mode switch, `maxDepth`/`minSubgroupItems`/`softMaxSubgroupItems`, `retainToolbarQuickLaunch` checkbox, read-only proposed tree (`reorgToolbarRootView`), inline `Tweak` loop, `Accept · Reject` bar | `<= 500` | `src/models/*`, `src/ui/*`, `panelState`, `reorgToolbarRootView` |
| `entrypoints/sidepanel/wave5Wiring.ts` | **W5–W7E** | Wave 5–7E controller wiring `Reorganize ▾` menu/sheet (pre-filled from `HierarchyPrefs`, `retainToolbarQuickLaunch`, `flipToolbarRootRetention`), toolbar-slice toggles, `tmto:setBookmarkFolderColor`, dry-run `Accept · Tweak · Reject` messaging | `<= 320` | `src/models/*`, `src/grouping/toolbarRootRetention`, `panelState`, `reorgSheetView`, `bookmarksView` |
| `entrypoints/sidepanel/graduationBannerView.ts` | **W6** | Pure DOM renderer for 3-drag rule graduation suggestion banner (`Save Scoped`, `Save Whole Site`, `Dismiss`) | `<= 160` | `src/models/*` |
| `entrypoints/sidepanel/scopedRulesUi.ts` | **W6–W7D** | Settings DOM renderer for Scoped Multi-Topic Site Rules, flattened Custom Multi-Topic Sites (`max 64`), and flattened `Learn from manual drags` toggle | `<= 280` | `src/models/*`, `src/ui/*`, `panelState` |
| `entrypoints/sidepanel/wave6Wiring.ts` | **W6** | Wave 6 Side Panel controller wiring `tmto:getWave6State`, graduation actions, scoped rules, custom sites, and drag-learning controls | `<= 260` | `src/models/*`, `panelState`, `graduationBannerView`, `scopedRulesUi` |
| `entrypoints/sidepanel/categoryCardView.ts` | **W7C–W7D** | Pure DOM builder for flat CR2023 Quiet UI Category rows & expanded editors (`buildCategoryAccordionCard`, `getUnifiedPinnedDomains`, `getCategoryLearnedRules`): solid Chrome Tab Group pills, muted `Tabs only`/`Bookmarks only`/`Off` text (blank when default), `Applies to` switches below Name + 9-dot color radiogroup, auto-sized `What belongs here` & `Keep out` fields, unified `Pinned domains` tray, collapsible `Learned domains (N)` | `<= 450` | `src/config/*`, `src/models/*`, `src/storage/*`, `src/ui/*`, `panelState` |
| `entrypoints/sidepanel/categorySplitBannerView.ts` | **W7** | Pure DOM renderer for Stage 2 category split suggestion banner | `<= 180` | `src/models/*` |
| `entrypoints/sidepanel/wave7Wiring.ts` | **W7–W7D** | Wave 7 Side Panel controller wiring `tmto:getWave7State`, scope toggles, `HierarchyPrefs` (`liveTabsMaxDepth`, `minSubgroupItems`, `softMaxSubgroupItems`), and split promotions | `<= 400` | `src/models/*`, `categorySplitBannerView`, `panelState` |
| `entrypoints/sidepanel/domainRulesView.ts` | **W3** | Pure DOM renderer for Settings **Domain Rules** (`Always Open Here`, add form, collapsible learned rules, 350-pinned cap notice) | `<= 240` | `src/config/*`, `src/models/*`, `src/ui/*`, `panelState` |
| `entrypoints/sidepanel/closedWindowsView.ts` | **W3** | Pure DOM renderer for **Recently Closed Windows** drawer (`Reopen window`, per-tab `Open here`, `Dismiss`) | `<= 220` | `src/config/*`, `src/models/*`, `src/ui/*`, `panelState` |
| `entrypoints/sidepanel/settingsView.ts` | **W2–W7D** | `Settings \| Activity` Quiet UI controller: Device Label, API key, Gemini 4 models, `N active` + ghost `+ Add` / `Reset` header, flat hairline Category rows (`categoryCardView`, `removeCategoryDomain` dual-clean), `HierarchyPrefs` (`Max depth`, `Subgroup size` `Min` + `Soft max`), flattened Domain/Scoped Rules, Protected Tabs, Activity | `<= 500` | `src/models/*`, `src/config/*`, `panelState`, `treeDragDrop`, `categoryCardView`, `domainRulesView`, `scopedRulesUi` |
| `entrypoints/sidepanel/wave3Menu.ts` | **W3–W7B** | 4-option `Organize` split-button popover controller (`Organize`, `Organize + Intents`, `Organize All`, `Organize All + Intents`), mobile group actions triggering Undo toast (`undo: true`) when `undoLabel` returns, and Wave 3 wiring | `<= 280` | `src/models/*`, `src/storage/domainRuleStore`, `closedWindowsView`, `domainRulesView`, `panelState` |
| `entrypoints/sidepanel/main.ts` | **W2–W7E** | Side Panel entry controller: `viewRouter`, `bookmarksView`, `wave3Menu`, `wave5Wiring`, `wave6Wiring`, `wave7Wiring`, `dropShelf`, `movePopover`, search, `Ctrl/Cmd+Z` Undo, `statusFooter`, live listeners | `<= 500` | `src/*`, `entrypoints/sidepanel/*` |
| `src/config/constants.ts` | W1–W7E | 9 default categories (`News`, `Entertainment`), `wave7eNewsSeeded: true`, `LEGACY_CATEGORY_KEY_ALIASES`, `DEFAULT_CATEGORY_SCOPES`, `WAVE7_HIERARCHY` (`softMaxSubgroupItems`), `CATEGORY_SPLIT_GUARDRAIL`, `JUNK_SUBGROUP_LABELS`, sync/W3–W6 bounds | `<= 290` | `src/models/*` (type-only) |
| `src/models/types.ts` | W1–W7E | Core contracts (`TaxonomyEnvelope` w/ `wave7eNewsSeeded?`, `CategoryEntry` w/ `appliesToTabs`/`appliesToBookmarks`, `Preferences` w/ `HierarchyPrefs` + `softMaxSubgroupItems`, `BackgroundRequest` W1–W7) | `<= 480` | `treeTypes`, `wave3Types`, `wave5Types`, `wave6Types`, `wave7Types` |
| `src/models/treeTypes.ts` | **W2–W7B** | Virtual tree, Undo & sync contracts (`VirtualSubgroup`, `VirtualTreeWindowState` with `mobileGroups`, `UndoSnapshotKind` w/ `wave7-mobile-push`/`wave7-mobile-dissolve`, `MobileGroupUndoRecord`, `UndoSnapshot`, `DeviceSyncSnapshot`) | `<= 260` | `src/models/wave5Types` |
| `src/models/wave3Types.ts` | **W3–W7B** | Wave 3–7B leaf contracts (`DomainRuleTuple`, `DomainRule`, `DomainRulesEnvelope`, `OrganizeMode`, `ActiveRunPhase`, `OrganizeTimingMetrics`, `CombinedGroupingPlan`, `WindowFingerprintsEnvelope`, `MobileGroupScope`, `MobileGroupPushResult`/`MobileGroupDissolveResult` w/ `undoLabel?`) | `<= 200` | None |
| `src/models/wave5Types.ts` | **W5–W7E** | Wave 5–7E leaf contracts (`ToolbarPresence`, `BookmarkReorgMode`, `BookmarkReorgScopeOptions` w/ `retainToolbarQuickLaunch`/`maxDepth`/`minSubgroupItems`/`softMaxSubgroupItems`, `RetainedToolbarItem`, `ReorgProposalBookmark` root fields, `ReorgProposalStats.retainedCount?`, `ReorgProposal.retainedToolbarItems?`) | `<= 240` | None |
| `src/models/wave6Types.ts` | **W6** | Wave 6 leaf contracts (`ScopedRuleKind`, `ScopedRuleTuple`, `AnyRuleTuple`, `ScopedRule`, `ChameleonHubDescriptor`, `DwellProvenanceState`, `GraduationSignature`, `Wave6ProvenanceHint`, `PrecedenceDecision`) | `<= 220` | `src/models/wave3Types` (type-only) |
| `src/models/wave7Types.ts` | **W7–W7D** | Wave 7 leaf contracts (`HierarchyPrefs` w/ `softMaxSubgroupItems`, `Wave7StateEnvelope`, `CategorySplitSuggestion`, `Wave7PanelSnapshot`, `Wave7MessageRequest`) | `<= 240` | `src/models/types` (type-only) |
| `src/utils/urlUtils.ts` | W1–W7 | `eTLD+1` (`getRegistrableDomain`), `subdomainHost`, `pathStem`, secret/email scrubbing, `slugifyCategoryKey`, protected-domain matcher | `<= 360` | None |
| `src/storage/envelope.ts` | W1 | `schemaVersion: 1` serializer preserving unknown fields on read-modify-write | `<= 160` | `models`, `config` |
| `src/storage/localStore.ts` | W1–W7 | Typed `chrome.storage.local`/`session` accessors (`tmto:device`, `tmto:secrets`, `tmto:modelCache`, `tmto:taxonomy`, `tmto:undoStack`, `tmto:mutationLock`) | `<= 500` | `config`, `models`, `envelope`, `utils` |
| `src/storage/taxonomyMigration.ts` | **W7–W7E** | `LEGACY_CATEGORY_KEY_ALIASES` (`media -> entertainment`), `DEFAULT_CATEGORY_SCOPES` backfill, one-shot `wave7eNewsSeeded` `News` + `Research` excludes migration, `isTabCategoryEnabled` / `isBookmarkCategoryEnabled`, `normalizeWave7Prefs` | `<= 310` | `config`, `models`, `utils` |
| `src/storage/wave7Store.ts` | **W7–W7D** | `tmto:wave7State` persistence (`<= 200` slices, `60d` TTL), `updateCategoryScopes`, `updateHierarchyPrefs`, `promoteCategorySplit`, `getWave7PanelSnapshot` | `<= 360` | `config`, `models`, `storage/*`, `grouping/*` |
| `src/storage/activityLog.ts` | W1–W4 | Session activity feed (`tmto:activityLog`, FIFO `<= 60`) and `tmto:activeRun` phase tracker under `navigator.locks` | `<= 220` | `config`, `models` |
| `src/storage/virtualTreeStore.ts` | **W2–W7** | Typed `chrome.storage.session` virtual tree (`tmto:virtualTree`), `tmto:looseTabWindow` guard, `pruneEmptySubgroups`, `compareSubgroups`, `computeContiguousTabOrder` | `<= 400` | `config`, `models`, `storage/envelope` |
| `src/storage/syncStore.ts` | **W2** | Anti-fracturing `chrome.storage.sync` chunker (`<= 7,600 B` UTF-8), taxonomy & per-device open-tab sync, `30s` alarm scheduler | `<= 500` | `config`, `models`, `storage/localStore`, `storage/virtualTreeStore`, `utils` |
| `src/storage/folderColorStore.ts` | **W6B** | Bookmark folder color override store (`tmto:bookmarkFolderColors`, `tmto:sync:folderColors`, max `128`, no deep-merge on `colors`, secret scrubbing, monotonic `isRemoteNewer`) | `<= 400` | `config`, `models`, `storage/envelope`, `storage/localStore` |
| `src/storage/domainRuleStore.ts` | **W3–W7** | Synced 350-rule LFU+LRU cache (`tmto:domainRules`, `tmto:sync:rules:c0..c2`) storing 5-tuple host & 7-tuple scoped rules (`host::` vs `scoped::`), `normalizeRuleDomain`, `pinDomainRule`, `matchDomainRuleSync` | `<= 500` | `config`, `models`, `storage/envelope`, `storage/syncStore`, `grouping/chameleonHubs` |
| `src/storage/scopedRuleStore.ts` | **W6** | Custom Multi-Topic Sites (`tmto:chameleonHubs`, max `64`) and 7-tuple scoped rule CRUD (`pinScopedRule`, `removeScopedRule`, `listScopedRules`, `matchScopedRuleSync`) | `<= 320` | `config`, `models`, `storage/envelope`, `storage/domainRuleStore`, `grouping/chameleonHubs` |
| `src/storage/provenanceGraph.ts` | **W6** | Pure dwell finalization, `CO_DWELL_WINDOW_MS = 600_000` / `24`-switch co-dwell bond detection, and union-find active tether group builder | `<= 340` | `config`, `models`, `grouping/chameleonHubs` |
| `src/storage/provenanceTracker.ts` | **W6** | Session `tmto:dwellProvenance` tracker (`onActivated`, `onUpdated`, `onCreated`, `onRemoved`, `recordSessionDragLock`) under `navigator.locks` | `<= 360` | `config`, `models`, `utils`, `grouping/chameleonHubs`, `storage/provenanceGraph` |
| `src/storage/correctionTracker.ts` | **W6** | Manual-drag correction ledger (`tmto:correctionLedger`, max `100`), `DRAG_GRADUATION_THRESHOLD = 3` signature derivation, `resolveGraduationAction`, `setLearnFromDrags` | `<= 500` | `config`, `models`, `utils`, `storage/envelope`, `storage/localStore`, `storage/domainRuleStore`, `storage/scopedRuleStore`, `grouping/chameleonHubs` |
| `src/storage/windowPersistence.ts` | **W3** | Local window fingerprint & closed-window archive (`tmto:windowFingerprints`, 12 active + 3 closed), `buildUrlSignature`, `greedyMatchTabs`, `tryRehydrateWindow` | `<= 500` | `config`, `models`, `utils`, `storage/envelope`, `storage/syncStore`, `storage/virtualTreeStore` |
| `src/bookmarks/bookmarkStore.ts` | **W2–W6B** | `Other Bookmarks / TMTO Saved / <Category> / <Bundle>` CRUD, `parseSavedBundleMeta` (direct-Category vs named Subgroup), `Save and Close`, `Restore` / `Restore and clear`, Undo delete | `<= 500` | `config`, `models`, `utils` |
| `src/bookmarks/bookmarkTree.ts` | **W4–W5** | Native Chrome bookmarks tree reader (`Bookmarks Bar`, `Mobile Bookmarks`, `Other Bookmarks`) excluding `TMTO Saved` and `TMTO Backups` | `<= 280` | `config`, `bookmarks/bookmarkStore` |
| `src/bookmarks/unifiedBookmarkTree.ts` | **W5–W6B** | Builds `SplitBookmarkSections` (`buildSplitBookmarkSections`, `filterSplitBookmarkSections`), `buildFolderColorKey` (`mobile:` prefix), `computeToolbarState` (`full` / `partial` / `none`) | `<= 500` | `config`, `models`, `bookmarks/bookmarkTree` |
| `src/bookmarks/toolbarSliceOps.ts` | **W5** | Option A zero-duplicate toolbar slicer (`setBookmarkToolbarState`), folder path creation/pruning, `captureBookmarkSubtreeUndo`, `restoreBookmarkEditUndo` | `<= 450` | `config`, `models`, `storage/localStore`, `bookmarks/bookmarkTree` |
| `src/grouping/chameleonHubs.ts` | **W6** | Built-in/custom Multi-Topic Site registry, Neutral Launchpad & Auth Sink classifiers, entity-token & search-epoch extractors, 5/7-tuple validation & secret guard | `<= 500` | `models`, `utils` |
| `src/grouping/hierarchyPolicy.ts` | **W7–W7D** | Pure `clampMinSubgroupItems` (`3..8`), `clampSoftMaxSubgroupItems` (`8\|10\|12\|15\|20`, `>= 2 * min`), `clampMaxDepth`, `isJunkSubgroupLabel`, `inferSubgroupLens`, `partitionSubgroupClusters` | `<= 240` | `config`, `models` |
| `src/grouping/categorySplitAdvisor.ts` | **W7** | Pure 3-part category split advisor: Stage 1 overflow (`>= 9` tabs / `>= 12` bookmarks) vs Stage 2 promotion (`>= 15/30`, `>= 35%`, `>= 5/10`, `>= 25%`, `>= 2` sessions or bookmark folder) + `12`-cap | `<= 300` | `config`, `models`, `utils`, `grouping/hierarchyPolicy` |
| `src/grouping/precedenceResolver.ts` | **W6** | Strict 4-tier precedence ladder (`classifyTabsWithPrecedence`), quarantine-safe domain learn collector, and auto-route helper | `<= 300` | `models`, `ai/intentHintBuilder`, `grouping/chameleonHubs`, `storage/domainRuleStore`, `storage/scopedRuleStore`, `storage/provenanceTracker` |
| `src/grouping/domainMatcher.ts` | W1–W2 | Protected-tab filter, deterministic fast-rule lookup, local domain/title fallback clustering | `<= 400` | `models`, `utils` |
| `src/grouping/groupExecutor.ts` | W1–W2 | Protected-tab guard, Current-Group Gravity, contiguous tab strip mover, provenance updates | `<= 500` | `models`, `storage`, `utils` |
| `src/grouping/organizePipeline.ts` | **W3–W7B** | Rules-first `organizeWithPipeline` with scope-filtered categories, `HierarchyPrefs` pruning, 4-tier precedence, `0ms` Gemini skip, single-call `withIntents`, `rebindMobileGroupsInWindow`, `maybeAutoRoutePinnedTab` | `<= 500` | `config`, `models`, `utils`, `ai/*`, `storage/*`, `grouping/*` |
| `src/grouping/organizePostCommit.ts` | **W7B** | Extracted post-commit helpers (`alignTetherPairsInWindow`, `observeActiveSubcategories`) keeping `organizePipeline.ts` `<= 500L` | `<= 100` | `config`, `models`, `storage/*` |
| `src/grouping/mobileGroupBridge.ts` | **W3–W7B** | On-demand `Sync to Mobile (Chrome Group)` bridge (`pushToMobileGroup`, union `dissolveMobileGroup`, `rebindMobileGroupsInWindow`, `reconcileMobileGroups`, lock-free `restoreMobileGroupUndo`) and `focusWindowTab` | `<= 420` | `config`, `models`, `storage/*`, `grouping/groupExecutor` |
| `src/grouping/virtualTreeOps.ts` | **W2–W7B** | Virtual tree mutations (`organizeVirtualWindows`, `splitCategoryIntoIntents`, `dissolveSubgroupUp`, `renameSubgroup`, `moveTab`, `rebindMobileGroupsInWindow`, `ungroupNativeStrip`; re-exports `crossSourceOpenOps`) | `<= 500` | `config`, `models`, `storage/*`, `bookmarks/*`, `grouping/*`, `ai/*` |
| `src/grouping/crossSourceOpenOps.ts` | **W7B** | Extracted cross-source open/restore helpers (`pullTabs`, `openDeviceTabs`, `restoreBookmark`, etc., re-exported by `virtualTreeOps.ts`) | `<= 180` | `config`, `models`, `storage/*`, `bookmarks/*`, `grouping/*` |
| `src/grouping/bookmarkOps.ts` | **W4–W6B** | `http:`/`https:`-validated openers (`openBookmarkBundleKeep`, `openBookmarkBundleAndClear`, direct-Category `subgroupId: null` restore, `openSingleBookmarkToTree`, `openBookmarkFolderAsSubgroup`, `openBookmarkFolderAutoSort` cap `40`, `openExternalLinkToTree`) | `<= 400` | `config`, `models`, `bookmarks/*`, `storage/*`, `utils`, `grouping/*` |
| `src/grouping/reorderOps.ts` | **W2C** | Contiguous tab-strip sorting (`sortWindowTabsContiguously`), `reorderCategories`, intra-/cross-category `reorderSubgroup` with `tmto:mutationLock` & Undo snapshots | `<= 240` | `config`, `models`, `storage/*`, `grouping/groupExecutor` |
| `src/grouping/crossSourceMatcher.ts` | **W2** | Aggregates other local windows, other synced devices, and `TMTO Saved` bundles by Category and live search query | `<= 280` | `models`, `storage/*`, `bookmarks/*`, `utils` |
| `src/grouping/undoOpenTabs.ts` | **W4** | Reverses `wave4-open-bookmarks` Undo snapshots: closes unpinned/inaudible `openedTabIds`, restores tree/strip/provenance, recreates `restoredBundleBackup` bookmarks | `<= 180` | `models`, `bookmarks/bookmarkStore`, `storage/*` |
| `src/grouping/undoReopen.ts` | **W2–W7B** | 5-step Undo executor: restores virtual tree, `previousCategoryOrder`, strip indices; reopens `closedTabs`; deletes Undo folders; delegates `wave4-open-bookmarks`, `wave5-bookmark-edit`, and `wave7-mobile-push`/`wave7-mobile-dissolve` (`restoreMobileGroupUndo`) | `<= 500` | `config`, `models`, `storage/*`, `bookmarks/*`, `grouping/reorderOps`, `grouping/undoOpenTabs`, `grouping/mobileGroupBridge` |
| `src/grouping/bookmarkReorgClustering.ts` | **W7D** | Soft-max & clustering pressure (`applySoftMaxReorgPressure`, `isUniformSingleTopicCluster`), loose-remainder folding/clustering, oversized-subgroup splitting, zero catch-all folders | `<= 320` | `config`, `models`, `utils`, `grouping/hierarchyPolicy` |
| `src/grouping/toolbarRootRetention.ts` | **W7E** | Pure Bookmarks Bar root-retention classifier & dry-run helpers (`computeToolbarBarMeta`, `buildToolbarLeafMeta`, `classifyToolbarRootLeaf`, `partitionToolbarRootItems`, `flipToolbarRootRetention`) | `<= 500` | `src/models/wave5Types` |
| `src/grouping/bookmarkReorgPlanner.ts` | **W5–W7E** | Dry-run planner (`previewBookmarkReorganization`, `tweakBookmarkReorganization`) applying scope-filtered categories, `HierarchyPrefs`, `BookmarkReorgScopeOptions` (`retainToolbarQuickLaunch`), `toolbarRootRetention`, `ReorgProposal`, local rules (`0 ms`), Gemini 4 proposals | `<= 380` | `config`, `models`, `ai/bookmarkReorgSchema`, `ai/geminiAdapter`, `bookmarks/*`, `storage/*`, `grouping/bookmarkReorgClustering`, `grouping/toolbarRootRetention` |
| `src/grouping/bookmarkReorgExecutor.ts` | **W5–W7E** | Transactional `acceptBookmarkReorganization`: rolling `TMTO Backups` (`BOOKMARK_BACKUPS_MAX = 2`), `collectKeptBookmarkIds` + `processedBookmarkIds` keeper protection for `retainedToolbarItems`, moves/dedup/toolbar slices under `tmto:mutationLock`, `wave5-bookmark-edit` Undo | `<= 360` | `config`, `models`, `bookmarks/toolbarSliceOps`, `storage/localStore` |
| `src/grouping/messageValidators.ts` | **W4–W6** | Strict runtime request parameter validators (`parseWindowId`, `parseTabId`, `parseHttpUrl`, `parseReqStr`, `invalidReq`) | `<= 120` | `models`, `storage/envelope` |
| `src/grouping/wave4MessageHandler.ts` | **W4** | Isolated handler for Wave 4 bookmark bundle/folder/single opens and external link drops with secret-redacted error logging | `<= 200` | `models`, `ai/geminiAdapter`, `storage/*`, `grouping/*` |
| `src/grouping/wave5MessageHandler.ts` | **W5–W7E** | Isolated handler for toolbar slicing, dry-run/accept bookmark reorg (validating `retainToolbarQuickLaunch`, `retainedToolbarItems`, `stats.retainedCount`, `isValidToolbarPosFields`), and `tmto:setBookmarkFolderColor` | `<= 310` | `models`, `ai/geminiAdapter`, `bookmarks/toolbarSliceOps`, `storage/folderColorStore`, `grouping/*` |
| `src/grouping/wave6MessageHandler.ts` | **W6** | Isolated handler for 8 Wave 6 `tmto:*` controls (scoped rules, custom Multi-Topic Sites, `learnFromDrags`, graduation, pending corrections) with secret-redacted errors | `<= 240` | `models`, `ai/geminiAdapter`, `storage/*`, `grouping/messageValidators`, `utils` |
| `src/grouping/wave7MessageHandler.ts` | **W7–W7D** | Isolated handler for 5 Wave 7 `tmto:*` controls (`tmto:getWave7State`, `tmto:setCategoryScopes`, `tmto:setHierarchyPrefs` w/ `softMaxSubgroupItems`, `tmto:promoteSplit`, `tmto:dismissSplit`) | `<= 260` | `models`, `storage/*`, `grouping/*` |
| `src/grouping/backgroundRunner.ts` | W1–W7 | Background command router for W1–W3 `tmto:*` messages; delegates Wave 4, Wave 5, Wave 6, and Wave 7 to isolated handlers | `<= 500` | `config`, `models`, `storage/*`, `grouping/*`, `ai/*` |
| `src/ai/intentHintBuilder.ts` | **W6** | Pure redacted `Wave6ProvenanceHint` builder (`tetherGroupId`, `parentSearchQuery`, `coDwellPeerIndex`, `entityTokens`) and quarantine-safe intent pre-clusterer | `<= 320` | `models`, `utils`, `grouping/chameleonHubs` |
| `src/ai/promptBuilder.ts` | W1–W7D | Four-signal + optional Wave 6 hint redacted prompt builder (`GroupPlanInput`, `GroupPlan` & `SplitPlan`), `validateGroupPlan`, `validateSplitPlan` | `<= 500` | `config`, `models`, `utils` |
| `src/ai/geminiAdapter.ts` | W1–W3 | Live `models.list` verification + Gemini 4 REST client (`25s` timeout, `MINIMAL -> LOW` / plain-JSON HTTP 400 fallback, phase callbacks) | `<= 500` | `config`, `models`, `ai/promptBuilder` |
| `src/ai/combinedIntentLocalPlanner.ts` | **W7D** | Local planner (`CombinedHierarchyOptions`, `buildLocalCombinedPlan`, Wave 6 tethered pre-clusters, `Min` + `Soft max` split/fold pressure, `isUniformSingleTopicCluster`, zero catch-all folders) | `<= 320` | `config`, `models`, `grouping/hierarchyPolicy`, `ai/intentHintBuilder` |
| `src/ai/combinedIntentSchema.ts` | **W3–W7D** | `COMBINED_GROUP_AND_SPLIT_SCHEMA`, `buildCombinedSystemInstruction`, `requestCombinedGroupingPlan`, `CombinedHierarchyOptions` delegation to `combinedIntentLocalPlanner` | `<= 450` | `config`, `models`, `grouping/*`, `ai/*` |
| `src/ai/bookmarkReorgSchema.ts` | **W5–W7D** | Dry-run reorg JSON schema (`buildReorgJsonSchema`), redacted prompts (`buildReorgPromptText`, `buildTweakPromptText` w/ `softMaxSubgroupItems`), duplicate detection, `validateAndMaterializeFolders` | `<= 380` | `config`, `models`, `utils`, `storage/domainRuleStore` |
| `src/ui/icons.ts` | **W2–W5** | Custom `16px` inline SVG hover & UI icons plus Wave 5 `22×22px` monochrome browser-window toolbar-slice icons (`full` / `partial` / `none`) | `<= 320` | None |
| `src/ui/favicon.ts` | **W2B** | Chrome `/_favicon/` local cache URL resolver and monochrome wireframe globe fallback | `<= 100` | None |
| `src/ui/toastTimer.ts` | **W2B** | Floating bottom snackbar `6000 ms` auto-dismiss timer with hover and keyboard-focus pause/resume | `<= 100` | None |
| `src/ui/statusFooter.ts` | **W3–W5** | Live bottom status strip controller (`PHASE_LABELS`, `formatElapsedTenths`, `100 ms` `0.1s` ticker, `5_000 ms` complete hold, `7_000 ms` error hold) | `<= 260` | `config`, `models` |
| `src/ai/nanoAdapter.ts` | **W8+** | Deferred Chrome Built-in `LanguageModel` `availability()` probe, gesture guard, `responseConstraint`, `session.destroy()` | `<= 200` | `models`, `ai/promptBuilder` |
| `src/capture/dwellTracker.ts` | **W8+** | Deferred `captureVisibleTab` `1500 ms` dwell thumbnail scheduler | `<= 220` | `config`, `models`, `storage` |
| `src/capture/thumbnailer.ts` | **W8+** | Deferred global `<= 1/s` `captureVisibleTab` + `OffscreenCanvas` WebP resizer | `<= 220` | `config`, `models`, `storage` |
| `tests/*.test.ts` | W1–W7D | Vitest suites covering W1–W7D (taxonomy migration, scopes, `hierarchyPolicy`, `categorySplitAdvisor`, `bookmarkReorgClustering`, `combinedIntentLocalPlanner`, `categoryCardView`, `wave7Store`, `wave7MessageHandler`, `wave7Wiring`) | `<= 500` ea | `src/*` |

```mermaid
flowchart LR
    Config["src/config/constants.ts"] --> Models["src/models/* (types, treeTypes, wave3Types, wave5Types, wave6Types, wave7Types)"]
    Models --> Utils["src/utils/urlUtils.ts & src/storage/envelope.ts"]
    Utils --> Storage["src/storage/* (localStore, taxonomyMigration, wave7Store, folderColorStore, domainRuleStore, scopedRuleStore, provenanceGraph/Tracker, correctionTracker, virtualTreeStore, syncStore, windowPersistence)"]
    Utils --> Bookmarks["src/bookmarks/* (bookmarkStore, bookmarkTree, unifiedBookmarkTree, toolbarSliceOps)"]
    Storage --> Grouping["src/grouping/* (chameleonHubs, hierarchyPolicy, categorySplitAdvisor, precedenceResolver, organizePipeline, organizePostCommit, mobileGroupBridge, virtualTreeOps, crossSourceOpenOps, bookmarkOps, bookmarkReorgClustering/Planner/Executor, undoReopen)"]
    Bookmarks --> Grouping
    Models --> AI["src/ai/* (intentHintBuilder, promptBuilder, geminiAdapter, combinedIntentLocalPlanner, combinedIntentSchema, bookmarkReorgSchema)"]
    AI --> Grouping
    Grouping --> Runner["src/grouping/backgroundRunner.ts & wave4/5/6/7MessageHandler.ts"]
    Runner --> Entry["entrypoints/background.ts & entrypoints/sidepanel/* (viewRouter, bookmarksView, savedSectionView, bookmarkFolderView, reorgSheetView, wave5/6/7Wiring, graduationBannerView, scopedRulesUi, categoryCardView, categorySplitBannerView)"]
    UI["src/ui/* (icons, favicon, toastTimer, statusFooter)"] --> Entry
```

---

## 3. Storage, Bookmarks & Anti-Fracturing Sync Schemas

**Unknown-Field Preservation Rule:** Every persisted JSON document carries `"schemaVersion": 1`. `src/storage/envelope.ts` retains unknown top-level and array-item properties verbatim so older clients never strip newer fields across devices.

**Secret & PII Scrubbing Rule:** Before writing to `chrome.storage.sync`, `tmto:windowFingerprints`, `tmto:dwellProvenance`, `tmto:domainRules`, `tmto:sync:folderColors`, or Gemini REST payloads, `urlUtils.ts`, `windowPersistence.ts`, `chameleonHubs.ts`, `folderColorStore.ts`, and `intentHintBuilder.ts` strip URL `user:pass@` userinfo, sensitive query parameters (`access_token`, `token`, `code`, `api_key`, `key`, `sig`, `session`, `auth`, `email`, `e`, `password`, `secret`, `id_token`, `refresh_token`, `state`, `nonce`, `client_secret`), OAuth/token/JWT/API-key hash fragments, API-key/token patterns (`sk-`, `ghp_`, `github_pat_`, `xox*`, `AKIA`, `AIza`, `eyJ` via `containsUnsafeSecret` / `isSecretLikeKey`), and emails (`redacted`). `tmto:secrets`, `tmto:modelCache`, `tmto:windowFingerprints`, and `tmto:chameleonHubs` remain strictly in `chrome.storage.local` and are never synced.

### 3.1 `tmto:taxonomy` (9 All-Enabled One-Word Starter Categories, *Wave 1–7E*)

```json
{
  "schemaVersion": 1, "revision": 1, "wave7eNewsSeeded": true, "updatedAt": "2026-12-27T23:00:00Z", "originDeviceId": "ws-linux-a1b2c3",
  "protectedTabs": { "ignorePinned": true, "ignoreAudible": true, "protectedDomains": ["router.lan", "ha-dev.lan", "*.internal"] },
  "categories": [{
    "categoryKey": "productivity", "label": "Productivity", "enabled": true, "color": "blue",
    "appliesToTabs": true, "appliesToBookmarks": true,
    "description": "Documents, spreadsheets, slides, cloud drives, notes, AI assistants, dashboards, dev or admin consoles, and workspace apps.",
    "excludeHints": ["email inboxes", "social feeds", "store checkouts"],
    "bookmarkFolderPath": "Other Bookmarks/TMTO Saved/Productivity", "matchDomains": [], "keywords": [], "lastActiveAt": null
  }]
}
```

| `categoryKey` | Label | Color | `enabled` (`Tabs`/`Bm`) | `bookmarkFolderPath` | Description | `excludeHints` |
| --- | --- | --- | --- | --- | --- | --- |
| `productivity` | Productivity | `blue` | `true` (`true`/`true`) | `Other Bookmarks/TMTO Saved/Productivity` | Documents, spreadsheets, slides, cloud drives, notes, AI assistants, dashboards, dev or admin consoles, and workspace apps. | `["email inboxes", "social feeds", "store checkouts"]` |
| `inbox` | Inbox | `cyan` | `true` (`true`/`false`) | `Other Bookmarks/TMTO Saved/Inbox` | Email, calendars, team chat, calls, and direct messaging portals including social-media DMs and Messenger. | `["social feeds", "public forums", "discussion threads"]` |
| `social` | Social | `pink` | `true` (`true`/`true`) | `Other Bookmarks/TMTO Saved/Social` | Social media feeds, posts, comments, community forums, Reddit, and discussion threads. | `["email inboxes", "direct-message portals"]` |
| `shopping` | Shopping | `orange` | `true` (`true`/`true`) | `Other Bookmarks/TMTO Saved/Shopping` | Store listings, marketplaces, price checks, carts, buyer reviews, and order or package tracking. | `[]` |
| `finance` | Finance | `green` | `true` (`true`/`true`) | `Other Bookmarks/TMTO Saved/Finance` | Banking, budgets, bills, taxes, insurance, employee benefits, healthcare or pharmacy portals, and government or licensing portals. | `[]` |
| `research` | Research | `purple` | `true` (`true`/`true`) | `Other Bookmarks/TMTO Saved/Research` | Long-form articles, wikis, tutorials, reference guides, recipes, and how-to lookups. | `["breaking news", "daily news headlines", "weather forecasts", "live traffic alerts"]` |
| `news` | News | `grey` | `true` (`true`/`true`) | `Other Bookmarks/TMTO Saved/News` | Breaking, national, local, and world news, tech and industry news digests, weather forecasts and radar, live traffic or transit alerts, and daily sports scores. | `["deep technical documentation", "how-to tutorials", "reference manuals", "two-way discussion forums"]` |
| `entertainment` | Entertainment | `red` | `true` (`true`/`true`) | `Other Bookmarks/TMTO Saved/Entertainment` | Streaming video, music, podcasts, gaming, live sports, and entertainment. | `[]` |
| `travel` | Travel | `yellow` | `true` (`true`/`true`) | `Other Bookmarks/TMTO Saved/Travel` | Maps, flights, hotels, transit, restaurants, event tickets, and local outings. | `[]` |

> **Wave 7 / 7E Migration & Scope Defaults (`taxonomyMigration.ts`):** `LEGACY_CATEGORY_KEY_ALIASES: { media: 'entertainment' }` resolves legacy `media` keys to `entertainment` on read/write (auto-updating uncustomized `"Media"` labels/descriptions to `"Entertainment"` while preserving customized labels and extra fields). `CategoryEntry.appliesToTabs` / `appliesToBookmarks` backfill via `DEFAULT_CATEGORY_SCOPES` (`inbox` defaults `true`/`false`; others `true`/`true`). **One-shot `wave7eNewsSeeded` migration:** when `taxonomy.wave7eNewsSeeded !== true`, sets `wave7eNewsSeeded: true`, seeds `news` (`enabled: true`, `appliesToTabs: true`, `appliesToBookmarks: true`) only if absent and enabled Live-Tabs categories `< 12` (`LIVE_TABS_CATEGORY_CAP`), and—only when `research` is unaltered (label `"Research"` with legacy/default description or empty `excludeHints`)—replaces legacy `Research` description and appends `WAVE7E_RESEARCH_EXCLUDES` case-insensitively (`createDefaultTaxonomy` stamps `wave7eNewsSeeded: true` directly).

### 3.2 Chrome Bookmarks Hierarchy (`TMTO Saved`, `TMTO Backups` & `SplitBookmarkSections`)

`src/bookmarks/bookmarkStore.ts` stores archived tabs under `Other Bookmarks / TMTO Saved` (`BOOKMARK_SAVED_ROOT_NAME = "TMTO Saved"`), `src/grouping/bookmarkReorgExecutor.ts` retains rolling rebuild snapshots under `Other Bookmarks / TMTO Backups` (`BOOKMARK_BACKUPS_ROOT_NAME = "TMTO Backups"`, max `BOOKMARK_BACKUPS_MAX = 2`), and `bookmarkTree.ts` / `unifiedBookmarkTree.ts` read `Bookmarks Bar`, `Mobile Bookmarks`, and `Other Bookmarks` excluding both internal roots:

- Root / Category / Bundle folders: `Other Bookmarks / TMTO Saved / <CategoryLabel> / <BundleTitle>` (created on `Save and Close`; contains `SavedBookmarkItem[]` `{ bookmarkId, title, url }`).
- **Direct-Category vs. Subgroup Bundle Parsing (`parseSavedBundleMeta`):** `parseSavedBundleMeta(bundleTitle, categoryLabel)` returns `{ isDirectCategory, savedDate, sequence }`, matching `<CategoryLabel>` or `<CategoryLabel> (YYYY-MM-DD[ #N])[(M)]`. Direct-Category bundles restore straight into the parent Category root (`subgroupId: null`) with zero dated Intent Subgroup wrapper; named Intent Subgroups restore without dates, preserving `wave4-open-bookmarks` 5-step Undo and partial-restore retry safety.
- **Four-Section Split Model (`SplitBookmarkSections`):** `buildSplitBookmarkSections` and `filterSplitBookmarkSections` (`src/bookmarks/unifiedBookmarkTree.ts`) split Chrome roots into `{ barItems, barTotalCount, otherItems, otherTotalCount, mobileItems, mobileTotalCount }` (`src/models/wave5Types.ts`), preserving Option A toolbar slicing (`toolbarSliceOps.ts`: `full` / `partial` / `none`) and `BOOKMARK_FOLDER_OPEN_MAX = 40` (`Open & Keep` / `Open & Clear` / `Subgroup` / `Auto-Sort`).

### 3.3 Anti-Fracturing `chrome.storage.sync` Layout

To prevent multi-machine overwrite collisions under Chrome's `8,192 B` `QUOTA_BYTES_PER_ITEM` and `102,400 B` `QUOTA_BYTES` limits, `src/storage/syncStore.ts`, `src/storage/domainRuleStore.ts`, and `src/storage/folderColorStore.ts` separate shared taxonomy, sharded domain/scoped rules, bookmark folder colors, and per-device open-tab snapshots:

- **Shared Taxonomy:**
  - Primary key: `tmto:sync:taxonomy` (stripped of `tmto:secrets`, `tmto:modelCache`, and machine-local `tmto:device` metadata; resolved by `updatedAt` / `revision`).
  - Overflow chunk keys (when serialized UTF-8 exceeds `SYNC_CHUNK_SAFE_BYTES = 7,600`): `tmto:sync:taxonomy:meta` (`{ schemaVersion: 1, chunks: number, updatedAt: string }`) + `tmto:sync:taxonomy:c0..cN`.
- **Synced 350-Rule Domain & Scoped Cache (`tmto:sync:rules:*`, *Wave 3–7*):**
  - Manifest key: `tmto:sync:rules:meta` (`{ schemaVersion: 1, updatedAt: string, shardCount: number, ruleCount: number }`).
  - Shard keys: `tmto:sync:rules:c0..c2` (`DOMAIN_RULES_MAX_SHARDS = 3`, max `3 × 7,600 B` UTF-8, shared cap `DOMAIN_RULES_MAX = 350`), flushed via `ALARM_NAMES.rulesSyncFlush = "tmto:rulesSyncFlush"` (`0.5 min` / `30s` debounce).
  - Coexisting tuple formats (`AnyRuleTuple`): 5-tuple `DomainRuleTuple = [domain, categoryKey, hitCount, lastUsedEpochMin, pinnedFlag]` and 7-tuple `ScopedRuleTuple = [hubHost, categoryKey, hitCount, lastUsedEpochMin, pinnedFlag, scopeKind, scopeValue]` where `scopeKind ∈ 'p' | 'r' | 'h' | 't'` (`p` path `owner/repo` or `r/sub`, `r` resource ID, `h` `host:port`, `t` title token; match precedence `r > h > p > t`).
  - Identity keys & retention: `getRuleIdentityKey` keys 5-tuples by `host::<domain>` and 7-tuples by `scoped::<hubHost>::<scopeKind>::<scopeValue>`. Pinned rules (`pinnedFlag === 1`) score `Infinity` (infinite pinned retention against unpinned eviction; 350-pinned cap); unpinned rules score `hitCount + 2 / (1 + ageDays / 7)` (LFU+LRU decay). `mergeDomainRuleTuples` resolves conflicts identically (`pinned > unpinned`, pinned newer `lastUsedEpochMin`, unpinned higher `hitCount` then newer `lastUsedEpochMin`).
  - **Secret scrubbing & `v0.5.0` forward compatibility:** `parseAnyRuleTuple` rejects control characters, unsafe secrets (`containsUnsafeSecret`), and malformed scope values before persistence or sync. `v0.5.0` clients drop unrecognized 7-element tuples on read without crashing, while `v0.6.0+` clients preserve and sync both 5- and 7-tuples inside `c0..c2`.
- **Synced Bookmark Folder Colors (`tmto:sync:folderColors`, *Wave 6B*):**
  - Sync key: `tmto:sync:folderColors` (`BookmarkFolderColorsEnvelope`: `{ schemaVersion: 1, revision: number, updatedAt: string, originDeviceId: string, colors: Record<string, TabGroupColor> }`, bounded by `BOOKMARK_FOLDER_COLORS_MAX = 128` and `SYNC_CHUNK_SAFE_BYTES = 7,600`).
  - Path keys & guards: `buildFolderColorKey(path, namespace?)` joins `encodeURIComponent(normalizeFolderSegment(seg))` with `/` (prefixing `mobile:` for Mobile Bookmarks), capped at `256` chars, rejecting whitespace/control chars, prototype segments, secret-like patterns (`isSecretLikeKey`), and **never `bookmarkFolderId`**.
  - **No deep-merge & monotonic merge:** Unknown top-level envelope fields are preserved (`pickUnknownEnvelopeFields`), `colors` stores only chromatic `TabGroupColor` overrides (clearing `'grey'`/`null` deletes the key without recursive map merging so deletions stick), and `pullFolderColorsFromCloud` overwrites local state monotonically via `isRemoteNewer` (`revision`, tie-broken by `updatedAt`).
- **Per-Device Open-Tab Snapshots (`tmto:sync:dev:<deviceId>:*`):**
  - Manifest key: `tmto:sync:dev:<deviceId>:meta` (`{ schemaVersion: 1, deviceId, deviceLabel, updatedAt, chunks }`); chunk keys: `tmto:sync:dev:<deviceId>:c0..cN` (`<= 7,600 B` UTF-8).
  - Reassembled payload (`DeviceSyncSnapshot`):

```json
{
  "schemaVersion": 1, "deviceId": "ws-linux-a1b2c3", "deviceLabel": "Workstation", "updatedAt": "2026-12-27T23:10:00Z",
  "tabs": [{ "u": "https://example.com/12v-solar-panel-kit", "t": "12V 20W Solar Panel Kit", "c": "shopping", "s": "12V Solar Panel" }]
}
```

- **Truncation & Debounce Guarantees:** Max `SYNC_DEVICE_MAX_TABS = 80` tabs per device, `u` secret-scrubbed (`<= 300` chars), `t` email-scrubbed (`<= 80` chars), flushed via `chrome.alarms` (`ALARM_NAMES.syncFlush = "tmto:syncFlush"`, `0.5 min` / `30s` debounce).

### 3.4 Session Storage Keys (`chrome.storage.session` — Ephemeral Machine-Local)

Integer Chrome `tabId` / `windowId` / `groupId` values expire on browser restart and remain strictly inside `chrome.storage.session`:

- **`tmto:virtualTree`** (`VirtualTreeState`):

```json
{
  "schemaVersion": 1, "detachedTabIds": [],
  "windows": {
    "42": {
      "windowId": 42, "collapsedCategories": [], "mobileGroups": { "cat:shopping": 912 }, "updatedAt": "2026-12-27T23:05:00Z",
      "subgroups": {
        "sg-1": { "subgroupId": "sg-1", "parentCategoryKey": "shopping", "title": "12V Solar Panel", "collapsed": false, "purposeNote": "Comparing 10W vs 20W solar kits", "createdAt": "2026-12-27T23:05:00Z", "origin": "ai", "sortOrder": 0 }
      },
      "assignments": {
        "108": { "tabId": 108, "windowId": 42, "categoryKey": "shopping", "subgroupId": "sg-1", "assignedBy": "ai", "updatedAt": "2026-12-27T23:05:00Z" }
      }
    }
  }
}
```

- **`VirtualTabAssignment.assignedBy`:** `"rule" | "ai" | "user" | "opener" | "bookmark" | "rehydrated"`.
- **`VirtualTreeWindowState.mobileGroups?: Record<string, number>` *(Wave 3–7B)*:** Local map of active Chrome native `tabGroupId` values keyed by `cat:<categoryKey>` or `sub:<subgroupId>` (never synced), reconciled by `reconcileMobileGroups` (`chrome.tabGroups.onRemoved` + `chrome.tabs.query({ windowId })`) and rebound by `rebindMobileGroupsInWindow` after tree mutations.
- **`VirtualSubgroup.sortOrder?: number`:** Optional non-negative integer (`normalizeSubgroups`); `compareSubgroups(a, b)` sorts ascending (`Number.MAX_SAFE_INTEGER` fallback), breaking ties by `createdAt` then `title`.
- **`tmto:undoStack`** (`UndoSnapshot[]`, ring cap `UNDO_STACK_MAX = 5`):
  - `UndoSnapshotKind`: `"wave1-group" | "wave2-organize" | "wave2-split" | "wave2-dissolve" | "wave2-close-tab" | "wave2-close-group" | "wave2-save-close" | "wave2-move" | "wave4-split" | "wave4-open-bookmarks" | "wave5-bookmark-edit" | "wave7-mobile-push" | "wave7-mobile-dissolve"`.
  - Fields: `kind`, `label`, `createdAt`, `tabs: UndoTabRecord[]`, `previousProvenance`, `previousVirtualTree?`, `closedTabs`, `createdBookmarkFolderIds`, `createdBookmarkTitle`, `previousCategoryOrder`, `openedTabIds`, `restoredBundleBackup`, `bookmarkUndo: BookmarkUndoRecord`, `mobileUndo?: MobileGroupUndoRecord`.
- **`tmto:dwellProvenance`** *(Wave 6, `DwellProvenanceState`)* — `{ schemaVersion: 1, activeTabByWindow, focusedWindowId, tabs: Record<string, TabProvenanceRecord>, recentSwitchesByWindow, bonds: Record<string, CoDwellBond>, updatedAtMs }` serialized under `navigator.locks.request('tmto:dwellProvenance')`. Tracks `WAVE6_QUALIFIED_DWELL_MS = 1_500`, search-epoch tethers, `CO_DWELL_WINDOW_MS = 600_000` / `CO_DWELL_MAX_SWITCHES = 24` ping-pong co-dwell bonds (`PROVENANCE_MAX_BONDS = 64`), `sessionDragLock`, and `PROVENANCE_MAX_TABS = 250` cap.
- **`tmto:provenance`** — `Record<string, { assignedBy: "rule" | "ai" | "user"; assignedGroupKey: string; updatedAt: string }>` keyed by `tabId`.
- **`tmto:mutationLock`** — `{ token: string, expiresAt: number }` (`MUTATION_LOCK_TTL_MS = 30_000`) guarding `tabs` listeners during batch moves.
- **`tmto:activityLog`** — `ActivityEntry[]` (`{ id, at, tone: "info" | "success" | "warning" | "error", message }`), FIFO `<= 60` under `navigator.locks.request('tmto:activityLog')`.
- **`tmto:activeRun`** (`ActiveRunState`) — `{ running, kind: "organize" | "organize_intents" | "split" | "undo" | "verify_models" | "close" | "save_close" | "sync" | "mobile" | "rehydrate" | "bookmark_autosort" | "bookmark_reorg" | null, startedAt, phase?, startedAtMs?, completedElapsedMs?, phaseMessage? }`.
- **`tmto:looseTabWindow`** — `{ windowId: number, expiresAt: number }` (`LOOSE_TAB_GUARD_TTL_MS = 4_000`) suppressing `openerTabId` inheritance for `+` loose tabs.
- **`tmto:wave7SessionId`** *(Wave 7)* — UUID generated once per browser session for `tmto:wave7State` session persistence counting.
- **`tmto:stagedTabs`** *(Wave 8 deferred)* — `Record<string, StagedTab>` keyed by local `tabId`.

### 3.5 Local Durable Storage Keys (`chrome.storage.local`)

- `tmto:device` — `{ deviceId: string, deviceLabel: string, windowProfile: string | null }`.
- `tmto:secrets` — `{ geminiApiKey?: string, geminiModel?: string }` (strictly machine-local; never synced).
- `tmto:modelCache` — `{ verifiedAt: string, models: { id: string, displayName: string, isFastTier: boolean }[] }` (strictly machine-local; never synced).
- `tmto:preferences` — `{ freedomMode: "strict" | "balanced" | "flexible", scopeMode: "organize_ungrouped" | "clean_window" | "clean_all_windows", organizeWithIntents?: boolean, learnFromDrags?: boolean, liveTabsMaxDepth?: 1 | 2, bookmarksMaxDepth?: 1 | 2 | 3, minSubgroupItems?: number, softMaxSubgroupItems?: 8 | 10 | 12 | 15 | 20 }` (`DEFAULT_PREFERENCES.learnFromDrags = true`; `HierarchyPrefs` defaults `2`, `2`, `3`, `12` clamped to `1|2`, `1|2|3`, `3..8`, `8|10|12|15|20`, enforcing `softMaxSubgroupItems >= 2 * minSubgroupItems`).
- `tmto:taxonomy` — authoritative local mirror of §3.1 (`TaxonomyEnvelope`), synced via §3.3.
- `tmto:domainRules` *(Wave 3–7)* — local mirror of synced rules (`{ schemaVersion: 1, updatedAt: string, rules: AnyRuleTuple[] }`) under `navigator.locks.request('tmto:domainRules')`, capped at `DOMAIN_RULES_MAX = 350` shared across 5-tuple `DomainRuleTuple` (`host::`) and 7-tuple `ScopedRuleTuple` (`scoped::`, `scopeKind ∈ 'p' | 'r' | 'h' | 't'`). `normalizeRuleDomain` enforces `http(s)` hosts `<= 120` chars.
- `tmto:bookmarkFolderColors` *(Wave 6B, `BookmarkFolderColorsEnvelope`)* — local mirror of `tmto:sync:folderColors` (`{ schemaVersion: 1, revision, updatedAt, originDeviceId, colors: Record<string, TabGroupColor> }`, unknown top-level field preservation, no deep-merge on `colors`, max `BOOKMARK_FOLDER_COLORS_MAX = 128` slash-safe normalized path keys with `mobile:` prefix for Mobile and never `bookmarkFolderId`).
- `tmto:chameleonHubs` *(Wave 6, backward-compatible key for Custom Multi-Topic Sites; `Wave6ChameleonHubsEnvelope`)* — `{ schemaVersion: 1, hubs: string[] }` under `navigator.locks.request('tmto:chameleonHubs')`, capped at `CUSTOM_HUBS_MAX = 64` normalized hosts (never synced).
- `tmto:correctionLedger` *(Wave 6 active)* — `CorrectionLedgerEnvelope` (`correctionLedger` FIFO `<= 100` plus `graduations: Record<string, GraduationSignature>`), tracking manual drags toward `DRAG_GRADUATION_THRESHOLD = 3`.
- `tmto:wave7State` *(Wave 7 active, `Wave7StateEnvelope`)* — `{ schemaVersion: 1, persistence: Record<string, SubcategoryPersistenceEntry>, dismissedSplitIds: string[] }` under `navigator.locks.request('tmto:wave7State')` (never synced; caps `persistence` at `200` entries / `60d` TTL / `10` `sessionIds` / `14` `dayKeys`, and `dismissedSplitIds` at `100`).
- `tmto:windowFingerprints` *(Wave 3)* — strictly local structural snapshot store (`active <= 12` with redacted `urlSig` `origin+pathname` & `reopenUrl <= 2048` chars; `closed <= 3` when `>= 2` grouped tabs), under `navigator.locks.request('tmto:windowFingerprints')`.
- `tmto:syncQueue` — pending dirty flags / retry state for `chrome.storage.sync`.
- `tmto:thumbs:<thumbKey>` *(Wave 8 deferred)* — `{ dataUrl, bytes, lastAccessAt }` (`6 MB` LRU eviction cap).

### 3.6 Internal Runtime Message Protocol (`TmtoRuntimeMessage` / `BackgroundRequest`)

`src/grouping/backgroundRunner.ts` handles typed `tmto:*` messages from `entrypoints/sidepanel/` (rejecting non-extension or tab senders and validating all parameters):

- **Wave 1–2C Messages:** `tmto:organize` (`{ scopeMode, freedomMode, activeWindowId?, withIntents?: boolean }`), `tmto:splitCategory`, `tmto:dissolveSubgroup`, `tmto:renameSubgroup`, `tmto:reorderCategories`, `tmto:reorderSubgroup`, `tmto:moveTab`, `tmto:closeTab`, `tmto:closeGroup`, `tmto:saveAndCloseGroup`, `tmto:pullTabs`, `tmto:openDeviceTabs`, `tmto:restoreBookmarkItem`, `tmto:restoreAndClearBundle`, `tmto:ungroupNativeStrip`, `tmto:openLooseTab`, `tmto:syncNow`, `tmto:undo`, `tmto:verifyModels`, `tmto:getStatus`.
- **Wave 3 Messages (`backgroundRunner.ts`):** `tmto:pinDomainRule`, `tmto:removeDomainRule`, `tmto:clearLearnedDomainRules`, `tmto:getDomainRules`, `tmto:focusWindowTab`, `tmto:pushToMobileGroup`, `tmto:dissolveMobileGroup`, `tmto:reopenClosedWindow`, `tmto:openClosedWindowTab`, `tmto:dismissClosedWindow`, `tmto:rehydrateWindow`.
- **Wave 4 Messages (`wave4MessageHandler.ts`, `messageValidators.ts`):** `tmto:openBookmarkBundleKeep`, `tmto:openSingleBookmark`, `tmto:openBookmarkFolderAsSubgroup` (`BOOKMARK_FOLDER_OPEN_MAX = 40`), `tmto:openBookmarkFolderAutoSort` (`ActiveRunKind = "bookmark_autosort"`), `tmto:openExternalLink` (`parseHttpUrl` strict `http:`/`https:` check).
- **Wave 5–7E Messages (`wave5MessageHandler.ts`, `messageValidators.ts`):** `tmto:setBookmarkToolbarState` (Option A slice + `wave5-bookmark-edit` Undo), `tmto:previewBookmarkReorg` (`ActiveRunKind = "bookmark_reorg"`), `tmto:tweakBookmarkReorg`, `tmto:acceptBookmarkReorg` (rolling `TMTO Backups` `<= 2`), and `tmto:setBookmarkFolderColor` (`{ pathKey, color: TabGroupColor | null }` -> `Record<string, TabGroupColor>` via `setBookmarkFolderColor`, clearing on `'grey'` / `null`); `parseReorgScope` allows `retainToolbarQuickLaunch?: boolean` (`ALLOWED_SCOPE_KEYS`), and `parseReorgProposal` validates `retainedToolbarItems` (`isValidRetainedToolbarItem`), `stats.retainedCount >= 0`, and `isValidToolbarPosFields`.
- **Wave 6 Messages (`wave6MessageHandler.ts`, `messageValidators.ts`):** `tmto:getWave6State` -> `Wave6SettingsSnapshot`, `tmto:pinScopedRule` (`hubHost`, `scopeKind: 'p'|'r'|'h'|'t'`, `scopeValue`, `categoryKey`), `tmto:removeScopedRule`, `tmto:setLearnFromDrags` (`enabled`), `tmto:clearPendingCorrections`, `tmto:resolveGraduation` (`save_scoped` | `save_host` | `dismiss`), `tmto:addCustomChameleonHub` (`max 64`), `tmto:removeCustomChameleonHub`.
- **Wave 7 Messages (`wave7MessageHandler.ts`, zero-URL validated):** `tmto:getWave7State` -> `Wave7PanelSnapshot`, `tmto:setCategoryScopes` (`{ categoryKey, appliesToTabs, appliesToBookmarks }`), `tmto:setHierarchyPrefs` (`liveTabsMaxDepth?: 1|2`, `bookmarksMaxDepth?: 1|2|3`, `minSubgroupItems?: 3..8`, `softMaxSubgroupItems?: 8|10|12|15|20`, enforcing `softMaxSubgroupItems >= 2 * minSubgroupItems`), `tmto:promoteSplit` (`{ suggestion }`), `tmto:dismissSplit` (`{ splitId, keepAsSubgroup? }`).

---

## 4. Protected-Tab Filter, Rules-First Pipeline, Rehydration, Mobile Bridge & Bookmark Explorer

0. **Protected-Tab Guard (`domainMatcher.ts`, runs first):** Exclude any tab where `(ignorePinned && tab.pinned)`, `(ignoreAudible && tab.audible)`, or `hostname` matches `protectedDomains` (exact or `*.suffix` wildcard). Protected tabs are never passed to Gemini, never auto-routed, never wrapped into `Mobile ×` groups, never moved, and never closed during `organize`, `splitCategory`, `saveAndCloseGroup`, `closeGroup`, or `closeTab` (`tmto:closeTab` also skips blank new tabs before pushing an Undo entry).
1. **Hostname & Path Normalization (`urlUtils.ts`, `domainRuleStore.ts`):** Lowercase hostname, extract `subdomainHost` and secret-scrubbed `pathStem` (`<= 4` segments, `<= 80` chars, zero query/fragment/userinfo), plus registrable `eTLD+1`. Domain rule keys strip `www.` and trailing `.` via `normalizeRuleDomain`.
2. **4-Tier Precedence Ladder, Rules-First Pipeline & `0 ms` Auto-Route (`precedenceResolver.ts`, `organizePipeline.ts`):**
   - On `tabs.onCreated` / `tabs.onUpdated`, `maybeAutoRoutePinnedTab` matches `http(s)` URLs against `pinned` scoped/host rules (`0 ms`, zero AI tokens), assigns `rule.categoryKey` (waking empty Categories), and sorts contiguously—respecting protected/detached tabs and skipping override when `assignedBy === "user"` unless `urlChanged` is true.
   - During `organizeWithPipeline({ scopeMode, freedomMode, activeWindowId, withIntents })`:
     1. Run `classifyTabsWithPrecedence` across the strict **4-Tier Precedence Ladder**:
        - **Tier 1 (Session Manual Drag Lock):** `dragLockByTabId` pins tab to user-dragged category/subgroup (`assignedBy: "user"`, `pinned: true`).
        - **Tier 2 (Scoped Compound Rule):** `matchScopedRuleSync` matches Multi-Topic Site 7-tuples in `scopeKind` order `r > h > p > t` (`assignedBy: "rule"`).
        - **Tier 3 (Active Cross-Domain Intent Tether):** `tetherGroupByTabId` inherits the Tier 1/2 category of a non-neutral-launchpad tethered peer (`assignedBy: "opener"`, `pinned: false`).
        - **Tier 4 (Broad Host Rule):** `matchDomainRuleSync` matches standalone cold tabs (`pinned` or `hitCount >= 2`), bypassing quarantined Multi-Topic Sites, Neutral Launchpads, and Auth Sinks (`assignedBy: "rule"`).
     2. If `!withIntents` and `unmatchedTabs.length === 0`, skip Gemini in `0 ms` (`engine: "local"`, `modelId: "local-rules"`, `geminiMs: 0`).
     3. If `withIntents`, run single-call `requestCombinedGroupingPlan` with redacted `Wave6ProvenanceHint` signals (`intentHintBuilder.ts`, unless `unmatchedTabs.length === 0 && !hasLargeLocalBucket`), falling back to `buildLocalCombinedPlan` offline or without an API key.
     4. Under `tmto:mutationLock`, mutate `tmto:virtualTree`, push `UndoSnapshot` (`label: "Organize + Intents"` when `withIntents`), sort contiguously, save window fingerprint, record quarantine-safe learned rules (`collectQuarantineSafeLearnEntries`, skipping Multi-Topic Sites, Launchpads, Auth Sinks, and tethered tabs), and append Activity with `OrganizeTimingMetrics`.
3. **Live Bottom Status Strip (`statusFooter.ts`):**
   - `PHASE_LABELS`: `local_rules: "Local domain rules"`, `sending: "Sending to Gemini"`, `waiting: "Waiting"`, `complete: "Received complete"`, `error: "Could not finish"`, `idle: ""`.
   - Ticks every `100 ms` (`0.1s` `tabular-nums`), holds `"Received complete"` for `STATUS_COMPLETE_HOLD_MS = 5_000 ms` (`STATUS_ERROR_HOLD_MS = 7_000 ms` on error), avoids redundant writes to `label.textContent`, and separates `aria-live="polite"` phase label from `aria-hidden="true"` timer.
4. **Window Restart Rehydration (`windowPersistence.ts`):**
   - `scheduleWindowFingerprintSave` (`250 ms` debounce) persists redacted `urlSig` (`origin+pathname`) fingerprints; `recordWindowClosed` archives closed windows with `>= 2` grouped tabs (max `3`).
   - `tryRehydrateWindow` leaves Chrome `Continue where you left off` and `Ctrl+Shift+T` untouched; `greedyMatchTabs` matches `closed` (newest first) then stale `active` fingerprints by closest strip position, rehydrating when `(matchedPairs >= 2 && matchedPairs / max(liveHttp, snapHttp) >= 0.6)` or exact single-tab grouped match (`snapHttp === 1 && liveHttp === 1 && matched === 1 && categoryKey !== null`).
5. **Click-to-Flip Focus & On-Demand Mobile Group Bridge (`mobileGroupBridge.ts`, `panelState.ts`, `treeView.ts`):**
   - `focusWindowTab(windowId, tabId)` inspects `chrome.windows.get(windowId)`, restores `state === "minimized"` to `{ state: "normal", focused: true }`, and activates `tabId`.
   - `pushToMobileGroup(scope)` wraps non-protected open tabs in `scope` (`cat:<categoryKey>` or `sub:<subgroupId>`) via `chrome.tabs.group()` + `chrome.tabGroups.update({ title, color, collapsed: true })`, stores `groupId` in `win.mobileGroups`, pushes `'wave7-mobile-push'` (`mobileUndo?: MobileGroupUndoRecord`), and returns `MobileGroupPushResult` with `undoLabel` when a group is created.
   - `dissolveMobileGroup(scope)` ungroups the union of tabs matching the recorded `groupId` AND live assigned tabs in that scope with `groupId >= 0` via `chrome.tabs.ungroup()` while open (preserving virtual TMTO assignments/Subgroups and preventing Saved Tab Group zombie chips), deletes `win.mobileGroups[scopeKey]`, pushes `'wave7-mobile-dissolve'` (`mobileUndo`), and returns `MobileGroupDissolveResult` with `undoLabel` when `dissolvedCount > 0`.
   - `rebindMobileGroupsInWindow` runs after `pruneEmptySubgroups` in `organizePipeline.ts`, `virtualTreeOps.ts` (`organizeVirtualWindows`, `splitCategoryIntoIntents`, `dissolveSubgroupUp`), and `reconcileMobileGroups` (`chrome.tabGroups.onRemoved` also queries `chrome.tabs.query({ windowId })`): binds `sub:<id>` / direct `cat:<key>` on strict majority (`bestCount * 2 > totalMemberCount`), prunes stale `sub:<oldId>` pointing to that `groupId`, and never promotes a child subgroup's `groupId` to its parent Category.
   - `panelState.ts` projects `PanelTabItem.nativeGroupId?: number` (`t.groupId >= 0`); `treeView.ts` `hasLiveMobileGroup` is active when `mobileGroups[scopeKey]` is set OR any non-protected tab inside that Subgroup (or direct un-subgrouped Category tab, preventing parent double-badging) has `nativeGroupId >= 0`, rendering `.mobile-pill-btn.is-mobile-active` inside `.header-actions` (`Mobile ×`, `Ungroup from Chrome & Mobile`) and `"Sync to Mobile (Chrome Group)"` when inactive; `hasNonMobileNativeGroups(win, liveTabGroups)` returns `true` only when a live native group ID is absent from `win.mobileGroups`.
6. **Contiguous Virtual-Tree Strip Ordering & Cross-Source Matching (`virtualTreeOps.ts`, `crossSourceOpenOps.ts`, `reorderOps.ts`, `crossSourceMatcher.ts`):**
   - Without creating native groups during desktop organization, sort unpinned non-protected Chrome tabs via `computeContiguousTabOrder` and `sortWindowTabsContiguously`: `pinned` -> loose tabs -> enabled Categories in taxonomy order (with nested `VirtualSubgroup` tabs ordered by `compareSubgroups`).
   - `crossSourceMatcher.ts` aggregates `otherWindowTabs` (`Window N` click-to-flip + `Pull here`), `otherDeviceTabs`, and `savedBundles`.
7. **Bookmark Explorer, External Link Drop & `http:`/`https:` Validation (`bookmarkTree.ts`, `bookmarkOps.ts`, `externalDrop.ts`, `main.ts`):**
   - `main.ts` registers live `chrome.bookmarks` listeners (`onCreated`, `onRemoved`, `onChanged`, `onMoved`, `onChildrenReordered`, `onImportEnded`) alongside `tabs`/`tabGroups` to refresh `bookmarksView.ts` and `viewRouter.ts` (`tabs | bookmarks | settings`).
   - `parseHttpUrl` and `parseExternalDropData` enforce `http:`/`https:`-only URLs without whitespace—skipping non-`http(s)` bookmarks (counted in `skippedCount` before `BOOKMARK_FOLDER_OPEN_MAX = 40`), rejecting `javascript:`/`file:`/`chrome:`/prose drops, and ignoring active internal tree drags.
8. **Full Tab-Reopen, Mobile-Group & Bookmark Edit Undo Invariant (`undoReopen.ts`, `undoOpenTabs.ts`, `toolbarSliceOps.ts`, `mobileGroupBridge.ts`):**
   - Acquire `tmto:mutationLock`, push `UndoSnapshot` (`max 5`), execute mutations, release lock in `finally`. On `tmto:undo`, `undoLastAction` restores `previousVirtualTree`, `previousCategoryOrder`, strip indices, reopens `closedTabs` into exact `categoryKey`/`subgroup`, removes Undo-created Bookmark folders, delegates `wave4-open-bookmarks` to `undoOpenTabs`, delegates `wave5-bookmark-edit` to `restoreBookmarkEditUndo` (`bookmarkUndo`), and dispatches `'wave7-mobile-push'` / `'wave7-mobile-dissolve'` to lock-free `restoreMobileGroupUndo` (`wave3Menu.ts` triggers the bottom Undo toast `undo: true` when `undoLabel` is returned).
9. **Wave 5–6B Split Bookmarks, Direct Restore, Folder Colors, Reorg, Provenance & Drag Graduation (`unifiedBookmarkTree.ts`, `folderColorStore.ts`, `provenanceTracker.ts`, `correctionTracker.ts`):**
   - `buildSplitBookmarkSections` / `filterSplitBookmarkSections` emit `SplitBookmarkSections` (`Bookmarks Toolbar`, `Other Bookmarks`, `Mobile Bookmarks` collapsed by default until expanded or search-matched); `parseSavedBundleMeta` routes direct-Category bundles into parent Category root (`subgroupId: null`) and named Intent Subgroups without dates; `folderColorStore.ts` syncs `tmto:bookmarkFolderColors` / `tmto:sync:folderColors` (`BOOKMARK_FOLDER_COLORS_MAX = 128`, no deep-merge on `colors`, monotonic `isRemoteNewer`); `bookmarkReorgPlanner.ts` + `bookmarkReorgExecutor.ts` execute dry-run/accepted reorgs with rolling `TMTO Backups` (`<= 2`).
   - `provenanceTracker.ts` + `provenanceGraph.ts` track qualified dwell (`1_500 ms`), search epochs, `600_000 ms` / `24`-switch co-dwell bonds, and `sessionDragLock`. When `Preferences.learnFromDrags` is `true`, `correctionTracker.ts` aggregates manual drags in `tmto:correctionLedger` and emits a `GraduationSignature` prompt at `DRAG_GRADUATION_THRESHOLD = 3` (`save_scoped`, `save_host`, or `dismiss`).
10. **Wave 7 / 7D Surface Scopes, Adaptive Hierarchy (`softMaxSubgroupItems`), 3-Part Split Advisor, Reorg Clustering & Quiet UI Category Contract (`taxonomyMigration.ts`, `hierarchyPolicy.ts`, `categorySplitAdvisor.ts`, `bookmarkReorgClustering.ts`, `combinedIntentLocalPlanner.ts`, `categoryCardView.ts`, `settingsView.ts`):**
    - **Scopes & Paired `Min` + `Soft max` Hierarchy:** `getScopedCategoryKeys(taxonomy, scope)` filters active targets per surface (`Inbox` defaults `appliesToTabs: true`, `appliesToBookmarks: false`). `HierarchyPrefs` (`liveTabsMaxDepth`: `1|2`, `bookmarksMaxDepth`: `1|2|3`, `minSubgroupItems`: `3..8`, `softMaxSubgroupItems`: `8 | 10 | 12 | 15 | 20` default `12`, enforcing `softMaxSubgroupItems >= 2 * minSubgroupItems`) governs both live-tab `CombinedHierarchyOptions` (`combinedIntentLocalPlanner.ts`) and bookmark `BookmarkReorgScopeOptions` -> `ReorgProposal` (`bookmarkReorgPlanner.ts` + `bookmarkReorgClustering.ts`). `partitionSubgroupClusters` and `applySoftMaxReorgPressure` enforce the `min` floor, preserve contiguous 2-tab tether pairs, fold/cluster loose remainders into existing or new subgroups, split oversized subgroups exceeding `softMaxSubgroupItems` unless `isUniformSingleTopicCluster` returns `true`, and reject `JUNK_SUBGROUP_LABELS` (`Misc`, `Other`, `General`, numbered catch-all folders).
    - **3-Part `categorySplitAdvisor` Guardrail:** (1) Stage 1 overflow (`>= 9` live tabs / `>= 12` bookmarks) stays Layer-2 subgrouping; (2) Stage 2 promotion requires parent `>= 15` live tabs (`>= 30` bookmarks) AND `>= 35%` of total items, durable subcategory slice `>= 5` live tabs (`>= 10` bookmarks) AND `>= 25%` of parent, and (`>= 2` sessions/days in `tmto:wave7State` OR bookmark-folder corroboration for live tabs); (3) **`LIVE_TABS_CATEGORY_CAP = 12`** (`MAX_TAXONOMY_CATEGORIES = 24`) caps Live Tabs categories and marks overflow splits bookmarks-only.
    - **Flat Native Chrome CR2023 Quiet UI Settings & Dual-Source `Pinned domains` (`categoryCardView.ts`, `settingsView.ts`, `scopedRulesUi.ts`):**
      - **Flat Hairline Categories & Quiet Status:** Categories render as a single flat hairline list (`N active` muted text, ghost `+ Add` / `Reset`) of solid Chrome Tab Group pills with zero status dots; right-aligned text stays blank when default (`appliesToTabs && appliesToBookmarks`) or renders plain muted `Tabs only` / `Bookmarks only` / `Off` text, while `Applies to` (`Tabs` / `Bookmarks`) switches sit inside the expanded editor directly below `Name` + 9-dot `Color` picker. Paired `Subgroup size` (`Min` + `Soft max`) and flattened `Learn from manual drags (3 repeats)` / `Custom Multi-Topic Sites (N)` rows keep Settings flat and scannable.
      - **Dual-Source Read & Dual-Clean Remove:** `getUnifiedPinnedDomains(category, rules)` computes the deduplicated, normalized lowercase union of pinned host rules (`domainRuleStore` where `rule.pinned === true` and host scope) and legacy `category.matchDomains`. Removing a chip calls `removeCategoryDomain`, cleaning both `category.matchDomains` (`mutateTaxonomy`) and `domainRuleStore` (`onRemoveRule`). When `!isNew && !(tabsOn || bmOn)`, `Pinned domains` input and `Learned domains (N)` `Pin` buttons disable with `"Turn on Tabs or Bookmarks to pin domains"`.
11. **Wave 7E Unloaded Category `Drop into` Shelf, `Move to` Popover & `totalOpenCount === 0` Rule (`treeView.ts`, `unloadedCategoryDropView.ts`, `tabMovePopover.ts`, `main.ts`):**
    - **`totalOpenCount === 0` Unloaded Rule (`treeView.ts`):** `renderTree` computes per-category `totalOpenCount` across current-window assignments (prior to search filtering) and emits `onCategoryLoadSnapshot({ loadedKeys, enabledTabCategories })`: any `isTabCategoryEnabled(cat)` entry with `totalOpenCount === 0` is omitted from the active tree (`visibleCount === 0`) and classified as unloaded.
    - **`Drop into` Shelf (`unloadedCategoryDropView.ts`):** Remains `hidden` at rest (`0` height); on `tab` or `subgroup` drag start (`kind !== 'category'`), reveals solid Chrome Tab Group pills for `enabledTabCategories` absent from `loadedKeys` (`totalOpenCount === 0`) and hides on `drop`, `dragend`, or `Escape` (`cancelActiveTreeDrag`); dropping calls `tmto:moveTab` / `tmto:reorderSubgroup` with Session Drag Lock, 3-drag rule graduation, and 5-step Undo toast.
    - **`Move to` Popover (`tabMovePopover.ts`):** Row hover/focus opens a `menuitemradio` popover listing all `enabledTabCategories` (`Current` when `categoryKey === currentCategoryKey`, `Empty` when `!cat.isLoaded`) plus a one-step `"Always open this site here"` checkbox (disabled with `"Protected or browser page"` when `!canPin`) that invokes `moveTab` + `pinTabToCategory`, closing on `Escape`, outside `pointerdown`, or view change.

---

## 5. Structured JSON Schema Contracts for AI Grouping

### 5.1 Four-Signal `GroupPlan` (`organize`) & `SplitPlan` (`splitCategory`)

Every eligible tab transmits four zero-scraping structural signals (`TabSignalContext` inside `GroupPlanInput`), optionally enriched in Wave 6 with redacted `Wave6ProvenanceHint` fields (`tetherGroupId`, `parentSearchQuery`, `coDwellPeerIndex`, `isChameleonHub`, `isLaunchpad`, `entityTokens` via `intentHintBuilder.ts`):
1. `title` (emails scrubbed to `redacted`; omitted when duplicating `subdomainHost` ignoring `www.`)
2. `subdomainHost`, `pathStem`
3. `currentGroup`, `parentOpenerGroup`
4. `stripIndex`, `leftNeighborGroup`, `leftNeighborDomain`, `rightNeighborGroup`, `rightNeighborDomain` (neighbor domains omitted when adjacent to the preceding/following prompt row in the same window)

`GroupPlanInput` passes `{ categories, tabs, freedomMode, ... }` into `GroupPlan` (`mode: "group"`, `CompactGroupPlanSchema`: `{ groups: [{ target, tabs }] }`, `additionalProperties: false`).
`SplitPlan` (`mode: "split"`, **Wave 2–4**) uses `GroupingPlanSchema`:

```json
{
  "type": "object", "required": ["groups"], "additionalProperties": false,
  "properties": {
    "groups": {
      "type": "array", "minItems": 1, "maxItems": 20,
      "items": {
        "type": "object", "additionalProperties": false,
        "required": ["categoryKey", "title", "isStandingBase", "purposeNote", "tabIndices"],
        "properties": {
          "categoryKey": { "type": "string" }, "title": { "type": "string" },
          "isStandingBase": { "type": "boolean" }, "purposeNote": { "type": "string" },
          "tabIndices": { "type": "array", "minItems": 1, "items": { "type": "integer", "minimum": 0 } }
        }
      }
    }
  }
}
```

### 5.2 Single-Call `CombinedGroupAndSplitPlan` (`Organize + Intents`, *Wave 3–7D*)

`src/ai/combinedIntentSchema.ts` combines Category filing and multi-tab Intent subgrouping into one Gemini 4 Helium (`MINIMAL` thinking) JSON request via `COMBINED_GROUP_AND_SPLIT_SCHEMA` (1-based tab indices `1..N`, max `20` category groups, max `8` intent subgroups per category, `intents: []` when `< 4` tabs or single topic), parameterized by `CombinedHierarchyOptions` (`maxDepth`, `minSubgroupItems`, `softMaxSubgroupItems`):

```json
{
  "type": "object", "required": ["groups"], "additionalProperties": false,
  "properties": {
    "groups": {
      "type": "array", "minItems": 1, "maxItems": 20,
      "items": {
        "type": "object", "additionalProperties": false, "required": ["target", "tabs", "intents"],
        "properties": {
          "target": { "type": "string" },
          "tabs": { "type": "array", "items": { "type": "integer", "minimum": 1 } },
          "intents": {
            "type": "array", "maxItems": 8,
            "items": {
              "type": "object", "additionalProperties": false, "required": ["label", "tabs"],
              "properties": { "label": { "type": "string" }, "tabs": { "type": "array", "minItems": 1, "items": { "type": "integer", "minimum": 1 } } }
            }
          }
        }
      }
    }
  }
}
```

**Client-Side Post-Validators & Local Planner (`promptBuilder.ts`, `combinedIntentSchema.ts`, `combinedIntentLocalPlanner.ts`):**
- `validateGroupPlan`: normalizes `{ target, tabs }` into canonical `GroupingPlan`, enforces disjoint indices `0..N-1`, `title.length` in `2..36`, `purposeNote.length <= 120`, and `freedomMode` limits (`"strict"`: `0` invented; `"balanced"`: `<= 2` invented of `>= 3` tabs; `"flexible"`: `>= 2` tabs).
- `validateSplitPlan`: caps to `<= 8` groups, enforces `categoryKey === parentCategoryKey`, single `isStandingBase: true`, routes unassigned indices to standing base, normalizes titles to `2..36` chars.
- `validateCombinedPlan` & `combinedIntentLocalPlanner.ts` *(Wave 3–7D)*: enforces `pinnedByTabId` constraints verbatim (Wave 6 Tiers 1–4), resolves `target` by `categoryKey` or `label`, deduplicates 1-based indices across `intents` and `tabs`, promotes single-tab intent leftovers to unclustered `tabs`, normalizes labels to `2..36` chars (rejecting `Misc`/`Other`/`General`/numbered catch-alls), and delegates offline/fallback clustering to `buildLocalCombinedPlan` under `CombinedHierarchyOptions` (`minSubgroupItems` + `softMaxSubgroupItems >= 2 * minSubgroupItems`, loose-remainder folding/clustering, oversized-subgroup split pressure, and `isUniformSingleTopicCluster` exemption).

### 5.3 Gemini 4 REST API Adapter (`geminiAdapter.ts`, *Wave 1–7*)

- **Default Model:** `DEFAULT_GEMINI_MODEL = "gemini-4-helium"` (`Fastest default · Minimal thinking`), ordered `Helium -> Hydrogen -> Carbon -> Neon`.
- **Endpoint & Thinking Config:** `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` (`x-goog-api-key` header) with `responseMimeType: "application/json"`, `responseJsonSchema`, and `thinkingConfig: { thinkingLevel: "MINIMAL" | "LOW", includeThoughts: false }` (`"MINIMAL"` for Helium; `"LOW"` for Hydrogen/Carbon/Neon/other Gemini 4).
- **HTTP 400 Fallback State Machine (`25_000 ms` `AbortController`, max 3 attempts):** (1) initial `thinkingLevel` + `responseJsonSchema`; (2) on HTTP `400` from `"MINIMAL"`, retry `"LOW"` + `responseJsonSchema`; (3) on HTTP `400` with `responseJsonSchema`, retry `responseMimeType: "application/json"` without `responseJsonSchema`. Zero retries on `401`/`403`/`429`/timeout/network errors.

### 5.4 Bookmark Reorganization Schema, Soft-Max Clustering & Toolbar Root Retention (`bookmarkReorgSchema.ts`, `bookmarkReorgClustering.ts`, `toolbarRootRetention.ts`, *Wave 5–7E*)

- **Options & Proposal Contracts (`src/models/wave5Types.ts`):** `BookmarkReorgScopeOptions` (`mode`, `maxDepth: 1 | 2 | 3`, `minSubgroupItems: 3..8`, `softMaxSubgroupItems: 8 | 10 | 12 | 15 | 20` default `12`, `softMaxSubgroupItems >= 2 * minSubgroupItems`, 6 scope flags + `retainToolbarQuickLaunch?: boolean` default `true`, `guidance`) drives `bookmarkReorgPlanner.ts` and `bookmarkReorgSchema.ts` (`buildReorgJsonSchema`, `validateAndMaterializeFolders`) to emit `ReorgProposal` (`rootFolders`, `retainedToolbarItems?: RetainedToolbarItem[]`, `removedDuplicateIds`, `stats` w/ `retainedCount?`). `RetainedToolbarItem` carries `{ bookmarkId, title, url, sourceRoot: "bookmarks-bar", rootIndex, lastFolderIndex?, hasFollowingFolder?, isAfterLastFolder?, predictedCategoryKey, predictedFolderPath, reason }`; `ReorgProposalBookmark` carries optional `originToolbarRoot`, `rootIndex`, `lastFolderIndex`, `isAfterLastFolder`, `hasFollowingFolder`.
- **Soft-Max Reorg Pressure (`bookmarkReorgClustering.ts`):** `applySoftMaxReorgPressure` folds or clusters loose remainders above threshold, splits oversized subgroups exceeding `softMaxSubgroupItems` unless `isUniformSingleTopicCluster` returns `true`, and rejects `Misc`/`Other`/`General`/numbered catch-all folder names.
- **Toolbar Root Retention, Scoring, Keeper Protection & Validators (`toolbarRootRetention.ts`, `bookmarkReorgExecutor.ts`, `wave5MessageHandler.ts`):** When `includeBookmarksBar && retainToolbarQuickLaunch !== false`, `partitionToolbarRootItems` runs `classifyToolbarRootLeaf` (`retain_at_root` when `score >= 0.5`, else `file_into_category`), pruning emptied folders; `flipToolbarRootRetention` toggles items between `retainedToolbarItems` (`Keep on bar`) and `rootFolders` (`File`). Positive signals: `hasFollowingFolder` interleaved (`+3`), `rootIndex <= 2` (`+2`), `rootIndex <= 5 && !isTrailing` (`+1`), `isAppOrPortal` shallow/LAN/IPv4/mail/calendar/drive/traffic/weather (`+2`), concise title `<= 28`ch (`+1.5`), `isPinnedTab` (`+2`). Negative signals: `isTrailing` after last folder or `rootIndex > 10` (`-3.5`), `rootIndex > 10 && !hasFollowingFolder` (`-1`), `isDeepProductOrArticle` SKU/article/3+ params/3+ segments (`-2.5`), title `> 35`ch (`-2`, extra `-0.5` if `> 55`ch). On `acceptBookmarkReorganization`, `collectKeptBookmarkIds` registers `retainedToolbarItems` as keepers (preventing duplicate pruning) and `processedBookmarkIds` skips them (zero-move retention). `wave5MessageHandler.ts` validates `retainToolbarQuickLaunch` (`ALLOWED_SCOPE_KEYS`), `isValidRetainedToolbarItem`, `stats.retainedCount >= 0`, and `isValidToolbarPosFields`.

### 5.5 Chrome Built-in Prompt API Adapter (`nanoAdapter.ts`, *Wave 8 `v0.8.0`, next*)

Wave 8 (`v0.8.0`) adds offline Chrome Built-in AI (`LanguageModel`) classification via `nanoAdapter.ts`: gates every call behind `LanguageModel.availability(opts)` (`'available'`, `'downloadable'` / `'downloading'` requiring user gesture, or `'unavailable'` -> immediate Gemini 4 / local fallback), passes `responseConstraint: GROUPING_PLAN_SCHEMA`, and calls `session.destroy()` in `finally`.

---

## 6. Release Gate (`v0.1.0` -> `v0.2.0` -> `v0.3.0` -> `v0.4.0` -> `v0.5.0` -> `v0.6.0` -> `v0.7.0` -> `v0.8.0`)

- [x] **Wave 1 Baseline (`v0.1.0`, `5ee7c1b`):** Core storage envelope, URL scrubber, domain matcher, four-signal prompt builder, Gemini 4 REST adapter (`MINIMAL -> LOW` / plain-JSON fallback), `tmto:activityLog` (`<= 60`), `tmto:activeRun`, and Vitest suites.
- [x] **Wave 2 / 2B / 2C Left Side Panel (`v0.2.0`):** `wxt.config.ts` (`sidePanel`, `bookmarks`, `alarms`, `favicon`, `Alt+Shift+G`, zero `<all_urls>`, zero OAuth/`identity`, zero `default_popup`), `virtualTreeStore.ts`, `syncStore.ts`, `bookmarkStore.ts`, `virtualTreeOps.ts`, `reorderOps.ts`, `crossSourceMatcher.ts`, `undoReopen.ts`, `icons.ts`, `favicon.ts`, `toastTimer.ts`, `treeDragDrop.ts`, and `entrypoints/sidepanel/*` CR2023 UI verified across `390px` / `900px` / `1440px`.
- [x] **Wave 3 (`v0.3.0`):** `domainRuleStore.ts` (`350` rules, max `3 × 7,600 B` sync shards, LFU+LRU eviction, `0 ms` pinned auto-route), `combinedIntentSchema.ts` & `organizePipeline.ts` (0ms standard Organize short-circuit, single-call `Organize + Intents`, stage `OrganizeTimingMetrics`), `statusFooter.ts` (exact phase labels, `0.1s` `tabular-nums` timer, `5s` hold, separate `aria-live="polite"` vs `aria-hidden="true"`), `windowPersistence.ts` (`12` active + `3` closed, `>= 60%` / `>= 2` or 1-tab grouped rehydration, `Recently Closed Windows`), `mobileGroupBridge.ts` (`focusWindowTab`, `pushToMobileGroup`, open-ungroup `dissolveMobileGroup`, `hasNonMobileNativeGroups` banner suppression), `domainRulesView.ts`, `closedWindowsView.ts`, and zero new MV3 permissions.
- [x] **Wave 4 (`v0.4.0`):** `wxt.config.ts` (`0.4.0`, unchanged 7 permissions), `viewRouter.ts` (`tabs | bookmarks | settings`), `bookmarkTree.ts` + `bookmarksView.ts` + `bookmarks.css`, `bookmarkOps.ts` (`BOOKMARK_FOLDER_OPEN_MAX = 40`, `http:`/`https:`-only validation), `messageValidators.ts` + `wave4MessageHandler.ts` (5 new `tmto:*` requests, `bookmark_autosort`), `undoOpenTabs.ts` (`wave4-open-bookmarks`, `openedTabIds`, `restoredBundleBackup`), `externalDrop.ts` (`http:`/`https:` link drops), and live `chrome.bookmarks.onChildrenReordered` / `onImportEnded` listeners.
- [x] **Wave 5 (`v0.5.0`):** `wave5Types.ts`, `unifiedBookmarkTree.ts` (`Unified` \| `Roots` merge), `toolbarSliceOps.ts` (`wave5-bookmark-edit` Undo), `bookmarkReorgSchema.ts` + `bookmarkReorgPlanner.ts` + `bookmarkReorgExecutor.ts` (`BOOKMARK_BACKUPS_ROOT_NAME`, `BOOKMARK_BACKUPS_MAX = 2`, `BOOKMARK_REORG_PURPOSE_MIN = 3`), `wave5MessageHandler.ts` (4 `tmto:*` contracts), `reorgSheetView.ts` + `reorgSheet.css` + `wave5Wiring.ts`, and CR2023 right-edge `22×22px` toolbar / `7px` Category dot styling.
- [x] **Wave 6 / 6B (`v0.6.x`, shipped):** `wxt.config.ts` (`0.6.0`, unchanged 7 permissions and `host_permissions`), `wave6Types.ts`, `chameleonHubs.ts`, `scopedRuleStore.ts` (7-tuple `ScopedRuleTuple` + `tmto:chameleonHubs` max `64`), `provenanceGraph.ts` + `provenanceTracker.ts` (`tmto:dwellProvenance`), `correctionTracker.ts` (`Preferences.learnFromDrags` default `true`, `DRAG_GRADUATION_THRESHOLD = 3`), `intentHintBuilder.ts`, `precedenceResolver.ts`, `wave6MessageHandler.ts` (8 `tmto:*` messages), `graduationBannerView.ts` + `scopedRulesUi.ts` + `wave6Wiring.ts`, plus Wave 6B `SplitBookmarkSections`, direct-Category restore, and synced `folderColorStore.ts`.
- [x] **Wave 7 / 7B / 7C / 7D / 7E (`v0.7.x`, active):** `wxt.config.ts` (`0.7.0`, unchanged 7 install-time permissions), `Entertainment` category + `LEGACY_CATEGORY_KEY_ALIASES: { media: 'entertainment' }` (`taxonomyMigration.ts`), `CategoryEntry` `appliesToTabs`/`appliesToBookmarks` (`Inbox` default `true`/`false`), `HierarchyPrefs` (`1|2`, `1|2|3`, `3..8`, `softMaxSubgroupItems`: `8|10|12|15|20` default `12`, `softMaxSubgroupItems >= 2 * minSubgroupItems`), `tmto:wave7State` (`wave7Store.ts`), `hierarchyPolicy.ts`, 3-part `categorySplitAdvisor.ts` (`LIVE_TABS_CATEGORY_CAP = 12`), `wave7MessageHandler.ts` (5 `tmto:*` messages), `categorySplitBannerView.ts` + `wave7Wiring.ts` + `wave7.css`, Multi-Topic Sites terminology; **Wave 7B** live mobile persistence & 5-step Undo (`PanelTabItem.nativeGroupId`, `hasLiveMobileGroup`, `.mobile-pill-btn.is-mobile-active` inside `.header-actions`, `"Sync to Mobile (Chrome Group)"` / `"Ungroup from Chrome & Mobile"`, `rebindMobileGroupsInWindow`, union `dissolveMobileGroup`, `'wave7-mobile-push'` / `'wave7-mobile-dissolve'` + `MobileGroupUndoRecord` + `restoreMobileGroupUndo`, `undoLabel` toast trigger), single-container `.reorg-sheet` CR2023 rounded segmented Mode pill switch, and `organizePostCommit.ts` / `crossSourceOpenOps.ts`; **Wave 7C/7D** flat native Chrome CR2023 Quiet UI Settings (`categoryCardView.ts`, `settingsView.ts`, `scopedRulesUi.ts`: hairline Categories list `N active`, ghost `+ Add`/`Reset`, solid Chrome Tab Group pills, muted `Tabs only`/`Bookmarks only`/`Off` text, `Applies to` switches inside expanded editor below Name + 9-dot Color picker, paired `Subgroup size` `Min` + `Soft max`, flattened `Learn from manual drags (3 repeats)` & `Custom Multi-Topic Sites (N)` rows, dual-source `getUnifiedPinnedDomains` / dual-clean `removeCategoryDomain`), `GroupPlanInput` (`promptBuilder.ts`), `CombinedHierarchyOptions` + `combinedIntentLocalPlanner.ts`, `BookmarkReorgScopeOptions` + `ReorgProposal` + `bookmarkReorgClustering.ts` (`applySoftMaxReorgPressure`, `isUniformSingleTopicCluster`, zero catch-all folders), and `320px` `0px`-overflow `Reorganize ▾` scope sheet; **Wave 7E** 9th default `News` category + `wave7eNewsSeeded` migration (`taxonomyMigration.ts`), drag-time `Drop into` shelf (`unloadedCategoryDropView.ts`), row hover `Move to` popover (`tabMovePopover.ts`) + `totalOpenCount === 0` rule (`treeView.ts`), `retainToolbarQuickLaunch` / `RetainedToolbarItem` / `toolbarRootRetention.ts` scoring & `bookmarkReorgExecutor.ts` keeper protection, `reorgToolbarRootView.ts`, `wave5MessageHandler.ts` validator keys, and `wave7e.css`.
- [ ] **Wave 8 (`v0.8.0`, next):** Offline Chrome Built-in AI (`LanguageModel` via `nanoAdapter.ts`) and opt-in `optional_host_permissions: ["<all_urls>"]` `captureVisibleTab` dwell thumbnails (`dwellTracker.ts`, `thumbnailer.ts`).

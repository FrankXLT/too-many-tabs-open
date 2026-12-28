# Pillar 4 — Technical Specifications

Formal Manifest V3 contracts, wave-tagged WXT module budgets, local/session/sync storage schemas, deterministic virtual-tree and cross-source algorithms, and structured AI output contracts for **TMTO - Tab Manager** (`Too Many Tabs Open` / `TMTO`). Baseline **Wave 1 (`v0.1.0`, commit `5ee7c1b`)** is refactored in **Wave 2 / 2B / 2C (`v0.2.0`)** around the **Left Side Panel Tab & Intent Manager** (`42px` single-row header with expanding search overlay, Variant A1 Balanced `25%` pills with Option A trunk/branch lines, drag-and-drop list reordering with Undo, single-header `Settings | Activity` switcher, CR2023 adaptive light/dark theme, Chrome `_favicon/` local cache, and Undo-backed single-tab close), replacing native Chrome Tab Group creation with TMTO's contiguous virtual two-level tab tree, Chrome Bookmarks bundles, and anti-fracturing per-device `chrome.storage.sync`.

---

## 1. Formal Manifest V3 Contract (Progressive by Wave)

### 1.1 Declared `permissions` & Action Surface

| Permission / Key | Wave | Purpose | Scope & Constraints |
| --- | --- | --- | --- |
| `name` / `short_name` | **W2C+** | Manifest identity (`name: "TMTO - Tab Manager"`, `short_name: "TMTO"`) | Applied to `wxt.config.ts` manifest and `entrypoints/sidepanel/index.html` `<title>` |
| `action.default_title` | **W2C+** | Toolbar action tooltip (`"TMTO - Tab Manager"`) | Paired with `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`; zero `default_popup` |
| `tabs` | **W1+** | Read `url`, `title`, `favIconUrl`, `pinned`, `audible`, `mutedInfo`, `openerTabId`; move/create/close/mute tabs | Core for virtual tree strip ordering, `Save and Close`, `Pull here`, `tmto:closeTab`, and Undo reopen |
| `tabGroups` | **W1–W2** | Retained in W2 strictly for the one-click `Ungroup Native Strip` migration helper | Wave 2 never calls `chrome.tabs.group()` (zero Chrome Saved Tab Groups closed zombie chips) |
| `storage` | **W1+** | Persist `chrome.storage.local`, `chrome.storage.session`, and `chrome.storage.sync` state | Local secrets/taxonomy, session virtual tree/Undo/activity, anti-fractured sync |
| `sidePanel` | **W2+** | Register Left-dockable Side Panel (`side_panel.default_path: "sidepanel.html"`) | Opens `"TMTO - Tab Manager"` Side Panel on toolbar click or `Alt+Shift+G` |
| `bookmarks` | **W2+** | Manage `Other Bookmarks / TMTO Saved / <Category> / <Bundle>` folders and items | Powers `Save and Close`, `Restore`, `Restore and clear`, and Undo folder cleanup |
| `alarms` | **W2+** | Service-worker-safe debounced sync flush (`tmto:syncFlush` at `0.5 min` / `30s`) | Replaces ephemeral `setTimeout` timers across MV3 worker suspensions |
| `favicon` | **W2B+** | Serve local Chrome `/_favicon/?pageUrl=...&size=32` site icons (`src/ui/favicon.ts`) | Zero user install warning; falls back to monochrome wireframe globe (zero letter-circle avatars) |
| `optional_host_permissions` (`["<all_urls>"]`) | **W4** | Opt-in automatic `captureVisibleTab` dwell thumbnails | Zero install-time host warning; omitted in `v0.2.0` manifest |

> **Removed / Excluded Permissions in Wave 2 (`v0.2.0`):** `identity`, Google Cloud `oauth2`, `drive.file`, `activeTab`, `scripting`, `<all_urls>` install-time host permissions, and `action.default_popup` are excluded.

### 1.2 Host Permissions & External API Scope

- **Wave 1–2 `host_permissions`:** `["https://generativelanguage.googleapis.com/*"]` only.
- **Wave 4 `optional_host_permissions`:** `["<all_urls>"]` requested strictly behind an explicit Settings opt-in for automatic `1500 ms` dwell thumbnails (`captureVisibleTab`); title, URL, and opener staging operate with zero host grant.

### 1.3 Hard Chrome MV3 Limits, Commands & Sync Constants

- **Top-level `commands` (`v0.2.0`):** `_execute_action` (`Alt+Shift+G` for `default` and `mac`) toggles the TMTO Side Panel. Chrome docks the panel on the left via **Settings -> Appearance -> Side panel position**.
- **`chrome.tabGroups.ColorEnum` (`TAB_GROUP_COLOR_HEX`):** `grey` (`#5F6368`), `blue` (`#1A73E8`), `red` (`#D93025`), `yellow` (`#F9AB00`), `green` (`#1E8E3E`), `pink` (`#E52592`), `purple` (`#9334E6`), `cyan` (`#12B5CB`), `orange` (`#E8710A`). Used for Variant A1 full-across Category pills, `25%` translucent Subgroup pills, Option A trunk/branch lines, and Settings category pills without creating Chrome Tab Groups.
- **`chrome.storage.sync` Hard Quotas & Anti-Fracturing Constants (`src/config/constants.ts`):**
  - `SYNC_QUOTA_BYTES = 102_400` (Chrome `QUOTA_BYTES`)
  - `SYNC_ITEM_MAX_BYTES = 8_192` (Chrome `QUOTA_BYTES_PER_ITEM`)
  - `SYNC_CHUNK_SAFE_BYTES = 7_600` (UTF-8 safe per-key payload ceiling)
  - `SYNC_DEVICE_MAX_TABS = 80`, `SYNC_TITLE_MAX_LEN = 80`, `SYNC_URL_MAX_LEN = 300`
  - `SYNC_DEBOUNCE_MINUTES = 0.5` (`30s` debounce via `ALARM_NAMES.syncFlush`)
- **Runtime Guard & Retention Constants (`src/config/constants.ts`):**
  - `SCHEMA_VERSION = 1`, `UNDO_STACK_MAX = 5`, `ACTIVITY_LOG_MAX = 60`, `CORRECTION_LEDGER_MAX = 100`
  - `MUTATION_LOCK_TTL_MS = 30_000`, `LOOSE_TAB_GUARD_TTL_MS = 4_000`
  - `GROUP_TITLE_MIN_LEN = 2`, `GROUP_TITLE_MAX_LEN = 36`, `PURPOSE_NOTE_MAX_LEN = 120`
  - `DEFAULT_GEMINI_MODEL = "gemini-4-helium"`, `GEMINI_TIMEOUT_MS = 25_000`
- **Wave 4 Thumbnail & Capture Limits:** `DWELL_MS = 1500`, `THUMB_LRU_MAX_BYTES = 6 * 1024 * 1024` (`6 MB` within `chrome.storage.local` `10 MB` quota), global `captureVisibleTab` rate `<= 1 call/sec`, WebP `<= 320px` wide at quality `0.62`.
- **Wave 1–2 Live Model Verification & Cache:** Queries `GET https://generativelanguage.googleapis.com/v1beta/models` (`x-goog-api-key` header, following `nextPageToken`), filters strictly to **Gemini 4 text-generation models** supporting `"generateContent"` (Helium, Hydrogen, Carbon, Neon; excluding Gemini 1.x/2.x/3.x, deprecated `gemini-4-argon`, non-Gemini families, media/live/vision/robotics/computer-use/research/tuning variants, and duplicate `-latest`/dated aliases; re-filtered on cache read), sorts fastest-first (`Helium -> Hydrogen -> Carbon -> Neon`), caches in `tmto:modelCache`, and auto-migrates legacy non-Gemini-4 selections to `gemini-4-helium`.

---

## 2. WXT Plain-TypeScript Module Budget (Zero Vue, Zero WebLLM)

Every source file targets **`<= 500 lines`** (`650L` hard ceiling); every function targets **`<= 100 lines`**. Stack: **WXT + strict TypeScript + plain semantic HTML/CSS** (zero Vue, zero React, zero Tailwind runtime, zero WebLLM/WASM). Wave 1 `entrypoints/popup/` is superseded in `v0.2.0` by `entrypoints/sidepanel/`.

| Path | Wave | Responsibility | Budget | Imports Allowed |
| --- | --- | --- | --- | --- |
| `wxt.config.ts` | W1–W2C | MV3 manifest `0.2.0` (`name: "TMTO - Tab Manager"`, `short_name: "TMTO"`, `action.default_title: "TMTO - Tab Manager"`), `sidePanel`/`bookmarks`/`alarms`/`favicon` permissions, `_execute_action` (`Alt+Shift+G`), Gemini host grant | `<= 140` | WXT config only |
| `entrypoints/background.ts` | W1–W2 | Service worker bootstrap: `openPanelOnActionClick`, `tabs`/`windows`/`alarms` listeners, `tmto:syncFlush`, opener inheritance | `<= 260` | `src/*` |
| `entrypoints/sidepanel/index.html` | **W2–W2C** | `TMTO - Tab Manager` DOM shell: `42px` single-row header (`Organize` split pill, search toggle, Undo, `+`, Gear), `#search-overlay`, `#view-tree`, `#rollup-bar`, `#view-settings` (`Settings \| Activity` segmented header, inline key chips, `Device Label` `Saved` chip, `N of M` Categories header), `#undo-toast` | `<= 220` | None |
| `entrypoints/sidepanel/styles.css` | **W2–W2C** | CR2023 `light-dark()` tokens, `42px` header & `#search-overlay`, Variant A1 Balanced `25%` Category & Subgroup pills, Option A trunk/branch lines, neutral-elevated active row, `2px` drag insertion indicators, segmented `Settings \| Activity` header, `28px` Category pill rows, 2-line Activity rows, floating snackbar | `<= 500` | None |
| `entrypoints/sidepanel/panelState.ts` | **W2–W2C** | Side Panel reactive state store, `TreeCallbacks` (including `onReorderCategories`, `onReorderSubgroup`), runtime messaging client, `formatRelativeTime`, `splitActivityMessage`, `Restore selected (N)` count | `<= 320` | `src/models/*`, `src/config/*`, `src/ui/*` |
| `entrypoints/sidepanel/treeDragDrop.ts` | **W2C** | Isolated HTML5 drag-and-drop engine for Tab rows, Subgroup pills (intra- and cross-category re-parenting), Category pills, and Settings Category rows (`2px` midpoint insertion lines + `#tree-live-region` ARIA announcements) | `<= 320` | `src/models/*`, `panelState` |
| `entrypoints/sidepanel/treeView.ts` | **W2–W2C** | Variant A1 virtual tree DOM renderer: loose tabs at top, full-across Category pills (`16×16` caret tab-icon tile, no color dot), `25%` Subgroup pills (`compareSubgroups` order), `_favicon/` + globe fallback, neutral-elevated active row, speaker toggle, middle-click `tmto:closeTab`, hover icons/pills, rollup | `<= 500` | `src/models/*`, `src/config/*`, `src/ui/*`, `panelState`, `treeDragDrop` |
| `entrypoints/sidepanel/settingsView.ts` | **W2–W2C** | Single-header `Settings \| Activity` segmented controller: auto-saving Device Label (`Saved` chip), inline API key `Show`/`Verify`/`Clear` chips, untruncated Gemini 4 model labels, draggable `28px` colored-pill Category rows (`N of M`, `+ Add`/`Reset`), Protected Tabs, 2-line relative-time Activity rows | `<= 450` | `src/models/*`, `src/config/*`, `panelState`, `treeDragDrop` |
| `entrypoints/sidepanel/main.ts` | **W2–W2C** | Side Panel entry controller: `Organize` / `Organize All` scope toggle, expanding search overlay (`Ctrl+F`/`Cmd+F`, `Escape`/clear, empty blur collapse), `Ctrl+Z`/`Cmd+Z` Undo, `Settings \| Activity` view switching, snackbar hover/focus pause wiring, storage/tab live refresh | `<= 480` | `src/*`, `entrypoints/sidepanel/*` |
| `src/config/constants.ts` | W1–W2 | Default 8 categories, storage/sync/alarm constants, quota budgets, colors, model defaults | `<= 220` | `src/models/*` (type-only) |
| `src/models/types.ts` | W1–W2C | Core contracts (`TaxonomyEnvelope`, `GroupPlanInput`, `GroupingPlan`, `BackgroundRequest` including `tmto:reorderCategories` & `tmto:reorderSubgroup`) | `<= 450` | `src/models/treeTypes` |
| `src/models/treeTypes.ts` | **W2–W2C** | Virtual tree & sync contracts (`VirtualSubgroup` with `sortOrder?: number`, `UndoSnapshot` with `previousCategoryOrder?: string[]`, `DeviceSyncSnapshot`, `CrossSourceCategoryMatches`, `PanelTabItem`) | `<= 220` | None |
| `src/utils/urlUtils.ts` | W1–W2 | `eTLD+1`, `subdomainHost`, `pathStem`, query/fragment/userinfo secret & email scrubbing, protected-domain matcher | `<= 360` | None |
| `src/storage/envelope.ts` | W1 | `schemaVersion: 1` serializer preserving unknown fields on read-modify-write | `<= 160` | `models`, `config` |
| `src/storage/localStore.ts` | W1–W2 | Typed `chrome.storage.local`/`session` accessors (`tmto:device`, `tmto:secrets`, `tmto:modelCache`, `tmto:taxonomy`, `tmto:undoStack`, `tmto:mutationLock`) | `<= 500` | `config`, `models`, `envelope`, `utils` |
| `src/storage/activityLog.ts` | W1–W2 | Session activity feed (`tmto:activityLog`, FIFO `<= 60`) and `tmto:activeRun` tracker under `navigator.locks` | `<= 180` | `config`, `models` |
| `src/storage/virtualTreeStore.ts` | **W2–W2C** | Typed `chrome.storage.session` virtual two-level tree (`tmto:virtualTree`), `tmto:looseTabWindow` guard, `compareSubgroups` (`sortOrder`), `computeContiguousTabOrder`, prune/reconcile helpers | `<= 400` | `config`, `models`, `storage/envelope` |
| `src/storage/syncStore.ts` | **W2** | Anti-fracturing `chrome.storage.sync` chunker (`<= 7,600 B` UTF-8), taxonomy & per-device open-tab sync, `30s` alarm scheduler | `<= 500` | `config`, `models`, `storage/localStore`, `storage/virtualTreeStore`, `utils` |
| `src/bookmarks/bookmarkStore.ts` | **W2** | `Other Bookmarks / TMTO Saved / <Category> / <Bundle>` CRUD, `Save and Close` export, `Restore` / `Restore and clear`, Undo folder delete | `<= 400` | `config`, `models`, `utils` |
| `src/grouping/domainMatcher.ts` | W1–W2 | Protected-tab filter, deterministic fast-rule lookup, local domain/title fallback clustering | `<= 400` | `models`, `utils` |
| `src/grouping/groupExecutor.ts` | W1–W2 | Protected-tab guard, Current-Group Gravity, contiguous tab strip mover, provenance updates | `<= 500` | `models`, `storage`, `utils` |
| `src/grouping/virtualTreeOps.ts` | **W2–W2B** | Virtual tree mutations (`organize`, `splitCategory`, `dissolveSubgroup`, `renameSubgroup`, `moveTab`, `pullTabs`, `openDeviceTabs`, `restoreBookmark`, `ungroupNativeStrip`) | `<= 500` | `config`, `models`, `storage/*`, `bookmarks/*`, `grouping/*`, `ai/*` |
| `src/grouping/reorderOps.ts` | **W2C** | Contiguous tab-strip sorting (`sortWindowTabsContiguously`), `reorderCategories` + `restoreCategoryOrder`, intra-/cross-category `reorderSubgroup` with `tmto:mutationLock` & Undo snapshots | `<= 240` | `config`, `models`, `storage/*`, `grouping/groupExecutor` |
| `src/grouping/crossSourceMatcher.ts` | **W2** | Aggregates other local windows, other synced devices, and `TMTO Saved` bundles by Category and live search query | `<= 280` | `models`, `storage/*`, `bookmarks/*`, `utils` |
| `src/grouping/undoReopen.ts` | **W2–W2C** | 5-step Undo executor: restores virtual tree, `previousCategoryOrder`, and strip indices; reopens `closedTabs` (including `wave2-close-tab`) via `chrome.tabs.create`; deletes Undo Bookmark folders | `<= 500` | `config`, `models`, `storage/*`, `bookmarks/*`, `grouping/reorderOps` |
| `src/grouping/backgroundRunner.ts` | W1–W2C | Background command router and parameter validator for all `tmto:*` runtime messages (including `tmto:reorderCategories` and `tmto:reorderSubgroup`) | `<= 440` | `config`, `models`, `storage/*`, `grouping/*`, `ai/*` |
| `src/ai/promptBuilder.ts` | W1–W2 | Four-signal redacted prompt builder (`GroupPlan` & `SplitPlan`), payload hygiene, `validateGroupPlan`, `validateSplitPlan` | `<= 500` | `config`, `models`, `utils` |
| `src/ai/geminiAdapter.ts` | W1–W2 | Live `models.list` verification + Gemini 4 REST client (`25s` timeout, `MINIMAL -> LOW` / plain-JSON HTTP 400 fallback) | `<= 500` | `config`, `models`, `ai/promptBuilder` |
| `src/ui/icons.ts` | **W2–W2C** | Custom `16px` inline SVG hover icons (`splitForkIcon`, `saveCloseRibbonIcon`, `dissolveUpIcon`, `closeXIcon`) + drag-grip, caret-tab, and UI glyphs | `<= 260` | None |
| `src/ui/favicon.ts` | **W2B** | Chrome `/_favicon/` local cache URL resolver and monochrome wireframe globe fallback (zero letter-circle avatars) | `<= 100` | None |
| `src/ui/toastTimer.ts` | **W2B** | Floating bottom snackbar `6000 ms` auto-dismiss timer with hover and keyboard-focus pause/resume | `<= 100` | None |
| `src/capture/dwellTracker.ts` | **W4** | `1500 ms` dwell timer, search-query parser, opener-chain recorder | `<= 300` | `config`, `models`, `storage`, `utils` |
| `src/capture/thumbnailer.ts` | **W4** | Global `<= 1/s` `captureVisibleTab` + `OffscreenCanvas` WebP resizer | `<= 220` | `config`, `models`, `storage` |
| `src/ai/nanoAdapter.ts` | **W4** | Chrome Built-in `LanguageModel` `availability()` probe, gesture guard, `responseConstraint` | `<= 200` | `models`, `ai/promptBuilder` |
| `src/grouping/correctionTracker.ts` | **W5** | Opt-in manual-drag diffing, `correctionLedger` upsert, 3-repeat rule graduation helper | `<= 240` | `models`, `storage`, `utils` |
| `tests/*.test.ts` | W1–W2C | Vitest suites (`envelope`, `urlUtils`, `localStore`, `activityLog`, `domainMatcher`, `promptBuilder`, `geminiAdapter`, `groupExecutor`, `virtualTree*`, `reorderOps`, `treeDragDrop`, `syncStore`, `bookmarkStore`, `undoReopen`, `favicon`, `toastTimer`) | `<= 500` ea | `src/*` |

```mermaid
flowchart LR
    Config["src/config/constants.ts"] --> Models["src/models/types.ts & treeTypes.ts"]
    Models --> Utils["src/utils/urlUtils.ts & src/storage/envelope.ts"]
    Utils --> Storage["src/storage/* (localStore, activityLog, virtualTreeStore, syncStore)"]
    Utils --> Bookmarks["src/bookmarks/bookmarkStore.ts"]
    Storage --> Grouping["src/grouping/* (domainMatcher, groupExecutor, virtualTreeOps, reorderOps, crossSourceMatcher, undoReopen)"]
    Bookmarks --> Grouping
    Models --> AI["src/ai/* (promptBuilder, geminiAdapter)"]
    AI --> Grouping
    Grouping --> Runner["src/grouping/backgroundRunner.ts"]
    Runner --> Entry["entrypoints/background.ts & entrypoints/sidepanel/* (including treeDragDrop.ts)"]
    UI["src/ui/* (icons.ts, favicon.ts, toastTimer.ts)"] --> Entry
```

---

## 3. Storage, Bookmarks & Anti-Fracturing Sync Schemas

**Unknown-Field Preservation Rule:** Every persisted JSON document carries `"schemaVersion": 1`. `src/storage/envelope.ts` retains unknown top-level and array-item properties verbatim so older clients never strip newer fields across devices.

**Secret & PII Scrubbing Rule:** Before writing to `chrome.storage.sync` or Gemini REST payloads, `src/utils/urlUtils.ts` strips URL `user:pass@` userinfo, sensitive query parameters (`access_token`, `token`, `code`, `api_key`, `key`, `sig`, `session`, `auth`), OAuth/token hash fragments, and email addresses in titles (replaced with `redacted`). `tmto:secrets` and `tmto:modelCache` remain strictly inside `chrome.storage.local` and are never written to `chrome.storage.sync`.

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

### 3.2 Chrome Bookmarks Hierarchy (`Other Bookmarks / TMTO Saved`)

`src/bookmarks/bookmarkStore.ts` stores archived Category and Subgroup tabs under Chrome's native **Other Bookmarks** root (`BOOKMARK_SAVED_ROOT_NAME = "TMTO Saved"`):

- Root folder: `Other Bookmarks / TMTO Saved`
- Category folder: `Other Bookmarks / TMTO Saved / <CategoryLabel>`
- Bundle subfolder: `Other Bookmarks / TMTO Saved / <CategoryLabel> / <BundleTitle>` (created on `Save and Close` for a Category or Subgroup; contains `SavedBookmarkItem[]` `{ bookmarkId, title, url }`).
- **Restore vs. Restore and Clear:**
  - Single-item `Restore` opens the tab in the target Category without removing the bookmark.
  - `Restore and clear` opens selected/bundle items in the target Category, automatically synthesizes a `VirtualSubgroup` named `<BundleTitle>` when restoring `>= 2` tabs, and removes the consumed bookmarks (plus empty bundle folder).

### 3.3 Anti-Fracturing `chrome.storage.sync` Layout

To prevent multi-machine overwrite collisions under Chrome's `8,192 B` `QUOTA_BYTES_PER_ITEM` and `102,400 B` `QUOTA_BYTES` limits, `src/storage/syncStore.ts` separates shared taxonomy from per-device open-tab snapshots:

- **Shared Taxonomy:**
  - Primary key: `tmto:sync:taxonomy` (stripped of `tmto:secrets`, `tmto:modelCache`, and machine-local `tmto:device` metadata; resolved by `updatedAt` / `revision`).
  - Overflow chunk keys (when serialized UTF-8 exceeds `SYNC_CHUNK_SAFE_BYTES = 7,600`): `tmto:sync:taxonomy:meta` (`{ schemaVersion: 1, chunks: number, updatedAt: string }`) + `tmto:sync:taxonomy:c0..cN`.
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
      "updatedAt": "2026-12-27T23:05:00Z"
    }
  },
  "detachedTabIds": []
}
```

- **`VirtualSubgroup.sortOrder?: number`:** Optional non-negative integer (`Number.isInteger(sortOrder) && sortOrder >= 0` enforced by `normalizeSubgroups` in `src/storage/virtualTreeStore.ts`; invalid values are dropped on normalization). `compareSubgroups(a, b)` sorts by ascending `sortOrder` (defaulting omitted values to `Number.MAX_SAFE_INTEGER`), breaking ties by `createdAt` then `title`.
- **`tmto:undoStack`** (`UndoSnapshot[]`, ring cap `UNDO_STACK_MAX = 5`):
  - Allowed `kind` values (`UndoSnapshotKind`): `"wave1-group" | "wave2-organize" | "wave2-split" | "wave2-dissolve" | "wave2-close-tab" | "wave2-close-group" | "wave2-save-close" | "wave2-move" | "wave4-split"`.
  - Fields: `kind`, `label`, `createdAt`, `tabs: UndoTabRecord[]`, `previousProvenance`, optional `previousVirtualTree: VirtualTreeState`, optional `closedTabs: ClosedTabUndoRecord[]` (for reopening closed tabs via `chrome.tabs.create` back into exact `categoryKey` / `subgroup`), optional `createdBookmarkFolderIds: string[]`, optional `createdBookmarkTitle: string`, and optional `previousCategoryOrder: string[]` (captures pre-reorder `taxonomy.categories` keys on `tmto:reorderCategories` for `restoreCategoryOrder` reversal on Undo).
- **`tmto:provenance`** — `Record<string, { assignedBy: "rule" | "ai" | "user"; assignedGroupKey: string; updatedAt: string }>` keyed by `tabId`.
- **`tmto:mutationLock`** — `{ token: string, expiresAt: number }` (`MUTATION_LOCK_TTL_MS = 30_000`) guarding `tabs` event listeners during batch strip moves.
- **`tmto:activityLog`** — `ActivityEntry[]` (`{ id, timestamp, level: "info" | "warn" | "error", message }`), FIFO capped at `ACTIVITY_LOG_MAX = 60` under `navigator.locks.request('tmto:activityLog')`.
- **`tmto:activeRun`** — `{ runId, action, status: "running" | "idle" | "error", startedAt, detail }` powering the live activity dot and in-progress UI state.
- **`tmto:looseTabWindow`** — `{ windowId: number, expiresAt: number }` (`LOOSE_TAB_GUARD_TTL_MS = 4_000`) suppressing `openerTabId` virtual-tree inheritance when a tab is created via the top-bar `+` button.
- **`tmto:stagedTabs`** *(Wave 4)* — `Record<string, StagedTab>` keyed by local `tabId` (dwell metadata, search query, opener UUID).

### 3.5 Local Durable Storage Keys (`chrome.storage.local`)

- `tmto:device` — `{ deviceId: string, deviceLabel: string, windowProfile: string | null }` (editable `deviceLabel` surfaced in Settings and `DeviceSyncSnapshot`).
- `tmto:secrets` — `{ geminiApiKey?: string, geminiModel?: string }` (strictly machine-local; never synced).
- `tmto:modelCache` — `{ verifiedAt: string, models: { id: string, displayName: string, isFastTier: boolean }[] }` (strictly machine-local; never synced).
- `tmto:preferences` — `{ freedomMode: "strict" | "balanced" | "flexible", scopeMode: "organize_ungrouped" | "clean_window" | "clean_all_windows" }`.
- `tmto:taxonomy` — authoritative local mirror of §3.1 (`TaxonomyEnvelope`), synced via §3.3.
- `tmto:correctionLedger` — `CorrectionLedgerEnvelope` (`max 100` entries; dormant in Waves 1–4, active in Wave 5).
- `tmto:syncQueue` — pending dirty flags / retry state for `chrome.storage.sync`.
- `tmto:thumbs:<thumbKey>` *(Wave 4)* — `{ dataUrl, bytes, lastAccessAt }` (`6 MB` LRU eviction cap).

### 3.6 Internal Runtime Message Protocol (`TmtoRuntimeMessage` / `BackgroundRequest`)

`src/grouping/backgroundRunner.ts` handles typed `tmto:*` messages from `entrypoints/sidepanel/` (rejecting non-extension or tab senders and validating all parameters before execution):
`tmto:organize`, `tmto:splitCategory`, `tmto:dissolveSubgroup`, `tmto:renameSubgroup`, `tmto:reorderCategories`, `tmto:reorderSubgroup`, `tmto:moveTab`, `tmto:closeTab`, `tmto:closeGroup`, `tmto:saveAndCloseGroup`, `tmto:pullTabs`, `tmto:openDeviceTabs`, `tmto:restoreBookmarkItem`, `tmto:restoreAndClearBundle`, `tmto:ungroupNativeStrip`, `tmto:openLooseTab`, `tmto:syncNow`, `tmto:undo`, `tmto:verifyModels`, `tmto:getStatus`.

**Wave 2C Reorder Message Contracts & Validation Invariants (`backgroundRunner.ts`, `reorderOps.ts`):**
- **`tmto:reorderCategories`:** `{ type: "tmto:reorderCategories", windowId: number, orderedCategoryKeys: string[] }` -> `{ moved: boolean, order: string[] }`
  - *Validation Invariants:* `windowId` must be a non-negative integer (`Number.isInteger(windowId) && windowId >= 0`); `orderedCategoryKeys` must be a non-empty array of non-empty trimmed strings with zero duplicate keys (`new Set(keys).size === keys.length`).
  - *Execution Invariants:* Acquires `tmto:mutationLock`; preserves any existing taxonomy categories omitted from `orderedCategoryKeys` at the tail via `applyCategoryKeyOrder`; returns `{ moved: false, order }` without pushing an Undo snapshot when the resulting order equals the previous order; otherwise pushes `UndoSnapshot` (`kind: "wave2-move"`, `previousCategoryOrder`), saves and best-effort syncs `tmto:taxonomy`, sorts unpinned non-protected tabs in `windowId` contiguously (`sortWindowTabsContiguously`), and schedules device sync.
- **`tmto:reorderSubgroup`:** `{ type: "tmto:reorderSubgroup", windowId: number, subgroupId: string, targetCategoryKey: string, targetIndex: number }` -> `{ moved: boolean, parentCategoryKey: string }`
  - *Validation Invariants:* `windowId` must be a non-negative integer; `subgroupId` and `targetCategoryKey` must be non-empty trimmed strings; `targetIndex` must be a non-negative integer (`Number.isInteger(targetIndex) && targetIndex >= 0`).
  - *Execution Invariants:* Acquires `tmto:mutationLock`; verifies `targetCategoryKey` exists in `tmto:taxonomy` and `subgroupId` exists in `tmto:virtualTree.windows[windowId]`; clamps `targetIndex` to `[0, siblingCount]`; returns `{ moved: false, parentCategoryKey }` when intra-category index is unchanged; on cross-category re-parenting updates `subgroup.parentCategoryKey` and all matching `win.assignments[tabId].categoryKey`; re-indexes `sortOrder` (`0..N-1`) across affected categories; pushes `UndoSnapshot` (`kind: "wave2-move"`, `previousVirtualTree`); sorts unpinned non-protected window tabs contiguously (`sortWindowTabsContiguously`); and schedules device sync.

---

## 4. Protected-Tab Filter, Virtual Tree Strip Ordering & Cross-Source Matching

0. **Protected-Tab Guard (`domainMatcher.ts`, runs first):** Exclude any tab where `(ignorePinned && tab.pinned)`, `(ignoreAudible && tab.audible)`, or `hostname` matches `protectedDomains` (exact or `*.suffix` wildcard). Protected tabs are never passed to Gemini, never moved, and never closed during `organize`, `splitCategory`, `saveAndCloseGroup`, `closeGroup`, or `closeTab` (`tmto:closeTab` also skips blank new tabs before pushing an Undo entry).
1. **Hostname & Path Normalization (`urlUtils.ts`):** Lowercase hostname, extract `subdomainHost` and secret-scrubbed `pathStem` (`<= 4` segments, `<= 80` chars, zero query/fragment/userinfo, replacing UUIDs, hex tokens, JWTs, numeric IDs `>= 4` digits, and opaque mixed IDs with `redacted`), plus registrable `eTLD+1`.
2. **Deterministic Fast-Rule Lookup & Current-Group Gravity (`domainMatcher.ts`, `groupExecutor.ts`):** Match `matchDomains` (longest suffix) and title keywords against enabled Categories. In `clean_window` / `clean_all_windows`, preserve an already-assigned Category unless directly contradicted.
3. **Contiguous Virtual-Tree Strip Ordering (`virtualTreeOps.ts`, `reorderOps.ts`, `virtualTreeStore.ts`):** Without calling `chrome.tabs.group()`, sort unpinned non-protected Chrome tabs in the window strip via `computeContiguousTabOrder` and `sortWindowTabsContiguously` into contiguous blocks: `pinned` -> loose tabs (rendered directly at top without an `Ungrouped` heading) -> enabled Categories in taxonomy order (with nested `VirtualSubgroup` tabs ordered by `compareSubgroups` via `sortOrder`, `createdAt`, `title` inside their parent Category slice).
4. **Automatic `openerTabId` Inheritance (`background.ts`):** When a new tab opens with `openerTabId`, inherit the opener tab's `categoryKey` and `subgroupId` into `tmto:virtualTree` unless `tmto:looseTabWindow` is active for that window within `LOOSE_TAB_GUARD_TTL_MS` (`4_000 ms`).
5. **Cross-Source Matching (`crossSourceMatcher.ts`):** For each Category (and live search query), collect:
   - `otherWindowTabs`: open tabs in other local Chrome windows (`Pull here` / `Pull all` via `chrome.tabs.move`)
   - `otherDeviceTabs`: entries from `tmto:sync:dev:*` excluding local `deviceId` (`Open here` / `Open selected` via `chrome.tabs.create`)
   - `savedBundles`: `Other Bookmarks / TMTO Saved / <Category>/*` bundles (`Restore` single tab vs `Restore and clear` recreating subgroup for `>= 2` tabs).
6. **Full Tab-Reopen Undo Invariant (`undoReopen.ts`, `reorderOps.ts`):** Acquire `tmto:mutationLock`, push `UndoSnapshot` (`max 5`, including `wave2-close-tab` for single-tab closes excluding blank new tabs and protected tabs), execute mutations, release lock in `finally`. On `tmto:undo`: restore `previousVirtualTree`, `previousCategoryOrder` (via `restoreCategoryOrder`), and tab indices, reopen each `closedTabs` entry via `chrome.tabs.create` back into its exact `categoryKey` and `subgroup`, and delete any `createdBookmarkFolderIds` recorded by `Save and Close`.
7. **Wave 4–5 Deferred Extensions:** Wave 4 adds `1500 ms` dwell search/opener graph edges (`dwellTracker.ts`); Wave 5 activates `correctionTracker.ts` to detect manual drags across Categories and graduate 3-repeat patterns into `matchDomains` rules.

---

## 5. Structured JSON Schema Contracts for AI Grouping

### 5.1 Four-Signal `GroupPlan` (`organize`) & `SplitPlan` (`splitCategory`)

Every eligible tab transmits four zero-scraping structural signals (`TabSignalContext`):
1. `title` (email addresses scrubbed to `redacted`; omitted when duplicating `subdomainHost` ignoring leading `www.`)
2. `subdomainHost`, `pathStem`
3. `currentGroup`, `parentOpenerGroup`
4. `stripIndex`, `leftNeighborGroup`, `leftNeighborDomain`, `rightNeighborGroup`, `rightNeighborDomain` (neighbor domains omitted when adjacent to the preceding/following prompt row in the same window)

`GroupPlan` (`mode: "group"`) uses `CompactGroupPlanSchema` (`{ groups: [{ target, tabs }] }`, `additionalProperties: false`).
`SplitPlan` (`mode: "split"`, used in **Wave 2** `Split into Intents` and **Wave 4** local/cloud splits) uses `GroupingPlanSchema`:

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

**Client-Side Post-Validators (`promptBuilder.ts`):**
- `validateGroupPlan`: normalizes `{ target, tabs }` into canonical `GroupingPlan`, enforces disjoint indices covering `0..N-1`, `title.length` in `2..36`, `purposeNote.length <= 120`, and `freedomMode` limits (`"strict"`: `0` invented groups; `"balanced"`: `<= 2` invented groups of `>= 3` tabs; `"flexible"`: invented groups of `>= 2` tabs).
- `validateSplitPlan`: caps to `<= 8` groups, enforces `categoryKey === parentCategoryKey`, guarantees a single `isStandingBase: true` group, routes unassigned indices to standing base, and normalizes subgroup titles to `2..36` chars.

### 5.2 Gemini 4 REST API Adapter (`geminiAdapter.ts`, *Wave 1–2+*)

- **Default Model:** `DEFAULT_GEMINI_MODEL = "gemini-4-helium"` (`Fastest default · Minimal thinking`), ordered `Helium -> Hydrogen -> Carbon -> Neon`.
- **Endpoint & Thinking Config:** `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` (`x-goog-api-key` header) with `generationConfig.responseMimeType: "application/json"`, `generationConfig.responseJsonSchema`, and `generationConfig.thinkingConfig: { thinkingLevel: "MINIMAL" | "LOW", includeThoughts: false }` (`"MINIMAL"` for Helium; `"LOW"` for Hydrogen/Carbon/Neon/other Gemini 4).
- **HTTP 400 Fallback State Machine (`25_000 ms` `AbortController`, max 3 attempts):**
  1. Attempt 1: initial `thinkingLevel` (`"MINIMAL"` or `"LOW"`) + `responseJsonSchema`.
  2. Attempt 2 (on HTTP `400` from `"MINIMAL"`): retry with `thinkingLevel: "LOW"` + `responseJsonSchema`.
  3. Attempt 3 (on HTTP `400` with `responseJsonSchema` attached): retry with `responseMimeType: "application/json"` and omit `responseJsonSchema`.
  - Zero retries on `401`, `403`, `429`, timeout, or network errors (immediate local-rule fallback).

### 5.3 Chrome Built-in Prompt API Adapter (`nanoAdapter.ts`, *Wave 4*)

Chrome's `LanguageModel` API is volatile and single-browser; Wave 4 gates every call behind `LanguageModel.availability(opts)` (`'available'`, `'downloadable'` / `'downloading'` requiring user gesture, or `'unavailable'` -> immediate Gemini 4 / local fallback), passes `responseConstraint: GROUPING_PLAN_SCHEMA`, and calls `session.destroy()` in `finally`.

---

## 6. Wave 1 -> Wave 2 / 2B Release Gate (`v0.1.0` -> `v0.2.0`)

- [x] **Wave 1 Baseline (`v0.1.0`, `5ee7c1b`):** Core storage envelope, URL scrubber, domain matcher, four-signal prompt builder, Gemini 4 REST adapter (`MINIMAL -> LOW` / plain-JSON fallback), `tmto:activityLog` (`<= 60`), `tmto:activeRun`, and Vitest suites.
- [ ] **Wave 2 / 2B Manifest & Background (`v0.2.0`):** Update `wxt.config.ts` (`sidePanel`, `bookmarks`, `alarms`, `favicon`, `Alt+Shift+G`, zero `<all_urls>`, zero OAuth/`identity`, zero `default_popup`), configure `openPanelOnActionClick: true`, `openerTabId` inheritance + `tmto:looseTabWindow` guard, and `tmto:syncFlush` alarm.
- [ ] **Wave 2 / 2B Storage, Bookmarks & Ops:** Implement `virtualTreeStore.ts`, `syncStore.ts` (`<= 7,600 B` UTF-8 chunks, `30s` debounce), `bookmarkStore.ts` (`TMTO Saved`), `virtualTreeOps.ts` (including `tmto:closeTab`), `crossSourceMatcher.ts`, `undoReopen.ts` (`wave2-close-tab`), `icons.ts`, `favicon.ts`, and `toastTimer.ts` with Vitest unit suites.
- [ ] **Wave 2 / 2B Left Side Panel UI:** Implement `entrypoints/sidepanel/` (`index.html`, `styles.css` with CR2023 `color-scheme: light dark`, `panelState.ts`, `treeView.ts`, `settingsView.ts`, `main.ts`) and verify `390px` / `900px` / `1440px` matrix (`0px` overflow, zero console errors).
- [ ] **Deferred Waves:** Scope `optional_host_permissions: ["<all_urls>"]`, `captureVisibleTab`, and `nanoAdapter.ts` to **Wave 4**, and `correctionTracker.ts` to **Wave 5**.

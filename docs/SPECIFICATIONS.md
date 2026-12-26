# Pillar 4 — Technical Specifications

Formal Manifest V3 contracts, WXT module budgets, Google Drive JSON schemas, deterministic fallback algorithms, and structured AI output contracts for Too Many Tabs Open (TMTO). Target implementation begins in **Wave 1**; Wave 0 ships zero runtime code.

---

## 1. Formal Manifest V3 Contract

### 1.1 Declared `permissions`

| Permission | Purpose | Justification |
| --- | --- | --- |
| `tabs` | Read `url`, `title`, `favIconUrl`, `openerTabId`, `groupId`; move/create/close tabs on Park, Split, and Reload baseline | Core requirement for `WF-01`–`WF-04` |
| `tabGroups` | Create, update title/color, query, and collapse native Chrome Tab Groups | Core requirement for color-matched Category / Purpose groups |
| `bookmarks` | Resolve paired Bookmark folders by normalized path, promote tabs (`+`), and read canonical baseline URLs | Core requirement for `WF-04` |
| `storage` | Persist opener graphs, dwell staging, undo stack, LRU thumbnail cache, and local-only BYOK key (`chrome.storage.local` + `chrome.storage.session`) | MV3 service worker durability (`10 MB` default local quota) |
| `sidePanel` | Register the on-demand 380px native Chrome Side Panel (`openPanelOnActionClick: false` or user-controlled toggle) | On-demand surface only; zero always-open memory |
| `contextMenus` | Provide right-click actions (**Split by intent**, **Park group**, **Promote to bookmarks**, **Reload baseline**) | Daily headless control while Side Panel stays closed |
| `identity` | Authenticate Google OAuth 2.0 with non-sensitive `https://www.googleapis.com/auth/drive.file` scope | Per-file Drive sync with zero vendor server |
| `activeTab` | Temporary user-gesture access for click/hotkey-triggered capture when optional `<all_urls>` is declined | Zero install warning fallback for `WF-01` |

> **Top-Level Manifest Key (Not a Permission):** `commands` is a top-level MV3 manifest key registering at most **4** `suggested_key` bindings—it is **not** placed inside `permissions`.
>
> **Deferred / Excluded Permissions:** `drive` and `drive.readonly` are **forbidden** (CASA restricted). `scripting` and content scripts are **excluded** (zero page injection). `unlimitedStorage` is deferred unless real usage proves the `6 MB` LRU thumbnail soft cap insufficient.

### 1.2 Host Permissions Tradeoff (`captureVisibleTab` & Dwell Previews)

`chrome.tabs.captureVisibleTab()` requires **either** `<all_urls>` host permission **or** a user-gesture `activeTab` grant. Because `WF-01` captures a thumbnail automatically after a 1500 ms dwell (no click gesture), three options exist:

| Strategy | Install Warning | Automatic 1500 ms Dwell Thumbnails? | CWS Review Friction | Decision |
| --- | --- | --- | --- | --- |
| **`optional_host_permissions: ["<all_urls>"]` + `activeTab`** | **None at install** (only on opt-in toggle) | **Yes, after user opts in**; title/URL/opener staging works immediately with zero host grant | Low | **Recommended Default** |
| Mandatory `host_permissions: ["<all_urls>"]` | "Read and change all your data on all websites" | Yes immediately on install | High | Rejected for default; acceptable only if strictly local unpacked build |
| `activeTab` only (zero `<all_urls>`) | None | No (only on manual icon/menu/hotkey gesture) | Lowest | Automatic fallback when user declines opt-in |

- **Additional API Host Grant:** Scope `host_permissions` tightly to `https://generativelanguage.googleapis.com/*`, `https://www.googleapis.com/drive/v3/*`, and `https://www.googleapis.com/upload/drive/v3/*` (zero wildcard proxy domains). Note: `chrome.identity` handles Google OAuth token exchange natively.

### 1.3 Hard Chrome MV3 Limits & Constants

- **Top-level `commands` (`suggested_key` max = 4):**
  1. `split-active-group` — Split active tab's group by intent
  2. `park-active-group` — Park active tab's group and close live tabs
  3. `reload-active-baseline` — Reload standing category baseline from Bookmarks
  4. `toggle-side-panel` — Toggle 380px Side Panel
- **`chrome.tabGroups.ColorEnum` (9 valid values):** `grey`, `blue`, `red`, `yellow`, `green`, `pink`, `purple`, `cyan`, `orange`. Child subgroups (`Shopping - 12V Solar Panel`) **must** inherit the parent category's exact enum color.
- **`captureVisibleTab` rate limit:** Chrome enforces `MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2` **globally per extension across all windows**. TMTO enforces a **global** token-bucket ceiling of **`<= 1 call/sec` extension-wide**, skips `chrome://`, `chrome-extension://`, `edge://`, Chrome Web Store URLs, PDF restrictions, and minimized windows, and downscales via `createImageBitmap` + `OffscreenCanvas` to **WebP (`<= 320px` wide, quality `0.62`, target `12–25 KB`)**.
- **`chrome.storage.local` budget:** `10 MB` Chrome default. Hard soft-cap **`6 MB`** for thumbnails (evict oldest unparked/closed-tab entries first via LRU), leaving `4 MB` for staging metadata, taxonomy mirror, undo snapshots, and settings.
- **OAuth Scope:** `["https://www.googleapis.com/auth/drive.file"]` strictly. Unpacked dev builds pin a consistent `manifest.key` so Workstation and Travel Laptop share one extension ID (validated in Wave 1 spike).

---

## 2. WXT Plain-TypeScript Module Budget (Zero Vue, Zero WebLLM)

Every source file targets **`<= 500 lines`** (`650L` absolute ceiling); every function stays **`<= 100 lines`**. Stack: **WXT + strict TypeScript + plain semantic HTML/CSS** (zero Vue, zero React, zero Tailwind runtime, zero WebLLM/WASM bundles).

| Path | Responsibility | Line Budget | Imports Allowed |
| --- | --- | --- | --- |
| `wxt.config.ts` | MV3 manifest, permissions, 4 `commands`, build config | `<= 120` | WXT config only |
| `entrypoints/background.ts` | Event wiring (`tabs`, `tabGroups`, `commands`, `contextMenus`, `runtime.onMessage`) | `<= 280` | `src/*` |
| `entrypoints/sidepanel/index.html` | Calm daylight semantic HTML shell (`<details>` Inspect, `popover` menus) | `<= 180` | CSS + `main.ts` |
| `entrypoints/sidepanel/main.ts` | Side Panel bootstrap & reactive chrome.storage listener | `<= 250` | `src/ui/*`, `src/storage/*`, `src/models/*` |
| `entrypoints/sidepanel/styles.css` | Native Chrome Material daylight tokens, `390/900/1440` responsive layout | `<= 380` | None |
| `entrypoints/options/index.html` & `main.ts` | Opt-in host permission toggle, BYOK Gemini key, Drive connect, taxonomy editor | `<= 320` ea | `src/storage/*`, `src/drive/*`, `src/ai/*` |
| `src/config/constants.ts` | Dwell ms (`1500`), thumbnail dims (`320px`), `6 MB` LRU cap, valid colors | `<= 100` | None |
| `src/models/types.ts` | Shared interfaces (`StagedTab`, `Taxonomy`, `ParkedGroup`, `SplitPlan`, `UndoSnapshot`) | `<= 250` | None |
| `src/storage/localStore.ts` | Typed `chrome.storage.local`/`session` wrapper + LRU thumbnail eviction | `<= 320` | `config`, `models`, `utils` |
| `src/capture/dwellTracker.ts` | 1500 ms timer, search-query parser, opener-chain recorder | `<= 300` | `config`, `models`, `storage`, `utils` |
| `src/capture/thumbnailer.ts` | Rate-limited `captureVisibleTab` + `OffscreenCanvas` WebP resizer | `<= 220` | `config`, `models`, `storage` |
| `src/grouping/domainMatcher.ts` | Deterministic eTLD+1 matcher, opener-graph connected components, offline naming | `<= 320` | `models`, `utils` |
| `src/grouping/groupExecutor.ts` | Apply `SplitPlan` via `chrome.tabs.group`/`tabGroups.update`, atomic Undo snapshot | `<= 300` | `models`, `storage`, `utils` |
| `src/ai/promptBuilder.ts` | Minimal redacted prompt builder + `SplitPlan` partition validator | `<= 260` | `models`, `utils` |
| `src/ai/nanoAdapter.ts` | Chrome Built-in `LanguageModel` availability, gesture guard, `responseConstraint` | `<= 200` | `models`, `ai/promptBuilder` |
| `src/ai/geminiAdapter.ts` | Single-batch Gemini Flash REST client (timeout, zero 429 retry loop) | `<= 240` | `models`, `ai/promptBuilder` |
| `src/drive/driveAuth.ts` | `chrome.identity` OAuth token helper (`drive.file` only) | `<= 180` | `config` |
| `src/drive/driveClient.ts` | `TMTO/` folder ensure, per-file upload/download, `version`/`headRevisionId` index merge | `<= 380` | `models`, `drive/driveAuth` |
| `src/bookmarks/baselineSync.ts` | Normalized path resolver, bookmark-plus promote, reload baseline | `<= 280` | `models`, `storage`, `utils` |
| `src/ui/renderPanel.ts` | Pure DOM rendering for `WF-01`–`WF-04`, empty/unviewed/error/undo, Inspect drawer | `<= 420` | `models`, `utils` |
| `src/utils/urlUtils.ts` | Canonical hostname/eTLD+1 normalization, query-secret stripping, search query extraction | `<= 180` | None |
| `tests/*.test.ts` | Vitest unit tests covering `domainMatcher`, `promptBuilder`, `localStore`, `driveClient` | `<= 400` ea | `src/*` |

**Dependency DAG rule:** Zero circular imports (`utils` / `config` / `models` are leaf layers).

---

## 3. Google Drive Per-File Layout & JSON Schemas

All files live inside a user-owned Google Drive folder named `TMTO/`. Ephemeral integer IDs (`tabId`, `windowId`, `groupId`, raw `bookmarkFolderId`) and the user's Gemini API key are **strictly forbidden** in Drive JSON. Before uploading any parked `url`, strip sensitive query parameters (`access_token`, `token`, `code`, `api_key`, `key`, `sig`, `session`, `auth`) via `urlUtils.ts` (and warn inline when any parameter was redacted).

- `TMTO/tmto-taxonomy.json` — Standing categories, colors, bookmark folder paths, domain rules
- `TMTO/tmto-index.json` — Lightweight index of parked groups (`< 50 KB`, optimistic `revision` merged via Drive `version`/`headRevisionId` refetch-and-merge; Drive v3 does not enforce HTTP `If-Match`)
- `TMTO/tmto-park-<groupUuid>.json` — One immutable/versioned file per parked group (`tabs[]` + purpose note)
- `TMTO/tmto-thumb-<sha256>.webp` — Optional detached thumbnails whenever total inline previews exceed `250 KB`

### 3.1 `tmto-taxonomy.json`

```json
{
  "schemaVersion": 1,
  "revision": 3,
  "updatedAt": "2026-12-26T22:00:00Z",
  "originDeviceId": "ws-linux-a1b2c3",
  "categories": [
    {
      "categoryKey": "shopping",
      "label": "Shopping",
      "color": "blue",
      "bookmarkFolderPath": "Bookmarks bar/TMTO/Shopping",
      "matchDomains": ["amazon.com", "bhphotovideo.com", "rtings.com"],
      "keywords": ["buy", "price", "review", "oled", "solar"]
    },
    {
      "categoryKey": "home-lab",
      "label": "Home Lab",
      "color": "green",
      "bookmarkFolderPath": "Bookmarks bar/TMTO/Home Lab",
      "matchDomains": ["github.com", "ui.com"],
      "keywords": ["docker", "vlan", "ups", "nas"]
    }
  ]
}
```

### 3.2 `tmto-index.json`

```json
{
  "schemaVersion": 1,
  "revision": 7,
  "updatedAt": "2026-12-26T22:15:00Z",
  "originDeviceId": "ws-linux-a1b2c3",
  "parkedGroups": [
    {
      "groupUuid": "9d4e2c10-6f3b-4c8d-91f2-18f7e40a5b21",
      "fileId": "1A2b3C4d5E6f_drive_file_id",
      "parentCategoryKey": "shopping",
      "title": "Shopping - 12V Solar Panel",
      "color": "blue",
      "purposeNote": "Comparing 10W vs 20W trailcam kits with LiFePO4 controller",
      "tabCount": 6,
      "previewThumbRefs": ["tmto-thumb-a1b2c3.webp"],
      "parkedAt": "2026-12-26T22:14:52Z",
      "restoredAt": null,
      "originDeviceLabel": "Workstation"
    }
  ],
  "tombstones": [
    {
      "groupUuid": "00000000-0000-4000-8000-000000000099",
      "deletedAt": "2026-12-25T19:00:00Z",
      "originDeviceId": "ws-linux-a1b2c3"
    }
  ]
}
```

### 3.3 `tmto-park-<groupUuid>.json`

```json
{
  "schemaVersion": 1,
  "groupUuid": "9d4e2c10-6f3b-4c8d-91f2-18f7e40a5b21",
  "parentCategoryKey": "shopping",
  "title": "Shopping - 12V Solar Panel",
  "color": "blue",
  "purposeNote": "Comparing 10W vs 20W trailcam kits with LiFePO4 controller",
  "originDeviceId": "ws-linux-a1b2c3",
  "originDeviceLabel": "Workstation",
  "parkedAt": "2026-12-26T22:14:52Z",
  "tabs": [
    {
      "tabUuid": "f1a2b3c4-0001-4000-8000-000000000001",
      "url": "https://example.com/12v-solar-panel-kit",
      "title": "12V 20W Trailcam Solar Panel Kit",
      "searchQuery": "12v trailcam solar panel kit",
      "openerTabUuid": null,
      "dwellMs": 4200,
      "viewed": true,
      "thumbInline": "data:image/webp;base64,...",
      "thumbRef": null
    }
  ]
}
```

*Thumbnail embedding cap:* `thumbInline` is allowed only when **each** thumbnail is `<= 25 KB` encoded **and** total inline previews inside the group stay `<= 250 KB`; otherwise offload previews to `thumbRef: "tmto-thumb-<sha256>.webp"` inside `TMTO/`. Hard ceiling for any parked group JSON payload: **`500 KB`**.

### 3.4 Local-Only Extension Storage Keys (`chrome.storage.local`)

- `tmto:device` — `{ deviceId, deviceLabel }`
- `tmto:secrets` — `{ geminiApiKey?: string, geminiModel?: string }` (**never uploaded to Drive**)
- `tmto:stagedTabs` — `Record<string, StagedTab>` keyed by local `tabId` (with `tabUuid`, `openerTabUuid`, `searchQuery`, `dwellMs`, `viewed`, `thumbKey`)
- `tmto:thumbs:<thumbKey>` — `{ dataUrl, bytes, lastAccessAt }` (governed by `6 MB` LRU eviction)
- `tmto:undoStack` — bounded ring buffer (max 5 `UndoSnapshot` records storing previous `{ windowId, tabId, index, groupId, title, color, collapsed }[]`)
- `tmto:syncQueue` — pending offline-parked `groupUuid[]` awaiting Drive connectivity

---

## 4. Deterministic Domain Matcher & Opener-Graph Algorithm

Used directly whenever AI is offline, quota-exhausted, unconfigured, or returns invalid output (**Rung 3**).

1. **Normalize Hostname:** Lowercase hostname, strip leading `www.` / `m.`, extract registrable domain (`eTLD+1` via curated compact multi-part suffix list such as `.co.uk`, `.com.au`, defaulting to last 2 labels).
2. **Standing Category Lookup:** For ungrouped or unassigned tabs, check exact/suffix match against `taxonomy.categories[].matchDomains`. Tie-break by longest matching suffix, then keyword hit count inside normalized page title.
3. **Build Undirected Opener & Search Graph:**
   - Edge `(u, v)` if `v.openerTabUuid === u.tabUuid` (parent-child click chain).
   - Edge `(u, v)` if both share an identical normalized `searchQuery` (non-empty, >= 2 tokens).
   - Restrict edges to tabs inside the **single group being split** (never drag tabs from unrelated groups).
4. **Extract Connected Components:** BFS/DFS produces clusters `C_1, C_2, ...`.
5. **Merge Singletons & Baseline Tabs:**
   - Any tab whose canonical URL matches the paired Bookmark folder stays in the **standing base** group (`isStandingBase: true`, title = parent `label`).
   - Clusters of size `1` with no search query stay in the standing base group unless their domain uniquely matches a different standing category.
6. **Deterministic Cluster Naming:**
   - If cluster shares a `searchQuery`: `<ParentLabel> - <TitleCased Top 3–4 Query Terms>` (max **36 chars** total, truncated cleanly at word boundary).
   - Else if >= 70% of tabs share one domain: `<ParentLabel> - <Capitalized Domain Stem>` (max **36 chars** total).
   - Else: keep in standing base group (prefer zero noisy fragments).
7. **Atomic Apply & Undo Invariant:** Snapshot exact pre-split group assignments (`windowId`, `tabId`, `index`, `groupId`, `title`, `color`, `collapsed`) **before** calling `chrome.tabs.group()`; never call `chrome.tabs.remove()`; apply parent color to every child subgroup.

---

## 5. Structured JSON Schema Contracts for AI Grouping

### 5.1 Canonical `SplitPlan` JSON Schema

Input payload sent to either Rung 1 or Rung 2 is redacted strictly to:

```json
{
  "parentCategoryKey": "shopping",
  "parentLabel": "Shopping",
  "tabs": [
    { "i": 0, "domain": "amazon.com", "title": "12V 20W Solar Panel Kit", "searchQuery": "12v trailcam solar panel kit", "opener": null, "isBaseline": false },
    { "i": 1, "domain": "rtings.com", "title": "Best 27-inch OLED Monitors", "searchQuery": "27in oled monitor review", "opener": null, "isBaseline": false }
  ]
}
```

Output schema (`SplitPlanSchema`, Draft-07 subset):

```json
{
  "type": "object",
  "properties": {
    "groups": {
      "type": "array",
      "minItems": 1,
      "maxItems": 8,
      "items": {
        "type": "object",
        "properties": {
          "title": { "type": "string" },
          "isStandingBase": { "type": "boolean" },
          "purposeNote": { "type": "string" },
          "tabIndices": {
            "type": "array",
            "minItems": 1,
            "items": { "type": "integer", "minimum": 0 }
          }
        },
        "required": ["title", "isStandingBase", "purposeNote", "tabIndices"],
        "additionalProperties": false
      }
    }
  },
  "required": ["groups"],
  "additionalProperties": false
}
```

**Client-side post-validator (mandatory on both Rung 1 and Rung 2):**
- Enforce disjoint `tabIndices` covering `0..N-1`: drop duplicate/out-of-range indices, drop any group left empty after filtering, and guarantee **exactly one** `isStandingBase: true` group (keep the first if multiple, or synthesize one titled `<ParentLabel>` if zero). Any unassigned input index falls back into that standing base group.
- Prefix child group titles with `<ParentLabel> - ` if omitted and `isStandingBase === false`, **then** truncate/validate final `title.length` in `2..36` chars and `purposeNote.length <= 120` chars (API servers ignore string-length constraints in some schemas).

### 5.2 Chrome Built-in Prompt API Adapter (`nanoAdapter.ts`)

> **Volatile-Feature Notice:** Chrome's `LanguageModel` API is single-browser and volatile. Modern Web Guidance gates its `language-model` guide pending explicit opt-in (`npx modern-web-guidance@latest set-allow-volatile-features`). Wave 1 must feature-detect every call and keep Rung 2/3 intact.

- Pass identical `expectedInputs` / `expectedOutputs` options to `LanguageModel.availability(opts)` and `LanguageModel.create(opts)`.
- Handle all 4 states: `'available'` (proceed immediately), `'downloadable'` / `'downloading'` (never call `create()` without a user gesture, preventing `NotAllowedError`), `'unavailable'` (skip straight to Rung 2).
- Call `session.prompt(promptText, { responseConstraint: SPLIT_PLAN_SCHEMA })`.
- Always call `session.destroy()` inside `finally`.

### 5.3 Gemini Flash REST API Adapter (`geminiAdapter.ts`)

- **Default model:** `gemini-3.8-flash` (user-overridable in Options; verified stable September 2026 in Gemini API docs).
- **HTTP Guardrails:** `AbortController` `8000 ms` timeout, zero auto-retries on `429` / `401` / `403` / offline (drop straight to Rung 3 with calm inline notice).
- **Structured Output Contract (Interactions API — Modern Primary):**
  - Configure top-level polymorphic `response_format` with `{ "type": "text", "mime_type": "application/json", "schema": SPLIT_PLAN_SCHEMA }`.
  - Per the Gemini Interactions OpenAPI schema, `minLength`, `maxLength`, `minProperties`, `maxProperties`, and `uniqueItems` are ignored server-side—enforce them in `promptBuilder.ts`.
- **Classic `generateContent` Compatibility Alternative (if targeting v1beta classic endpoint):**
  - `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent` (API key passed via `x-goog-api-key` header, never logged) with:
    - `generationConfig.responseMimeType: "application/json"`
    - `generationConfig.responseJsonSchema: SPLIT_PLAN_SCHEMA` (omit `responseSchema` when setting `responseJsonSchema`; validate `additionalProperties: false` compatibility in the Wave 1 spike for both `LanguageModel` and `generateContent`).

---

## 6. Wave 1 Readiness Gate

- [ ] Run Wave 1 cross-machine `drive.file` OAuth spike (pinned `manifest.key` on workstation + laptop).
- [ ] Run Linux desktop Wayland `captureVisibleTab` latency & PDF-tab handling spike.
- [ ] Scaffold `wxt.config.ts`, `package.json`, `tsconfig.json` (zero Vue, zero WebLLM).
- [ ] Implement `src/utils/urlUtils.ts`, `src/grouping/domainMatcher.ts`, `src/ai/promptBuilder.ts` with Vitest tests first.
- [ ] Verify `390px` / `900px` / `1440px` Side Panel matrix per `docs/WORKFLOWS.md` §5 before any release.

# Pillar 4 — Technical Specifications

Formal Manifest V3 contracts, wave-tagged WXT module budgets, Day-One forward-compatible JSON schemas, deterministic fallback algorithms, and structured AI output contracts for Too Many Tabs Open (TMTO). Wave 0B ships zero runtime code; implementation starts with **Wave 1 (`WF-05`)**.

---

## 1. Formal Manifest V3 Contract (Progressive by Wave)

### 1.1 Declared `permissions`

| Permission | Wave Added | Purpose | Justification |
| --- | --- | --- | --- |
| `tabs` | **W1** | Read `url`, `title`, `favIconUrl`, `pinned`, `audible`, `openerTabId`, `groupId`; move/create/close tabs | Core for `WF-05`–`WF-06` |
| `tabGroups` | **W1** | Create, update title/color, query, and collapse native Chrome Tab Groups | Color-matched Category / Purpose groups |
| `storage` | **W1** | Persist taxonomy, local BYOK key, protected-tab policy, LRU thumbnails, provenance, correction ledger, 5-step Undo ring | MV3 service worker durability (`10 MB` default local quota) |
| `activeTab` | **W1** | Temporary user-gesture access when optional `<all_urls>` is declined | Zero install warning fallback |
| `bookmarks` | **W2** | Resolve paired Bookmark folders by normalized path, promote tabs (`+`), and read canonical baseline URLs | Core for `WF-04` |
| `identity` | **W2** | Authenticate Google OAuth 2.0 with non-sensitive `https://www.googleapis.com/auth/drive.file` scope | Per-file Drive sync with zero vendor server |
| `sidePanel` | **W3** | Register on-demand 380px native Chrome Side Panel (`openPanelOnActionClick: false`) | On-demand surface only; zero always-open memory |
| `contextMenus` | **W3** | Right-click actions (**Split by intent**, **Park group**, **Promote**, **Reload baseline**) | Headless control while Side Panel stays closed |

> **Top-Level Manifest Key (Not a Permission):** `commands` is a top-level MV3 manifest key registering at most **4** `suggested_key` bindings (added in **Wave 3**)—it is **not** placed inside `permissions`.
>
> **Excluded / Deferred Permissions:** `drive` and `drive.readonly` are **forbidden** (CASA restricted). `scripting` and content scripts are **excluded** (zero page injection). `unlimitedStorage` is deferred unless real usage exceeds the `6 MB` LRU thumbnail soft cap.

### 1.2 Host Permissions Tradeoff (`captureVisibleTab` & Dwell Previews)

| Strategy | Install Warning | Automatic 1500 ms Dwell Thumbnails *(W4)*? | CWS Review Friction | Decision |
| --- | --- | --- | --- | --- |
| **`optional_host_permissions: ["<all_urls>"]` + `activeTab`** | **None at install** (opt-in toggle in W4) | **Yes, after user opts in**; title/URL/opener staging works with zero host grant | Low | **Recommended Default** |
| Mandatory `host_permissions: ["<all_urls>"]` | "Read and change all your data on all websites" | Yes immediately on install | High | Rejected for default; local unpacked dev only |
| `activeTab` only (zero `<all_urls>`) | None | No (click/hotkey gesture only) | Lowest | Automatic fallback when user declines opt-in |

- **API Host Grants (tightly scoped):**
  - **Wave 1+:** `https://generativelanguage.googleapis.com/*`
  - **Wave 2+:** `https://www.googleapis.com/drive/v3/*`, `https://www.googleapis.com/upload/drive/v3/*` *(note: `chrome.identity` handles Google OAuth token exchange natively)*.

### 1.3 Hard Chrome MV3 Limits & Constants

- **Top-level `commands` (`suggested_key` max = 4, Wave 3+):** `split-active-group`, `park-active-group`, `reload-active-baseline`, `toggle-side-panel`.
- **`chrome.tabGroups.ColorEnum` (9 valid values):** `grey`, `blue`, `red`, `yellow`, `green`, `pink`, `purple`, `cyan`, `orange`. Child subgroups (`Shopping - 12V Solar Panel`) **must** inherit their parent category's exact enum color.
- **`captureVisibleTab` rate limit *(W4)*:** `MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2` **globally per extension across all windows**. Enforce a **global** token-bucket ceiling of **`<= 1 call/sec` extension-wide**, skip `chrome://`, `chrome-extension://`, `edge://`, Chrome Web Store, PDF restrictions, and minimized windows, and downscale via `createImageBitmap` + `OffscreenCanvas` to **WebP (`<= 320px` wide, quality `0.62`, target `12–25 KB`)**.
- **`chrome.storage.local` budget:** `10 MB` Chrome default. Hard soft-cap **`6 MB`** for thumbnails (LRU eviction oldest unparked/closed first), leaving `4 MB` for taxonomy, correction ledger, settings, and offline sync queue.
- **OAuth Scope & Manifest Key *(W2+)*:** Configure top-level `oauth2` (`client_id`, `scopes: ["https://www.googleapis.com/auth/drive.file"]`) alongside a pinned `manifest.key` so Workstation and Travel Laptop unpacked builds share one extension ID for `chrome.identity.getAuthToken()` (validated in Wave 2 spike).
- **Wave 1 Model Dropdown Defaults:** Default `gemini-3.8-flash` with verified selectable IDs (`gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash`) plus optional custom model input.

---

## 2. WXT Plain-TypeScript Module Budget (Zero Vue, Zero WebLLM)

Every source file targets **`<= 500 lines`** (`650L` hard ceiling); every function stays **`<= 100 lines`**. Stack: **WXT + strict TypeScript + plain semantic HTML/CSS** (zero Vue, zero React, zero Tailwind runtime, zero WebLLM/WASM).

| Path | Wave | Responsibility | Budget | Imports Allowed |
| --- | --- | --- | --- | --- |
| `wxt.config.ts` | W1+ | Progressive MV3 manifest, permissions, W2 pinned `key` + `oauth2`, W3 `commands` | `<= 140` | WXT config only |
| `entrypoints/background.ts` | W1+ | Event wiring (`tabs`, `tabGroups`, W3 `commands`/`contextMenus`, W5 drag listener) | `<= 320` | `src/*` |
| `entrypoints/popup/index.html` & `main.ts` | **W1** | Compact `360–390px` dropdown MVP (`WF-05`): key, model, categories, Group/Undo | `<= 320` ea | `src/ui/*`, `src/storage/*`, `src/ai/*`, `src/grouping/*` |
| `entrypoints/popup/styles.css` | **W1** | Calm daylight Material tokens, labeled forms, readable disabled reasons | `<= 260` | None |
| `entrypoints/options/index.html` & `main.ts` | W2+ | Drive connect, Bookmark paths, protected domains, W4 host opt-in, W5 ledger | `<= 360` ea | `src/storage/*`, `src/drive/*`, `src/ai/*` |
| `entrypoints/sidepanel/index.html`, `main.ts`, `styles.css` | W3+ | On-demand 380px panel (`<details>` Inspect, `popover` menus, `390/900/1440`) | `<= 380` ea | `src/ui/*`, `src/storage/*`, `src/models/*` |
| `src/config/constants.ts` | **W1** | Preloaded starter categories, protected-tab defaults, dwell ms, LRU cap, colors | `<= 160` | None |
| `src/models/types.ts` | **W1** | Day-One interfaces (`Taxonomy`, `ProvenanceEntry`, `CorrectionEntry`, `UndoSnapshot`, `ProtectedConfig`, `ParkedGroup`, `GroupPlan`, `SplitPlan`) | `<= 320` | None |
| `src/utils/urlUtils.ts` | **W1** | eTLD+1 normalization, query/fragment/userinfo secret stripping, protected-domain matcher, search parser | `<= 220` | None |
| `src/storage/envelope.ts` | **W1** | `schemaVersion: 1` serializer preserving unknown fields on read-modify-write | `<= 140` | `models` |
| `src/storage/localStore.ts` | **W1** | Typed `chrome.storage.local`/`session` store, provenance map, 5-step Undo ring, correction ledger, LRU eviction | `<= 380` | `config`, `models`, `envelope`, `utils` |
| `src/grouping/domainMatcher.ts` | **W1** | Fast-rule domain matcher, W4 opener-graph components, offline cluster naming | `<= 340` | `models`, `utils` |
| `src/grouping/groupExecutor.ts` | **W1** | Protected-tab filter (never move or close), atomic apply (`chrome.tabs.group`), provenance tagging, 5-step Undo restore | `<= 340` | `models`, `storage`, `utils` |
| `src/ai/promptBuilder.ts` | **W1** | Minimal redacted prompt builder (with descriptions, `excludeHints`, W5 corrections) + `GroupPlan`/`SplitPlan` validators | `<= 320` | `models`, `utils` |
| `src/ai/geminiAdapter.ts` | **W1** | Single-batch Gemini Flash REST client (`8s` timeout, zero 429 retry loop) | `<= 240` | `models`, `ai/promptBuilder` |
| `src/drive/driveAuth.ts` | W2 | `chrome.identity` OAuth helper (`drive.file` only) | `<= 180` | `config` |
| `src/drive/driveClient.ts` | W2 | `TMTO/` folder ensure, per-file upload/download, `version`/`headRevisionId` merge | `<= 380` | `models`, `envelope`, `drive/driveAuth` |
| `src/bookmarks/baselineSync.ts` | W2 | Normalized path resolver, bookmark-plus promote, protected-tab-safe reload baseline | `<= 280` | `models`, `storage`, `utils` |
| `src/capture/dwellTracker.ts` | W4 | 1500 ms timer, search-query parser, opener-chain recorder | `<= 300` | `config`, `models`, `storage`, `utils` |
| `src/capture/thumbnailer.ts` | W4 | Global `<= 1/s` `captureVisibleTab` + `OffscreenCanvas` WebP resizer | `<= 220` | `config`, `models`, `storage` |
| `src/ai/nanoAdapter.ts` | W4 | Chrome Built-in `LanguageModel` availability, gesture guard, `responseConstraint` | `<= 200` | `models`, `ai/promptBuilder` |
| `src/grouping/correctionTracker.ts` | W5 | Manual-drag provenance diffing, ledger upsert, 3-repeat rule graduation helper | `<= 240` | `models`, `storage`, `utils` |
| `src/ui/renderPanel.ts` | W3+ | Pure DOM rendering for `WF-01`–`WF-06`, empty/unviewed/error/undo, Inspect drawer | `<= 440` | `models`, `utils` |
| `tests/*.test.ts` | W1+ | Vitest unit suites (`envelope`, `domainMatcher`, `promptBuilder`, `groupExecutor`, `correctionTracker`, `driveClient`) | `<= 400` ea | `src/*` |

**Dependency DAG rule:** Zero circular imports (`config`, `models`, `utils` are leaf layers).

---

## 3. Storage & Google Drive JSON Schemas (Day-One Hooks)

**Unknown-Field Preservation Rule (All Envelopes):** Every persisted JSON document carries `"schemaVersion": 1`. When reading and re-saving any document, `src/storage/envelope.ts` retains unknown top-level and array-item properties verbatim (passing them through via `Record<string, unknown>` extras) so older clients never strip newer fields across Workstation and Travel Laptop.

**Forbidden in Google Drive JSON:** Ephemeral integer IDs (`tabId`, `windowId`, `groupId`, raw `bookmarkFolderId`), machine-local `windowProfile` defaults, and the user's Gemini API key. Before uploading any parked `url`, `urlUtils.ts` strips URL `user:pass@` userinfo, sensitive query parameters (`access_token`, `token`, `code`, `api_key`, `key`, `sig`, `session`, `auth`), and OAuth/token hash fragments (`#access_token=`, `#id_token=`, `#token=`)—surfacing an inline redaction notice when modified.

- `TMTO/tmto-taxonomy.json` *(W2+)* — Standing categories, descriptions, `excludeHints`, domain fast-rules, protected-tab defaults
- `TMTO/tmto-corrections.json` *(W5 sync, Day-One schema)* — Capped append-only correction ledger (`max 100` entries)
- `TMTO/tmto-index.json` *(W3+)* — Lightweight index of parked groups (`< 50 KB`, optimistic `version`/`headRevisionId` merge)
- `TMTO/tmto-park-<groupUuid>.json` *(W3+)* — Immutable/versioned per-group parked snapshot (`<= 500 KB` hard JSON cap)
- `TMTO/tmto-thumb-<sha256>.webp` *(W4+)* — Detached thumbnails when total inline previews exceed `250 KB`

### 3.1 `tmto-taxonomy.json` (Category Descriptions & Exclude Hints)

```json
{
  "schemaVersion": 1,
  "revision": 3,
  "updatedAt": "2026-12-26T22:00:00Z",
  "originDeviceId": "ws-linux-a1b2c3",
  "protectedTabs": {
    "ignorePinned": true,
    "ignoreAudible": true,
    "protectedDomains": ["router.lan", "ha-dev.lan", "*.internal"]
  },
  "categories": [
    {
      "categoryKey": "shopping",
      "label": "Shopping",
      "description": "Product pages, price comparisons, reviews, and active purchase research.",
      "excludeHints": ["Monthly utility bills", "Order tax receipts"],
      "color": "blue",
      "bookmarkFolderPath": "Bookmarks bar/TMTO/Shopping",
      "matchDomains": ["amazon.com", "bhphotovideo.com", "rtings.com"],
      "keywords": ["buy", "price", "review", "oled", "solar"],
      "lastActiveAt": "2026-12-26T21:45:00Z"
    },
    {
      "categoryKey": "home-lab",
      "label": "Home Lab",
      "description": "Self-hosted servers, networking gear, containers, backups, and automation dashboards.",
      "excludeHints": ["Cloud hosting invoices and billing portals"],
      "color": "green",
      "bookmarkFolderPath": "Bookmarks bar/TMTO/Home Lab",
      "matchDomains": ["github.com", "ui.com"],
      "keywords": ["docker", "vlan", "ups", "nas"],
      "lastActiveAt": "2026-12-26T21:10:00Z"
    }
  ]
}
```

*Preloaded Wave 1 starter categories:* `Shopping`, `Home Lab`, `Research`, `Work`, `Finance`, `Travel`, `Reference`—each seeded with a `description`, optional `excludeHints`, and Chrome `color` enum.

### 3.2 `correctionLedger` Schema (`tmto:correctionLedger` local / `TMTO/tmto-corrections.json` Drive)

Capped append-only ring buffer (`max 100` entries; evicts oldest non-graduated entries first). Dormant in Waves 1–4; active in Wave 5 (`WF-06`).

```json
{
  "schemaVersion": 1,
  "revision": 1,
  "updatedAt": "2026-12-26T23:00:00Z",
  "originDeviceId": "ws-linux-a1b2c3",
  "correctionLedger": [
    {
      "domain": "billing.cloudprovider.example",
      "pathPrefix": "/invoices",
      "titleTokens": ["invoice", "monthly", "balance"],
      "openerQuery": "cloud server billing",
      "fromCategoryKey": "home-lab",
      "toCategoryKey": "finance",
      "count": 3,
      "lastSeenAt": "2026-12-26T22:58:10Z",
      "graduatedToRule": false
    }
  ]
}
```

### 3.3 `tmto-index.json` & `tmto-park-<groupUuid>.json` *(W3+)*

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
      "windowProfile": "workstation",
      "lastActiveAt": "2026-12-26T22:14:40Z",
      "parkedAt": "2026-12-26T22:14:52Z",
      "restoredAt": null,
      "originDeviceLabel": "Workstation"
    }
  ],
  "tombstones": [
    { "groupUuid": "00000000-0000-4000-8000-000000000099", "deletedAt": "2026-12-25T19:00:00Z", "originDeviceId": "ws-linux-a1b2c3" }
  ]
}
```

Parked group file (`tmto-park-<groupUuid>.json`):

```json
{
  "schemaVersion": 1,
  "groupUuid": "9d4e2c10-6f3b-4c8d-91f2-18f7e40a5b21",
  "parentCategoryKey": "shopping",
  "title": "Shopping - 12V Solar Panel",
  "color": "blue",
  "purposeNote": "Comparing 10W vs 20W trailcam kits with LiFePO4 controller",
  "windowProfile": "workstation",
  "lastActiveAt": "2026-12-26T22:14:40Z",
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

*Thumbnail embedding cap:* `thumbInline` allowed only when **each** thumbnail is `<= 25 KB` encoded **and** total inline previews inside the group stay `<= 250 KB`; otherwise offload to `thumbRef: "tmto-thumb-<sha256>.webp"` inside `TMTO/`.

### 3.4 Session Storage Keys (`chrome.storage.session` — Ephemeral Machine-Local)

- **`tmto:provenance`** — `Record<string, { assignedBy: "rule" | "ai" | "user"; assignedGroupKey: string; updatedAt: string }>` keyed by local `tabId`. Written on every extension group move so Wave 5 distinguishes genuine manual user drags from extension or Undo moves.
- **`tmto:undoStack`** — **5-step ring buffer** (`max 5` snapshots) supporting both Wave 1 category grouping Undo and Wave 4 intent-split Undo:

```json
{
  "kind": "wave1-group",
  "createdAt": "2026-12-26T22:20:00Z",
  "tabs": [
    { "windowId": 42, "tabId": 108, "index": 3, "groupId": -1, "title": null, "color": null, "collapsed": false }
  ],
  "previousProvenance": {}
}
```

*(Allowed `kind` values: `"wave1-group"` | `"wave4-split"`. Stored in `chrome.storage.session` because integer `tabId`/`windowId`/`groupId` expire naturally on full browser restart.)*

- **`tmto:stagedTabs`** *(W4)* — `Record<string, StagedTab>` keyed by local `tabId` (stored in `chrome.storage.session` so recycled `tabId`s after browser restart never inherit stale context; orphaned local thumbnails prune against active `tabUuid` and parked refs on `runtime.onStartup`).
- **`tmto:mutationLock`** — short-lived boolean/token guarding `tabs.onUpdated` listeners while `groupExecutor.ts` applies or undoes moves.

### 3.5 Local Durable Storage Keys (`chrome.storage.local`)

- `tmto:device` — `{ deviceId, deviceLabel, windowProfile: string | null }` (machine-local only; stamped as origin metadata onto immutable `tmto-park-*.json` snapshots, never synced inside shared `tmto-taxonomy.json`)
- `tmto:secrets` — `{ geminiApiKey?: string, geminiModel?: string }` (**never uploaded to Drive**)
- `tmto:taxonomy` — single authoritative local mirror of §3.1 `tmto-taxonomy.json` (including `protectedTabs`: `{ ignorePinned, ignoreAudible, protectedDomains }`; source of truth in W1, synced in W2+)
- `tmto:correctionLedger` — local mirror of §3.2 (dormant in W1–W4, active in W5)
- `tmto:thumbs:<thumbKey>` *(W4)* — `{ dataUrl, bytes, lastAccessAt }` (`6 MB` LRU eviction)
- `tmto:syncQueue` *(W2+)* — pending offline-parked `groupUuid[]` / dirty taxonomy flag

---

## 4. Protected-Tab Filter, Domain Matcher & Opener-Graph Algorithm

0. **Protected-Tab Guard *(W1+, runs first)*:** Exclude any tab where `(ignorePinned && tab.pinned)`, `(ignoreAudible && tab.audible)`, or `hostname` matches `protectedDomains` (exact or `*.suffix` wildcard; users add muted video-call domains here since `tab.audible` only reflects active sound). Protected tabs are **never passed to AI, never moved, and never closed** during Group Tabs (`WF-05`), Split by intent (`WF-02`), Park (`WF-03`), or Reload baseline (`WF-04`).
1. **Normalize Hostname:** Lowercase hostname, strip leading `www.` / `m.`, extract registrable domain (`eTLD+1` via compact multi-part suffix list, defaulting to last 2 labels).
2. **Standing Category Lookup *(W1 fast-rules + W4 offline fallback)*:** Match exact/suffix against `taxonomy.categories[].matchDomains` (including Wave 5 graduated rules). Tie-break by longest suffix, then keyword hits inside normalized title.
3. **Opener & Search Graph *(W4)*:** Edge `(u, v)` if `v.openerTabUuid === u.tabUuid` or both share normalized `searchQuery` (`>= 2` tokens) within the **single group being split**.
4. **Connected Components & Singleton Merge *(W4)*:** BFS/DFS clusters; baseline Bookmark URLs and singletons with no search query stay in the standing base (`isStandingBase: true`).
5. **Deterministic Cluster Naming:** Shared `searchQuery` -> `<ParentLabel> - <TitleCased Top 3–4 Query Terms>`; else `>= 70%` shared domain -> `<ParentLabel> - <Capitalized Domain Stem>`. Hard max **36 chars** (word-boundary truncated).
6. **Atomic Apply & Undo Invariant:** Acquire `tmto:mutationLock`, push pre-split/pre-group state to `tmto:undoStack` (cap 5), never call `chrome.tabs.remove()`, write `tmto:provenance`, apply parent color to child subgroups, release lock in `finally`.

---

## 5. Structured JSON Schema Contracts for AI Grouping

### 5.1 Canonical `GroupPlan` (*W1 Multi-Category `WF-05`*) & `SplitPlan` (*W4 Single-Parent `WF-02`*)

Input payload (redacted — zero full query strings, cookies, HTML, or screenshots) includes category `description`, optional `excludeHints`, up to 10 recent `correctionLedger` examples *(W5)*, and eligible tab rows:

```json
{
  "mode": "group",
  "parentCategoryKey": null,
  "categories": [
    { "categoryKey": "shopping", "label": "Shopping", "description": "Product research and price comparisons.", "excludeHints": ["Monthly bills"] },
    { "categoryKey": "home-lab", "label": "Home Lab", "description": "Servers, networking, and automation.", "excludeHints": ["Cloud hosting invoices"] }
  ],
  "recentCorrections": [],
  "tabs": [
    { "i": 0, "domain": "amazon.com", "title": "12V 20W Solar Panel Kit", "searchQuery": "12v trailcam solar panel kit", "opener": null, "isBaseline": false }
  ]
}
```

*(For Wave 4 `mode: "split"`, `parentCategoryKey` is set to the single crowded group being split, e.g. `"shopping"`.)*

Shared output schema (`GroupingPlanSchema`, Draft-07 subset):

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

**Client-side post-validator (mandatory on Rung 1 & Rung 2):**
- Enforce disjoint `tabIndices` covering `0..N-1`: drop duplicates/out-of-range indices and empty groups, and validate `purposeNote.length <= 120` chars and final `title.length` in `2..36` chars across both modes.
- **Wave 1 `GroupPlan` (`mode: "group"`, `WF-05`):** Allow multiple standing-category groups (`categoryKey` validated against configured `taxonomy.categories[]`, recording `assignedGroupKey = categoryKey` in `tmto:provenance` for Wave 5 `fromCategoryKey`/`toCategoryKey`). Any unknown `categoryKey` or unassigned tab stays ungrouped (or falls back to a local fast-rule match)—zero tabs lost.
- **Wave 4 `SplitPlan` (`mode: "split"`, `WF-02`):** Cap output to `<= 8` groups, require `categoryKey === parentCategoryKey`, and guarantee **exact single** `isStandingBase: true` group (keep first or synthesize `<ParentLabel>`). Unassigned indices fall back safely to the standing base group. Prefix child titles with `<ParentLabel> - ` if omitted and `isStandingBase === false`, **then** truncate/validate final `title.length` in `2..36` chars.

### 5.2 Chrome Built-in Prompt API Adapter (`nanoAdapter.ts`, *Wave 4*)

> **Volatile-Feature Notice:** Chrome's `LanguageModel` API is single-browser and volatile. Modern Web Guidance gates its `language-model` guide pending explicit opt-in (`npx modern-web-guidance@latest set-allow-volatile-features`). Wave 4 must feature-detect every call and keep Rung 2/3 intact.

- Pass identical `expectedInputs` / `expectedOutputs` options to `LanguageModel.availability(opts)` and `LanguageModel.create(opts)`.
- Handle `'available'`, `'downloadable'` / `'downloading'` (user gesture required before `create()`), and `'unavailable'` (skip to Rung 2).
- Call `session.prompt(promptText, { responseConstraint: GROUPING_PLAN_SCHEMA })`; always `session.destroy()` in `finally`.

### 5.3 Gemini Flash REST API Adapter (`geminiAdapter.ts`, *Wave 1+*)

- **Default model:** `gemini-3.8-flash` (selectable dropdown in Wave 1 popup; stable September 2026 per Gemini API docs).
- **HTTP Guardrails:** `AbortController` `8000 ms` timeout, zero auto-retries on `429` / `401` / `403` / offline (drop straight to Rung 3 with inline notice).
- **Interactions API (Modern Primary):** Top-level `response_format: { "type": "text", "mime_type": "application/json", "schema": GROUPING_PLAN_SCHEMA }`. Enforce `minLength`/`maxLength`/`uniqueItems` client-side (ignored server-side).
- **Classic `generateContent` Alternative:** `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent` (`x-goog-api-key` header, never logged) with `generationConfig.responseMimeType: "application/json"` and `generationConfig.responseJsonSchema: GROUPING_PLAN_SCHEMA` (omit `responseSchema`; verify `additionalProperties: false` support during Wave 1).

---

## 6. Wave 1 Readiness Gate (`WF-05` MVP)

- [ ] Scaffold `wxt.config.ts`, `package.json`, `tsconfig.json` (zero Vue, zero WebLLM, W1 permissions only: `tabs`, `tabGroups`, `storage`, `activeTab`).
- [ ] Implement `src/config/constants.ts`, `src/models/types.ts`, `src/storage/envelope.ts`, `src/utils/urlUtils.ts`, `src/storage/localStore.ts`, `src/grouping/domainMatcher.ts`, `src/grouping/groupExecutor.ts`, `src/ai/promptBuilder.ts`, `src/ai/geminiAdapter.ts` with Vitest suites first.
- [ ] Validate `additionalProperties: false` against the selected Gemini Flash endpoint (`Interactions` vs `generateContent`).
- [ ] Build `entrypoints/popup/` (`360–390px` calm daylight Material dropdown) and verify `390px` / `900px` / `1440px` matrix per `docs/WORKFLOWS.md` §5.
- [ ] Defer `drive.file` OAuth spike to **Wave 2**, `sidePanel`/Park to **Wave 3**, `captureVisibleTab`/Nano spikes to **Wave 4**, and manual-drag listener spike to **Wave 5**.

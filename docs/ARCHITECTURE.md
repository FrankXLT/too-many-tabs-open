# Pillar 3 — System Architecture

This document defines TMTO's **physical-world bridge**, runtime boundaries, virtual tree and on-demand mobile-group rationale, zero-OAuth sync and 350-rule domain cache architecture, **4-Tier Precedence Ladder** and **Multi-Topic Site Quarantine**, MV3 SW-suspension timestamp-delta resilience, window restart rehydration, **Wave 7 / 7D** personalized taxonomy/scopes/adaptive hierarchy (`Min` + `Soft max`) and flat native Chrome CR2023 Settings, and Wave 1–8 activation boundaries across personal machines. Formal permissions, file budgets, and full field-by-field schemas live in Pillar 4 (`docs/SPECIFICATIONS.md`).

---

## 1. Physical-World Bridge

TMTO separates **machine-local live browser runtime** on each device from **zero-OAuth cross-device state** carried by native Chrome Sync (`chrome.storage.sync` + `chrome.bookmarks` across Bookmarks Bar, Mobile Bookmarks, and Other Bookmarks + transient on-demand collapsed native tab groups for Android), deferring optional Google Drive (`drive.file`) backup past Wave 7 (`v0.7.0`).

```mermaid
flowchart TB
    subgraph WS["Workstation Chrome (Local)"]
        WSP["Left Side Panel (Live Tabs + Bookmarks and Saved View + Status Strip)"]
        WLT["Live Chrome Tabs (Ungrouped + On-Demand Mobile Groups)"]
        WLC["Local Cache, Rules Mirror, Fingerprints & Secrets (storage.local)"]
        WNA["Chrome Built-in AI (LanguageModel, Wave 8 Next)"]
    end

    subgraph LT["Travel Laptop Chrome (Local)"]
        LSP["Left Side Panel (Live Tabs + Bookmarks and Saved View + Status Strip)"]
        LLT["Live Chrome Tabs (Ungrouped + On-Demand Mobile Groups)"]
        LLC["Local Cache, Rules Mirror, Fingerprints & Secrets (storage.local)"]
    end

    subgraph SYNC["Native Chrome Sync Bridge (Zero OAuth, Zero Vendor Server)"]
        CSS["Per-Device Keys + 350-Rule Shards (chrome.storage.sync)"]
        CBM["Chrome Bookmarks (Tree + Other Bookmarks / TMTO Saved)"]
        AND["Android Chrome Tab Strip (On-Demand Collapsed Groups)"]
    end

    subgraph OPT["Optional External Boundaries (On-Demand / Deferred)"]
        GFA["Gemini 4 Helium API (Optional BYOK, 1 Batch)"]
        GDR["Google Drive Backup (drive.file, Deferred Post-Wave 7)"]
    end

    WSP <-- "tabs.move() / windows.update()" --> WLT
    WSP --> WLC
    WSP -. "Wave 8 (v0.8.0) gated" .-> WNA
    WSP -. "on-demand unmatched or + Intents / Auto-Sort" .-> GFA
    WSP -- "write own device slot + rule shards" --> CSS
    CSS -- "read-only cherry-pick + merged rules" --> LSP
    WSP -- "Save and Close / Bookmark Tree Read" --> CBM
    CBM -- "Bookmarks View Open + Auto-Sort (40-tab cap)" --> LSP
    WLT -- "On-demand Send to Mobile / Dissolve" --> AND
    LSP <-- "tabs.move() / windows.update()" --> LLT
    LSP --> LLC
    WLC -. "optional post-Wave 7" .-> GDR
```

### Key Architectural Invariant
**There is zero TMTO backend server and zero mandatory Wave 1–7 cloud OAuth.** No telemetry server, no proxy server, no third-party database, and no mutable cross-rig window mirroring exist between Workstation Chrome and Travel Laptop Chrome.

---

## 2. Boundary & Data Ownership Matrix

| Runtime Boundary | Owned State | Persisted Where | Cross-Device Behavior |
| --- | --- | --- | --- |
| **Live Chrome Tabs & Windows** | Open windows, tab indices, pinned/audible flags, active tab state, focus/minimize state, external `http(s)` single-link drops | Browser runtime (per machine) | **Never mirrored directly**; sorted contiguously via `chrome.tabs.move()`, focused via `focusWindowTab`, and drop-validated strictly to `http:` / `https:` |
| **Left Side Panel Views** | Live Tabs (`Other Windows and Devices` rollup + virtual tree + 3-drag & category-split banners), **Bookmarks & Saved View** (`Saved and Unloaded Groups` + `Chrome Bookmarks Tree`), and **Wave 7 / 7D** flat native Chrome CR2023 Settings + Hierarchy controls (`Max Depth`, `Min` + `Soft max`) | `chrome.storage.session` + owner's `chrome.storage.sync` device slot | Peer machines read remote `device` slots strictly read-only for **cherry-picking** (`mobileGroups` stay strictly local) |
| **Synced 350-Rule Domain Cache & Scoped Rules *(Wave 3–7)*** | Hostname-only rules and **Wave 6** compound **Scoped Rules** (max 350, hostname-only scrubbed), **Multi-Topic Site Quarantine** defaults, and user-defined **Custom Multi-Topic Sites** | `tmto:domainRules` (`storage.local`) + max 3 `chrome.storage.sync` shards (`tmto:chameleonHubs` local-only) | Merged across devices by pinned precedence, hit count, and recency |
| **Dwell Provenance, Search Epochs & Drag Locks *(Wave 6–7)*** | Metadata-only `1500 ms` dwell timestamps, **Search Epochs**, **Pivot Break** transitions, **Co-Dwell Ping-Pong** tethers, **Session Drag Locks**, and **3-Drag Graduation** ledger | `chrome.storage.session` (timestamp deltas) + `chrome.storage.local` | **Never synced directly**; zero `history` permission and install-time permissions unchanged |
| **Window Fingerprints & Closed Archive *(Wave 3)*** | Redacted local `origin+pathname` window signatures (capped 12 active + 3 closed) | `tmto:windowFingerprints` (`storage.local`) | **Never synced**; rehydrates virtual trees on local browser/window restarts and populates **Recently Closed Windows** in **Bookmarks & Saved View** |
| **On-Demand Mobile Group Bridge *(Wave 3)*** | Collapsed native Chrome Tab Group wrapping one Category or Subgroup | Chrome Tab Groups runtime + `win.mobileGroups` | Synced transiently to Android via Chrome Sync; ungrouped while open to delete cleanly on both sides |
| **Chrome Bookmarks (`TMTO Saved`, `TMTO Backups` & Unified Tree) *(Wave 2–7)*** | Parked bundles (`Other Bookmarks / TMTO Saved`), rolling 2-backup rebuild snapshots (`Other Bookmarks / TMTO Backups`), and read/reorganize tree over Bookmarks Bar, Mobile Bookmarks, and Other Bookmarks (excluding internal `TMTO Saved` and `TMTO Backups` under `Other Bookmarks`) | Native `chrome.bookmarks` tree (`40`-tab direct-child open cap; Option A zero-duplicate toolbar slicing) | Synced via native Chrome Bookmarks Sync; live-refreshed via `chrome.bookmarks` listeners |
| **Local Browser Cache** | Opener chains, pending search queries, 5-step Undo ring, local device ID, **Wave 7** `tmto:wave7State` (subcategory persistence and dismissed splits), and **Wave 8** optional dwell thumbnails | `chrome.storage.local` + `chrome.storage.session` | **Never synced** (`tmto:wave7State` stays machine-local; Wave 8 optional thumbnails capped at 6 MB LRU inside 10 MB `storage.local` quota) |
| **Local Secret Slot** | Optional BYOK Gemini 4 API key and verified model cache | `chrome.storage.local` (device-local key) | **Never synced** |
| **On-Device AI (`LanguageModel`) *(Wave 8 Next)*** | Offline Chrome Built-in AI `LanguageModel` adapter gated behind `LanguageModel.availability()` | Browser local model runtime | **Never leaves device** (0 cloud tokens) |
| **Gemini 4 API (Optional BYOK)** | Single-batch classification (`organize`, single-call `Organize + Intents`, `splitCategory`, bookmark `Auto-Sort`, dry-run bookmark `preview` / `tweak`) | Stateless HTTPS request (`generativelanguage.googleapis.com`) | Sends only category hints and minimal redacted tab or bookmark metadata |
| **Google Drive (`drive.file`, Deferred)** | Optional post-Wave 7 archive for large thumbnail bundles or historical snapshots | User's Google Drive (`TMTO/` folder) | **Deferred past Wave 7**; zero mandatory OAuth in Waves 1–7 |

---

## 3. Virtual Two-Level Tree & On-Demand Mobile Group Bridge

Wave 1 (`v0.1.0` at `5ee7c1b`) targeted native `chrome.tabGroups`. Wave 2 (`v0.2.0`) replaced native browser grouping with a **Virtual Two-Level Tree** rendered inside `chrome.sidePanel` for three architectural reasons:

1. **The Chrome Saved Tab Group Zombie-Chip Trap:** Closing a named native `chrome.tabGroups` group in modern Chrome automatically persists it as a Chrome Saved Tab Group chip on the bookmarks bar. Chrome provides **zero extension API** to read, hide, manage, or delete closed Saved Tab Group chips—leaving permanent stale "zombie chips" behind whenever TMTO closes or parks a group.
2. **Flat Single-Level Native Constraint:** `chrome.tabGroups` supports only one flat level of colored labels. Separating permanent **Standing Categories** from ephemeral **Intent Subgroups** required awkward concatenated titles (`Shopping - 12V Solar Panel`) and unreadable horizontal tab-strip chips.
3. **Contiguous Real-Tab Ordering Without Group Chips:** The Left Side Panel owns the virtual hierarchy (**8 Starter Categories** including `Entertainment` replacing legacy `Media` via `LEGACY_CATEGORY_KEY_ALIASES: { media: 'entertainment' }`, `Inbox` scoped `appliesToTabs: true` / `appliesToBookmarks: false` by default, expandable up to `12` Live Tabs categories and `24` total taxonomy categories, plus dynamic Level-2+ subgroups governed by `HierarchyPrefs` `liveTabsMaxDepth` `1|2`, `bookmarksMaxDepth` `1|2|3`, and paired **`Min` + `Soft max`** subgroup bounds defaulting to `3` + `12` with loose-remainder & oversized-split pressure). Real Chrome tabs stay ungrouped (`TAB_GROUP_ID_NONE`) while TMTO sorts tabs contiguously via `chrome.tabs.move()`. Protected tabs (pinned, audible/active-call, and protected-domain tabs) stay flagged and untouched by automatic moves.

### Wave 3 On-Demand `Send to Mobile` Exception (`mobileGroupBridge`)
Chrome for Android syncs native Chrome Tab Groups rather than third-party side-panel virtual trees. Rather than reverting desktop tabs to always-on native groups, Wave 3 (`v0.3.0`) introduces an **on-demand, open-group-only bridge**:
- Triggering **Send to Mobile** wraps only that Category's or Subgroup's non-protected tabs into a collapsed native Chrome Tab Group via `chrome.tabs.group()` and `chrome.tabGroups.update()`, recording its local `groupId` in `win.mobileGroups` (never synced directly).
- Dissolving **`On Mobile`** calls `chrome.tabs.ungroup()` **while the tabs and group remain open**. Ungrouping an open native group deletes it across both Desktop Chrome and Android Chrome without triggering Chrome's closed Saved Tab Group zombie-chip persistence.
- `hasNonMobileNativeGroups` checks live `chrome.tabGroups` against `win.mobileGroups` so the **Ungroup Native Strip** migration banner stays suppressed when only intentional `On Mobile` groups exist.

---

## 4. Zero-OAuth Cross-Device Sync & 350-Rule Domain Cache

Live window mirroring breaks whenever a workstation stays awake while a laptop wakes offline—causing duplicate tabs, lost work, or last-write-wins overwrites. TMTO avoids mandatory Google Cloud OAuth and prevents sync races structurally:

1. **Isolated Per-Device `chrome.storage.sync` Keys:** Each machine generates a persistent local device identifier and writes **exclusively** to its own per-device sync key (`tmto:sync:dev:<deviceId>:*`), while sharing a lightweight taxonomy key (`tmto:sync:taxonomy`). Workstation Chrome never writes to Travel Laptop Chrome's device slot, and Travel Laptop Chrome reads Workstation Chrome's slot strictly read-only to power **Multi-Rig Cherry-Picking**.
2. **Sharded 350-Rule Domain Cache (`domainRuleStore`):** Wave 3 adds up to **350** hostname-only `[domain, categoryKey, hitCount, lastUsedEpochMin, pinnedFlag]` tuples packed across at most **3 × 7,600 B** UTF-8 `chrome.storage.sync` shards (`tmto:sync:rules:meta`, `tmto:sync:rules:c0..c2`) with a full local mirror (`tmto:domainRules`). Hostnames are scrubbed of scheme, credentials, ports, paths, queries, and leading `www.` before storage.
   - **Pinned Priority & Cap:** Pinned **Always Open Here** rules score `Infinity` and auto-route matching new or navigated tabs in `0 ms` (waking empty Categories automatically, while respecting protected tabs and manual drags on the current URL). Unpinned learned rules cannot evict pinned rules; attempting to pin past 350 pinned slots fails cleanly with an inline notice.
   - **LFU+LRU Unpinned Eviction & Deterministic Merge:** Unpinned rules rank by hit count plus a 7-day recency decay and evict automatically above 350 total rules. Cross-device merges resolve pinned over unpinned, newer epoch for pinned ties, and higher hit count then newer epoch for unpinned ties.
3. **Compact Sync Quota Discipline:** `chrome.storage.sync` enforces an **8,192-byte per-item ceiling** and **102,400-byte total quota**. Per-device sync payloads and sharded domain rule chunks stay strictly within `7,600 B` UTF-8 per item and flush via `chrome.alarms` (`30s` debounce).
4. **Bookmark Tree Isolation, Option A Toolbar Slicing & Dry-Run Planning *(Wave 2–5)*:**
   - **Durable Parking & Rebuild Backups (`Other Bookmarks / TMTO Saved` & `TMTO Backups`):** Parking an intent subgroup exports its tabs into a dedicated subfolder under `Other Bookmarks / TMTO Saved` and closes the live browser tabs with zero native Saved Tab Group zombie chips. Before full bookmark rebuilds (`Category` or `Category + Purpose` accept), Wave 5 archives pre-mutation state under `Other Bookmarks / TMTO Backups` with rolling 2-backup retention (`BOOKMARK_BACKUPS_MAX = 2`).
   - **`TMTO Saved` & `TMTO Backups` Exclusion Boundary:** Both the Wave 4 tree reader and Wave 5 unified tree/reorganization planner read **Bookmarks Bar**, **Mobile Bookmarks**, and **Other Bookmarks** while excluding TMTO's internal `Other Bookmarks / TMTO Saved` and `Other Bookmarks / TMTO Backups` subtrees (matching by resolved root ID or direct child title under `Other Bookmarks`). User-created folders named `TMTO Saved` or `TMTO Backups` under other roots remain visible.
   - **Option A Zero-Duplicate Matched Toolbar Slicing *(Wave 5)*:** Chrome has one global Bookmarks Bar. Rather than duplicating bookmarks into both `Bookmarks Bar` and `Other Bookmarks`, `Unified` mode merges folders sharing normalized paths across both roots into one virtual node whose `toolbarState` (`full`, `partial`, `none`) reflects physical placement. Promoting or demoting an item or folder moves its physical Chrome nodes between the matched `Bookmarks Bar / <path>` slice and `Other Bookmarks / <path>`, pruning empty source slices and pushing a `wave5-bookmark-edit` Undo snapshot. Top-level system roots omit toolbar promotion controls.
   - **Dry-Run In-Memory Planning Before Transactional `Accept` *(Wave 5)*:** Bookmark **`Reorganize ▾`** (`Existing`, `Category`, `Category + Purpose`) evaluates local domain rules and optional Gemini 4 proposals strictly in memory during `preview` and `tweak` iterations—zero Chrome bookmark nodes are created, moved, renamed, or deleted until the user triggers `Accept`. `Reject` discards the in-memory proposal in `0 ms`. `Accept` creates rolling backups when rebuilding, executes moves/deduplication/toolbar placement under `tmto:mutationLock`, and pushes an atomic `wave5-bookmark-edit` Undo snapshot.
   - **Separation of Live Tabs from Bookmarks & Saved View:** Live Tabs narrows its bottom rollup to **Other Windows and Devices** (remote local windows and synced device tabs), while **Saved and Unloaded Groups** (`TMTO Saved` bundles and **Recently Closed Windows**) sit beside the **Chrome Bookmarks Tree** inside Full-Panel **Bookmarks & Saved View**.
   - **Direct-Child `40`-Tab Cap (`BOOKMARK_FOLDER_OPEN_MAX`) & External Link Drop Boundary:** Folder batch opens (`Subgroup`, `Open in`, `Auto-Sort`) read direct bookmark children and enforce a hard `40`-tab cap per trigger. Live Tabs drop zones validate external payloads strictly to `http:` / `https:` URLs (rejecting `javascript:`, `file:`, `data:`, `chrome:`, and multi-word prose) before applying **`Always Open Here`** `0 ms` routing or drop-target placement.
5. **Deferred Optional Google Drive (`drive.file`) Backup:** Deferring `drive.file` past Wave 7 removes Google Cloud OAuth client setup, `identity.getAuthToken()` / `launchWebAuthFlow()` PKCE complexity, unpacked `manifest.key` pinning, and OAuth verification gates. When introduced later as an opt-in backup module, `drive.file` remains non-sensitive (avoiding restricted `drive` / `drive.readonly` CASA Tier 2/3 audits) and handles heavy thumbnail/archive snapshots that exceed `chrome.storage.sync` limits.

---

## 5. Rules-First Organize, 4-Tier Precedence Ladder, Multi-Topic Site Quarantine & Wave 7D Adaptive Taxonomy

During normal browsing, **zero** cloud AI calls execute (`maybeAutoRoutePinnedTab` runs locally in `0 ms` for non-quarantined rules). Wave 6 (`v0.6.0`) pairs the **Intent-Over-Domain Provenance Engine** with a **4-Tier Precedence Ladder** and **Multi-Topic Site Quarantine**, and Wave 7 / 7D (`v0.7.0`) layers **Category Surface Scopes**, **Adaptive Hierarchy** (paired **`Min` + `Soft max`**), the **3-Part Category Split Advisor**, and **Flat Native Chrome CR2023 Settings** on top:

```mermaid
flowchart LR
    In["Incoming or Organized Tab"] --> T1{"Tier 1: Session Drag Lock?"}
    T1 -- "Yes" --> C1["Keep User-Dragged Category"]
    T1 -- "No" --> T2{"Tier 2: Scoped Compound Rule?"}
    T2 -- "Yes (e.g., Paperless Drive Folder)" --> C2["Route Scoped Item Only (Cold Drive Siblings Quarantined)"]
    T2 -- "No" --> T3{"Tier 3: Active Cross-Domain Tether?"}
    T3 -- "Yes (Search Epoch or Co-Dwell Ping-Pong)" --> C3["Route via Task Provenance (Paperless App + Drive Folder)"]
    T3 -- "No" --> Q{"Multi-Topic Site or Neutral Launchpad?"}
    Q -- "Quarantined Site (Drive / GitHub)" --> AI["Skip Broad Host Rule -> Gemini 4 / Fallback (Wave 8 LanguageModel Next)"]
    Q -- "Neutral Launchpad (Gmail Inbox)" --> AI2["Exempt Outbound Links from Inbox Anchor -> Gemini 4 / Fallback"]
    Q -- "Regular Host" --> T4{"Tier 4: Broad Host Rule?"}
    T4 -- "Matched" --> C4["Route via Broad Host Rule"]
    T4 -- "Unmatched" --> AI
```

### Multi-Topic Site Quarantine & Wave 7D Adaptive Taxonomy Properties
- **Multi-Topic Site Quarantine Rationale:** Multi-purpose hosts (`drive.google.com`, `docs.google.com`, `github.com`, `notion.so`, `figma.com`, `youtube.com`, `reddit.com`, plus user-defined **Custom Multi-Topic Sites** persisted in `tmto:chameleonHubs`) span unrelated Categories. Quarantining them prevents a broad host rule from pulling **cold Drive siblings** into `Productivity` when the user pairs a **Paperless app** tab with a specific **Paperless Google Drive folder** via a **Scoped Compound Rule** (Tier 2) or an active **Search Epoch / Co-Dwell Ping-Pong** tether (Tier 3).
- **Neutral Launchpad Exemption:** Sites pinned to a triage Category—such as **Gmail pinned to `Inbox` as a Neutral Launchpad**—stay quarantined from opener inheritance so links clicked out of an email thread classify by their own destination intent rather than collapsing into `Inbox`.
- **Category Surface Scopes & `Media -> Entertainment` Migration *(Wave 7)*:** Each `CategoryEntry` carries `appliesToTabs` and `appliesToBookmarks` (`Inbox` defaults to `true` / `false` so transient email/chat does not clutter bookmark organization; all other categories default `true` / `true`). `taxonomyMigration.ts` migrates legacy `media` keys via `LEGACY_CATEGORY_KEY_ALIASES: { media: 'entertainment' }` cleanly while preserving user-customized labels and extra fields.
- **Adaptive Hierarchy & 3-Part `categorySplitAdvisor` Guardrail *(Wave 7 / 7D)*:** `HierarchyPrefs` (`liveTabsMaxDepth`: `1|2`, `bookmarksMaxDepth`: `1|2|3`, paired **`Min` + `Soft max`** defaulting to `3` + `12`) and `hierarchyPolicy.ts` apply loose-remainder pressure (collapsing sub-`Min` stragglers, preserving 2-tab tethers without header clutter, blocking junk labels) alongside oversized-split pressure above `Soft max`. `categorySplitAdvisor.ts` splits only through a 3-part guardrail: (1) Stage 1 overflow (`>= 9` live tabs or `>= 12` bookmarks) stays inside Layer-2 subgroups; (2) Stage 2 promotion requires parent volume/share (`>= 15` live tabs or `>= 30` bookmarks AND `>= 35%` of total), durable slice volume/share (`>= 5` live tabs or `>= 10` bookmarks AND `>= 25%` of parent), and persistence (`>= 2` sessions/days in `tmto:wave7State` or bookmark-folder corroboration); (3) Live Tabs obeys a **`12`-category cap** (`LIVE_TABS_CATEGORY_CAP = 12`; `MAX_TAXONOMY_CATEGORIES = 24`), promoting overflow splits as bookmarks-only.
- **Zero `history` Permission & Flat Native Chrome CR2023 Settings *(Wave 7D)*:** Wave 7D declares zero `history` permission (neither install-time nor optional) and omits first-run onboarding banners or browser-tuning scanners. Category management, surface scopes, `HierarchyPrefs` (`Max Depth`, `Min`, `Soft max`), Protected Domains, Multi-Topic Sites, and Sync/AI controls live in flat native Chrome CR2023 Settings.
- **0 ms Standard Organize Short-Circuit & Single-Call `Organize + Intents`:** Standard **Organize** skips Gemini in `0 ms` when Tiers 1–4 resolve every eligible tab; otherwise, unmatched tabs and intent clustering execute in one batched Gemini 4 Helium (`MINIMAL` thinking) request (with **Wave 8** `LanguageModel` local inference next in line) or drop immediately to local deterministic clustering on `429`/offline with zero retry loops.
- **Live Phase Telemetry & Privacy Minimization:** `organizePipeline` updates `tmto:activeRun` (`local_rules` -> `sending` -> `waiting` -> `complete`) to drive the `statusFooter` `0.1s` ticker and Activity timing stats. Gemini payloads transmit only category hints and minimal redacted tab metadata—**never** auth query tokens, cookies, page HTML, or screenshots.

---

## 6. MV3 Service Worker Resilience & Window Restart Rehydration

Chrome Manifest V3 suspends idle service workers after roughly 30 seconds, and Chrome discards `chrome.storage.session` (plus numeric `windowId` / `tabId` handles) across browser restarts. TMTO handles both ephemeral worker suspensions and full browser restarts cleanly:

- **SW-Suspension Resilience via Timestamp Deltas (`chrome.storage.session`, Zero Volatile RAM Timers):** Wave 6 dwell provenance, **Search Epochs**, **Pivot Breaks**, **Co-Dwell Ping-Pong** tethers, and **Session Drag Locks** never rely on volatile RAM `setTimeout` or `setInterval` timers that vanish when Chrome suspends the worker at ~30s. Instead, `tabs.onActivated`, `tabs.onUpdated`, and window focus events persist timestamp checkpoints (`activatedAt`, `epochStartedAt`, `lastDwellAt`) directly into `chrome.storage.session`; upon any subsequent browser event or side-panel wakeup, TMTO evaluates **timestamp deltas** (`now - activatedAt >= 1500 ms`, epoch freshness, and alternating co-dwell overlap) deterministically.
- **Immediate Durable Persistence & Atomic Undo (`wave4-open-bookmarks`):** Opener links, virtual-tree mappings, active run phase, and the 5-step Undo ring flush immediately to `chrome.storage.session` / `chrome.storage.local` rather than relying on volatile service-worker RAM. Wave 4 `wave4-open-bookmarks` snapshots record newly opened tab IDs alongside deleted `TMTO Saved` bundle payloads so Undo atomically closes only newly opened tabs that remain unpinned and inaudible (leaving protected tabs untouched) while restoring cleared saved-bundle bookmarks.
- **Window Restart Rehydration (`windowPersistence`):** Whenever open tabs settle (`250 ms` debounce) or a pipeline commits, TMTO writes redacted local `origin+pathname` window fingerprints into `tmto:windowFingerprints` (`chrome.storage.local`, capped at **12 active** and **3 closed** snapshots with `>= 2` grouped tabs). On Chrome startup or window creation, `tryRehydrateWindow` leaves Chrome's native `Continue where you left off` and `Ctrl+Shift+T` completely untouched while matching reopened windows in `0 ms` (`>= 60%` overlap and `>= 2` tabs, or exact 1-tab grouped match), keeping closed windows in **Recently Closed Windows**.
- **Click-to-Flip Cross-Window Focus (`focusWindowTab`):** Clicking a `Window N` item in **Other windows and devices** calls `chrome.windows.update` (restoring `'minimized'` windows to `'normal'` and focusing them) and activates the exact tab.
- **Wave 8 Optional Thumbnails & Dual Quota Discipline:** Optional `captureVisibleTab` dwell thumbnails deferred to **Wave 8 (`v0.8.0`)** will downscale via `createImageBitmap` + `OffscreenCanvas` under a **6 MB LRU budget** inside `chrome.storage.local`'s **10 MB** quota, while per-device projections and 350-rule shards obey `chrome.storage.sync`'s **8,192 B / item** and **102,400 B total** limits.

---

## 7. Progressive Wave Activation Boundaries (Waves 1–8)

TMTO activates capabilities progressively across eight waves over one forward-compatible local/sync data model:

```mermaid
flowchart LR
    W1["W1 (v0.1.0): Popup + BYOK + Rules"] --> W2["W2 (v0.2.0): Side Panel + Virtual Tree + Zero-OAuth Sync"]
    W2 --> W3["W3 (v0.3.0): 350-Rule Sync + One-Pass Intents + Rehydration + Mobile"]
    W3 --> W4["W4 (v0.4.0): Bookmarks & Saved View + Link Drops + Atomic Undo"]
    W4 --> W5["W5 (v0.5.0): Unified Bookmarks + Toolbar Slice + Dry-Run Reorg"]
    W5 --> W6["W6 (v0.6.0): Provenance + Quarantine + Scoped Rules + 3-Drag"]
    W6 --> W7["W7 / 7D (v0.7.0, Active on develop): Scopes + Min/Soft Max + Split Guardrail + CR2023 Settings"]
    W7 --> W8["W8 (v0.8.0, Next): Offline LanguageModel + Optional Dwell Thumbnails"]
```

| Wave | Active Runtime Capabilities | Still Dormant / Excluded |
| --- | --- | --- |
| **Wave 1 (`v0.1.0` `5ee7c1b`)** | Toolbar popup, local BYOK Gemini + model picker, 8 starter categories with descriptions/exclude hints, protected-tab guards, 5-step session Undo ring | No Side Panel, no virtual tree sync, no `TMTO Saved` bookmarks, no dwell capture, no `LanguageModel`, no drag listener |
| **Wave 2 (`v0.2.0`)** | Left Side Panel (`chrome.sidePanel`) virtual two-level tree, contiguous `chrome.tabs.move()` ordering without `chrome.tabGroups` zombie chips, zero-OAuth isolated per-device `chrome.storage.sync` keys (multi-rig cherry-picking), `Other Bookmarks / TMTO Saved` park/reopen & baseline pairing, drag-and-drop reordering, `Alt+Shift+G` | No synced 350-rule cache, no single-call `Organize + Intents`, no window restart rehydration, no `Send to Mobile`, no Full-Panel Bookmarks View, no dwell thumbnails, no `LanguageModel`, no drag-correction ledger |
| **Wave 3 (`v0.3.0`, Shipped)** | Synced 350-rule domain cache (`tmto:domainRules` + max 3 `chrome.storage.sync` shards, 0ms `Always Open Here` auto-route, LFU+LRU eviction), rules-first `organizePipeline` (0ms local short-circuit + single-call `Organize + Intents`), live bottom `statusFooter` (`0.1s` timer), 0ms `windowPersistence` restart rehydration + `Recently Closed Windows`, click-to-flip `focusWindowTab`, on-demand `mobileGroupBridge` (`On Mobile` collapsed group + open-ungroup cleanup) | Zero new MV3 permissions (`<all_urls>` omitted), zero `drive.file` OAuth, zero `LanguageModel` inference, drag-correction ledger dormant |
| **Wave 4 (`v0.4.0`, Shipped)** | Full-Panel **Bookmarks & Saved View** (`Saved and Unloaded Groups` + `Chrome Bookmarks Tree` excluding `Other Bookmarks / TMTO Saved` while preserving user `TMTO Saved` folders elsewhere), narrowed Live Tabs (`Other Windows and Devices` rollup), `Subgroup` / `Open in` / `Auto-Sort` with `40`-tab direct-child cap (`BOOKMARK_FOLDER_OPEN_MAX`), `wave4-open-bookmarks` atomic Undo (closing newly opened unprotected tabs + restoring deleted saved-bundle items), `http(s)`-only external single-link drop routing, independent per-view search, hierarchical `Escape` routing, live `chrome.bookmarks` refresh | `<all_urls>` dwell thumbnailer, `LanguageModel` local AI, `drive.file` OAuth, and drag-correction ledger remain dormant |
| **Wave 5 (`v0.5.0`, Shipped)** | **`Unified` \| `Roots`** tree merging matching folders across `Bookmarks Bar` and `Other Bookmarks`, excluding `Other Bookmarks / TMTO Saved` and `Other Bookmarks / TMTO Backups`, Option A zero-duplicate matched toolbar slicing (`full` / `partial` / `none`, `wave5-bookmark-edit` Undo), CR2023 right-edge `22×22px` toolbar slot + `7px` expanding Category dot, menu-only **`Reorganize ▾`** (`Existing`, `Category`, `Category + Purpose`, 6 scope toggles, `Guidance...`) with dry-run in-memory `preview`/`tweak` before transactional `Accept` and rolling 2-backup retention (`BOOKMARK_BACKUPS_MAX = 2`) | Wave 6 provenance/quarantine/3-drag graduation, `<all_urls>` dwell thumbnailer, `LanguageModel` local AI, and `drive.file` OAuth remain dormant |
| **Wave 6 / 6B (`v0.6.x`, Shipped)** | Zero new Chrome permissions (`<all_urls>` omitted); **Intent-Over-Domain Provenance Engine** (metadata-only `1500 ms` timestamp-delta dwell in `chrome.storage.session`, Search Epochs, Pivot Break, Launchpad Exemption, Co-Dwell Ping-Pong); **4-Tier Precedence Ladder**; **Multi-Topic Site Quarantine** + **Custom Multi-Topic Sites** (`tmto:chameleonHubs`); **Scoped Compound Rules**; scope-aware **3-Drag Graduation**; Wave 6B `SplitBookmarkSections`, direct-Category restore, and synced `folderColorStore` | Offline Chrome Built-in AI `LanguageModel` adapter, `<all_urls>` dwell thumbnailer, and `drive.file` OAuth remain deferred |
| **Wave 7 / 7D (`v0.7.0`, Active locally on `develop`)** | Zero `history` permission (install-time permissions unchanged); **`Entertainment`** category + `LEGACY_CATEGORY_KEY_ALIASES: { media: 'entertainment' }`; `CategoryEntry` `appliesToTabs` / `appliesToBookmarks` (`Inbox` default `true` / `false`); **`HierarchyPrefs`** (`liveTabsMaxDepth` `1|2`, `bookmarksMaxDepth` `1|2|3`, paired **`Min` + `Soft max`** `3` + `12` default with loose-remainder & oversized-split pressure); **`tmto:wave7State`**; 3-part **`categorySplitAdvisor`** + **`12`-category Live Tabs cap**; flat native Chrome CR2023 Settings; Multi-Topic Sites UI terminology | Zero `Tune from My Browser` or first-run onboarding banners; offline Chrome Built-in AI `LanguageModel` adapter, `<all_urls>` dwell thumbnailer, and `drive.file` OAuth remain deferred to Wave 8+ |
| **Wave 8 (`v0.8.0`, Next)** | Offline Chrome Built-in AI **`LanguageModel`** adapter + optional `<all_urls>` `1500 ms` dwell thumbnails (`6 MB` LRU) + optional `drive.file` backup | Zero background AI polling |

---

## 8. Day-One Forward-Compatible Envelope Hooks (Zero Migration Cost)

To prevent breaking migrations between Workstation Chrome and Travel Laptop Chrome across Waves 1–8, TMTO initializes lightweight forward-compatible hooks at zero runtime token cost:

- **Versioned Unknown-Field Preservation:** Synced and local envelopes carry `schemaVersion: 1` and preserve unrecognized keys on read-modify-write so an older client never strips fields written by a newer wave.
- **Session Assignment Provenance & Mutation Guard (`tmto:mutationLock`):** Per-tab assignment records track assignment origin (`rule`, `ai`, `user`, `opener`, `bookmark`, `rehydrated`), target category/subgroup key, and `tmto:mutationLock` so Wave 6 **Session Drag Locks** and **3-Drag Graduation** distinguish user side-panel drags from extension moves, rehydration, or Undo operations.
- **Negative Category Hints & Protected-Tab Policy:** Exclusion hints, pinned/audible guards, and protected domain lists remain active across Waves 1–8 envelopes without schema rewrites, while `taxonomyMigration.ts` resolves legacy `media` -> `entertainment` keys on read without losing custom metadata.
- **Correction Ledger, Freshness & Wave 7 Split Persistence:** The capped correction ledger (`tmto:correctionLedger`), per-subgroup freshness timestamps, and Wave 7 `tmto:wave7State` (`persistence`, `dismissedSplitIds`) power scope-aware **3-Drag Graduation** and Stage 2 **Category Split** recommendations while staying backward-compatible with older clients.
- **Unified Five-Step Session Undo Ring:** One session-scoped ring buffer serves Wave 1 grouping Undo, Wave 2–3 virtual-tree/move/close/save-and-close Undo, Wave 4 `wave4-open-bookmarks` / intent-split Undo, Wave 5 `wave5-bookmark-edit` toolbar-slice and bookmark-reorganization Undo, and Wave 6 drag-reordering Undo.

---

## 9. Verified Facts vs. Validation Hypotheses

| Item | Status | Notes |
| --- | --- | --- |
| Closing named native `chrome.tabGroups` persists Chrome Saved Tab Groups with zero extension API to read or delete closed zombie chips | **Verified (Wave 2 pivot driver & Wave 3 constraint)** | Motivated replacing native `tabGroups` with Left Side Panel virtual tree; Wave 3 `Send to Mobile` dissolves via `chrome.tabs.ungroup()` while open to avoid closed zombie chips |
| `chrome.storage.sync` enforces 8,192 bytes/item, 102,400 bytes total, and 512 max items | **Verified** | Confirmed in Chrome MV3 `storage.sync` documentation; Wave 3 domain rules shard across max 3 × 7,600 B UTF-8 keys (`tmto:sync:rules:c0..c2`) |
| `chrome.tabGroups` supports 9 fixed colors; `commands` caps `suggested_key` at 4 | **Verified** | Confirmed in Chrome MV3 extension API references |
| `chrome.storage.local` default quota is 10 MB; `captureVisibleTab` caps at 2 calls/sec globally | **Verified** | Confirmed in Chrome MV3 docs |
| Excluding `Other Bookmarks / TMTO Saved` and `Other Bookmarks / TMTO Backups` by saved/backup root ID or direct child prevents internal archive duplication without hiding user folders elsewhere | **Verified (Wave 4–5)** | Keeps user-created `TMTO Saved` or `TMTO Backups` folders under Bookmarks Bar or Mobile Bookmarks visible |
| Option A zero-duplicate matched toolbar slicing (`Bookmarks Bar` vs `Other Bookmarks`) and dry-run in-memory planning prevent duplicate bookmarks and preserve pre-`Accept` browser state | **Verified (Wave 5)** | Reuses Chrome's single Bookmarks Bar via physical slice moves (`wave5-bookmark-edit` Undo) and rolls `TMTO Backups` at `BOOKMARK_BACKUPS_MAX = 2` |
| Capping folder batch opens (`BOOKMARK_FOLDER_OPEN_MAX = 40`), restricting external drops to `http(s)`, and using `wave4-open-bookmarks` atomic Undo keeps side-panel and worker operations bounded and reversible | **Verified (Wave 4)** | Guards Chrome tab creation latency, keeps protected tabs safe on Undo, and blocks `javascript:` / `file:` / `data:` / prose drops |
| Timestamp-delta provenance in `chrome.storage.session` + `tmto:mutationLock` + Multi-Topic Site Quarantine resolves Intent-Over-Domain 4-Tier Precedence across MV3 ~30s worker suspensions without RAM timers or Undo false positives | **Verified (Wave 6)** | Metadata-only `1500 ms` dwell, Search Epochs, Co-Dwell Ping-Pong, Launchpad Exemption, Scoped Rules, and 3-Drag Graduation active with zero new Chrome permissions |
| Wave 7D zero `history` permission, flat native Chrome CR2023 Settings, paired **`Min` + `Soft max`** (`3` + `12` default) `HierarchyPrefs`, `appliesToTabs`/`appliesToBookmarks`, `Entertainment` migration, and 3-part `categorySplitAdvisor` (`LIVE_TABS_CATEGORY_CAP = 12`) keep install warnings zero and hierarchy bounded | **Verified (Wave 7D)** | Install-time permissions remain unchanged (zero `history` permission, zero `Tune from My Browser`, zero first-run onboarding banners) |
| `LanguageModel.availability()` returns `'available'`, `'downloadable'`, `'downloading'`, or `'unavailable'` | **Verified (volatile, Wave 8 Next)** | Single-browser Chrome API; user gesture required for `'downloadable'` / `'downloading'` |
| `drive.file` is non-sensitive and avoids restricted CASA audits | **Verified (Deferred post-Wave 7)** | Eliminates mandatory OAuth from Waves 1–7 while preserving an optional future backup path |
| Greedy `origin+pathname` window fingerprint rehydration (`>= 60%` overlap & `>= 2` tabs, or exact 1-tab grouped match) restores post-restart trees without disrupting `Continue where you left off` | **Verified in unit tests; field-soak on restart** | Validated in `windowPersistence.test.ts` and `windowReopen.test.ts`; continue tracking multi-window startup timing in Chrome |
| On-demand `Send to Mobile` collapsed native groups sync reliably to Chrome on Android and disappear cleanly on open `chrome.tabs.ungroup()` | **Hypothesis (Wave 3 field check)** | Desktop `pushToMobileGroup` / `dissolveMobileGroup` verified in `mobileGroupBridge.test.ts`; Android Chrome sync propagation latency observed in live Chrome profiles |
| `captureVisibleTab` latency & Wayland/Linux Chrome screenshot reliability on background/PDF tabs | **Hypothesis (Wave 8 spike)** | Measure on Linux desktop Chrome during Wave 8 optional dwell-thumbnail rollout |
| On-device `LanguageModel` availability & latency on travel laptop hardware | **Hypothesis (Wave 8 spike)** | Laptop may report `'unavailable'` or `'downloadable'`; Gemini 4 / deterministic fallback must remain rock-solid |

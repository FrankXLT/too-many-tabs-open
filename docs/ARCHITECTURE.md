# Architecture

This document describes the runtime topology, routing precedence, dwell state machine, bookmark reorganization pipeline, storage sharding, native Mobile Group Bridge, and repository layout of TMTO.

## System Overview

TMTO (`0.8.0`) runs as a Manifest V3 extension that keeps tab organization inside a virtual two-level tree backed by Chrome storage rather than native Chrome Tab Groups. Native tab groups are created only on demand through the Mobile Group Bridge, and on-device `LanguageModel` inference runs strictly in the Side Panel window context (never inside the Service Worker).

```mermaid
flowchart TB
  subgraph UI["Side Panel UI (entrypoints/sidepanel/)"]
    Tree["Live Two-Level Tree and Drop Shelf"]
    BmView["Bookmarks View and Drag-and-Drop"]
    ReorgSheet["Bookmark Reorganize Dry-Run Sheet"]
    Settings["Settings, AI Engine, and Activity Switcher"]
    BuiltInAI["Side Panel LanguageModel Runner (builtInAiClient and builtInAiPlanner)"]
  end

  subgraph BG["Background Service Worker (entrypoints/background.ts)"]
    Listeners["Tab, Window, and Bookmark Listeners"]
    Alarms["Chrome Alarms (0.5 min Sync Debounce)"]
    Lock["Session Mutation Lock (30s TTL)"]
    PrepBridge["Read-Only Prep Bridge (tmto:prepareAiBatch)"]
    ApplyBridge["Re-Validated Apply Handlers (Organize, Split, Reorg, AutoSort)"]
    Handlers["Routing, Cloud AI, Sync, and Bookmark Handlers"]
  end

  subgraph Chrome["Chrome Extension APIs"]
    TabsAPI["chrome.tabs and chrome.tabGroups"]
    BmAPI["chrome.bookmarks"]
    LocalStore["chrome.storage.local"]
    SessionStore["chrome.storage.session"]
    SyncStore["chrome.storage.sync"]
    AuxAPI["chrome.alarms and _favicon"]
    PromptAPI["Chrome LanguageModel API (Side Panel Window Only)"]
  end

  Gemini["generativelanguage.googleapis.com (Optional Gemini 4 Helium)"]

  UI <-->|"chrome.runtime messages"| BG
  BuiltInAI <-->|"tmto:prepareAiBatch read-only payload"| PrepBridge
  BuiltInAI -->|"tmto:applyPrecomputedOrganize, Split, FolderAutoSort, finalizeBookmarkReorg"| ApplyBridge
  BuiltInAI -.->|"On-device Prompt API (never Service Worker)"| PromptAPI
  Listeners --> Lock
  Alarms --> Handlers
  Lock --> Handlers
  Lock --> ApplyBridge
  ApplyBridge --> Handlers
  Handlers --> TabsAPI
  Handlers --> BmAPI
  Handlers --> LocalStore
  Handlers --> SessionStore
  Handlers --> SyncStore
  UI --> AuxAPI
  Handlers -.->|"Single-call batch or reorg JSON"| Gemini
```

### Side Panel `LanguageModel` and Re-Validated Apply Bridge

Chrome's Prompt API (`LanguageModel`) executes inside the Side Panel extension window rather than the Manifest V3 background Service Worker. Mutations follow a strict two-phase read-prep / re-validated-apply bridge:

1. **Read-Only Prep (`tmto:prepareAiBatch`)**: The Side Panel requests a sanitized, redacted candidate batch from the background worker without holding a long-lived mutation lock during model download or inference.
2. **Side Panel Inference (`builtInAiClient` / `builtInAiPlanner`)**: Proposals run in `<= 25`-item per-category or integer-index batches with `measureContextUsage` / `contextWindow` context-budget checks, `AbortController` cancellation, client-side `36`-character title trimming, `JUNK_SUBGROUP_LABELS` rejection, and guaranteed `session.destroy()` cleanup inside `finally`.
3. **Re-Validated Background Apply**: Completed proposals return to the background Service Worker via `tmto:applyPrecomputedOrganize`, `tmto:applyPrecomputedSplit`, `tmto:finalizeBookmarkReorg`, or `tmto:applyPrecomputedFolderAutoSort`. Each apply handler re-validates live tab/bookmark IDs, protected-tab rules, category caps, and hierarchy bounds inside the session mutation lock before writing state.

## 4-Step AI Engine Ladder

Unresolved items after deterministic local routing follow a 4-step **AI Engine** ladder configured in **Settings**:

- **`Auto` (Default)**:
  1. **Local Rules**: Deterministic 4-tier routing precedence and scoped rules.
  2. **Built-in Chrome AI**: On-device Side Panel `LanguageModel` when available and unresolved items are `<= 40`, processed in `<= 25`-item per-category batches.
  3. **Saved Gemini 4 Helium (`gemini-4-helium`)**: Cloud batching when unresolved items exceed `40` or when Built-in Chrome AI is unavailable or fails over.
  4. **`0 ms` Local Heuristic Clustering**: Instant deterministic fallback when neither local AI nor cloud AI returns a proposal.
- **`Built-in Chrome AI (Offline)`**: Runs local rules followed strictly by Side Panel `LanguageModel`, falling back to `0 ms` local heuristic clustering without cloud requests.
- **`Gemini API Key (Cloud)`**: Runs local rules followed by saved `gemini-4-helium` REST batching, falling back to `0 ms` local heuristic clustering when offline or unconfigured.
- **`Off (Local Rules Only)`**: Skips all AI models and resolves remaining items via `0 ms` local heuristic clustering.

## Four-Tier Routing Precedence

During `Organize`, every eligible tab passes through a strict four-tier precedence ladder before the AI Engine ladder runs.

```mermaid
flowchart TD
  Start["Eligible HTTP or HTTPS Tab"] --> T1{"Tier 1: Session Drag Lock?"}
  T1 -->|Yes| Assign1["Pin to User-Dragged Category"]
  T1 -->|No| T2{"Tier 2: Scoped Compound Rule (r > h > p > t)?"}
  T2 -->|Yes| Assign2["Pin to Scoped Rule Category"]
  T2 -->|No| T3{"Tier 3: Active Tether (tether_rootTabId)?"}
  T3 -->|"Peer in Tier 1 or 2"| Assign3["Inherit Peer Category"]
  T3 -->|"Unpinned Tether or Standalone"| T4{"Tier 4: Broad Host Rule?"}
  T4 -->|"Pinned or High Confidence"| Assign4["Assign to Host Rule Category"]
  T4 -->|No Match| AI["4-Step AI Engine Ladder (Built-in Chrome AI, Gemini 4 Helium, or Local)"]
```

- **Tier 1 (Session Drag Lock)**: Manual tab drags and **Move to category** assignments lock the tab in `chrome.storage.session` so later organizes respect user placement.
- **Tier 2 (Scoped Compound Rule)**: **Multi-Topic Sites** match compound rules ordered from `r` (exact resource ID) down through `h` (hub repository or channel), `p` (path prefix), and `t` (title token).
- **Tier 3 (Active Cross-Domain Intent Tether)**: Tabs linked by `tether_<rootTabId>` inherit the category of their non-launchpad Tier 1 or Tier 2 peer, or enter AI clustering together with shared tether hints.
- **Tier 4 (Broad Host Rule)**: Standalone tabs match learned or pinned domain rules stored in the `350`-rule cache.
- **Immediate `0 ms` Auto-Route**: When a new tab opens or navigates, `0 ms` auto-routing skips Tier 1 overrides (blocking auto-route if locked) and lets Tier 2 scoped rules beat Tier 4 pinned broad host rules.

## Dwell Provenance State Machine

Metadata-only dwell tracking runs inside `chrome.storage.session` using timestamps rather than background polling timers or page content access.

```mermaid
stateDiagram-v2
  [*] --> Idle: Window unfocused or non-HTTP tab
  Idle --> Active: Window focused and tab active
  Active --> QualifiedDwell: Elapsed dwell >= 1500 ms
  Active --> Idle: Switched away < 1500 ms
  QualifiedDwell --> QualifiedDwell: Same-domain or entity-aligned click
  QualifiedDwell --> SearchEpochRotated: New search query rotates Search Epoch
  SearchEpochRotated --> QualifiedDwell: Child tabs inherit new epoch
  QualifiedDwell --> CoDwellBond: Ping-pong switch <= 10 min (max 24 per window)
  CoDwellBond --> QualifiedDwell: TTL expires or window buffer rolls
  QualifiedDwell --> PivotSevered: Domain or entity divergence
  PivotSevered --> Active: Reset as independent root
  Active --> Quarantined: Neutral Launchpad or Auth-Sink URL
  Quarantined --> Idle: Never bridges children or learns domain
```

- **Qualified Dwell**: Focusing a tab in an active browser window for at least `1500 ms` promotes it to a qualified dwell node.
- **Search Epoch Rotation**: Running a fresh query on a search engine rotates a new **Search Epoch** identifier so earlier results stay separate from new search children.
- **Co-Dwell Ping-Pong Bond**: Alternating between two tabs within a `10 min` TTL builds a co-dwell bond using up to `24` recent switches per window.
- **Pivot Severing**: Navigating a tab to an unrelated domain and entity set cuts its existing tether and restarts provenance cleanly.
- **Launchpad and Auth-Sink Quarantine**: Mail portals, chat apps, and OAuth/SSO endpoints are quarantined so they never bridge unrelated child tabs or emit host rules.

## Bookmark Reorganization and Toolbar Root Retention

Bookmark reorganization scores Bookmarks Bar leaves deterministically before optional model clustering and dry-run review.

```mermaid
flowchart LR
  Collect["Collect Non-Protected Bookmarks"] --> Score["Score Toolbar Root Leaves"]
  Score --> Cluster["AI Engine Ladder (Built-in Chrome AI, Gemini 4 Helium, or Local)"]
  Cluster --> Preview["Dry-Run Preview with Kept on Toolbar Root"]
  Preview --> Review["Accept - Tweak - Reject Controls"]
  Review --> Backup["Write Rolling 2-Backup in TMTO Backups"]
  Backup --> Apply["Atomic Apply and 5-Step Undo Snapshot"]
```

- **Positive Toolbar Retention Signals**: Direct Bookmarks Bar leaves earn retention points when interleaved before toolbar folders, positioned at the front (`rootIndex <= 5`), shaped like shallow app or portal URLs, titled concisely (`<= 28` characters), or currently pinned as open tabs.
- **Negative Toolbar Retention Signals**: Leaves lose retention points when trailing after the last toolbar folder (`isAfterLastFolder`), positioned past index `10`, matching deep product or article URL patterns, or carrying long titles (`> 35` characters).
- **Dry-Run Guardrails**: Folders marked **Protect from Reorganize** stay untouched, **Kept on Toolbar Root** items offer one-click `File` and `Keep on bar` flips, and **Accept · Tweak · Reject** gates writes behind a rolling 2-backup `TMTO Backups` snapshot.

## Storage and Sync Sharding

TMTO separates ephemeral session state, local configuration, and quota-bounded Chrome Sync shards across Chrome storage tiers.

| Storage Tier | Persisted State | Bounds and Sync Mechanics |
| --- | --- | --- |
| `chrome.storage.session` | Virtual two-level tree, 5-step Undo stack, 30s mutation lock, activity log (max 60), active run status, and dwell provenance (max 250 tabs, 64 bonds). | Cleared on browser restart; guarded by async lock queues to prevent race conditions during batch tab moves. |
| `chrome.storage.local` | Device ID and label, Gemini API key and model cache, user preferences, taxonomy envelope, correction ledger (max 100), domain rules, **Multi-Topic Sites** list (max 64), window fingerprints (max 12 active, 3 closed), and folder colors. | Local source of truth for sensitive secrets and window recovery; never forwards forbidden keys to sync storage. |
| `chrome.storage.sync` | Sharded taxonomy (`tmto:sync:taxonomy:cN`), 3-shard `350`-rule cache (`tmto:sync:rules:cN`), device tab snapshots (`tmto:sync:dev:<deviceId>:cN`), and single-item `tmto:sync:folderColors` (`128` max). | Enforces Chrome's `8,192 B` per-item limit (`7,600 B` safe chunk) and `102,400 B` total quota, debounced via `0.5 min` alarms and capped at `80` tabs per device. |

- **Forbidden Sync Keys**: TMTO strips `geminiApiKey`, `geminiModel`, `modelCache`, `tabId`, `windowId`, `groupId`, and `bookmarkFolderId` before any `chrome.storage.sync` write, and scrubs auth tokens or emails from synced URLs.

## Mobile Group Bridge

The Mobile Group Bridge maps virtual Side Panel groups to native Chrome Tab Groups on demand without enforcing native strips everywhere.

- **Scope Keys**: Each synced group is tracked per window under `sub:<id>` for subgroups or `cat:<key>` for categories.
- **Collapsed Native Creation**: Triggering **Sync to Mobile (Chrome Group)** collects non-protected member tabs, wraps them in a collapsed native Chrome Tab Group with matching title and color, and records an Undo snapshot.
- **Majority-Vote Rebinding**: During reconciliation, live tab group IDs rebind to categories or subgroups by strict majority of non-protected member tabs while pruning dead group references.
- **Clean Dissolve**: Clicking **Mobile ×** (**Ungroup from Chrome & Mobile**) removes the native Chrome Tab Group wrapper while keeping tabs open and organized in the Side Panel, with full **Undo** support.

## Directory Layout

- `entrypoints/background.ts`: Service worker lifecycle, tab/window/bookmark listeners, alarm handlers, and `0 ms` auto-route dispatch.
- `entrypoints/sidepanel/`: Side Panel HTML/CSS shell, virtual tree renderers, **Drop into** shelf, **Move to category** popover, **500 ms spring-loaded** drag handlers, **Chrome-aligned right-click context menus**, Bookmarks View, Reorganize sheet, Settings/Activity UI, `settingsAiEngine.ts` (**AI Engine** controls), and `wave8BuiltInAiWiring.ts` (Side Panel `LanguageModel` execution and download progress wiring).
- `src/ai/`: Gemini REST adapter (`gemini-4-helium`), `builtInAiClient.ts` (Side Panel `LanguageModel` session lifecycle, `measureContextUsage` / `contextWindow` checks, `AbortController`, and `session.destroy()` in `finally`), `builtInAiPlanner.ts` (`<= 25`-item batching, `36`-char title trim, `JUNK_SUBGROUP_LABELS` rejection), prompt sanitization, JSON schemas, local intent fallback planner, and provenance hint builder.
- `src/bookmarks/`: Chrome Bookmarks tree normalization, unified 4-section store, toolbar slice helpers, and bookmark undo operations.
- `src/config/`: Canonical constants, default 9-category taxonomy, storage keys, hierarchy bounds, and protected-tab defaults.
- `src/grouping/`: Four-tier precedence resolver, **Multi-Topic Sites** token extractors, subgroup hierarchy policy, category split advisor, Mobile Group Bridge, bookmark reorganization planner/executor, toolbar root retention scoring, message handlers, and `wave8MessageHandler.ts` (`tmto:prepareAiBatch` and re-validated apply handlers `tmto:applyPrecomputedOrganize`, `tmto:applyPrecomputedSplit`, `tmto:finalizeBookmarkReorg`, `tmto:applyPrecomputedFolderAutoSort`).
- `src/models/`: TypeScript interfaces for virtual trees, domain rules, scoped rules, dwell provenance, bookmark reorganization proposals, and `wave8Types.ts` (**AI Engine** mode and Side Panel prep/apply contracts).
- `src/storage/`: Session/local/sync storage envelopes, sharded rule and device sync stores, dwell provenance tracker, window restart rehydration, activity log, and folder color store.
- `src/ui/`: Shared favicon lookup, SVG icon helpers, active-run footer controller, and toast timer utilities.
- `src/utils/`: URL parsing, registrable domain normalization, and query/secret redaction helpers.
- `tests/`: Unit and integration test suites covering routing precedence, dwell provenance, subgroup hierarchy, toolbar retention, sync sharding, and Side Panel workflows.
- `docs/`: Engineering documentation (`ARCHITECTURE.md`, `WORKFLOWS.md`) and `docs/images/` visual reference assets.
- `site/`: OAW Quiet UI Read-the-Docs static Pages source, isolated from WXT builds.
- `scripts/stage_pages.py`: Deterministic Pages staging and link/schema verifier.
- `.github/workflows/pages.yml`: `main`-only GitHub Pages deploy workflow.

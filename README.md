# TMTO - Tab Manager (Too Many Tabs Open)

> **Wave 3 Status (`v0.3.0`):** Wave 3 is shipped (`v0.3.0`, upgraded from Wave 2 / 2C `v0.2.0` and Wave 1 `v0.1.0` at `5ee7c1b`), adding a synced **350-rule domain cache** with pinned **Always Open Here** auto-routing, single-call **`Organize + Intents`** via Gemini 4 **Helium** (`gemini-4-helium`), a **live bottom status strip**, automatic **window restart rehydration** with **Recently Closed Windows**, click-to-flip **`Window N`** focus across local windows, and on-demand **`Send to Mobile`** native tab-group sync—with zero new MV3 permissions and zero Google Cloud OAuth. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for local unpacked Chrome setup and [`AGENTS.md`](AGENTS.md) plus the four-pillar docs below for engineering boundaries.

**TMTO - Tab Manager (Too Many Tabs Open / TMTO)** is a standalone, MIT-licensed Chrome Manifest V3 extension for people who keep dozens of research, shopping, and engineering tabs open across desktop workstations and travel laptops—without paying for workspace subscriptions, granting cloud OAuth scopes, or burning AI quotas in the background.

## Core Problem

Browser tab overload creates four recurring failure modes:

- **Flat list collapse:** Conventional tab managers strip grouping context into undifferentiated text lists.
- **Always-on workspace lock-in:** Heavy sidebar extensions hijack browser state behind custom accounts and subscriptions.
- **Background AI quota drain:** Continuous page polling exhausts free-tier API limits, lags active tabs, and drops state across ephemeral Manifest V3 service workers.
- **Cross-machine window collisions:** Live window mirroring overwrites active work when a desktop workstation and a travel laptop run simultaneously.

## Why Native Chrome Tab Groups Were Replaced

Wave 1 (`v0.1.0`) organized tabs into native `chrome.tabGroups` strips. In desktop Chrome, Chrome's Saved Tab Groups behavior turns native tab groups into persistent zombie chips on the bookmarks and tab strip—and the `chrome.tabGroups` API provides no programmatic cleanup method to suppress or delete those zombie chips when groups close or reorganize.

Wave 2 (`v0.2.0`) moved intent organization into a virtual tree inside **TMTO - Tab Manager** (Left Side Panel). Standard desktop tabs stay native and ungrouped on the tab strip without zombie chips, and users upgrading from Wave 1 can run the **Ungroup Native Strip** helper to flatten leftover native groups. Wave 3 (`v0.3.0`) builds an opt-in **Send to Mobile** bridge on top of that rule: it wraps a Category or Subgroup into a collapsed native Chrome Tab Group only on demand for Android sync, and cleanly dissolves it via `chrome.tabs.ungroup()` while still open so zero closed zombie chips remain.

## Left Side Panel Tab & Intent Manager

TMTO centers daily browsing and on-demand cleanup around seven Wave 2–3 mechanisms:

1. **Single-Row `42px` Header & Virtual Tree:** Toggle the Side Panel from the TMTO toolbar icon or `Alt+Shift+G` (dockable on the left via Chrome Settings -> Appearance -> Side panel position). The `42px` header pairs the tonal **`Organize`** 4-option caret menu (`Organize`, `Organize + Intents`, `Organize All Windows`, `Organize All + Intents`) with an expanding search overlay (`Ctrl+F` / `Cmd+F`), **Undo**, **`+`**, and a single-header **Settings | Activity** switcher. Tabs render under **Variant A1 Balanced (`25%`)** full-across group & subgroup pills with a `16×16` caret tab-icon, trunk/branch lines, and drag-and-drop list reordering backed by **Undo**.
2. **Synced 350-Rule Domain Cache & Pinned Auto-Routing:** Learned and pinned hostname rules sync across machines inside `chrome.storage.sync`. Pinned **Always Open Here** rules route new and navigated tabs into their target Category in `0 ms` with zero AI tokens (waking empty Categories automatically), while standard **Organize** skips Gemini completely in `0 ms` when all eligible tabs already match pinned or high-confidence rules.
3. **Single-Call `Organize + Intents` & Live Status Strip:** When cloud grouping is needed, **Organize + Intents** runs a single combined Gemini 4 **Helium** (`gemini-4-helium`) JSON pass returning both Categories and nested Intent Subgroups with local fallback, while a live bottom status strip displays the active phase (`Local domain rules`, `Sending to Gemini`, `Waiting`, `Received complete`) and a ticking `0.1s` timer.
4. **Window Restart Rehydration & Recently Closed Windows:** Redacted local window fingerprints automatically rehydrate the virtual tree in `0 ms` across Chrome restarts without touching Chrome's `Continue where you left off` or `Ctrl+Shift+T`, and closed organized windows appear under **Recently Closed Windows** with **Reopen window**, **Open here**, and **Dismiss**.
5. **Click-to-Flip Windows & On-Demand `Send to Mobile`:** Clicking a **`Window N`** row under **Other windows and devices** unminimizes and focuses that local window and activates the exact tab (or hover **Pull here** moves it in). Hovering a Category or Subgroup phone toggle wraps non-protected tabs into a collapsed native Chrome Tab Group synced to Android (`On Mobile` badge at rest) and ungroups them cleanly on dissolve.
6. **Bookmark-Backed Save & Close / Restore & Clear:** **Save & Close** persists an intent group into Chrome Bookmarks and closes the live tabs to reclaim RAM, backed by **Undo** reopen. **Restore & clear** reopens saved bookmark tabs into the active window and cleans up the temporary bookmark entry.
7. **Zero-OAuth Per-Device Sync:** Cross-machine visibility uses Chrome's built-in profile sync (`chrome.storage.sync` with an auto-saving **Device Label** and sharded domain rules plus Chrome Bookmarks). **Other windows and devices** lets you cherry-pick tabs across windows and machines with zero Google OAuth login and zero Drive permissions.

## Five-Wave Roadmap

TMTO evolves incrementally across five waves while keeping storage schemas forward-compatible from Wave 1 (`v0.1.0`).

```mermaid
flowchart LR
    W1["Wave 1: Popup MVP (v0.1.0)"] --> W2["Wave 2C: Left Side Panel + Variant A1 Tree + Sync (v0.2.0)"]
    W2 --> W3["Wave 3: Rules Cache + One-Pass Intents + Rehydration + Mobile (v0.3.0)"]
    W3 --> W4["Wave 4: Dwell Previews + Built-in AI (Planned)"]
    W4 --> W5["Wave 5: Opt-In Drag Graduation (Planned)"]
```

| Wave | Scope | Release Status | Surface & Boundaries |
| --- | --- | --- | --- |
| **Wave 1** | Toolbar dropdown popup (`420x580px`), 8 one-word categories, BYOK Gemini 4 Helium + local rules, **Protected Domains** guards, 5-step **Undo** | Shipped (`v0.1.0` at `5ee7c1b`) | Toolbar popup + native `chrome.tabGroups` (superseded by Wave 2 virtual tree) |
| **Wave 2 / 2C** | **TMTO - Tab Manager** Left Side Panel, `42px` header (`Organize` + search overlay), **Variant A1 Balanced (`25%`)** full-across pills + caret tab-icon + trunk/branch lines, drag-and-drop list reordering with **Undo**, single-header **Settings \| Activity** switcher, **Split into Intents**, Bookmark-backed **Save & Close** / **Restore & clear**, zero-OAuth per-device sync, **Ungroup Native Strip** | Shipped (`v0.2.0`) | Left-docked Side Panel, Chrome Bookmarks, `chrome.storage.sync`, zero OAuth |
| **Wave 3** | Synced 350-rule domain cache (`Always Open Here` 0ms auto-route, LFU+LRU eviction), 4-option `Organize` menu with single-call `Organize + Intents`, live bottom status strip (`0.1s` timer), 0ms window restart rehydration + **Recently Closed Windows**, click-to-flip `Window N` focus, on-demand **Send to Mobile** (`On Mobile`) bridge | Shipped (`v0.3.0`) | Zero new MV3 permissions, zero OAuth, `chrome.storage.sync` rule shards |
| **Wave 4** | Optional local dwell previews (`1500 ms` thumbnail/metadata staging) and Chrome Built-in AI (`LanguageModel`) refinement ahead of Gemini 4 fallback | Planned | Opt-in host permissions, on-device model first |
| **Wave 5** | Opt-in manual-drag correction ledger feeding future splits and 3-repeat rule graduation | Planned | Active tree/tab-move provenance listener (dormant until enabled) |

## Architecture Flows

### 1. Rules-First Organize, Single-Call Intents & Live Status Strip

```mermaid
flowchart LR
    A["Open Chrome Tabs (Zero Background AI)"] --> B["Local 350-Rule Cache (Pinned + Learned)"]
    B -- "All Match (0 ms)" --> E["Variant A1 Tree + Live Status Strip"]
    B -- "Unmatched or + Intents" --> C["Single-Call Gemini 4 Helium (MINIMAL) or Local Fallback"]
    C --> E
```

No cloud AI requests fire during normal browsing; pinned **Always Open Here** rules route tabs in `0 ms`, and standard **Organize** skips Gemini when all tabs match pinned or high-confidence rules while keeping pinned, audible, and **Protected Domains** tabs untouched.

### 2. Window Rehydration, Bookmark Parking & On-Demand Mobile Bridge

```mermaid
flowchart LR
    A["Live Virtual Tree"] --> B["Window Fingerprints (Restart Rehydration + Recently Closed)"]
    A --> C["Save and Close -> Chrome Bookmarks -> Restore and clear"]
    A --> D["Hover Send to Mobile -> Collapsed Native Group (Android Sync)"]
    D --> E["Dissolve While Open (Zero Zombie Chips)"]
```

### 3. Zero-OAuth Per-Device Sync

```mermaid
flowchart LR
    A["Workstation (Device Label + 350 Rules)"] --> B["Chrome Storage Sync + Bookmarks"]
    B --> C["Travel Laptop: Other windows and devices"]
    C --> D["Click Window N to Focus or Cherry-Pick Selected Tabs"]
```

## Architecture Commitments

| Area | Commitment |
| --- | --- |
| **Primary UI** | **TMTO - Tab Manager** Left Side Panel (`Alt+Shift+G`), `42px` header (4-option `Organize` menu + search overlay), Variant A1 Balanced `25%` pills, drag reorder with Undo, single-header `Settings \| Activity` switcher, live bottom status strip |
| **Daily AI Cost** | Zero cloud AI tokens during browsing; 0ms pinned & high-confidence rule matching first; single-call `Organize + Intents` via Gemini 4 **Helium** (`gemini-4-helium`) only for unmatched tabs |
| **Sync & Persistence** | Zero-OAuth per-device sync via `chrome.storage.sync` (device snapshots + 350-rule shards) and Chrome Bookmarks; local window fingerprints for 0ms restart rehydration; API keys stay local-only |
| **Resilience** | **Undo** reopen ring; **Recently Closed Windows** archive; pinned, audible, and protected tabs untouched; offline or quota fallback preserves all open tabs |
| **Engineering Budget** | WXT + plain TypeScript; zero Vue, zero WebLLM; every source file `<= 500 lines` |

## Documentation Index

| Document | Audience & Scope |
| --- | --- |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Local build, unpacked Chrome deploy, left Side Panel setup, Wave 1 migration, and live-key smoke checklist |
| [`AGENTS.md`](AGENTS.md) | Engineering rules, visual & writing guardrails, four-pillar boundaries, and `<= 500L` file ceiling |
| [`docs/USE_CASES.md`](docs/USE_CASES.md) | **Pillar 1 — Use Cases:** Personas, category intent design, protected tabs, competitive gaps |
| [`docs/WORKFLOWS.md`](docs/WORKFLOWS.md) | **Pillar 2 — Workflows:** Human UX flows, Side Panel states, and wave boundaries |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | **Pillar 3 — Architecture:** Extension runtime topology, storage & sync design, and wave activation |
| [`docs/SPECIFICATIONS.md`](docs/SPECIFICATIONS.md) | **Pillar 4 — Specifications:** MV3 permissions, module budgets, storage schemas, and AI contracts |

## Repository Structure

- `docs/` — Four-pillar product, UX, architecture, and specification documents
- `entrypoints/` — WXT MV3 extension entrypoints (`sidepanel/`, `background.ts`, `popup/`, `options/`)
- `src/` — Domain TypeScript modules (models, storage, sync, bookmarks, grouping, AI, utilities)
- `tests/` — Vitest unit and stubbed `chrome.*` integration tests
- `scripts/` — Packaging and verification helpers

## License

Released under the [MIT License](LICENSE). Standalone project maintained by Frank Katzenberger (not a fork of Gruper).

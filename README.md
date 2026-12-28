# TMTO - Tab Manager (Too Many Tabs Open)

> **Wave 2C Status (`v0.2.0`):** Wave 2C is implemented on `develop` (upgraded from Wave 1 `v0.1.0` at `5ee7c1b`), replacing native Chrome Tab Groups with **TMTO - Tab Manager** (`Too Many Tabs Open` / `TMTO`) in Chrome's Left Side Panel: a single-row `42px` header (`Organize` split pill + expanding search overlay), **Variant A1 Balanced (`25%`)** full-across group & subgroup pills with a `16×16` caret tab-icon and trunk/branch lines, drag-and-drop list reordering with **Undo**, a single-header **Settings | Activity** switcher, Bookmark-backed **Save & Close** / **Restore & clear**, zero-OAuth per-device sync, and Gemini 4 **Helium** (`gemini-4-helium`) as the default model. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for local unpacked Chrome setup and [`AGENTS.md`](AGENTS.md) plus the four-pillar docs below for engineering boundaries.

**TMTO - Tab Manager (Too Many Tabs Open / TMTO)** is a standalone, MIT-licensed Chrome Manifest V3 extension for people who keep dozens of research, shopping, and engineering tabs open across desktop workstations and travel laptops—without paying for workspace subscriptions, granting cloud OAuth scopes, or burning AI quotas in the background.

## Core Problem

Browser tab overload creates four recurring failure modes:

- **Flat list collapse:** Conventional tab managers strip grouping context into undifferentiated text lists.
- **Always-on workspace lock-in:** Heavy sidebar extensions hijack browser state behind custom accounts and subscriptions.
- **Background AI quota drain:** Continuous page polling exhausts free-tier API limits, lags active tabs, and drops state across ephemeral Manifest V3 service workers.
- **Cross-machine window collisions:** Live window mirroring overwrites active work when a desktop workstation and a travel laptop run simultaneously.

## Why Native Chrome Tab Groups Were Replaced

Wave 1 (`v0.1.0`) organized tabs into native `chrome.tabGroups` strips. In desktop Chrome, Chrome's Saved Tab Groups behavior turns native tab groups into persistent zombie chips on the bookmarks and tab strip—and the `chrome.tabGroups` API provides no programmatic cleanup method to suppress or delete those zombie chips when groups close or reorganize.

Wave 2 (`v0.2.0`) moves intent organization into a virtual tree inside **TMTO - Tab Manager** (Left Side Panel). Standard Chrome tabs stay native on the tab strip without zombie chips, and users upgrading from Wave 1 can run the **Ungroup Native Strip** helper to flatten leftover native groups.

## Left Side Panel Tab & Intent Manager

TMTO centers daily browsing and on-demand cleanup around five Wave 2 / 2C mechanisms:

1. **Single-Row `42px` Header & Virtual Tree:** Toggle the Side Panel from the TMTO toolbar icon or `Alt+Shift+G` (dockable on the left via Chrome Settings -> Appearance -> Side panel position). The `42px` header pairs the tonal **`Organize`** split pill with an expanding search overlay (`Ctrl+F` / `Cmd+F`), **Undo**, **`+`**, and a single-header **Settings | Activity** switcher. Tabs render under **Variant A1 Balanced (`25%`)** full-across group & subgroup pills with a `16×16` caret tab-icon, trunk/branch lines, and drag-and-drop list reordering backed by **Undo**.
2. **Four Custom `16px` Hover Icons:** Tree rows expose custom `16px` SVG hover actions for direct group, subgroup, and tab management—supporting **Split into Intents**, **Save & Close**, **Dissolve Subgroup Up**, **Restore & clear**, and tab/group close without nested context menus.
3. **On-Demand Gemini 4 Intent Splits:** Browsing runs at zero cloud token cost. Triggering **Organize** or **Split into Intents** batches open tab metadata to Gemini 4 (defaulting to **Helium**, `gemini-4-helium`) with local domain/keyword fallback, while keeping pinned tabs, audible tabs, and **Protected Domains** untouched.
4. **Bookmark-Backed Save & Close / Restore & Clear:** **Save & Close** persists an intent group into Chrome Bookmarks and closes the live tabs to reclaim RAM, backed by **Undo** reopen. **Restore & clear** reopens saved bookmark tabs into the active window and cleans up the temporary bookmark entry.
5. **Zero-OAuth Per-Device Sync:** Cross-machine visibility uses Chrome's built-in profile sync (`chrome.storage.sync` with an auto-saving **Device Label** plus Chrome Bookmarks). **Other windows and devices** lets you cherry-pick tabs across windows and machines with zero Google OAuth login and zero Drive permissions.

## Five-Wave Roadmap

TMTO evolves incrementally across five waves while keeping storage schemas forward-compatible from Wave 1 (`v0.1.0`).

```mermaid
flowchart LR
    W1["Wave 1: Popup MVP (v0.1.0)"] --> W2["Wave 2C: Left Side Panel + Variant A1 Tree + Sync (v0.2.0)"]
    W2 --> W3["Wave 3: Dwell Previews (Optional)"]
    W3 --> W4["Wave 4: Built-in AI Refinement (Optional)"]
    W4 --> W5["Wave 5: Opt-In Drag Graduation"]
```

| Wave | Scope | Release Status | Surface & Boundaries |
| --- | --- | --- | --- |
| **Wave 1** | Toolbar dropdown popup (`420x580px`), 8 one-word categories, BYOK Gemini 4 Helium + local rules, **Protected Domains** guards, 5-step **Undo** | Shipped (`v0.1.0` at `5ee7c1b`) | Toolbar popup + native `chrome.tabGroups` (superseded by Wave 2 virtual tree) |
| **Wave 2 / 2C** | **TMTO - Tab Manager** Left Side Panel, `42px` header (`Organize` + search overlay), **Variant A1 Balanced (`25%`)** full-across pills + caret tab-icon + trunk/branch lines, drag-and-drop list reordering with **Undo**, single-header **Settings \| Activity** switcher, **Split into Intents**, Bookmark-backed **Save & Close** / **Restore & clear**, zero-OAuth per-device sync, **Ungroup Native Strip** | Current (`v0.2.0`) | Left-docked Side Panel, Chrome Bookmarks, `chrome.storage.sync`, zero OAuth |
| **Wave 3** | Optional local dwell previews (1500 ms thumbnail/metadata staging) and opener-chain signals | Planned | Opt-in host permissions, zero cloud AI tokens |
| **Wave 4** | Optional Chrome Built-in AI intent clustering ahead of batched Gemini 4 fallback | Planned | Local on-device model first, batched Gemini 4 fallback |
| **Wave 5** | Opt-in manual-drag correction ledger feeding future splits and rule graduation | Planned | Active tree/tab-move provenance listener (dormant until enabled) |

## Architecture Flows

### 1. On-Demand Organize, Split & Virtual Tree

```mermaid
flowchart LR
    A["Open Chrome Tabs (Zero Background AI)"] --> B["42px Side Panel Header (Organize + Search Overlay)"]
    B --> C{"Organize or Split into Intents"}
    C --> D["Gemini 4 Helium or Local Rules"]
    D --> E["Variant A1 Tree (25% Pills + Drag Reorder + Undo)"]
```

No cloud AI requests fire during normal browsing; grouping runs strictly on demand and respects pinned, audible, and **Protected Domains** guards.

### 2. Bookmark-Backed Save & Close / Restore & Clear

```mermaid
flowchart LR
    A["Live Intent Group (Tabs in RAM)"] --> B["Save & Close (Closes Live Tabs + Undo Reopen)"]
    B --> C["Chrome Bookmarks Folder"]
    C --> D["Restore & clear (Reopens Tabs + Clears Entry)"]
```

### 3. Zero-OAuth Per-Device Sync

```mermaid
flowchart LR
    A["Workstation (Device Label)"] --> B["Chrome Storage Sync + Bookmarks"]
    B --> C["Travel Laptop: Other windows and devices"]
    C --> D["Cherry-Pick Selected Tabs (Zero Collisions)"]
```

## Architecture Commitments

| Area | Commitment |
| --- | --- |
| **Primary UI** | **TMTO - Tab Manager** Left Side Panel (`Alt+Shift+G`), `42px` header (`Organize` + search overlay), Variant A1 Balanced `25%` pills, drag reorder with Undo, single-header `Settings \| Activity` switcher |
| **Daily AI Cost** | Zero cloud AI tokens during browsing; local rules and **Protected Domains** first; on-demand Gemini 4 **Helium** (`gemini-4-helium`) |
| **Sync & Persistence** | Zero-OAuth per-device sync via `chrome.storage.sync` and Chrome Bookmarks; API keys stay local-only |
| **Resilience** | **Undo** reopen ring; pinned, audible, and protected tabs untouched; offline or quota fallback preserves all open tabs |
| **Engineering Budget** | WXT + plain TypeScript; zero Vue, zero WebLLM; every source file `<= 500 lines` |

## Documentation Index

| Document | Audience & Scope |
| --- | --- |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Local `v0.2.0` build, unpacked Chrome deploy, left Side Panel setup, Wave 1 migration, and live-key smoke checklist |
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

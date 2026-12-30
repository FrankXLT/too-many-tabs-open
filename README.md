# TMTO - Tab Manager (Too Many Tabs Open)

> **Wave 7 Status (`v0.7.0`):** Wave 7 / 7D is active (`v0.7.0`, advancing from Wave 1–6B `v0.1.0`–`v0.6.x`), pairing per-category **`Tabs` / `Bookmarks`** scope toggles, the **`Entertainment`** default category (migrated seamlessly from legacy `Media`), a unified adaptive Layer-2+ hierarchy (**Subcategory**, **Purpose**, or **Intent**) with configurable **`Max Depth`** and paired **`Min` + `Soft max`** subgroup ceiling (`3` + `12` default) applying loose-remainder and oversized-split pressure, the **Three-Part Category Split Guardrail**, **`Multi-Topic Sites`** scoped quarantine, flat native Chrome CR2023 Settings with zero `history` permission, four-section **Bookmarks and Saved View** with static-caret **`Reorganize ▾`**, synced **350-rule domain cache**, `0 ms` window restart rehydration, and on-demand **`Send to Mobile`**—while reserving **Wave 8 (`v0.8.0`)** for offline Chrome Built-in AI (`LanguageModel`) and optional dwell thumbnail previews. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for local unpacked Chrome setup and [`AGENTS.md`](AGENTS.md) plus the four-pillar docs below for engineering boundaries.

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

TMTO centers daily browsing, bookmark curation, and on-demand cleanup around eight Wave 2–7D mechanisms:

1. **Single-Row `42px` Header & Virtual Tree:** Toggle the Side Panel from the TMTO toolbar icon or `Alt+Shift+G` (dockable on the left via Chrome Settings -> Appearance -> Side panel position). The `42px` header pairs the tonal **`Organize`** 4-option caret menu (`Organize`, `Organize + Intents`, `Organize All Windows`, `Organize All + Intents`) with an expanding search overlay (`Ctrl+F` / `Cmd+F`), **Undo**, **`+`**, a **`28×28` Bookmarks View** toggle (replacing Organize with **Return to Live Tabs** and menu-only **`Reorganize ▾`** with a static trailing caret), and a single-header **Settings | Activity** switcher. Tabs and bookmarks render in `26px` compact rows under **Variant A1 Balanced (`25%`)** pills and **Option A** trunk/branch lines with drag-and-drop reordering backed by 5-step **Undo**.
2. **Per-Category `Tabs` / `Bookmarks` Scopes & `Entertainment` Migration:** Standing categories carry independent **`Tabs`** and **`Bookmarks`** applicability scope toggles (`Inbox` defaults to `Tabs` only; archival/reference vaults like `Archives`, `Manuals`, or `Taxes` can be `Bookmarks` only). Legacy `Media` rules, saved bundles, and defaults migrate seamlessly to **`Entertainment`**.
3. **Unified Adaptive Layer-2+ Hierarchy & Three-Part Split Guardrail:** Subgroups adapt across **Subcategory**, **Purpose**, and **Intent** lenses with configurable **`Max Depth`** (`1` | `2` on Live Tabs, `1` | `2` | `3` on Bookmarks) and a paired **`Min` + `Soft max`** subgroup ceiling (`3` + `12` default) enforcing loose-remainder pressure (keeping 2-tab tethered pairs contiguously adjacent without 2-item header clutter and rejecting generic `"Misc"` subgroups) alongside oversized-split pressure above `Soft max`. Stage 1 flat-list overflow (`9+` live / `12+` bookmarks) resolves internally via Layer-2 subgrouping, whereas Stage 2 promotes a breakaway durable Subcategory only when volume (`15+` live / `30+` bookmarks and `>= 35%` share), slice mass (`5+` live / `10+` bookmarks and `>= 25%` of parent), and anti-binge multi-session persistence pass under the `12`-category Live Tabs cap—surfaced via calm CR2023 banners and Reorganize preview cards.
4. **Flat Native Chrome CR2023 Settings & Zero `history` Permission:** Categories, `Tabs` / `Bookmarks` scope toggles, `Max Depth`, paired **`Min` + `Soft max`** subgroup bounds, Protected Domains, Multi-Topic Sites, and Sync/AI controls live in flat native Chrome CR2023 Settings with zero `history` permission and zero onboarding banners.
5. **Synced 350-Rule Domain Cache, `Multi-Topic Sites` & Three-Drag Graduation:** Learned, pinned, and scoped hostname rules sync across machines inside `chrome.storage.sync`. Broad platforms (`Multi-Topic Sites`, flagged with a **`Multi-topic`** badge) default to scoped rules rather than overriding active task provenance, while 4-tier Intent-Over-Domain precedence, `1500 ms` metadata-only dwell ancestry, and scope-aware Three-Drag Graduation route matches in `0 ms`.
6. **Single-Call `Organize + Intents` & Live Status Strip:** When cloud grouping is needed, **Organize + Intents** runs one batched Gemini 4 **Helium** (`gemini-4-helium`) pass returning Categories and adaptive subgroups with deterministic local fallback, while a live bottom status strip displays the active phase (`Local domain rules`, `Sending to Gemini`, `Waiting`, `Received complete`, `Here is the proposed`) beside a ticking `0.1s` timer.
7. **Four-Section Bookmarks View, Rehydration & `Send to Mobile`:** **Bookmarks and Saved View** separates **Saved & Unloaded** (direct-Category bundles restoring straight to category root + **Recently Closed Windows**), **Bookmarks Toolbar**, **Other Bookmarks**, and **Mobile Bookmarks**, featuring stepped greyscale folder pills (`Folder color` overrides), right-edge toolbar promotion icons, `Subgroup` / `Open in` / `Auto-Sort`, and dry-run **`Reorganize ▾`** (`Accept · Tweak · Reject`). Live windows rehydrate in `0 ms` across Chrome restarts, and **`Send to Mobile`** wraps a group on demand for Android sync without zombie chips.
8. **Zero-OAuth Per-Device Sync:** Cross-machine visibility uses Chrome's built-in profile sync (`chrome.storage.sync` with an auto-saving **Device Label** and sharded domain rules plus Chrome Bookmarks). **Other windows and devices** lets you flip straight to `Window N` or cherry-pick tabs across machines with zero Google OAuth login and zero Drive permissions.

## Wave Roadmap

TMTO evolves incrementally across eight waves while keeping storage schemas forward-compatible from Wave 1 (`v0.1.0`).

```mermaid
flowchart LR
    W1["Wave 1: Popup MVP (v0.1.0)"] --> W2["Wave 2C: Side Panel + Tree + Sync (v0.2.0)"]
    W2 --> W3["Wave 3: Rules + One-Pass Intents + Mobile (v0.3.0)"]
    W3 --> W4["Wave 4–5: Four-Section Bookmarks + Guided Reorganize (v0.4.0–v0.5.0)"]
    W4 --> W6["Wave 6: Multi-Topic Scoped Rules + Dwell Ancestry + 3-Drag Graduation (v0.6.x)"]
    W6 --> W7["Wave 7 / 7D: Scopes + Min/Soft Max + Split Guardrail + CR2023 Settings (v0.7.0)"]
    W7 --> W8["Wave 8: Offline Built-in AI LanguageModel + Optional Thumbnails (v0.8.0, Planned)"]
```

| Wave | Scope | Release Status | Surface & Boundaries |
| --- | --- | --- | --- |
| **Wave 1** | Toolbar dropdown popup (`420x580px`), 8 one-word categories, BYOK Gemini 4 Helium + local rules, **Protected Domains** guards, 5-step **Undo** | Shipped (`v0.1.0` at `5ee7c1b`) | Toolbar popup + native `chrome.tabGroups` (superseded by Wave 2 virtual tree) |
| **Wave 2 / 2C** | **TMTO - Tab Manager** Left Side Panel, `42px` header (`Organize` + search overlay), **Variant A1 Balanced (`25%`)** full-across pills + Option A trunk/branch lines, drag-and-drop reordering with **Undo**, single-header **Settings \| Activity** switcher, **Split into Intents**, Bookmark-backed **Save & Close** / **Restore & clear**, zero-OAuth per-device sync, **Ungroup Native Strip** | Shipped (`v0.2.0`) | Left-docked Side Panel, Chrome Bookmarks, `chrome.storage.sync`, zero OAuth |
| **Wave 3** | Synced 350-rule domain cache (`Always Open Here` 0ms auto-routing, LFU+LRU eviction), 4-option `Organize` menu with single-call `Organize + Intents`, live bottom status strip (`0.1s` timer), 0ms window restart rehydration + **Recently Closed Windows**, click-to-flip `Window N` focus, on-demand **Send to Mobile** (`On Mobile`) bridge | Shipped (`v0.3.0`) | Zero new MV3 permissions, zero OAuth, `chrome.storage.sync` rule shards |
| **Wave 4 – 5** | Full-panel **Bookmarks and Saved View** (`Saved & Unloaded`, `Bookmarks Toolbar`, `Other Bookmarks`, `Subgroup`, `Open in`, `Auto-Sort` `40`-tab cap), Option A toolbar slice promotion, rolling 2-backup guided **`Reorganize`** (`Accept · Tweak · Reject`), narrowed **Other Windows and Devices** rollup | Shipped (`v0.4.0`–`v0.5.0`) | Chrome Bookmarks API + 5-step Undo across Live Tabs & Bookmarks |
| **Wave 6 / 6B** | **Intent-Over-Domain 4-Tier Precedence**, **`Multi-Topic Sites`** quarantine & **Scoped Rules**, metadata-only `1500 ms` dwell provenance (**Search Epochs**, **Pivot Break**, **Launchpad Exemption**, **Co-Dwell Ping-Pong**), scope-aware **Three-Drag Graduation**, four-section Bookmarks View with **Mobile Bookmarks**, stepped greyscale folder pills + **`Folder color`** overrides | Shipped (`v0.6.0`–`v0.6.x`) | Zero new MV3 permissions; default-ON drag graduation |
| **Wave 7 / 7D** | **`Entertainment`** migration from `Media`, per-category **`Tabs` / `Bookmarks`** scope toggles, adaptive Layer-2+ hierarchy (**Subcategory**, **Purpose**, **Intent**) with **`Max Depth`** (`1\|2` live, `1\|2\|3` bookmarks) & paired **`Min` + `Soft max`** subgroup ceiling (`3` + `12` default) with loose-remainder & oversized-split pressure, **Three-Part Category Split Guardrail**, flat native Chrome CR2023 Settings, static caret on **`Reorganize ▾`** | Active (`v0.7.0`) | Zero new MV3 permissions (zero `history` permission) |
| **Wave 8** | Offline Chrome Built-in AI (`LanguageModel`) classification ahead of Gemini 4 fallback, plus optional `<all_urls>` `1500 ms` dwell thumbnail previews | Planned (`v0.8.0`) | Opt-in host permissions, single-browser `LanguageModel` adapter |

## Architecture Flows

### 1. Rules-First Organize, Adaptive Hierarchy & Split Guardrail

```mermaid
flowchart LR
    A["Open Tabs or Bookmarks"] --> B["4-Tier Precedence + Scoped Multi-Topic Rules"]
    B -- "All Match (0 ms)" --> E["Adaptive Tree (Max Depth + Min/Soft Max)"]
    B -- "Unmatched or + Intents" --> C["Batched Gemini 4 Helium (MINIMAL) or Local Fallback"]
    C --> E
    E -- "Stage 1 Overflow (9+ Live / 12+ BM)" --> F["Internal Layer-2+ Subgroups"]
    E -- "Stage 2 Durable + Multi-Session" --> G["Calm CR2023 Category Split Suggestion (<= 12 Live Cap)"]
```

No cloud AI requests fire during normal browsing; pinned and scoped **`Always Open Here`** rules route tabs in `0 ms`, and standard **Organize** skips Gemini when all eligible tabs already match high-confidence rules while keeping pinned, audible, and **Protected Domains** tabs untouched.

### 2. Scoped Taxonomy, Bookmarks View & Mobile Bridge

```mermaid
flowchart LR
    T["CR2023 Settings (Scoped Taxonomy + Min/Soft Max Hierarchy)"] --> V["Live Tabs & Rules Engine (Zero History Permission)"]
    V --> L["Four-Section Bookmarks View (Reorganize ▾)"]
    L --> C["Save and Close -> TMTO Saved -> Direct Restore"]
    L --> M["Send to Mobile -> Collapsed Native Group -> Dissolve While Open"]
```

### 3. Zero-OAuth Per-Device Sync

```mermaid
flowchart LR
    A["Workstation (Device Label + 350 Rules + Scoped Taxonomy)"] --> B["Chrome Storage Sync + Bookmarks"]
    B --> C["Travel Laptop: Other windows and devices"]
    C --> D["Click Window N to Focus or Cherry-Pick Selected Tabs"]
```

## Architecture Commitments

| Area | Commitment |
| --- | --- |
| **Primary UI** | **TMTO - Tab Manager** Left Side Panel (`Alt+Shift+G`), `42px` header (`Organize` 4-option menu, independent Search, Bookmarks View with **Return to Live Tabs** + static-caret **`Reorganize ▾`**), Variant A1 `25%` pills, `26px` compact rows, single-header `Settings \| Activity` switcher with flat native Chrome CR2023 Settings, live bottom status strip |
| **Taxonomy & Hierarchy** | 8 starter categories (`Entertainment` migrated from `Media`), per-category **`Tabs` / `Bookmarks`** scope toggles, adaptive **Subcategory / Purpose / Intent** lenses with **`Max Depth`** (`1\|2` live, `1\|2\|3` bookmarks) & paired **`Min` + `Soft max`** subgroup ceiling (`3` + `12` default, loose-remainder & oversized-split pressure), and **Three-Part Category Split Guardrail** (`<= 12` Live Tabs cap) |
| **Daily AI Cost & Permissions** | Zero cloud AI tokens during browsing; 0ms 4-tier local precedence (`Multi-Topic Sites` scoped rules first); single-call Gemini 4 **Helium** (`gemini-4-helium`) only for unmatched items; zero `history` permission and zero first-run onboarding banners; offline `LanguageModel` reserved for **Wave 8 (`v0.8.0`)** |
| **Sync & Persistence** | Zero-OAuth per-device sync via `chrome.storage.sync` (device snapshots, scoped categories, 350-rule shards) and Chrome Bookmarks; local window fingerprints for 0ms restart rehydration; API keys stay local-only |
| **Resilience** | 5-step **Undo** reopen ring across Live Tabs & Bookmarks; **Recently Closed Windows** archive; rolling 2-backup `TMTO Backups` retention; pinned, audible, and protected tabs untouched |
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

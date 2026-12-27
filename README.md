# Too Many Tabs Open (TMTO)

> **Wave 1 MVP Status:** Wave 1 (`WF-05`) is implemented on `develop` with the `420×580px` three-tab popup, 8 all-enabled one-word default categories (`Productivity`, `Inbox`, `Social`, `Shopping`, `Finance`, `Research`, `Media`, `Travel`), and Gemini 4 **Helium** (`gemini-4-helium`) as the default model. See [`CONTRIBUTING.md`](CONTRIBUTING.md) to load unpacked in Chrome, and [`AGENTS.md`](AGENTS.md) plus the four-pillar docs below for architecture and wave boundaries.

**Too Many Tabs Open (TMTO)** is a standalone, MIT-licensed Chrome Manifest V3 extension for people who keep dozens of research, shopping, and engineering tabs open across both a desktop workstation and a travel laptop—without giving up native Chrome tabs, paying for a workspace subscription, or burning AI quotas in the background.

## The Core Problem

Modern tab-management extensions usually force a bad trade-off:

- **Tab hoarders get scolded** into collapsing everything into flat, context-free text lists.
- **Heavy workspaces hijack the browser** with always-open sidebars, custom accounts, and monthly subscriptions.
- **Background AI organizers burn free-tier quotas** by polling pages continuously, lag the browser, or crash inside ephemeral Manifest V3 service workers.
- **Cross-machine tab sync collides** when an always-running desktop and a travel laptop overwrite each other's active windows.

## The TMTO Thesis

1. **Native Chrome Tabs First (95% Daily Use):** Horizontal or vertical native Chrome Tab Groups remain the primary workspace. The Chrome Side Panel (introduced in Wave 3) stays closed during normal browsing—consuming zero screen width and zero UI memory.
2. **Zero-Token Dwell Staging:** Normal browsing, search query capture, opener-chain tracking, and 1500 ms visible-tab thumbnail previews run strictly locally at **zero cloud token cost**.
3. **Intent Splits On Demand:** Only when you ask (**Organize Ungrouped** / **Clean** in Wave 1 or **Split by intent** in Wave 4) does TMTO cluster tabs using category descriptions, optional exclude hints, and—starting in Wave 4—on-device Chrome Built-in AI ahead of one batched Gemini 4 JSON call (defaulting to Helium).
4. **Bookmark Baseline & Collision-Free Parking:** Standing categories pair one-to-one with Chrome Bookmark folders for baseline resets. Ephemeral groups park out of RAM into non-sensitive per-file Google Drive storage (`drive.file`), ready to reopen on another machine without colliding active windows.

## Five-Wave Implementation Roadmap

TMTO builds incrementally from a tiny, debuggable Wave 1 popup MVP while putting forward-compatible schema hooks in place on Day One—so later waves require zero breaking storage migrations.

```mermaid
flowchart LR
    W1["Wave 1: Popup + Categories + Gemini MVP (WF-05)"] --> W2["Wave 2: Drive Sync + Bookmarks (WF-04)"]
    W2 --> W3["Wave 3: Side Panel + Park (WF-03)"]
    W3 --> W4["Wave 4: Dwell Previews + Splits (WF-01, WF-02)"]
    W4 --> W5["Wave 5: Opt-In Self-Correction (WF-06)"]
```

| Wave | Scope | Bound Workflows | Newly Enabled Surface / Boundary |
| --- | --- | --- | --- |
| **Wave 1** | Toolbar dropdown popup, BYOK Gemini API key + model selector, preloaded category descriptions & exclude hints, protected-tab guards, 5-step Undo | `WF-05` | Toolbar popup only (zero Side Panel, zero Drive OAuth, Day-One dormant hooks) |
| **Wave 2** | Per-file Google Drive sync (pinned `manifest.key`), synced category descriptions & domain fast-rules, 1:1 Bookmark folder baselines & promotion | `WF-04` | `drive.file` OAuth, Chrome Bookmarks, Options page |
| **Wave 3** | On-demand 380px Chrome Side Panel (closed 95% of the day) & Park Group to immutable Drive snapshots for cross-machine reopen | `WF-03` | Side Panel, context menu, 4 keyboard shortcuts |
| **Wave 4** | Silent 1500 ms dwell preview cache, local search-opener graphs, color-matched **Split by intent** (Nano first, batched Flash fallback) | `WF-01`, `WF-02` | Opt-in host permission for dwell previews, optional Built-in AI |
| **Wave 5** | Opt-in manual-drag correction ledger feeding future prompts + rule graduation after 3 repeated identical moves | `WF-06` | Active tab-move provenance listener (dormant until enabled) |

## Conceptual Overview

### 1. Daily Zero-Token Dwell Staging & On-Demand Split

```mermaid
flowchart LR
    A["Native Chrome Tab Group (Side Panel closed)"] --> B["Local Dwell Staging (1500 ms preview + opener)"]
    B --> C{"User triggers Split by intent"}
    C --> D["Color-Matched Subgroups (+ 1-click Undo)"]
```

Normal browsing stops at step **B**—zero cloud API calls fire until you explicitly ask for step **C**.

### 2. Park Group & Cross-Machine Reopen

```mermaid
flowchart LR
    A["Workstation Live Group (tabs in RAM)"] --> B["Park Action (closes live tabs)"]
    B --> C["Per-File Google Drive (non-sensitive JSON)"]
    C --> D["Travel Laptop Reopen (1-click, zero collisions)"]
```

Active browser windows are never synced live; only explicitly parked groups move across machines.

### 3. Bookmark Baseline Synergy

```mermaid
flowchart LR
    A["Chrome Bookmark Folder (canonical tabs)"] --> B["Standing Category Group (1:1 paired tabs)"]
    B --> C["Promote Worthwhile Tab (bookmark-plus)"]
    B --> D["Reload Baseline (close drift, respawn)"]
```

## Key Takeaways

| Area | Commitment |
| --- | --- |
| **Primary UI** | Native Chrome Tab Groups (horizontal or vertical); tiny popup in Wave 1, on-demand 380px Side Panel in Wave 3+ |
| **Daily Cost** | Zero cloud AI tokens during browsing; category descriptions + deterministic rules first; batched Gemini 4 fallback |
| **Privacy & Sync** | Non-sensitive per-file Google Drive scope (`drive.file`); API keys stay local-only |
| **Resilience** | 5-step Undo ring; protected tabs untouched; offline/quota exhaustion falls back safely with zero closed tabs |
| **Engineering Budget** | WXT + plain TypeScript; zero Vue, zero WebLLM; every source file `<= 500 lines` |

## Documentation Map (Four-Pillar Separation)

Start with the pillar matching your question—each document strictly owns its boundary:

| Document | Audience & Scope |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | Engineering rules, visual & writing guardrails, 4-pillar boundaries, and `<= 500L` code ceiling |
| [`docs/USE_CASES.md`](docs/USE_CASES.md) | **Pillar 1 — Use Cases:** Personas, category descriptions & self-correction, protected tabs, competitive gaps |
| [`docs/WORKFLOWS.md`](docs/WORKFLOWS.md) | **Pillar 2 — Workflows:** Human UX for `WF-01`–`WF-06` tagged by wave, popup & Side Panel states, responsive matrix |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | **Pillar 3 — Architecture:** Physical-world bridge, 5-wave activation, Day-One dormant hooks, `drive.file` & CASA rationale |
| [`docs/SPECIFICATIONS.md`](docs/SPECIFICATIONS.md) | **Pillar 4 — Specifications:** Wave-tagged MV3 permissions & module budget, Drive/session JSON schemas, matching & AI contracts |

## Repository Structure

- `docs/` — Four-pillar product, UX, architecture, and specification documents
- `entrypoints/` — WXT MV3 `popup/` & `background.ts` *(Wave 1 MVP implemented)*, `options/` *(Wave 2+)*, and `sidepanel/` *(Wave 3+)*
- `src/` — Domain TypeScript modules (`config`, `models`, `storage`, `grouping`, `ai`, `utils` in Wave 1; `capture`, `drive`, `bookmarks`, `ui` in Waves 2–5)
- `tests/` — Vitest unit and stubbed `chrome.*` integration tests
- `scripts/` — Packaging and verification helpers

## License

Released under the [MIT License](LICENSE). Standalone project maintained by Frank Katzenberger (not a fork of Gruper).

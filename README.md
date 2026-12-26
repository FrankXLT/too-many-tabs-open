# Too Many Tabs Open (TMTO)

> **Wave 0 Status:** Documentation baseline only — zero Chrome extension runtime code yet. See [`AGENTS.md`](AGENTS.md) and the four-pillar docs below before starting Wave 1 implementation.

**Too Many Tabs Open (TMTO)** is a standalone, MIT-licensed Chrome Manifest V3 extension for people who keep dozens of research, shopping, and engineering tabs open across both a desktop workstation and a travel laptop—without giving up native Chrome tabs, paying for a workspace subscription, or burning AI quotas in the background.

## The Core Problem

Modern tab-management extensions usually force a bad trade-off:

- **Tab hoarders get scolded** into collapsing everything into flat, context-free text lists.
- **Heavy workspaces hijack the browser** with always-open sidebars, custom accounts, and monthly subscriptions.
- **Background AI organizers burn free-tier quotas** by polling pages continuously, lag the browser, or crash inside ephemeral Manifest V3 service workers.
- **Cross-machine tab sync collides** when an always-running desktop and a travel laptop overwrite each other's active windows.

## The TMTO Thesis

1. **Native Chrome Tabs First (95% Daily Use):** Horizontal or vertical native Chrome Tab Groups remain the primary workspace. The Chrome Side Panel stays closed during normal browsing—consuming zero screen width and zero UI memory.
2. **Zero-Token Dwell Staging:** Normal browsing, search query capture, opener-chain tracking, and 1500 ms visible-tab thumbnail previews run strictly locally at **zero cloud token cost**.
3. **Intent Splits On Demand:** Only when you ask (**Split by intent** via hotkey, right-click menu, or Side Panel) does TMTO cluster mixed pursuits into color-matched `Category` and `Category - Purpose` tab groups—using on-device Chrome Built-in AI first, one batched Gemini Flash JSON call when needed, or deterministic local rules offline.
4. **Bookmark Baseline & Collision-Free Parking:** Standing categories pair one-to-one with Chrome Bookmark folders for clean baseline resets. Ephemeral groups park out of RAM into non-sensitive per-file Google Drive storage (`drive.file`), ready to reopen on another machine without colliding active windows.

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

| Pillar | Core Commitment |
| --- | --- |
| **Primary UI** | Native Chrome Tab Groups (horizontal or vertical); 380px Side Panel opens only on demand |
| **Daily Cost** | Zero cloud AI tokens during browsing; on-device AI preferred; single batched Flash fallback |
| **Privacy & Sync** | Non-sensitive per-file Google Drive scope (`drive.file`); API keys stay local-only |
| **Resilience** | Every split supports one-click Undo; offline/quota exhaustion falls back safely with zero closed tabs |
| **Engineering Budget** | WXT + plain TypeScript; zero Vue, zero WebLLM; every source file `<= 500 lines` |

## Documentation Map (Four-Pillar Separation)

Start with the pillar matching your question—each document strictly owns its boundary:

| Document | Audience & Scope |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | Engineering rules, visual guardrails, 4-pillar boundaries, and `<= 500L` code ceiling |
| [`docs/USE_CASES.md`](docs/USE_CASES.md) | **Pillar 1 — Use Cases:** Personas, real-world objectives, standing vs. ephemeral pursuits, competitive gaps |
| [`docs/WORKFLOWS.md`](docs/WORKFLOWS.md) | **Pillar 2 — Workflows:** Human UX for `WF-01`–`WF-04`, shortcuts, Side Panel states, responsive matrix |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | **Pillar 3 — Architecture:** Physical-world bridge, `drive.file` & CASA rationale, AI fallback ladder, sync boundaries |
| [`docs/SPECIFICATIONS.md`](docs/SPECIFICATIONS.md) | **Pillar 4 — Specifications:** MV3 permissions, WXT module budget, Drive JSON schemas, matching & AI contracts |

## Repository Structure (Target Wave 1+)

- `docs/` — Four-pillar product, UX, architecture, and specification documents (present in Wave 0)
- `entrypoints/` — WXT MV3 background worker, Side Panel, and Options entrypoints *(Wave 1+)*
- `src/` — Domain TypeScript modules (`config`, `models`, `storage`, `capture`, `grouping`, `ai`, `drive`, `bookmarks`, `ui`, `utils`) *(Wave 1+)*
- `tests/` — Vitest unit and stubbed `chrome.*` integration tests *(Wave 1+)*
- `scripts/` — Packaging and verification helpers *(Wave 1+)*

## License

Released under the [MIT License](LICENSE). Standalone project maintained by Frank Katzenberger (not a fork of Gruper).

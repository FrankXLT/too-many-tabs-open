# AGENTS.md — Too Many Tabs Open (TMTO)

Engineering, design, security, and documentation guardrails for human and AI contributors in `too-many-tabs-open` (`0.8.0`).

## 1. Product Identity & Primary Surface

- **Standalone Repository:** `too-many-tabs-open` is an independent MIT-licensed Chrome MV3 extension, not a fork of Gruper or any other extension.
- **Virtual Two-Level Side Panel Tree:** Renders open tabs inside Chrome's dockable Side Panel across 9 default categories (**Productivity**, **Inbox** with `Tabs only` by default, **Social**, **Shopping**, **Finance**, **Research**, **News**, **Entertainment**, and **Travel**) and adaptive subgroups bounded by **Subgroup size:** **Min** (`3` default) and **Soft max** (`12` default).
- **Minimal Native Tab Groups:** Keeps desktop tab strips flat without `chrome.tabs.group`, except on demand via **Sync to Mobile (Chrome Group)** and **Mobile ×** (**Ungroup from Chrome & Mobile**), or when flattening leftover native groups.
- **Zero-Token Browsing & AI Engine Ladder:** Normal browsing, `openerTabId` inheritance, `1500 ms` dwell provenance, and debounced per-device sync make zero cloud AI calls. AI runs strictly on demand via **Organize + Intents** or **Reorganize**: **Auto** prefers offline Chrome Built-in AI (`LanguageModel`) in the Side Panel for up to 40 unresolved items (`<= 25` per prompt batch) with zero `aiLanguageModelOriginTrial` permission, routes `> 40` items or failover to a saved `gemini-4-helium` JSON request, and keeps a `0 ms` deterministic local-rules fallback.
- **Plain TypeScript Stack:** Build with WXT and strict TypeScript only—zero Vue, React, Tailwind runtime, WebLLM, or WASM weights.
- **Core Surfaces:** Preserve **Drop into** shelves, **Move to category**, **500 ms spring-loaded** auto-expand, **Multi-Topic Sites** (`Multi-topic` badge), **Bookmarks and Saved View** (4 sections, **Folder color**, **Protect from Reorganize**, **Chrome-aligned right-click context menus**), and **Reorganize** dry-run previews (**Kept on Toolbar Root**, **Accept · Tweak · Reject**, rolling 2-backup `TMTO Backups`).

```mermaid
flowchart LR
  User["User Trigger (Organize or Reorganize)"] --> Rules["Local Rules & Multi-Topic Sites"]
  Rules -->|"Side Panel (<= 40 items)"| BuiltIn["Chrome Built-in AI (LanguageModel)"]
  BuiltIn -->|"> 40 items or Failover"| Gemini["Optional Gemini 4 Helium JSON Call"]
  Rules -->|"Key-Only or > 40 items"| Gemini
  BuiltIn --> Output["Virtual Tree or Dry-Run Preview"]
  Gemini --> Output
  Rules -->|"0 ms Fallback"| Output
```

## 2. Visual & UX Guardrails

- **Chrome Refresh Palette:** Target `#ffffff` light and `#1f1f1f` dark surfaces paired with Chrome's 9 tab-group swatch colors (`grey`, `blue`, `red`, `yellow`, `green`, `pink`, `purple`, `cyan`, `orange`).
- **Hard UI Prohibitions:**
  - Zero dark-slate SaaS gradients or glowing hero banners.
  - Zero pill-badge clutter, streak counters, or guilt copy scolding the user.
  - Zero always-open floating overlays or injected page content scripts.
  - Zero `confirm()` or `alert()` dialogs and zero `innerHTML` with untrusted text.
- **Icon & State Discipline:** Keep header action icons hidden at rest (`16×16` single-stroke SVGs shown on hover/focus) and support empty states, inline dark Undo toast bars, active status views, and calm inline offline or quota notices.
- **Semantic HTML & Direct-Noun Rule:** Prefer native `<details>`, `popover="auto"`, and `<button>`. Name headings, table columns, and UI labels with direct nouns (**Overview**, **Setup**, **Guide**, **Settings**)—never self-referential clarity adjectives.
- **Volatile-Feature Rule:** Gate the active Side Panel `LanguageModel` adapter behind `LanguageModel.availability()` in one isolated module with zero `aiLanguageModelOriginTrial` manifest permission, preserving the Gemini 4 plus `0 ms` deterministic local-rules fallback chain.

## 3. Lean Repo Documentation Map

Keep responsibilities distinct across repository documentation and record chronological version history strictly in `CHANGELOG.md`:

| Document / Site | Scope & Owns |
| --- | --- |
| [`README.md`](README.md) | Thesis, visual preview, core features, quick setup, permissions, repo map |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Prerequisites, unpacked Chrome deploy, packaging, Pages preview, PR checklist |
| [`AGENTS.md`](AGENTS.md) | Engineering guardrails, module budgets, `site/` boundary, security, DoD |
| [`CHANGELOG.md`](CHANGELOG.md) | Chronological release notes and version history |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Runtime topology, provenance engine, storage layout, and sync design |
| [`docs/WORKFLOWS.md`](docs/WORKFLOWS.md) | Human interaction flows, shortcuts, Side Panel states, and viewport matrix |
| `site/` | OAW Quiet UI static Read-the-Docs Pages site (staged into `_site/` via `scripts/stage_pages.py`) |

Use standard Mermaid blocks for diagrams, with zero ASCII box art and zero HTML tags inside Mermaid labels.

## 4. Directory Layout & `site/` Isolation Boundary

- **Code Budgets:** Keep every file in `src/`, `entrypoints/`, and `tests/` at `<= 500 lines` (`650 lines` hard ceiling) and every function or method at `<= 100 lines`.
- **Extension Directories:** `entrypoints/` (`background.ts`, `sidepanel/`), `src/` (`config/`, `models/`, `storage/`, `grouping/`, `ai/`, `bookmarks/`, `ui/`, `utils/` with zero circular imports), `tests/` (Vitest suites with mocked `chrome.*`), and `docs/` (`ARCHITECTURE.md`, `WORKFLOWS.md`, `images/`).
- **Pages Isolation Boundary:** `site/` holds the OAW Quiet UI Read-the-Docs Pages source and `scripts/stage_pages.py` stages it into `_site/` (git-ignored). Never import from `site/` or bundle `site/` / `_site/` into `.output/chrome-mv3`.
- **Root Hygiene:** Keep only manifests and governance files at root (`README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `AGENTS.md`, `LICENSE`, `.gitignore`, `package.json`, `package-lock.json`, `wxt.config.ts`, `tsconfig.json`, `vitest.config.ts`). Store temporary notes and scripts outside the repo.

## 5. MV3 & Security Non-Negotiables

- **Service Worker Resilience:** Persist the virtual tree, provenance, activity log, sync debounce alarms, and 5-step `Ctrl+Z` Undo ring in `chrome.storage.local`, `chrome.storage.session`, and `chrome.alarms`—never rely on long-lived RAM state.
- **Least-Privilege Permissions:** Declare exact **7 `permissions`** (`tabs`, `tabGroups`, `storage`, `sidePanel`, `bookmarks`, `alarms`, `favicon`) and **1 single-origin `host_permissions`** (`https://generativelanguage.googleapis.com/*`). Never request `<all_urls>`, `history`, or Google OAuth.
- **Zero Secrets & Schema Safety:** Never commit keys, `key.pem`, or `.env`. Keep `geminiApiKey` in `chrome.storage.local`, scrub URL secrets/emails before sync or AI calls, preserve `schemaVersion: 1` envelopes with unknown fields, and never sync ephemeral integer IDs (`tabId`, `windowId`, `groupId`, `bookmarkFolderId`).
- **Per-Device Sync Limits:** Namespace per-device sync keys under `tmto:sync:dev:<deviceId>:*`, respecting Chrome's `8,192 B` item and `102,400 B` total `chrome.storage.sync` quotas.
- **Protected Tabs & Command Limit:** Leave pinned, audible, and configured protected-domain tabs untouched during organize and bulk-close actions, and respect the 4-key MV3 `commands` limit (`Alt+Shift+G`).

## 6. Verification & Git Hygiene

- **Branches & Publish Gate:** Integrate on `develop` and merge reviewed releases into `main`. Respect `allow_chained_publish=False`—never push or publish store archives without explicit confirmation, and never commit `.output/`, `_site/`, or `*.zip`.
- **Default Packaging:** Verify `.output/chrome-mv3`, `.output/too-many-tabs-open-0.8.0-chrome.zip`, and staged `_site/` build cleanly before handoff.
- **Definition of Done:** Pass `npm run typecheck`, `npm test`, `npx wxt build`, `npx wxt zip`, `python3 scripts/stage_pages.py --out _site --check`, and a headless visual geometry check across narrow side-panel, split, and desktop viewports with proofs saved outside the repo.

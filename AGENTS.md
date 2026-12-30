# AGENTS.md — Too Many Tabs Open (TMTO)

Engineering, design, security, and documentation guardrails for human and AI contributors in `too-many-tabs-open` (`0.7.0`).

## 1. Product Identity & Primary Surface

- **Standalone Repository:** `too-many-tabs-open` is an independent MIT-licensed Chrome Manifest V3 extension, not a fork of Gruper or any other extension.
- **Virtual Two-Level Side Panel Tree:** TMTO renders open tabs inside Chrome's dockable Side Panel across 9 default categories (**Productivity**, **Inbox** with `Tabs only` by default, **Social**, **Shopping**, **Finance**, **Research**, **News**, **Entertainment**, and **Travel**) and adaptive subgroups bounded by **Subgroup size:** **Min** (`3` default) and **Soft max** (`12` default).
- **Minimal Native Tab Groups:** TMTO keeps desktop tab strips flat without calling `chrome.tabs.group`, except on demand via **Sync to Mobile (Chrome Group)** and **Mobile ×** (**Ungroup from Chrome & Mobile**), or when flattening leftover native groups.
- **Zero-Token Browsing:** Normal browsing, `openerTabId` inheritance, `1500 ms` dwell provenance, and debounced per-device sync make zero cloud AI calls. AI runs strictly on demand via **Organize + Intents** or **Reorganize** with one batched `gemini-4-helium` JSON request, falling back to local rules offline.
- **Plain TypeScript Stack:** Build with WXT and strict TypeScript only, with zero Vue, zero React, zero Tailwind runtime, and zero bundled WebLLM or WASM weights.
- **Core Side Panel Surfaces:** Preserve **Drop into** unloaded-category drag shelves, the **Move to category** picker, **500 ms spring-loaded** auto-expand, **Multi-Topic Sites** (`Multi-topic` badge), **Bookmarks and Saved View** (4 sections, **Folder color**, **Protect from Reorganize**, **Chrome-aligned right-click context menus**), and **Reorganize** dry-run previews (**Kept on Toolbar Root**, **Accept · Tweak · Reject**, rolling 2-backup `TMTO Backups`).

```mermaid
flowchart LR
  User["User Trigger (Organize or Reorganize)"] --> Rules["Local Rules & Multi-Topic Sites"]
  Rules -.->|"Planned (Reserved Adapter)"| BuiltIn["Chrome LanguageModel (Not Active in 0.7.0)"]
  Rules --> Gemini["Gemini 4 Helium JSON Call"]
  BuiltIn -.-> Gemini
  Gemini --> Output["Virtual Tree or Dry-Run Preview"]
  Rules --> Output
```

## 2. Visual & UX Guardrails

- **Chrome Refresh Palette:** Target daylight `#ffffff` and dark `#1f1f1f` surfaces paired with Chrome's 9 tab-group swatch colors (`grey`, `blue`, `red`, `yellow`, `green`, `pink`, `purple`, `cyan`, `orange`).
- **Hard UI Prohibitions:**
  - Zero dark-slate SaaS gradients or glowing hero banners.
  - Zero pill-badge clutter, streak counters, or guilt copy scolding the user.
  - Zero always-open floating overlays or injected page content scripts.
  - Zero `confirm()` or `alert()` dialogs and zero `innerHTML` with untrusted text.
- **Icon Discipline:** Keep header action icons hidden at rest and reveal `16×16` single-stroke custom SVGs on hover or focus.
- **Mandatory View States:** Support empty-window states, quiet at-rest headers, inline dark Undo toast bars, active status and activity views, and calm inline offline or quota notices.
- **Semantic HTML:** Prefer native `<details>`, `popover="auto"`, and `<button>` elements over custom JavaScript overlays.
- **Volatile-Feature Rule:** Chrome Built-in AI (`LanguageModel`) is a volatile single-browser API. Gate every call behind `LanguageModel.availability()`, isolate it in one adapter module, and keep the Gemini 4 plus deterministic local-rules fallback chain intact.
- **Direct-Noun Writing Rule:** Never attach self-referential clarity adjectives to headings, table columns, or UI labels. Use direct nouns such as **Meaning**, **Overview**, **Setup**, **Guide**, or **Settings**.

## 3. Documentation Separation

Keep responsibilities distinct across repository documentation. Update the owning document whenever behavior, schemas, or workflows change, and record version history strictly in `CHANGELOG.md`.

| Document | Scope & Owns | Excluded Here |
| --- | --- | --- |
| [`README.md`](README.md) | Thesis, visual tour, core features, install steps, permissions, doc index | Deep wire schemas, step-by-step troubleshooting |
| [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md) | Everyday usage, shortcuts, Side Panel views, settings reference | Internal TypeScript modules, REST payloads |
| [`CHANGELOG.md`](CHANGELOG.md) | Release notes and chronological version history | Current architecture or contributor setup |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Prerequisites, local Chrome deploy, packaging, checks, manual checklist | Deep schema contracts, UI pixel specs |
| [`docs/USE_CASES.md`](docs/USE_CASES.md) | Personas, objectives, standing categories, protected-tab rationale | JSON payloads, `chrome.*` APIs, wire schemas |
| [`docs/WORKFLOWS.md`](docs/WORKFLOWS.md) | Human interaction flows, shortcuts, Side Panel states, responsive matrix | Internal TS modules, REST payloads, JSON schemas |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Runtime topology, provenance engine, storage layout, sync design | Field-by-field JSON schemas, end-user tutorials |
| [`docs/SPECIFICATIONS.md`](docs/SPECIFICATIONS.md) | MV3 permissions, storage/sync/bookmark schemas, AI and grouping contracts | Marketing copy, persona storytelling |
| [`AGENTS.md`](AGENTS.md) | Engineering guardrails, module budgets, security invariants, DoD | End-user guides, release notes |

Use standard Mermaid blocks for all diagrams, with zero ASCII box art and zero HTML tags inside Mermaid labels.

## 4. Modularity & Directory Hygiene

- **File Budget:** Keep every file in `src/`, `entrypoints/`, and `tests/` at `<= 500 lines` (`650 lines` absolute emergency ceiling). Split cohesive domain modules instead of creating micro-file sprawl.
- **Function Budget:** Keep every function and method at `<= 100 lines`.
- **Directory Layout:**
  - `entrypoints/` — WXT Manifest V3 entrypoints (`background.ts` and `sidepanel/`).
  - `src/` — Domain modules (`config/`, `models/`, `storage/`, `grouping/`, `ai/`, `bookmarks/`, `ui/`, `utils/`) with zero circular dependencies.
  - `tests/` — Vitest unit and integration suites with mocked `chrome.*` stubs.
  - `docs/` — Architecture, workflow, specification, use-case, and user-guide documents plus `docs/images/`.
- **Repo Root Hygiene:** Keep only manifests and governance files at the repository root (`README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `AGENTS.md`, `LICENSE`, `.gitignore`, `package.json`, `package-lock.json`, `wxt.config.ts`, `tsconfig.json`, `vitest.config.ts`). Never create a repo-root `scratch/` directory; place temporary notes or scripts outside the repository in the session directory.

## 5. Manifest V3 & Security Non-Negotiables

- **Service Worker Resilience:** Never rely on long-lived RAM state. Persist the virtual tree, provenance, activity log, sync debounce alarms, and 5-step `Ctrl+Z` Undo ring in `chrome.storage.local`, `chrome.storage.session`, and `chrome.alarms`.
- **Least-Privilege Permissions:** Declare exact **7 `permissions`** (`tabs`, `tabGroups`, `storage`, `sidePanel`, `bookmarks`, `alarms`, `favicon`) and **1 single-origin `host_permissions`** (`https://generativelanguage.googleapis.com/*`). Never request `<all_urls>`, `history`, or Google OAuth.
- **Zero Secrets in Repo or Sync:** Never commit API keys, OAuth secrets, `key.pem`, or `.env` files. Keep `geminiApiKey` strictly in `chrome.storage.local`, and scrub URL secrets and email addresses before sync writes or AI requests.
- **Schema Evolution & Sync Safety:** Preserve `schemaVersion: 1` envelopes with unknown-field preservation across local and synced JSON documents. Never sync ephemeral integer IDs (`tabId`, `windowId`, `groupId`, `bookmarkFolderId`).
- **Per-Device Sync Limits:** Namespace per-device sync keys strictly under `tmto:sync:dev:<deviceId>:*`, respecting Chrome's `8,192 B` per-item and `102,400 B` total `chrome.storage.sync` quotas.
- **Protected-Tab Invariant:** Pinned tabs, audible tabs, and configured protected domains remain untouched during automatic grouping, organize, and bulk-close actions.
- **Keyboard Shortcut Limit:** Chrome MV3 `commands` permits at most 4 `suggested_key` bindings (currently 1: `Alt+Shift+G`).

## 6. Verification & Git Hygiene

- **Branches:** Maintain `main` for stable releases and `develop` for active integration. Merge reviewed changes from `develop` into `main` rather than committing directly to `main`.
- **Publish Gate:** Respect `allow_chained_publish=False`. Never push to remote or publish store archives without explicit confirmation.
- **Default Packaging:** Run `npx wxt build` and `npx wxt zip` before handoff, verifying `.output/chrome-mv3` and `.output/too-many-tabs-open-0.7.0-chrome.zip` exist cleanly. Never commit `.output/` or `*.zip`.
- **Definition of Done:** Pass `npx tsc --noEmit`, `npx vitest run`, `npx wxt build`, `npx wxt zip`, and a headless visual geometry check across narrow side-panel, split, and desktop viewports with screenshot proofs saved outside the repository.

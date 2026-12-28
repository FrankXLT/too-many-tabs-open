# AGENTS.md — Too Many Tabs Open (TMTO)

Engineering and design guardrails for every human and AI contributor working inside `too-many-tabs-open`.

## 1. Product Identity & Primary Surface

- **Standalone Repository:** `too-many-tabs-open` is an independent MIT-licensed Chrome Manifest V3 extension (not a fork of Gruper or any other extension).
- **Left Side Panel Tab & Intent Manager (Wave 2+):** Closed named native Chrome Tab Groups automatically persist into Chrome Saved Tab Groups with zero extension API to read or delete closed chips. Wave 2 replaces native tab-group creation with TMTO's own **virtual two-level tab tree** (8 one-word Categories + nested Intent subgroups) inside Chrome's native Side Panel (dockable left or right), sorting real Chrome tabs contiguously without calling `chrome.tabs.group`.
- **Zero-Token Browsing:** Normal browsing, `openerTabId` inheritance, tab reconciliation, and debounced per-device sync snapshots MUST trigger **zero** cloud AI calls. AI runs strictly on demand when the user invokes **Organize Window / All Windows** or **Split into Intents** (`WF-02`), preferring on-device Chrome Built-in AI when enabled in Wave 4 and falling back to one batched Gemini 4 Helium JSON call (and deterministic local rules offline).
- **No Framework Bloat:** Use **WXT + plain TypeScript** (strict mode) with zero Vue, zero React, zero Tailwind runtime bloat, and zero bundled WebLLM / WASM weights.

## 2. Visual & UX Guardrails (Calm Daylight Native Chrome Material)

- **Aesthetic Target:** Match native Chrome Material You / daylight calm surfaces (`#FFFFFF` / `#F8F9FA` panels, subtle hairline dividers `#E0E3E7`, neutral charcoal typography, Chrome's own 9 tab-group swatch dots for identity).
- **Hard UI Prohibitions:**
  - Zero dark-slate marketing/SaaS gradients or glowing hero banners.
  - Zero colored pill-badge clutter, streak counters, guilt nudges, or "you have too many tabs" scolding copy.
  - Zero always-open floating overlays or injected page content scripts for UI chrome.
  - Zero browser-native `confirm()` / `alert()` dialogs and zero `innerHTML` with untrusted text.
  - Header action icons stay hidden at rest and reveal on hover/focus (`16×16` single-stroke custom SVGs).
- **States Mandatory on Every View:** Empty window, quiet at-rest headers, inline dark Undo toast bar after closes/save-and-close, active run / Activity log view, and calm inline offline/quota fallback notices.
- **Modern Web Guidance Policy:**
  - Default target: Chrome MV3 desktop stable (Baseline Widely Available + Chrome-native APIs).
  - Use semantic HTML (`<details>`, `popover="auto"`, native `<button>`) before custom JS overlays.
  - **Volatile-Feature Rule:** Chrome Built-in AI (`LanguageModel` / Prompt API) is a volatile single-browser API. Gate every call behind `LanguageModel.availability()`, isolate it in one adapter module, and always maintain the Gemini 4 + deterministic domain-rule fallback chain. Note: `modern-web-guidance` gates its `language-model` guide pending explicit opt-in (`npx modern-web-guidance@latest set-allow-volatile-features`).
- **Direct-Noun Writing Rule:** Never put self-referential clarity adjectives on headings, table columns, or UI labels (forbid phrases like *"Plain-Language Meaning"*, *"Clear Overview"*, *"Simple Setup"*, *"Easy Guide"*, or *"Intuitive Controls"*). Use direct nouns such as **Meaning**, **Definition**, **Overview**, **Steps**, or **Settings**.

## 3. Four-Pillar Documentation Separation (Strict Boundary)

Never blur concerns across pillars. Update the matching pillar whenever behavior, boundaries, or schemas change:

| Pillar | File | Owns | Forbidden Here |
| --- | --- | --- | --- |
| Overview | `README.md` | Thesis, problem statement, 5-wave roadmap, progressive Mermaid diagrams, index | Deep wire schemas, exhaustive edge-case specs |
| Pillar 1 | `docs/USE_CASES.md` | Personas, objectives, standing categories vs. nested intent subgroups, protected tabs, competitive gaps | JSON payloads, `chrome.*` APIs, wire schemas |
| Pillar 2 | `docs/WORKFLOWS.md` | Human UX (`WF-01`–`WF-06`), wave tags, shortcuts, icon vocabulary, Side Panel states, responsive matrix | Internal TS modules, REST payloads, JSON schemas |
| Pillar 3 | `docs/ARCHITECTURE.md` | Physical-world bridge, 5-wave activation boundaries, virtual tree & zero-OAuth sync rationale | Full field-by-field JSON schemas, step-by-step UI copy |
| Pillar 4 | `docs/SPECIFICATIONS.md` | MV3 permissions, WXT `<= 500L` module budget, storage/sync/Bookmark schemas, matching/AI contracts | Marketing narrative, persona storytelling |

- Use standard Markdown **Mermaid** blocks for all diagrams; **zero ASCII box art** and **zero HTML tags** inside Mermaid labels.

## 4. Code & Modularity Budget (Five-Wave Rollout)

- **Incremental Five-Wave Delivery:** Wave 1 (`v0.1.0`) shipped the toolbar popup MVP (`WF-05`). Wave 2 (`v0.2.0`) replaces native grouping with the **Left Side Panel Tab & Intent Manager**, virtual two-level tree, custom 16px hover icons, Gemini 4 Helium **Split into Intents** (`WF-02`), Bookmark-backed **Save and Close / Restore and clear** (`WF-04`), and zero-OAuth per-device `chrome.storage.sync` (`WF-03`). Later waves add optional dwell previews / Built-in AI (`WF-01`, Wave 4) and opt-in drag-correction graduation (`WF-06`, Wave 5).
- **File Ceiling:** Every source file (`src/**`, `entrypoints/**`, `tests/**`) targets **`<= 500 lines`** (`650 lines` absolute emergency ceiling). Split by cohesive domain responsibility—never create micro-file sprawl.
- **Function Ceiling:** Every function/method MUST stay **`<= 100 lines`**.
- **Directory Hygiene:**
  - `entrypoints/` — WXT MV3 entrypoints (`background.ts`, `sidepanel/` [Wave 2+]).
  - `src/` — Domain modules (`config/`, `models/`, `storage/`, `capture/`, `grouping/`, `ai/`, `bookmarks/`, `ui/`, `utils/`), zero circular dependencies.
  - `tests/` — Unit & integration tests (Vitest + mocked `chrome.*` stubs).
  - `scripts/` — Build, packaging, or verification helpers.
  - **Repo Root:** Manifests and governance docs only (`README.md`, `AGENTS.md`, `LICENSE`, `.gitignore`, `package.json`, `wxt.config.ts`, `tsconfig.json`, `vitest.config.ts`). Never create a repo-root `scratch/` directory; store temporary notes/scripts in the session brain directory.

## 5. Manifest V3 & Security Non-Negotiables

- **Service Worker Resilience:** Never rely on long-lived RAM state. Persist the virtual tree, opener inheritance guards, assignment provenance, activity log, sync debounce alarms, and the 5-step full tab-reopen Undo ring to `chrome.storage.session` / `chrome.storage.local` / `chrome.alarms`.
- **Least-Privilege Permissions:** Wave 2 declares `tabs`, `tabGroups` (strictly for the one-click `Ungroup Native Strip` migration helper), `storage`, `sidePanel`, `bookmarks`, and `alarms` — zero `<all_urls>` host warning and zero Google Cloud OAuth. Optional future Google Drive backup uses only `drive.file` (never `drive` or `drive.readonly`). Optional dwell thumbnails in Wave 4 use `optional_host_permissions`.
- **Zero Secrets in Repo or Sync:** Never commit OAuth client secrets, Gemini API keys, `key.pem`, or `.env` files. Users supply their own optional Gemini API key stored locally in `chrome.storage.local` (never written to `chrome.storage.sync` or Bookmarks). Scrub URL secrets and email addresses before every sync write.
- **Schema Evolution & Cross-Machine Safety:** Keep `schemaVersion: 1` envelopes with **unknown-field preservation** across all synced/local JSON documents. Never sync ephemeral machine-local integer IDs (`tabId`, `windowId`, `groupId`, or raw `bookmarkFolderId`). Namespace per-device sync keys strictly by `deviceId` (`tmto:sync:dev:<deviceId>:*`), respecting Chrome's `8,192B` per-item and `102,400B` total `storage.sync` limits.
- **Protected-Tab Invariant:** Pinned tabs, active audio/call tabs, and user-protected local admin domains MUST remain untouched during automatic grouping, split, or bulk-close operations.
- **Keyboard Shortcut Limit:** Chrome MV3 top-level `commands` permits at most **4** `suggested_key` bindings. Never add a 5th `suggested_key`.

## 6. Verification & Git Hygiene

- **Branches:** `main` (stable milestones) and `develop` (active integration). Never commit directly to `main` after Wave 0 except via fast-forward or reviewed merges from `develop`.
- **Stage & Preview Gate:** Respect `allow_chained_publish=False` when instructed; do not push or publish packages without explicit confirmation.
- **Default Packaging Step (Every MVP Build):** At the finish of every MVP milestone before handoff, run `npx wxt build` and `npx wxt zip` by default, verifying both the unpacked output folder (`.output/chrome-mv3`) and the store-ready zip archive (`.output/*-chrome.zip`) exist cleanly (never commit `.output/` or `*.zip`).
- **Definition of Done (Wave 1+):** `tsc --noEmit` + Vitest unit suite + default packaging step (`npx wxt build` and `npx wxt zip`) + headless DOM geometry/screenshot gate across `390px` popup/Side Panel, `900px` split view, and `1440px` desktop viewports (saving proofs outside the repo in the session artifact directory).


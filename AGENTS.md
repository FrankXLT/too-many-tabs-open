# AGENTS.md — Too Many Tabs Open (TMTO)

Engineering and design guardrails for every human and AI contributor working inside `too-many-tabs-open`.

## 1. Product Identity & Primary Surface

- **Standalone Repository:** `too-many-tabs-open` is an independent MIT-licensed Chrome Manifest V3 extension (not a fork of Gruper or any other extension).
- **Native Chrome Tabs First (95% Daily Use):** Horizontal or vertical native Chrome Tab Groups are the primary workspace. The Side Panel MUST stay closed during ordinary browsing, consuming zero viewport width and zero background UI memory.
- **Zero-Token Dwell Staging:** Normal browsing, search query capture, opener-chain tracking, and 1500 ms visible-tab thumbnail capture MUST trigger **zero** cloud AI calls. AI runs strictly on demand when the user invokes **Group Tabs** (`WF-05`, Wave 1) or **Split by intent** (`WF-02`, Wave 4), preferring on-device Chrome Built-in AI when enabled in Wave 4 and falling back to one batched Gemini Flash JSON call.
- **No Framework Bloat:** Use **WXT + plain TypeScript** (strict mode) with zero Vue, zero React, zero Tailwind runtime bloat, and zero bundled WebLLM / WASM weights.

## 2. Visual & UX Guardrails (Calm Daylight Native Chrome Material)

- **Aesthetic Target:** Match native Chrome Material You / daylight calm surfaces (`#FFFFFF` / `#F8F9FA` panels, subtle hairline dividers `#E0E3E7`, neutral charcoal typography, Chrome's own 9 tab-group swatch dots for identity).
- **Hard UI Prohibitions:**
  - Zero dark-slate marketing/SaaS gradients or glowing hero banners.
  - Zero colored pill-badge clutter, streak counters, guilt nudges, or "you have too many tabs" scolding copy.
  - Zero always-open floating overlays or injected page content scripts for UI chrome.
  - Secondary diagnostics, token counters, raw opener graphs, and sync logs live **only** inside an opt-in, collapsed `<details>` **Inspect** footer drawer.
- **States Mandatory on Every View:** Empty window, unviewed tab placeholder, active dwell/unsaved count, inline undo link after splits, and calm inline offline/quota fallback notices.
- **Modern Web Guidance Policy:**
  - Default target: Chrome MV3 desktop stable (Baseline Widely Available + Chrome-native APIs).
  - Use semantic HTML (`<details>`, `popover="auto"`, native `<button>`) before custom JS overlays.
  - **Volatile-Feature Rule:** Chrome Built-in AI (`LanguageModel` / Prompt API) is a volatile single-browser API. Gate every call behind `LanguageModel.availability()`, isolate it in one adapter module, and always maintain the Gemini Flash + deterministic domain-rule fallback chain. Note: `modern-web-guidance` gates its `language-model` guide pending explicit opt-in (`npx modern-web-guidance@latest set-allow-volatile-features`).
- **Direct-Noun Writing Rule:** Never put self-referential clarity adjectives on headings, table columns, or UI labels (forbid phrases like *"Plain-Language Meaning"*, *"Clear Overview"*, *"Simple Setup"*, *"Easy Guide"*, or *"Intuitive Controls"*). Use direct nouns such as **Meaning**, **Definition**, **Overview**, **Steps**, or **Settings**.

## 3. Four-Pillar Documentation Separation (Strict Boundary)

Never blur concerns across pillars. Update the matching pillar whenever behavior, boundaries, or schemas change:

| Pillar | File | Owns | Forbidden Here |
| --- | --- | --- | --- |
| Overview | `README.md` | Thesis, problem statement, 5-wave roadmap, progressive Mermaid diagrams, index | Deep wire schemas, exhaustive edge-case specs |
| Pillar 1 | `docs/USE_CASES.md` | Personas, objectives, standing vs. ephemeral pursuits, self-correction & protected tabs, competitive gaps | JSON payloads, `chrome.*` APIs, wire schemas |
| Pillar 2 | `docs/WORKFLOWS.md` | Human UX (`WF-01`–`WF-06`), wave tags, shortcuts, popup & Side Panel states, responsive matrix | Internal TS modules, REST payloads, JSON schemas |
| Pillar 3 | `docs/ARCHITECTURE.md` | Physical-world bridge, 5-wave activation boundaries, Day-One dormant hooks, `drive.file` & CASA rationale | Full field-by-field JSON schemas, step-by-step UI copy |
| Pillar 4 | `docs/SPECIFICATIONS.md` | MV3 permissions, WXT `<= 500L` module budget, Drive/session JSON schemas, matching/AI contracts | Marketing narrative, persona storytelling |

- Use standard Markdown **Mermaid** blocks for all diagrams; **zero ASCII box art** and **zero HTML tags** inside Mermaid labels.

## 4. Code & Modularity Budget (Five-Wave Rollout, Wave 1+)

- **Incremental Five-Wave Delivery:** Ship Wave 1 as a tiny toolbar dropdown popup MVP (`WF-05`: Gemini API key + model selector + preloaded category descriptions + Group/Undo, zero Side Panel, zero Drive OAuth), while laying down dormant Day-One schema hooks so Waves 2–5 add Drive sync + Bookmarks (`WF-04`), Side Panel + Park (`WF-03`), Dwell Previews + Intent Splits (`WF-01`/`WF-02`), and Opt-In Self-Correction (`WF-06`) with zero breaking storage migrations.
- **File Ceiling:** Every source file (`src/**`, `entrypoints/**`, `tests/**`) targets **`<= 500 lines`** (`650 lines` absolute emergency ceiling). Split by cohesive domain responsibility—never create micro-file sprawl.
- **Function Ceiling:** Every function/method MUST stay **`<= 100 lines`**.
- **Directory Hygiene:**
  - `entrypoints/` — WXT MV3 entrypoints (`background.ts`, `popup/` [Wave 1], `sidepanel/` [Wave 3], `options/` [Wave 2+]).
  - `src/` — Domain modules (`config/`, `models/`, `storage/`, `capture/`, `grouping/`, `ai/`, `drive/`, `bookmarks/`, `ui/`, `utils/`), zero circular dependencies.
  - `tests/` — Unit & integration tests (Vitest + mocked `chrome.*` stubs).
  - `scripts/` — Build, packaging, or verification helpers.
  - **Repo Root:** Manifests and governance docs only (`README.md`, `AGENTS.md`, `LICENSE`, `.gitignore`, and future `package.json`, `wxt.config.ts`, `tsconfig.json`). Never create a repo-root `scratch/` directory; store temporary notes/scripts in the session brain directory.
- **Wave 0 / Wave 0B Rule:** Keep Wave 0 and Wave 0B strictly documentation-only — zero Chrome extension runtime source code until approved.

## 5. Manifest V3 & Security Non-Negotiables

- **Service Worker Resilience:** Never rely on long-lived RAM state. Persist opener chains, pending dwell metadata, assignment provenance, and the 5-step Undo ring to `chrome.storage.session` / `chrome.storage.local` immediately.
- **Least-Privilege Permissions:** Request **only** `https://www.googleapis.com/auth/drive.file` (non-sensitive per-file scope, introduced in Wave 2) — **never** `drive` or `drive.readonly`. Never request `<all_urls>` silently when optional host permissions satisfy opt-in dwell thumbnails in Wave 4 (see `docs/SPECIFICATIONS.md` §1.2).
- **Zero Secrets in Repo:** Never commit OAuth client secrets, Gemini API keys, `key.pem`, or `.env` files. Users supply their own optional Gemini API key stored locally in extension storage (never synced to Google Drive JSON files).
- **Schema Evolution & Cross-Machine Safety:** Keep `schemaVersion: 1` envelopes with **unknown-field preservation** across all synced/local JSON documents. Never sync ephemeral machine-local integer IDs (`tabId`, `windowId`, `groupId`, or raw `bookmarkFolderId`). Key everything by stable UUIDs and canonical bookmark paths.
- **Protected-Tab Invariant:** Pinned tabs, active audio/call tabs, and user-protected local admin domains MUST remain untouched during automatic grouping or split operations.
- **Keyboard Shortcut Limit:** Chrome MV3 top-level `commands` permits at most **4** `suggested_key` bindings. Never add a 5th `suggested_key`.

## 6. Verification & Git Hygiene

- **Branches:** `main` (stable milestones) and `develop` (active integration). Never commit directly to `main` after Wave 0 except via fast-forward or reviewed merges from `develop`.
- **Stage & Preview Gate:** Respect `allow_chained_publish=False` when instructed; do not push or publish packages without explicit confirmation.
- **Default Packaging Step (Every MVP Build):** At the finish of every MVP milestone before handoff, run `npx wxt build` and `npx wxt zip` by default, verifying both the unpacked output folder (`.output/chrome-mv3`) and the store-ready zip archive (`.output/*-chrome.zip`) exist cleanly (never commit `.output/` or `*.zip`).
- **Definition of Done (Wave 1+):** `tsc --noEmit` + Vitest unit suite + default packaging step (`npx wxt build` and `npx wxt zip`) + headless DOM geometry/screenshot gate across `390px` popup/Side Panel, `900px` split view, and `1440px` desktop viewports (saving proofs outside the repo in the session artifact directory).


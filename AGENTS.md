# AGENTS.md — Too Many Tabs Open (TMTO)

Engineering and design guardrails for every human and AI contributor working inside `too-many-tabs-open`.

## 1. Product Identity & Primary Surface

- **Standalone Repository:** `too-many-tabs-open` is an independent MIT-licensed Chrome Manifest V3 extension (not a fork of Gruper or any other extension).
- **Native Chrome Tabs First (95% Daily Use):** Horizontal or vertical native Chrome Tab Groups are the primary workspace. The Side Panel MUST stay closed during ordinary browsing, consuming zero viewport width and zero background UI memory.
- **Zero-Token Dwell Staging:** Normal browsing, search query capture, opener-chain tracking, and 1500 ms visible-tab thumbnail capture MUST trigger **zero** cloud AI calls. AI runs strictly on demand when the user invokes **Split by intent** (`WF-02`), preferring on-device Chrome Built-in AI first and falling back to one batched Gemini Flash JSON call.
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

## 3. Four-Pillar Documentation Separation (Strict Boundary)

Never blur concerns across pillars. Update the matching pillar whenever behavior, boundaries, or schemas change:

| Pillar | File | Owns | Forbidden Here |
| --- | --- | --- | --- |
| Overview | `README.md` | Thesis, problem statement, progressive 3–4-box Mermaid diagrams, index | Deep wire schemas, exhaustive edge-case specs |
| Pillar 1 | `docs/USE_CASES.md` | Personas, real-world objectives, standing vs. ephemeral pursuits, competitive gaps | JSON payloads, `chrome.*` APIs, wire schemas |
| Pillar 2 | `docs/WORKFLOWS.md` | Step-by-step human UX (`WF-01`–`WF-04`), shortcuts, Side Panel states, responsive matrix | Internal TS modules, REST payloads, JSON schemas |
| Pillar 3 | `docs/ARCHITECTURE.md` | Physical-world bridge, trust/security boundaries, `drive.file` & CASA rationale, fallback ladder | Full field-by-field JSON schemas, step-by-step UI copy |
| Pillar 4 | `docs/SPECIFICATIONS.md` | MV3 permissions, WXT `<= 500L` module budget, Drive JSON schemas, matching/AI contracts | Marketing narrative, persona storytelling |

- Use standard Markdown **Mermaid** blocks for all diagrams; **zero ASCII box art**.

## 4. Code & Modularity Budget (Wave 1+)

- **File Ceiling:** Every source file (`src/**`, `entrypoints/**`, `tests/**`) targets **`<= 500 lines`** (`650 lines` absolute emergency ceiling). Split by cohesive domain responsibility—never create micro-file sprawl.
- **Function Ceiling:** Every function/method MUST stay **`<= 100 lines`**.
- **Directory Hygiene:**
  - `entrypoints/` — WXT MV3 entrypoints (`background.ts`, `sidepanel/`, `options/`).
  - `src/` — Domain modules (`config/`, `models/`, `storage/`, `capture/`, `grouping/`, `ai/`, `drive/`, `bookmarks/`, `ui/`, `utils/`), zero circular dependencies.
  - `tests/` — Unit & integration tests (Vitest + mocked `chrome.*` stubs).
  - `scripts/` — Build, packaging, or verification helpers.
  - **Repo Root:** Manifests and governance docs only (`README.md`, `AGENTS.md`, `LICENSE`, `.gitignore`, and future `package.json`, `wxt.config.ts`, `tsconfig.json`). Never create a repo-root `scratch/` directory; store temporary notes/scripts in the session brain directory.
- **Wave 0 Rule:** Keep Wave 0 strictly documentation-only — zero Chrome extension runtime source code until Wave 0 is approved.

## 5. Manifest V3 & Security Non-Negotiables

- **Service Worker Resilience:** Never rely on long-lived RAM state. Persist opener chains, pending dwell metadata, and undo snapshots to `chrome.storage.session` / `chrome.storage.local` immediately.
- **Least-Privilege Permissions:** Request **only** `https://www.googleapis.com/auth/drive.file` (non-sensitive per-file scope) — **never** `drive` or `drive.readonly`. Never request `<all_urls>` silently when optional host permissions satisfy opt-in dwell thumbnails (see `docs/SPECIFICATIONS.md` §1.2).
- **Zero Secrets in Repo:** Never commit OAuth client secrets, Gemini API keys, `key.pem`, or `.env` files. Users supply their own optional Gemini API key stored locally in extension storage (never synced to Google Drive JSON files).
- **Cross-Machine Safety:** Never sync ephemeral machine-local integer IDs (`tabId`, `windowId`, `groupId`, or raw `bookmarkFolderId`). Key everything by stable UUIDs and canonical bookmark paths.
- **Keyboard Shortcut Limit:** Chrome MV3 `manifest.commands` permits at most **4** `suggested_key` bindings. Never add a 5th `suggested_key`.

## 6. Verification & Git Hygiene

- **Branches:** `main` (stable milestones) and `develop` (active integration). Never commit directly to `main` after Wave 0 except via reviewed merges.
- **Stage & Preview Gate:** Respect `allow_chained_publish=False` when instructed; do not push or publish packages without explicit confirmation.
- **Definition of Done (Wave 1+):** `tsc --noEmit` + `wxt build` + Vitest unit suite + headless DOM geometry/screenshot gate across `390px` Side Panel, `900px` split view, and `1440px` desktop viewports (saving proofs outside the repo in the session artifact directory).

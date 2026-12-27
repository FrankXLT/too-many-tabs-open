# Contributing to Too Many Tabs Open (TMTO)

Guide for running, loading unpacked in Chrome, testing, and packaging **Too Many Tabs Open (TMTO)** locally.

## Prerequisites

- **Node.js** `>= 22` and **npm** `>= 10`
- **Google Chrome** desktop (stable)
- Optional: a personal **Gemini API key** from Google AI Studio (stored only inside local extension storage; never committed to this repo or synced to Drive)

## Local Unpacked Chrome Deploy Steps

1. **Pull the integration branch:**
   ```bash
   git checkout develop
   git pull origin develop
   ```
2. **Install dependencies:**
   ```bash
   npm install
   ```
3. **Build the Chrome Manifest V3 output folder:**
   ```bash
   npx wxt build
   ```
   *(For live reload during active UI/background edits, run `npx wxt` instead.)*
4. **Open Chrome Extensions:** Navigate to `chrome://extensions`.
5. **Enable Developer mode:** Toggle **Developer mode** on in the top-right corner.
6. **Load unpacked:** Click **Load unpacked** and select the generated `.output/chrome-mv3` folder inside this repository.
7. **Pin TMTO to the toolbar:** Open the Chrome Extensions puzzle menu in the toolbar and pin **Too Many Tabs Open (TMTO)**.
8. **Configure Gemini & load live models (Tab 2):** Click the TMTO toolbar icon, switch to **Gemini & Rules**, paste your Gemini API key, and click **Verify and Load Models**. Choose a Gemini 4 model from the populated **Model Selector** (**Helium** — *Fastest default · Minimal thinking* appears first, followed by **Hydrogen**, **Carbon**, and **Neon**, cached locally).
9. **Organize tabs (Tab 1):** Switch back to **Organize**, toggle any of the 8 default categories or add/reset via **+ Add Category** and **Reset defaults** (inline **Confirm reset** / **Cancel**), choose a freedom mode (**Balanced** default, **Strict**, or **Flexible**), and click **Organize Ungrouped**. Use the split-action caret menu to switch across **Organize Ungrouped**, **Clean This Window**, and **Clean All Windows**, and use **Undo** to reverse up to 5 recent grouping runs.

> **No API key yet?** You can still run **Organize Ungrouped** without a key — TMTO falls back to local domain and keyword rules and leaves protected tabs (pinned, active audio/calls, and listed protected domains) untouched.

## Optional Store Draft Packaging

To produce a store-ready archive (for example, uploading an unlisted **Chrome Web Store** draft ahead of Wave 2 `drive.file` OAuth testing):

```bash
npx wxt zip
```

This writes `.output/too-many-tabs-open-<version>-chrome.zip` excluding `.git/`, `node_modules/`, tests, and local secrets. Do not commit generated `.output/` folders or `.zip` archives.

## Checks & Default Build Commands

Run these checks before handing off or committing changes on `develop`:

```bash
npm run typecheck     # strict TypeScript check (tsc --noEmit)
npm test              # Vitest unit suite with mocked chrome.* stubs
npx wxt build         # unpacked MV3 bundle in .output/chrome-mv3
npx wxt zip           # store-ready archive in .output/*.zip
```

*(Or run `npm run package` to execute `npx wxt build` and `npx wxt zip` sequentially.)*

## Live-Key Smoke Checklist (Manual)

Automated tests mock the Gemini REST API with zero live credentials. When testing with your own key in Chrome:

1. Verify **Verify and Load Models** populates Gemini 4 models (**Helium** — *Fastest default · Minimal thinking* first, then **Hydrogen**, **Carbon**, **Neon**) and rejects invalid keys with an inline notice.
2. Confirm **Organize Ungrouped** accepts `additionalProperties: false` in `responseJsonSchema` on your chosen model and returns valid disjoint tab groups.
3. Confirm pinned tabs, audible tabs, and any domains listed under **Protected Domains** remain untouched.
4. Click **Undo** after organizing and verify tab titles, colors, collapse state, and group order return cleanly.
5. On Tab 1, confirm all 8 one-word categories fit at `420×580px` with zero vertical scrollbar, and test **Reset defaults** (**Confirm reset** / **Cancel**) logs an entry to **Activity**.

## Architecture & Guardrails

See [`AGENTS.md`](AGENTS.md) for the `<= 500`-line file budget, `<= 100`-line function budget, minimal MV3 permissions (`tabs`, `tabGroups`, `storage`, `activeTab` in Wave 1), and the four-pillar docs under `docs/`.

# Contributing to Too Many Tabs Open (TMTO)

Build, local unpacked Chrome deployment, testing, and packaging guide for **Too Many Tabs Open (TMTO)** (`v0.2.0` — Wave 2: Left Side Panel Tab & Intent Manager).

## Prerequisites

- **Node.js** `>= 22` and **npm** `>= 10`
- **Google Chrome** desktop (stable)
- Optional: a personal **Gemini API key** from Google AI Studio (stored only inside local extension storage; never committed to this repo or synced across devices)

## Local Unpacked Chrome Deploy (`v0.2.0`)

1. **Pull the integration branch:**
   ```bash
   git checkout develop
   git pull origin develop
   ```
2. **Install dependencies:**
   ```bash
   npm install
   ```
3. **Build the Chrome Manifest V3 output folder (`v0.2.0`):**
   ```bash
   npx wxt build
   ```
   *(For live reload during active UI/background edits, run `npx wxt` instead.)*
4. **Open Chrome Extensions:** Navigate to `chrome://extensions`.
5. **Enable Developer mode:** Toggle **Developer mode** on in the top-right corner.
6. **Load unpacked:** Click **Load unpacked** and select the generated `.output/chrome-mv3` folder inside this repository.
7. **Pin TMTO to the toolbar:** Open the Chrome Extensions puzzle menu in the toolbar and pin **Too Many Tabs Open (TMTO)**.
8. **Dock the Side Panel on the left:** Open Chrome **Settings -> Appearance -> Side panel position** and choose **Show on left**.
9. **Toggle the Left Side Panel:** Click the **TMTO toolbar icon** or press `Alt+Shift+G` to open or close the **Left Side Panel Tab & Intent Manager**.
10. **Upgrading from Wave 1 (`v0.1.0`):** If upgrading an active browser session that still has Wave 1 native Chrome Tab Groups on the tab strip, run the **Ungroup Native Strip** helper to flatten leftover native strips and prevent Saved Tab Groups zombie chips.
11. **Configure Gemini & Device Label:** Paste your Gemini API key in TMTO settings, verify model loading with Gemini 4 **Helium** (`gemini-4-helium`) selected as default, and set a **Device Label** if using multiple machines over Chrome sync.

> **No API key yet?** You can still run **Split into Intents** and tree actions without a key — TMTO falls back to local domain and keyword rules and leaves protected tabs (pinned, active audio/calls, and listed **Protected Domains**) untouched.

## Release Archive Packaging (`v0.2.0`)

To produce the `v0.2.0` Chrome Web Store archive:

```bash
npx wxt zip
```

This writes `.output/too-many-tabs-open-0.2.0-chrome.zip` excluding `.git/`, `node_modules/`, tests, and local secrets. Do not commit generated `.output/` folders or `.zip` archives.

## Checks & Build Commands

Run these checks before handing off or committing changes on `develop`:

```bash
npm run typecheck     # strict TypeScript check (tsc --noEmit)
npm test              # Vitest unit suite with mocked chrome.* stubs
npx wxt build         # unpacked MV3 bundle in .output/chrome-mv3
npx wxt zip           # release archive in .output/too-many-tabs-open-0.2.0-chrome.zip
```

*(Or run `npm run package` to execute `npx wxt build` and `npx wxt zip` sequentially.)*

## Live-Key Smoke Checklist (Manual)

Automated tests mock the Gemini REST API with zero live credentials. When testing `v0.2.0` with a live Gemini key in Chrome:

1. **Gemini 4 Helium — Split into Intents:** Verify model loading selects Gemini 4 **Helium** (`gemini-4-helium`), run **Split into Intents** on open tabs, and confirm valid intent groups and subgroups render inside the Left Side Panel virtual tree.
2. **Save & Close + Undo reopen:** Trigger **Save & Close** on an intent group, confirm live tabs close and persist into Chrome Bookmarks, then trigger **Undo** reopen (and test **Restore & clear** from bookmarks) to verify clean tab restoration.
3. **Dissolve Subgroup Up:** Trigger **Dissolve Subgroup Up** on a nested subgroup and confirm child tabs merge cleanly into the parent intent without closing tabs.
4. **Other windows and devices cherry-pick:** Open **Other windows and devices** in the Side Panel and cherry-pick individual tabs from another window or synced device into the active window.
5. **Device Label sync:** Update the **Device Label** and verify zero-OAuth per-device sync reflects the label across Chrome profiles/devices sharing the same Google sign-in.
6. **Protected Domains:** Confirm pinned tabs, audible tabs, and any domains listed under **Protected Domains** remain untouched during **Split into Intents** and **Save & Close**.

## Architecture & Guardrails

See [`AGENTS.md`](AGENTS.md) for the `<= 500`-line file budget, `<= 100`-line function budget, MV3 permissions, and the four-pillar docs under [`docs/`](docs/).

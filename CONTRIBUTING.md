# Contributing to Too Many Tabs Open (TMTO)

This guide covers prerequisites, local Chrome deployment, packaging, automated checks, and manual verification for **Too Many Tabs Open (TMTO)** (`0.7.0`).

## Prerequisites

- **Node.js** `>= 22` and **npm** `>= 10`.
- **Google Chrome** desktop (stable channel).
- Optional personal **Gemini API key** from Google AI Studio, stored strictly in local extension storage.

## Local Unpacked Chrome Deploy (0.7.0)

1. Switch to the integration branch and pull the latest commits:
   ```bash
   git checkout develop
   git pull origin develop
   ```
2. Install project dependencies:
   ```bash
   npm install
   ```
3. Build the Manifest V3 bundle into `.output/chrome-mv3`:
   ```bash
   npx wxt build
   ```
   Run `npx wxt` instead when you want live reload during UI or background edits.
4. Open `chrome://extensions` in Google Chrome and enable **Developer mode** in the top-right corner.
5. Click **Load unpacked** and select `.output/chrome-mv3` inside this repository.
6. Open the Chrome toolbar Extensions menu and pin **TMTO - Tab Manager**.
7. Open Chrome **Settings -> Appearance -> Side panel position** and choose left or right docking.
8. Click the toolbar icon or press `Alt+Shift+G` to toggle the Side Panel.
9. Open TMTO **Settings**, optionally paste your Gemini API key and click **Verify** (`gemini-4-helium` is the default), and set a **Device Label** for multi-device sync.

TMTO operates fully offline when no Gemini API key is configured. Local domain rules, scoped rules, and dwell provenance organize open tabs and bookmarks without network calls while leaving protected tabs untouched.

## Packaging (0.7.0)

Create a Chrome Web Store release archive with WXT:

```bash
npx wxt zip
```

This command writes `.output/too-many-tabs-open-0.7.0-chrome.zip` and excludes git metadata, `node_modules`, tests, and local secrets. You can also run `npm run package` to execute `wxt build` and `wxt zip` sequentially. Never commit `.output/` or `*.zip` files to the repository.

## Checks & Build Commands

Run all four verification steps before committing or handing off changes on `develop`:

```bash
npm run typecheck     # Strict TypeScript check (tsc --noEmit)
npm test              # Vitest suite (npx vitest run — 46 test files, 499 tests)
npx wxt build         # Unpacked MV3 build in .output/chrome-mv3
npx wxt zip           # Release zip in .output/too-many-tabs-open-0.7.0-chrome.zip
```

## Manual Verification Checklist

Automated tests mock `chrome.*` APIs and the Gemini REST endpoint. After loading `.output/chrome-mv3` in Chrome, verify these eight flows:

1. **Organize + Intents:** Run **Organize + Intents** both with and without a Gemini API key. Confirm tabs sort across the 9 default categories (**Productivity**, **Inbox** with `Tabs only` by default, **Social**, **Shopping**, **Finance**, **Research**, **News**, **Entertainment**, and **Travel**) and respect **Subgroup size:** **Min** (`3` default) and **Soft max** (`12` default).
2. **Unloaded Drop & Move:** Drag a tab onto the sticky **Drop into** unloaded-category drag shelf, reassign a tab through the **Move to category** picker, and hover over a collapsed folder to verify **500 ms spring-loaded** auto-expand.
3. **Mobile Group & Undo:** Click **Sync to Mobile (Chrome Group)** on a subgroup, clean it up with **Mobile ×** (**Ungroup from Chrome & Mobile**), and revert group actions with 5-step `Ctrl+Z` Undo.
4. **Bookmarks and Saved View:** Verify all 4 sections render, reorder links with bookmark drag-and-drop, test **Folder color** and **Protect from Reorganize**, and inspect **Chrome-aligned right-click context menus**.
5. **Guided Reorganize:** Open **Reorganize**, run a dry-run preview, inspect **Kept on Toolbar Root** items and **File** / **Keep on bar** toggles, test **Accept · Tweak · Reject**, and confirm rolling 2-backup retention under `TMTO Backups`.
6. **Save, Open & Rehydrate:** Run **Save and close group**, restore bundles with **Open (Keep)** and **Open & Clear**, and reopen a closed window to confirm `0 ms` window restart rehydration.
7. **Multi-Topic Sites:** Verify broad platforms display the `Multi-topic` badge, test scoped rules, and drag tabs across categories three times to trigger the graduation banner (`Save Scoped`, `All <hub>`, `Save Rule`, `Not now`).
8. **Protected Tabs:** Confirm pinned tabs, audible tabs, and configured protected domains remain untouched during every organize and save-and-close action.

## Code Hygiene & Documentation

- Review [`AGENTS.md`](AGENTS.md) for module size limits, MV3 security rules, and visual standards.
- Record release notes and version history in [`CHANGELOG.md`](CHANGELOG.md).
- Read [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md) and the reference specifications inside [`docs/`](docs/) before changing UI behavior or storage schemas.

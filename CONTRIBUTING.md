# Contributing to Too Many Tabs Open (TMTO)

This guide covers prerequisites, local Chrome deployment, packaging, static docs site previewing, automated checks, modular hygiene, and manual pull request verification for **Too Many Tabs Open (TMTO)** (`0.8.0`).

## Prerequisites

- **Node.js** `>= 22` and **npm** `>= 10` (plus **Python 3** for staging the static docs preview).
- **Google Chrome** desktop (stable channel).
- Optional personal **Gemini API key** from Google AI Studio, stored strictly in local extension storage.

## Local Unpacked Chrome Deploy (0.8.0)

1. Switch to `develop` and install dependencies:
   ```bash
   git checkout develop && git pull origin develop
   npm install
   ```
2. Build the Manifest V3 bundle into `.output/chrome-mv3`:
   ```bash
   npx wxt build
   ```
   Run `npx wxt` instead when you want live reload during UI or background edits.
3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`.
4. Open the Chrome toolbar Extensions menu and pin **TMTO - Tab Manager**.
5. Set left or right docking in Chrome **Settings -> Appearance -> Side panel position**.
6. Click the toolbar icon or press `Alt+Shift+G` to open the Side Panel, then optionally open **Settings**, paste a Gemini API key, click **Verify** (`gemini-4-helium` is the default), and set a **Device Label**.

TMTO operates fully offline without an API key; local domain rules, scoped rules, dwell provenance, and Chrome's built-in Side Panel `LanguageModel` (which requires no new manifest permission) sort open tabs and bookmarks with zero cloud calls.

## Packaging & Static Docs Site Preview

Create a Chrome Web Store release archive (writes `.output/too-many-tabs-open-0.8.0-chrome.zip` while excluding git metadata, tests, `site/`, and secrets):

```bash
npx wxt zip
```

You can also run `npm run package` to execute `wxt build` and `wxt zip` sequentially. Never commit `.output/` or `*.zip`.

Stage and preview the static Read the Docs Pages bundle locally in `_site/` (git-ignored):

```bash
python3 scripts/stage_pages.py --out _site --check
python3 -m http.server 8788 --bind 127.0.0.1 --directory _site
```

## Checks & Build Commands

Run every check before committing or handing off changes on `develop`:

```bash
npm run typecheck                                   # Strict TypeScript check (tsc --noEmit)
npm test                                            # Vitest unit and integration suite (npx vitest run)
npx wxt build                                       # Unpacked MV3 build in .output/chrome-mv3
npx wxt zip                                         # Release zip in .output/too-many-tabs-open-0.8.0-chrome.zip
python3 scripts/stage_pages.py --out _site --check  # Static Pages docs build and link validation
```

## Modular Code Hygiene

- Keep every file in `src/`, `entrypoints/`, and `tests/` at `<= 500 lines` (`650 lines` hard ceiling) and every function or method at `<= 100 lines`.
- Keep `site/` strictly isolated from the WXT extension bundle so static docs assets never ship inside `.output/chrome-mv3`.
- Store temporary notes, screenshots, and scratch scripts outside the repository in your session directory.

## Manual PR Verification Checklist

Automated tests mock `chrome.*` APIs, `globalThis.LanguageModel`, and the Gemini REST endpoint in Vitest. After loading `.output/chrome-mv3` in Chrome, verify these eight flows:

1. **Organize + Intents:** Run **Organize + Intents** with and without a Gemini key (and with Chrome Built-in AI `LanguageModel` when available in the Side Panel, requiring no new manifest permission); verify sorting across the 9 default categories (**Productivity**, **Inbox** `Tabs only`, **Social**, **Shopping**, **Finance**, **Research**, **News**, **Entertainment**, **Travel**) and **Subgroup size:** **Min** (`3`) / **Soft max** (`12`).
2. **Drop-In & Move:** Drag a tab onto the **Drop into** shelf, use **Move to category**, and hover a collapsed folder for **500 ms spring-loaded** auto-expand.
3. **Mobile Group & Undo:** Click **Sync to Mobile (Chrome Group)** on a subgroup, ungroup via **Mobile ×** (**Ungroup from Chrome & Mobile**), and revert actions with 5-step `Ctrl+Z` Undo.
4. **Bookmarks and Saved View:** Verify all 4 sections render, reorder links via drag-and-drop, test **Folder color** and **Protect from Reorganize**, and open **Chrome-aligned right-click context menus**.
5. **Guided Reorganize:** Run a dry-run preview in **Reorganize**, verify **Kept on Toolbar Root** and **File** / **Keep on bar** toggles, test **Accept · Tweak · Reject**, and confirm rolling 2-backup retention under `TMTO Backups`.
6. **Save, Open & Rehydrate:** Run **Save and close group**, restore bundles with **Open (Keep)** and **Open & Clear**, and reopen a closed window to confirm `0 ms` restart rehydration.
7. **Multi-Topic Sites:** Verify broad platforms show the `Multi-topic` badge, test scoped rules, and drag tabs across categories three times to trigger the graduation banner (`Save Scoped`, `All <hub>`, `Save Rule`, `Not now`).
8. **Protected Tabs:** Confirm pinned tabs, audible tabs, and configured protected domains remain untouched across every organize and save-and-close action.

## Documentation & Guardrails

- [`AGENTS.md`](AGENTS.md) — Engineering guardrails, module size budgets, `site/` isolation rules, and MV3 security invariants.
- [`CHANGELOG.md`](CHANGELOG.md) — Chronological release notes and version history.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) & [`docs/WORKFLOWS.md`](docs/WORKFLOWS.md) — Runtime topology, storage layout, and interaction flows.
- [Read the Docs](https://projects.oaworkbench.org/too-many-tabs-open/docs/) — End-user guide, visual tour, and settings reference.

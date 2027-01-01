# Too Many Tabs Open (TMTO)

**Too Many Tabs Open (TMTO)** is a private, offline-capable Chrome Manifest V3 Side Panel extension for organizing large tab sessions and multi-year bookmark trees without cluttering Chrome's top tab strip or requesting broad browsing permissions.

[Read the Docs](https://projects.oaworkbench.org/too-many-tabs-open/docs/) · [OAW Projects Hub](https://projects.oaworkbench.org/) · [GitHub Releases](https://github.com/FrankXLT/too-many-tabs-open/releases)

## Why a Virtual Side Panel Tree?

Native Chrome Tab Groups solve short bursts, but leave long-lived workspace friction across desktop and mobile sessions:

- **Chrome Saved Tab Groups create zombie chips:** Closing a named native Chrome Tab Group leaves a persistent chip on the bookmarks bar and tab strip.
- **No extension API removes closed chips:** Chrome's `tabGroups` API cannot read, suppress, or delete closed Saved Tab Groups on a user's behalf.
- **Desktop tabs stay flat and clean:** TMTO organizes open tabs inside a virtual Side Panel tree so your top tab strip stays ungrouped.
- **On-demand mobile bridge:** TMTO creates a real Chrome Tab Group only when you click **Sync to Mobile (Chrome Group)** and cleans it up while open via **Mobile ×** (**Ungroup from Chrome & Mobile**).

## Visual Preview

### Live Tabs & Unloaded Drop-In

| Dark | Light |
| --- | --- |
| ![Live Tabs and Unloaded Drop-In in dark mode](docs/images/live-tabs-dark.png) | ![Live Tabs and Unloaded Drop-In in light mode](docs/images/live-tabs-light.png) |

View all 8 dark and light walkthrough screenshots—covering Bookmarks View, Guided Reorganize, and Settings—in [Read the Docs](https://projects.oaworkbench.org/too-many-tabs-open/docs/).

## Core Features

TMTO combines deterministic `0 ms` local rules, intent-aware provenance, bookmark maintenance, and local-first AI clustering—using offline Chrome Built-in AI (`LanguageModel`) with an optional **Gemini 4 Helium** cloud tier and `0 ms` local rules fallback—in one Side Panel.

### Virtual Two-Level Tab Tree

- **Nine default categories:** Organize tabs across **Productivity**, **Inbox** (`Tabs only` by default), **Social**, **Shopping**, **Finance**, **Research**, **News**, **Entertainment**, and **Travel**.
- **Adaptive subgroups:** Subgroups respect **Subgroup size:** **Min** (`3` default) and **Soft max** (`12` default) so small pairs stay compact and oversized clusters split cleanly.
- **Unloaded category targets:** Drag tabs onto the sticky **Drop into** unloaded-category shelf or assign categories through the **Move to category** picker.
- **Spring-loaded drag and Undo:** Hover over collapsed folders for **500 ms spring-loaded** auto-expand and revert group edits with 5-step `Ctrl+Z` / `Cmd+Z` Undo.

### Intent-Over-Domain Routing & Multi-Topic Sites

- **Provenance beats raw hostnames:** TMTO tracks `1500 ms` dwell provenance and `openerTabId` inheritance so a GitHub repo or Google Drive file stays paired with the project that opened it.
- **Multi-Topic Sites protection:** Broad platforms carry a `Multi-topic` badge and use scoped rules instead of forcing every tab from one host into a single category.
- **Automatic rule learning:** Moving tabs across categories three times graduates a scoped or domain rule automatically without manual configuration.

### Four-Section Bookmarks & Guided Reorganize

- **Four structured sections:** Browse **Saved & Unloaded** (`0 ms` window restart rehydration plus **Recently Closed Windows**), **Bookmarks Toolbar**, **Other Bookmarks**, and **Mobile Bookmarks** (collapsed by default).
- **Direct bookmark management:** Reorder links with drag-and-drop, open **Chrome-aligned right-click context menus**, and set **Folder color** or **Protect from Reorganize**.
- **Toolbar protection and dry-run cleanup:** Keep daily shortcuts pinned as **Kept on Toolbar Root**, review proposed moves in an **Accept · Tweak · Reject** preview, and rely on rolling 2-backup `TMTO Backups` retention.

### Offline Built-in Chrome AI & Optional Gemini 4

- **Zero-latency local sorting:** Local rules, scoped rules, and dwell provenance organize tabs in `0 ms` with zero background AI calls while browsing.
- **Offline Chrome Built-in AI (`LanguageModel`):** Run on-device Gemini Nano (`LanguageModel`) clustering inside the Side Panel with zero API key, zero Google Account sign-in, and zero network traffic after the one-time browser model download, with `0–100%` bottom status footer progress and **Cancel**.
- **4-mode AI Engine setting:** Choose **Auto** (prefers offline Built-in AI up to `40` unresolved items, using a saved **Gemini 4 Helium** key for `> 40` items or failover), **Built-in Chrome AI (Offline)**, **Gemini API Key (Cloud)**, or **Off (Local Rules Only)**—falling back cleanly to `0 ms` local rules.
- **Optional Gemini 4 Helium key:** Provide a local Gemini API key to run single-call **Gemini 4 Helium** (`gemini-4-helium`) cloud clustering strictly when triggered or needed for larger batches.

### Zero-OAuth Cross-Device Sync

- **Built-in Chrome sync:** Share device snapshots, category taxonomy, and rules across machines through Chrome's profile sync and Bookmarks.
- **No external accounts:** Inspect other windows and pull individual tabs across computers without external servers, logins, or cloud OAuth scopes.

## Install & Quick Setup

Load TMTO unpacked in under a minute from a prebuilt release archive or a local source build. When your Chrome build supports `LanguageModel`, AI clustering runs offline with zero API key or Google Account sign-in—use the `Offline Chrome AI available — Download` toast or **Download Local AI** in Settings.

### Option 1: Prebuilt Release Zip

1. Download `too-many-tabs-open-0.8.0-chrome.zip` from [GitHub Releases](https://github.com/FrankXLT/too-many-tabs-open/releases) and extract the folder to a permanent location.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder.
3. Open the Chrome toolbar Extensions menu and pin **TMTO - Tab Manager**.
4. Dock the Side Panel left or right in Chrome Settings and toggle TMTO anytime with `Alt+Shift+G`.

### Option 2: Build from Source

1. Clone the repository and run `npm install` followed by `npx wxt build`.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`.
3. Pin **TMTO - Tab Manager**, dock the Side Panel in Chrome Settings, and press `Alt+Shift+G` to open.

## Privacy & Permissions

TMTO declares seven Manifest V3 permissions—requiring zero new permissions for offline Chrome Built-in AI—to manage tabs, bookmarks, and local extension state.

| Permission | Purpose |
| --- | --- |
| `tabs` | Read open tab URLs and titles, focus, reorder, mute, pin, duplicate, and close tabs. |
| `tabGroups` | Wrap a group on demand via **Sync to Mobile (Chrome Group)**, ungroup via **Mobile ×**, and flatten leftover native groups. |
| `storage` | Store settings, rules, Undo state, and per-device sync snapshots in Chrome local, session, and sync storage. |
| `sidePanel` | Render the dockable **TMTO - Tab Manager** Side Panel. |
| `bookmarks` | Browse, drag-and-drop, reorganize, save tab groups (`TMTO Saved`), and keep rolling backups (`TMTO Backups`). |
| `alarms` | Debounce per-device and domain-rule writes to Chrome sync storage. |
| `favicon` | Render cached site icons locally inside the Side Panel without fetching remote pages. |

### Single-Origin AI Host

TMTO also declares one single-origin `host_permissions` entry: `https://generativelanguage.googleapis.com/*` (not `optional_host_permissions`). The extension contacts that endpoint only when you save a Gemini API key and click **Verify** or invoke an AI organize or reorganize pass.

### What TMTO Never Requests

- **No broad host permissions:** Never requests `<all_urls>` or read access to web page contents.
- **No injected content scripts:** Web pages run untouched with zero extension scripts injected into tabs.
- **No browsing history access:** Never requests the `history` permission.
- **No external servers or accounts:** All sync runs through Chrome's built-in profile sync, and API keys never leave `chrome.storage.local`.

## Repo Map

User guides live on the hosted Read the Docs site; core architecture, workflows, and engineering governance stay in the repository:

| Resource | Contents |
| --- | --- |
| [Read the Docs](https://projects.oaworkbench.org/too-many-tabs-open/docs/) | User guide, visual walkthrough, use cases, shortcuts, and settings reference. |
| [Architecture](docs/ARCHITECTURE.md) | Extension runtime topology, provenance engine, storage layout, and sync design. |
| [Workflows](docs/WORKFLOWS.md) | Detailed interaction flows across Live Tabs, Bookmarks View, and Reorganize. |
| [Changelog](CHANGELOG.md) | Complete version history from initial prototype to the current release. |
| [Contributing](CONTRIBUTING.md) | Local development setup, testing commands, Pages staging, and pull request checks. |
| [Agents](AGENTS.md) | Repository conventions, module size limits, MV3 security rules, and review standards. |

## License

TMTO is released under the [MIT License](LICENSE) as a standalone project maintained by Frank Katzenberger, not a fork of Gruper.

# Too Many Tabs Open (TMTO)

**Too Many Tabs Open (TMTO)** is a private, offline-capable Chrome Manifest V3 Side Panel extension for organizing large tab sessions and multi-year bookmark trees. It groups open tabs and saved bookmarks inside a quiet tree without littering Chrome's top tab strip or requesting broad browsing permissions.

## Why a Virtual Side Panel Tree?

- **Chrome Saved Tab Groups create zombie chips:** When you close a named native Chrome Tab Group, Chrome keeps a persistent chip on the bookmarks bar and tab strip.
- **No extension API removes closed chips:** Chrome's `tabGroups` API cannot read, suppress, or delete closed Saved Tab Groups on a user's behalf.
- **Desktop tabs stay ungrouped:** TMTO organizes your open tabs inside a virtual Side Panel tree so your top tab strip stays flat and clean.
- **On-demand mobile bridge:** TMTO creates a real Chrome Tab Group only when you click **Sync to Mobile (Chrome Group)** and cleans it up while open via **Mobile ×** (**Ungroup from Chrome & Mobile**).

## Visual Tour

### Live Tabs & Unloaded Drop-In

| Dark | Light |
| --- | --- |
| ![Live Tabs and Unloaded Drop-In in dark mode](docs/images/live-tabs-dark.png) | ![Live Tabs and Unloaded Drop-In in light mode](docs/images/live-tabs-light.png) |

The Side Panel renders your open tabs inside a two-level virtual tree with a sticky **Drop into** shelf for unloaded categories.

### Four-Section Bookmarks & Right-Click Menus

| Dark | Light |
| --- | --- |
| ![Four-Section Bookmarks and Right-Click Menus in dark mode](docs/images/bookmarks-menu-dark.png) | ![Four-Section Bookmarks and Right-Click Menus in light mode](docs/images/bookmarks-menu-light.png) |

Bookmarks View separates saved bundles, toolbar links, other bookmarks, and mobile bookmarks while providing **Chrome-aligned right-click context menus**.

### Guided Reorganize & Toolbar Root Retention

| Dark | Light |
| --- | --- |
| ![Guided Reorganize preview in dark mode](docs/images/reorganize-preview-dark.png) | ![Guided Reorganize preview in light mode](docs/images/reorganize-preview-light.png) |

Guided Reorganize proposes bookmark moves in a dry-run **Accept · Tweak · Reject** preview while leaving pinned items **Kept on Toolbar Root**.

### Flat Settings & Category Editor

| Dark | Light |
| --- | --- |
| ![Flat Settings and Category Editor in dark mode](docs/images/settings-dark.png) | ![Flat Settings and Category Editor in light mode](docs/images/settings-light.png) |

Settings puts category scopes, **Subgroup size** bounds, **Multi-Topic Sites**, and sync controls in a flat Chrome-style layout.

## Core Features

### Two-Level Virtual Tab Tree & Unloaded Drop-In

- **Nine default categories:** Organize tabs across **Productivity**, **Inbox** (`Tabs only` by default), **Social**, **Shopping**, **Finance**, **Research**, **News**, **Entertainment**, and **Travel**.
- **Adaptive subgroups:** Subgroups respect **Subgroup size:** **Min** (`3` default) and **Soft max** (`12` default) so small pairs stay compact and oversized clusters split cleanly.
- **Unloaded category targets:** Drag tabs onto the sticky **Drop into** unloaded-category drag shelf or assign categories through the **Move to category** picker.
- **Fast drag navigation and Undo:** Hover over collapsed folders for **500 ms spring-loaded** auto-expand and revert mistakes with 5-step `Ctrl+Z` / `Cmd+Z` Undo.

### Intent-Over-Domain Routing & Multi-Topic Sites

- **Provenance beats raw hostnames:** TMTO tracks `1500 ms` dwell provenance so a GitHub repo or Google Drive file stays paired with the project that opened it.
- **Multi-Topic Sites protection:** Broad platforms carry a `Multi-topic` badge and use scoped rules rather than forcing every tab from one host into a single category.
- **Automatic rule learning:** Moving tabs across categories three times graduates a scoped or domain rule after three drags without manual configuration.

### Four-Section Bookmarks & Guided Reorganize

- **Four structured sections:** Browse **Saved & Unloaded** (`0 ms` window restart rehydration plus **Recently Closed Windows**), **Bookmarks Toolbar**, **Other Bookmarks**, and **Mobile Bookmarks** (collapsed by default).
- **Direct bookmark management:** Reorder items with bookmark drag-and-drop, open **Chrome-aligned right-click context menus**, and protect daily bar shortcuts with **Kept on Toolbar Root**.
- **Safe dry-run reorganization:** Review proposed folder cleanup in an **Accept · Tweak · Reject** preview backed by rolling 2-backup `TMTO Backups` retention.

### Offline-First & Optional Gemini 4

- **Zero-latency local sorting:** Local domain rules, scoped rules, and dwell provenance organize tabs in `0 ms` with zero background AI calls while browsing.
- **Bring-your-own Gemini key:** Provide a local Gemini API key to run single-call **Gemini 4 Helium** (`gemini-4-helium`) intent clustering only when you trigger it.

### Zero-OAuth Cross-Device Sync

- **Built-in Chrome sync:** TMTO shares your device snapshots, category taxonomy, and rules across machines through Chrome's profile sync and Bookmarks.
- **No external accounts:** Inspect other windows and pull individual tabs across computers without external servers, logins, or cloud OAuth scopes.

## Install

### Option 1: Prebuilt Release Zip

1. Download `too-many-tabs-open-0.7.0-chrome.zip` from GitHub Releases and extract the folder to a permanent location.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder.
3. Dock the Side Panel left or right in Chrome Settings, then toggle TMTO anytime with `Alt+Shift+G`.

### Option 2: Build from Source

1. Clone the repository and run `npm install` followed by `npx wxt build`.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`.
3. Pin the toolbar icon if desired and toggle the Side Panel with `Alt+Shift+G`.

## Privacy & Permissions

TMTO requests seven Manifest V3 permissions to manage tabs, bookmarks, and local extension state.

| Permission | Purpose |
| --- | --- |
| `tabs` | Read open tab URLs and titles, focus, reorder, mute, pin, duplicate, and close tabs. |
| `tabGroups` | Wrap a group on demand via **Sync to Mobile (Chrome Group)**, ungroup via **Mobile ×**, and flatten leftover native groups. |
| `storage` | Store settings, rules, Undo state, and per-device sync snapshots in Chrome local, session, and sync storage. |
| `sidePanel` | Render the dockable **TMTO - Tab Manager** Side Panel. |
| `bookmarks` | Browse, drag-and-drop, reorganize, save tab groups (`TMTO Saved`), and keep rolling backups (`TMTO Backups`). |
| `alarms` | Debounce per-device and domain-rule writes to Chrome sync storage. |
| `favicon` | Render cached site icons locally inside the Side Panel without fetching remote pages. |

TMTO also declares one single-origin `host_permissions` entry, `https://generativelanguage.googleapis.com/*` (not `optional_host_permissions`). The extension contacts that endpoint only when you save a Gemini API key and click **Verify** or invoke an AI organize or reorganize pass.

### What TMTO Never Requests

- **No broad host permissions:** TMTO never requests `<all_urls>` or read access to web page contents.
- **No injected content scripts:** Web pages run completely untouched with zero extension scripts injected into tabs.
- **No browsing history access:** TMTO does not request the `history` permission.
- **No external servers or accounts:** All sync runs through Chrome's built-in profile sync, and API keys never leave `chrome.storage.local`.

## Documentation

| Document | Contents |
| --- | --- |
| [User Guide](docs/USER_GUIDE.md) | Everyday usage, shortcuts, Side Panel views, and settings reference. |
| [Use Cases](docs/USE_CASES.md) | Target workflows, category design, and tab protection principles. |
| [Workflows](docs/WORKFLOWS.md) | Detailed interaction flows across Live Tabs, Bookmarks View, and Reorganize. |
| [Architecture](docs/ARCHITECTURE.md) | Extension runtime topology, provenance engine, storage layout, and sync design. |
| [Specifications](docs/SPECIFICATIONS.md) | Storage schemas, grouping contracts, UI tokens, and permission rules. |
| [Changelog](CHANGELOG.md) | Complete version history from initial prototype to the current release. |
| [Contributing](CONTRIBUTING.md) | Local development setup, testing commands, and pull request checks. |
| [Agent Guidelines](AGENTS.md) | Repository conventions, module size limits, and review standards. |

## License

TMTO is released under the [MIT License](LICENSE) as a standalone project maintained by Frank Katzenberger, not a fork of Gruper.

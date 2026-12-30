# Workflows

This document defines the user terminology, end-to-end workflows (`WF-01` through `WF-06`), drag-and-drop interactions, context menus, and responsive states for TMTO.

## Terminology

| Term | Meaning |
| --- | --- |
| **Category** | A top-level bucket from the 9 default categories (**Productivity**, **Inbox** (`Tabs only` by default), **Social**, **Shopping**, **Finance**, **Research**, **News**, **Entertainment**, and **Travel**) or a user-defined bucket up to the 12-category Live Tabs cap. |
| **Subgroup** | A collapsible level-2 intent cluster inside a category that forms when related tabs meet the configured **Min** (`3` default) item floor. |
| **Multi-Topic Sites** | Broad platforms such as docs suites, code hosts, video sites, and marketplaces (marked with a `Multi-topic` badge) where rules match specific workspaces or paths instead of the entire domain. |
| **Sync to Mobile (Chrome Group)** | An on-demand action that wraps a TMTO category or subgroup in a native collapsed Chrome Tab Group so Chrome Sync mirrors it to mobile devices. |
| **Mobile ×** | The **Ungroup from Chrome & Mobile** control on a synced header that dissolves the native Chrome Tab Group while keeping all tabs organized inside the Side Panel tree. |
| **Drop into** | A transient drag shelf at the bottom of the live tree that surfaces enabled unloaded categories so you can drag a tab directly into an inactive bucket. |
| **Move to category** | A compact keyboard-accessible popover and menu picker on each tab row for reassigning a tab across loaded or unloaded categories without dragging. |
| **Kept on Toolbar Root** | A dedicated dry-run preview section during bookmark reorganization that keeps quick-launch links pinned directly on the Bookmarks Bar instead of filing them into folders. |
| **Saved & Unloaded** | Saved tab bundles stored under `Other Bookmarks/TMTO Saved/<Category>` that remain out of live browser RAM until you restore them. |
| **Dwell Ancestry** | Metadata-only provenance linking tabs by opener relationships, search origins, and co-dwell switching without reading page content or capturing screenshots. |
| **Search Epoch** | An isolated provenance session identifier that rotates whenever you run a new search query on the same search tab, preventing unrelated tabs from merging. |
| **Protected Tabs** | Pinned tabs, audible tabs, and configured protected domains that TMTO skips during automatic grouping, closing, and cleanup. |

## Workflows

### `WF-01` — Metadata-Only Dwell Provenance

TMTO builds lightweight task provenance in `chrome.storage.session` using tab URLs, titles, focus changes, and opener metadata. No screenshots or page DOM content are captured, and planned opt-in thumbnails are not active in `0.7.0`.

1. Focusing a browser window starts a dwell timer on the active tab. Staying on that tab for at least `1500 ms` promotes the visit to a qualified dwell.
2. Opening a link in a new tab records opener ancestry from the parent tab, and running a new search query rotates a fresh **Search Epoch** token so earlier results never bleed into later tasks.
3. Rapid back-and-forth switching between two tabs within a 10-minute window creates a co-dwell ping-pong bond capped at 24 recent switches per window.
4. Navigating a tab to an unrelated domain or entity severs its active ancestry bond and resets it as a clean root.
5. Mail portals, team chat apps, and OAuth/SSO endpoints act as neutral launchpads and auth sinks, so they never bridge unrelated child tabs or trigger domain learning.

### `WF-02` — Organize, Intents, and Adaptive Hierarchy

The Side Panel organizes tabs cleanly through local rules, dwell provenance, and an optional single-call model request.

1. Use the header split button to run **Organize** (categories only), **Organize + Intents** (categories plus level-2 subgroups), or the matching **All Windows** variants.
2. Each eligible tab passes through a 4-tier routing ladder: session drag locks beat scoped compound rules, which beat active cross-domain tethers, which beat broad host rules.
3. Remaining unpinned tabs route in one `gemini-4-helium` batch request using redacted metadata, or fall back locally to keyword and rule heuristics when offline or unconfigured.
4. Subgroup formation follows **Subgroup size:** **Min** (`3` default) and **Soft max** (`12` default) bounds: clusters below **Min** dissolve up, two-tab tethered pairs stay adjacent, and oversized clusters split by domain or entity.
5. When a category grows large across sessions without hitting the 12-category Live Tabs cap, a two-stage split banner offers to promote a recurring slice into its own top-level category.

### `WF-03` — Side Panel Tab Manager

Press `Alt+Shift+G` or click the extension icon to dock the Side Panel beside the active browser window.

1. The 42 px top bar holds the split **Organize** button, inline search toggle, 5-step **Undo**, new ungrouped tab button, Bookmarks toggle, and **Settings | Activity** switcher.
2. Below the header, the virtual two-level tree displays expanded or collapsed category cards, level-2 subgroups, and loose tabs without creating native Chrome Tab Groups by default.
3. Dragging a tab exposes the **Drop into** unloaded-category shelf at the bottom, while each tab row offers a **Move to category** popover for keyboard or click reassignment.
4. Hovering a dragged tab or bookmark over any collapsed category, subgroup, or folder header for **500 ms spring-loaded** auto-expand opens the target automatically.
5. Clicking **Sync to Mobile (Chrome Group)** wraps a category or subgroup in a native Chrome Tab Group, and clicking **Mobile ×** (**Ungroup from Chrome & Mobile**) dissolves that wrapper cleanly.
6. **Chrome-aligned right-click context menus** open on live tabs and headers, while the **Settings | Activity** view lets you inspect recent actions or trigger a 5-step **Undo**.

### `WF-04` — Bookmarks View, Guided Reorganize, and Sync

The Bookmarks view unifies saved tab bundles, native Chrome bookmark roots, guided reorganization, and cross-window recovery.

1. The view renders four sections: **Saved & Unloaded**, **Bookmarks Toolbar**, **Other Bookmarks**, and a collapsed **Mobile Bookmarks** section.
2. Drag bookmarks or folders to reorder and refile items, and use right-click menus to set **Folder color** or toggle **Protect from Reorganize**.
3. Saved bundles and folders provide inline chips to open as a `Subgroup`, **Open in** a target category, or run `Auto-Sort` into matching live categories.
4. Clicking **Reorganize** generates a dry-run preview showing **Kept on Toolbar Root** items with `File` and `Keep on bar` flips, plus **Accept · Tweak · Reject** controls before writing.
5. Applying a reorganization writes a rolling 2-backup snapshot under `Other Bookmarks/TMTO Backups` and supports immediate **Undo**.
6. On browser startup, `0 ms` window rehydration restores matching category trees, **Recently Closed Windows** restores up to three closed sessions, and **Other Windows and Devices** syncs snapshots across signed-in profiles.

### `WF-05` — Legacy Toolbar Popup (Replaced)

The `0.1.0` toolbar dropdown popup was replaced by the dockable Side Panel in `0.2.0`. It is no longer shipped in the extension.

### `WF-06` — Three-Drag Rule Graduation

When **Learn from manual drags (3 repeats)** is enabled in Settings, TMTO tracks repeated manual tab moves and offers to save permanent rules.

1. Dragging a tab into a category or reassigning it via **Move to category** increments a streak counter keyed by the destination category and normalized site pattern.
2. After three identical moves, a non-blocking banner appears below the header with **Save Scoped**, **All \<hub\>**, **Save Rule**, or **Not now** actions depending on site type.
3. Regular single-purpose domains propose a broad host rule (`Save Rule`), while **Multi-Topic Sites** (`Multi-topic` badge) default to scoped rules (`Save Scoped`) keyed to repository, workspace, or path tokens.

## Drag-and-Drop and Menu Matrix

| Drag Action | Target | Result |
| --- | --- | --- |
| Drag live tab | Loaded category or subgroup | Moves tab into target bucket, sets a session drag lock, and records a drag-learning streak. |
| Drag live tab | Collapsed header (`500 ms` hold) | **500 ms spring-loaded** auto-expand opens the header so you can drop onto a child slot. |
| Drag live tab | **Drop into** shelf category | Activates the unloaded category and moves the tab there cleanly. |
| Drag live tab | Bookmark folder or **Saved & Unloaded** | Saves the tab URL as a bookmark without closing the live tab unless saved-and-closed via menu. |
| Drag bookmark or folder | Another bookmark folder | Moves the node in Chrome Bookmarks with **500 ms spring-loaded** auto-expand on collapsed folders. |
| Drag external URL or tab strip item | Live category or bookmark folder | Imports the dropped link into the target category or bookmark folder. |

| Context Target | Key Actions |
| --- | --- |
| Live tab row | `New tab below`, `Reload`, `Duplicate`, `Pin tab` / `Unpin tab`, `Mute tab` / `Unmute tab`, **Move to category**, `Always open <host> in <category>`, `Bookmark tab`, `Close`, `Close other tabs in group`. |
| Live category or subgroup header | `New tab in group`, `Expand` / `Collapse`, `Edit category...` or `Rename subgroup...`, **Sync to Mobile (Chrome Group)** / **Ungroup from Chrome & Mobile**, `Split into Intents` / `Dissolve subgroup up`, `Save and close group`, `Move group to new window`, `Close all tabs in group`. |
| Bookmark item | `Open in new tab`, `Open in background tab`, `Open in new window`, `Edit...`, `Copy URL`, `Move to folder...`, `Delete`. |
| Bookmark folder | `Open all`, `Open all in new window`, `Open all & Sync to Mobile`, `Rename...`, `New folder...`, `Add current tab here`, **Folder color**, **Protect from Reorganize**, `Delete folder`. |
| Saved bundle | `Restore tabs`, `Restore in new window`, `Restore & Sync to Mobile`, `Delete saved group`. |

## Responsive Panel States

| Viewport Width | Layout Behavior |
| --- | --- |
| `320px–420px` (Docked Side Panel) | Single-column virtual tree, compact 42 px top bar, truncated tab titles with hover tooltips, and stacked **Kept on Toolbar Root** rows. |
| `860px–900px` (Split View) | Two-column spacing inside Settings and dry-run **Reorganize** sheets while preserving single-click tree scanning. |
| `1440px` (Desktop Context) | Full-width Side Panel or detached tab testing surface with crisp alignment across **Other Windows and Devices** and bookmark trees. |

### Panel State Checklist

- **Empty window**: Displays a clean empty-window prompt with actions to open a new tab or pull tabs from **Other Windows and Devices** or saved bundles.
- **At-rest headers**: Category and subgroup headers show icon, title, live count pill, and **Mobile ×** badge only when synced to Chrome.
- **Undo toast**: Transient bottom notification announces the last mutation and exposes a one-click **Undo** trigger for the 5-step stack.
- **Active run footer**: Live status dot, phase label, and elapsed timer appear while **Organize** or **Reorganize** executes, then hold for 5 seconds on completion.
- **Offline or quota fallback**: Missing API keys, network timeouts, or quota errors fall back to local rules without dropping tabs or losing edits.

# Workflows

User terminology, core workflows (`WF-01` through `WF-06`), drag-and-drop/context menus, and responsive states for TMTO.

## Terminology

| Term | Meaning |
| --- | --- |
| **TMTO - Tab Manager** | Dockable Side Panel (`Alt+Shift+G`) organizing open tabs across 9 default categories (**Productivity**, **Inbox** (`Tabs only` default), **Social**, **Shopping**, **Finance**, **Research**, **News**, **Entertainment**, **Travel**) up to a 12-category Live Tabs cap. |
| **Sync to Mobile (Chrome Group)** | On-demand action wrapping a category or subgroup in a collapsed native Chrome Tab Group so Chrome Sync mirrors it to mobile devices. |
| **Mobile ×** | The **Ungroup from Chrome & Mobile** header control that dissolves the native Chrome Tab Group while keeping tabs organized in the Side Panel. |
| **Multi-Topic Sites** | Broad platforms (`Multi-topic` badge) such as docs suites, code hosts, video sites, and marketplaces where scoped rules match workspaces or paths instead of the whole domain. |
| **Subgroup size** | Level-2 intent cluster bounds configured via **Min** (`3` default) and **Soft max** (`12` default) inside a category. |
| **Drop into** | Transient bottom drag shelf in the live tree surfacing enabled unloaded categories so you can drop a tab into an inactive bucket. |
| **Move to category** | Keyboard-accessible popover and menu picker on each tab row for reassigning a tab across loaded or unloaded categories. |
| **Kept on Toolbar Root** | Dry-run **Reorganize** preview section keeping quick-launch links pinned directly on the Bookmarks Bar instead of filing them into folders. |
| **Saved & Unloaded** | Saved tab bundles under `Other Bookmarks/TMTO Saved/<Category>` kept out of live browser RAM until restored. |
| **Dwell Ancestry** | Metadata-only provenance linking tabs via opener relationships, search origins, and co-dwell switching without reading page DOM or capturing screenshots. |
| **Search Epoch** | Isolated provenance session token that rotates on each new search query on a search tab so unrelated results never merge. |
| **Protected Tabs** | Pinned tabs, audible tabs, and configured protected domains skipped during automatic grouping, closing, and cleanup. |

## Workflows

### `WF-01` — Metadata-Only Dwell Provenance

1. Focusing an active window tab for `>= 1500 ms` promotes it to a qualified dwell in `chrome.storage.session`; no page DOM or screenshots are captured (`0.8.0` leaves thumbnails inactive).
2. Link opens inherit opener ancestry, while a new search query rotates a fresh **Search Epoch** so earlier results stay separate.
3. Back-and-forth switching within a `10 min` TTL creates a co-dwell bond (up to `24` switches per window); unrelated domain pivots sever the bond cleanly.
4. Mail portals, team chat apps, and OAuth/SSO endpoints are quarantined as neutral launchpads/auth sinks and never bridge children or learn rules.

### `WF-02` — Organize, Intents, and Adaptive Hierarchy

1. Use the split **Organize** button for categories only, **Organize + Intents** for level-2 subgroups, or the **All Windows** variants.
2. Tabs route through a 4-tier precedence ladder: session drag locks > scoped compound rules (`r > h > p > t`) > active tethers > broad host rules.
3. Remaining unresolved tabs follow the configured **AI Engine** mode (`Auto`, `Built-in Chrome AI (Offline)`, `Gemini API Key (Cloud)`, or `Off (Local Rules Only)`): `Auto` runs local-first with Side Panel Built-in Chrome AI for `<= 40` unresolved items (`<= 25`-item per-category batches), escalates to saved `gemini-4-helium` cloud batching for `> 40` items or failover, and falls back to `0 ms` local heuristic clustering.
4. When `LanguageModel` is `downloadable` and no Gemini API key is configured, a non-blocking `Offline Chrome AI available — Download` toast lets users initiate the download without blocking fallback grouping; runs resolved on-device record `Grouped with Chrome local AI` in **Activity**.
5. Subgroups follow **Subgroup size** (**Min** `3`, **Soft max** `12` defaults), and oversized categories offer a two-stage split banner below the 12-category cap.

### `WF-03` — Side Panel Tab Manager

1. Press `Alt+Shift+G` or click the extension icon to open **TMTO - Tab Manager** with its `42 px` header (**Organize**, search, 5-step **Undo**, new tab, Bookmarks toggle, **Settings | Activity**).
2. Manage live tabs in the virtual two-level tree, drag onto the **Drop into** shelf, use **Move to category**, or hold **500 ms spring-loaded** over collapsed headers to auto-expand.
3. Use **Sync to Mobile (Chrome Group)** to wrap a group natively, **Mobile ×** (**Ungroup from Chrome & Mobile**) to dissolve it cleanly, and **Chrome-aligned right-click context menus** for row/header actions.
4. In **Settings**, the **AI Engine** row selects `Auto`, `Built-in Chrome AI (Offline)`, `Gemini API Key (Cloud)`, or `Off (Local Rules Only)` and surfaces on-device model status; while downloading, the bottom status footer displays a `Downloading Chrome local AI · <NN>%` progress bar and **Cancel** button (visible even inside Settings).

### `WF-04` — Bookmarks View, Guided Reorganize, and Sync

1. View four sections: **Saved & Unloaded**, **Bookmarks Toolbar**, **Other Bookmarks**, and collapsed **Mobile Bookmarks**, with drag reordering, **Folder color**, and **Protect from Reorganize**.
2. Restore bundles as a `Subgroup`, **Open in** a category, or run `Auto-Sort` (`40`-tab pass cap).
3. Click **Reorganize** for offline or cloud clustering according to **AI Engine** (`Auto` vs `builtin` vs `cloud` vs `off`): Built-in Chrome AI runs in the Side Panel over `<= 25` integer-index batches with a `36`-character folder title trim, then returns proposals to the background worker for re-validation before opening the dry-run **Kept on Toolbar Root** (`File` / `Keep on bar` flips) and **Accept · Tweak · Reject** preview gating a rolling 2-backup `TMTO Backups` snapshot and **Undo**.
4. Startup `0 ms` window rehydration, **Recently Closed Windows** (up to `3`), and **Other Windows and Devices** restore sessions across restarts and synced profiles.

### `WF-05` — Legacy Toolbar Popup (Replaced)

The `0.1.0` toolbar dropdown popup was replaced by the dockable Side Panel in `0.2.0` and is no longer shipped.

### `WF-06` — Three-Drag Rule Graduation

1. With **Learn from manual drags (3 repeats)** enabled, dragging a tab or using **Move to category** increments a streak per destination and normalized site pattern.
2. On the third repeat, a non-blocking banner offers **Save Scoped**, **All \<hub\>**, **Save Rule**, or **Not now**, defaulting **Multi-Topic Sites** to scoped rules.

## Drag-and-Drop and Menu Matrix

| Drag Action | Target | Result |
| --- | --- | --- |
| Drag live tab | Loaded category, subgroup, or **Drop into** shelf | Moves tab, sets session drag lock, activates unloaded category if needed, and records drag-learning streak. |
| Drag live tab or bookmark | Collapsed header (`500 ms` hold) | **500 ms spring-loaded** auto-expand opens the target header or folder. |
| Drag live tab or external URL | Bookmark folder or **Saved & Unloaded** | Bookmarks or imports the link without closing the live tab. |
| Drag bookmark or folder | Another bookmark folder | Moves the node cleanly inside Chrome Bookmarks. |

| Context Target | Key Actions |
| --- | --- |
| Live tab row | `New tab below`, `Reload`, `Duplicate`, `Pin`/`Unpin tab`, `Mute`/`Unmute tab`, **Move to category**, `Always open <host> in <category>`, `Bookmark tab`, `Close`, `Close other tabs in group`. |
| Category or subgroup header | `New tab in group`, `Expand`/`Collapse`, `Edit category...`/`Rename subgroup...`, **Sync to Mobile (Chrome Group)** / **Ungroup from Chrome & Mobile**, `Split into Intents`/`Dissolve subgroup up`, `Save and close group`, `Move group to new window`, `Close all tabs in group`. |
| Bookmark / folder / bundle | Item: `Open in new tab`, `Open in background tab`, `Open in new window`, `Edit...`, `Copy URL`, `Move to folder...`, `Delete`. Folder/Bundle: `Open all` / `Restore tabs`, `Restore in new window`, `& Sync to Mobile`, `Rename...`, `New folder...`, `Add current tab here`, **Folder color**, **Protect from Reorganize**, `Delete`. |

## Responsive Panel States

| Viewport Width | Layout Behavior |
| --- | --- |
| `320px–420px` (Docked Side Panel) | Single-column virtual tree, `42 px` header, truncated titles with tooltips, and stacked **Kept on Toolbar Root** rows. |
| `860px–900px` (Split View) | Two-column spacing inside Settings and dry-run **Reorganize** sheets with fast single-click tree scanning. |
| `1440px` (Desktop Context) | Full-width Side Panel or detached tab layout across **Other Windows and Devices** and bookmark trees. |

- **Empty window & at-rest headers**: Empty windows prompt to open or pull tabs; headers show **Mobile ×** only when synced to Chrome.
- **Undo toast & active-run footer**: Bottom toast exposes 5-step **Undo**; active-run footer ticks during runs and holds 5 seconds after completion.
- **Offline or quota fallback**: Missing keys, network timeouts, or quota errors fall back to local rules without dropping tabs or losing edits.

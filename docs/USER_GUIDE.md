# TMTO User Guide

Too Many Tabs Open (TMTO) organizes browser tabs and bookmarks inside Chrome's native side panel. Local domain rules sort your tabs in `0 ms`, and an optional Gemini 4 pass groups tabs by intent when you request it.

---

## 1. Opening and Docking the Side Panel

Open the side panel at any time without leaving your current page.

1. Click the **TMTO - Tab Manager** icon in the Chrome toolbar, or press `Alt+Shift+G`.
2. To dock the panel on the left or right edge, open Chrome **Settings -> Appearance -> Side panel position**.
3. Choose **Show on left** or **Show on right** to match your monitor layout.

### Top-Bar Controls

| Control | Shortcut | What It Does |
| --- | --- | --- |
| `Organize` (split button) | — | Runs `Organize`, `Organize + Intents`, `Organize All Windows`, or `Organize All + Intents`. |
| `Search` | `Ctrl+F` / `Cmd+F` | Filters live tabs, other windows, synced devices, and saved bundles. |
| `Undo` | `Ctrl+Z` / `Cmd+Z` | Reverts the last tab organization, move, close, or mobile group action (5-step stack). |
| `+` | — | Opens a new ungrouped tab in the active window. |
| **Bookmarks** | — | Switches between Live Tabs and the Bookmarks and Saved Groups view. |
| **Settings & Activity** | — | Opens preferences, categories, domain rules, protected tabs, and the activity log. |
| **Ungroup Native Strip** | — | Appears in a top banner when native Chrome tab groups exist so you can clear strip clutter in one click. |

---

## 2. Organizing Open Tabs

Use the `Organize` split button in the top bar to sort tabs in the current window or across all open windows.

| Mode | Scope | How It Works |
| --- | --- | --- |
| `Organize` | Current window | Applies pinned rules, learned rules, scoped rules, and category matchers locally in `0 ms`. |
| `Organize + Intents` | Current window | Runs local rules first, then adds an optional Gemini 4 intent pass to create Layer-2 subgroups. |
| `Organize All Windows` | All open windows | Runs the `0 ms` local pass across every non-incognito browser window. |
| `Organize All + Intents` | All open windows | Runs local rules and intent subgrouping across all open windows. |

### How Subgroups and Status Work

- **Live status footer:** While an organization pass runs, the bottom status footer shows the active phase and an elapsed timer.
- **Subgroup size:** **Min** (`3` default) prevents two-tab header clutter and rejects generic `"Misc"` subgroups. **Soft max** (`12` default) prompts crowded subgroups to split further when **Live Tabs depth** allows subgroups.
- **Split suggestion banner:** When one durable subcategory grows large across multiple sessions, a single-line banner offers `Promote`, `Keep as subgroup`, or `Dismiss`.

---

## 3. Moving Tabs, Empty Categories, and Spring-Loaded Folders

You can reorganize live tabs manually without opening Settings or running a full pass.

1. **Reorder by dragging:** Drag a tab row, subgroup header, or category header to reorder items in the side panel and update Chrome's tab strip contiguously.
2. **Use the Drop into shelf:** Dragging a tab or subgroup reveals the bottom **Drop into** unloaded-category drag shelf so you can move items into empty categories.
3. **Use the hover Move to category picker:** Hover any tab row and click its move button to open the **Move to category** popover, where you can pick a target category and optionally check `Always open this site here`.
4. **Rely on 500 ms spring-loaded auto-expand:** Hover a dragged tab, bookmark, or external link over any collapsed category, subgroup, bookmark section, or bookmark folder for `500 ms` to expand it automatically.

---

## 4. Right-Click Context Menus and Keyboard Shortcuts

Right-click any row or header—or press `ContextMenu` / `Shift+F10`—to open **Chrome-aligned right-click context menus**.

### Live Tab Context Menu

| Item | Action |
| --- | --- |
| `New tab below` | Opens a blank tab directly below the selected row in the same group. |
| `Reload` | Reloads the tab. |
| `Duplicate` | Duplicates the tab. |
| `Pin tab` / `Unpin tab` | Pins or unpins the tab in Chrome. |
| `Mute tab` / `Unmute tab` | Mutes or unmutes tab audio. |
| `Move to category` | Opens an inline category picker inside the menu. |
| `Always open <host> in <Category>` | Pins or unpins a host rule for the current category. |
| `Bookmark tab` | Saves the tab directly into the category's bookmark folder. |
| `Close` | Closes the tab (reversible via Undo). |
| `Close other tabs in group` | Closes sibling tabs in the same category or subgroup while skipping protected tabs. |

### Category and Subgroup Header Context Menu

| Item | Action |
| --- | --- |
| `New tab in group` | Opens a new tab inside that category or subgroup. |
| `Collapse` / `Expand` | Collapses or expands the category or subgroup tree. |
| `Edit category...` / `Rename subgroup...` | Opens the category settings card or inline subgroup rename input. |
| `Sync to Mobile (Chrome Group)` / `Ungroup from Chrome & Mobile` | Creates or dissolves a native Chrome Tab Group for phone sync. |
| `Split into Intents` | Splits a category with 3+ tabs manually into intent subgroups (automatic local clustering requires 4+ tabs). |
| `Dissolve subgroup up` | Flattens a subgroup's tabs back into its parent category (subgroups only). |
| `Save and close group` | Archives non-protected tabs into `TMTO Saved` and closes them. |
| `Move group to new window` | Moves all tabs in the category or subgroup into a new Chrome window. |
| `Close all tabs in group` | Closes all non-protected tabs in the group. |

### Bookmark Item, Bookmark Folder, and Saved Bundle Menus

| Surface | Menu Items |
| --- | --- |
| **Bookmark Item** | `Open in new tab`, `Open in background tab`, `Open in new window`, `Edit...`, `Copy URL`, `Move to folder...`, `Delete` |
| **Bookmark Folder** | `Open all (<count>)`, `Open all in new window`, `Open all & Sync to Mobile`, `Rename...`, `New folder...`, `Add current tab here`, `Folder color`, `Protect from Reorganize`, `Delete folder` |
| **Saved Bundle** | `Restore tabs`, `Restore in new window`, `Restore & Sync to Mobile`, `Delete saved group` |

### Keyboard Shortcuts

| Key | Scope | Action |
| --- | --- | --- |
| `Alt+Shift+G` | Browser-wide | Opens or closes the TMTO side panel. |
| `Ctrl+F` / `Cmd+F` | Side panel (Live Tabs / Bookmarks) | Opens and focuses the search bar. |
| `Ctrl+Z` / `Cmd+Z` | Side panel (outside text fields) | Triggers **Undo** for the most recent reversible action. |
| `Escape` | Popovers, menus, dialogs, search | Closes the active menu, popover, or search overlay and restores focus. |
| `ContextMenu` / `Shift+F10` | Focused row or header | Opens the context menu anchored to the focused item. |
| `ArrowUp` / `ArrowDown` / `ArrowLeft` / `ArrowRight` | Menus, radio groups, sliders | Navigates menu entries, category color swatches, or toolbar controls. |

---

## 5. Teaching Domain Rules and Multi-Topic Sites

TMTO learns from your corrections without requiring manual rule authoring up front.

1. **Three-drag rule graduation:** Dragging tabs from the same site into the same target category three times surfaces the graduation banner.
2. **Choose how to save:** Click `Save Rule` for regular hosts, or `Save Scoped` / `All <hub>` for multi-topic platforms, or `Not now` to skip.
3. **Inspect Multi-Topic Sites:** Domains marked with a `Multi-topic` badge—including `github.com`, `gitlab.com`, `drive.google.com`, `docs.google.com`, `sheets.google.com`, `slides.google.com`, `youtube.com`, `reddit.com`, `notion.so`, `wikipedia.org`, and `amazon.com`—default to scoped rules instead of broad host pins.
4. **Pick a rule scope:** In **Settings -> Domain Rules**, scoped rules match by `Title token`, `Path / repo`, `Resource ID`, or `Host:port`. You can also add up to `64` custom **Multi-Topic Sites**.
5. **Neutral launchpads:** Webmail and team chat portals (such as `mail.google.com` or `slack.com`) never taint downstream provenance links when you open links from a message.
6. **Check capacity:** The **Domain Rules** header displays `<P> pinned · <L>/350 learned` so you always see active rule counts.

---

## 6. Syncing a Group to Mobile

Chrome syncs native tab groups—not extension metadata—to Android and iOS. TMTO bridges that gap cleanly on demand.

1. Hover a category or subgroup header and click **Sync to Mobile (Chrome Group)** (or pick it from the header right-click menu).
2. TMTO wraps the group's non-protected tabs in a collapsed native Chrome Tab Group so Chrome Sync pushes it to your phone.
3. When you return to your desk and finish with the mobile handoff, click the **`Mobile ×`** pill (**Ungroup from Chrome & Mobile**) while the group is still open.
4. TMTO removes the native Chrome Tab Group immediately, leaving zero zombie chips on your strip or bookmarks bar. Both actions are reversible via the 5-step **Undo** stack.

---

## 7. Saving Groups and Window Restart Rehydration

Park finished pursuits or recover closed windows without keeping dozens of background tabs alive.

- **Save and close group:** Right-click any category or subgroup header and choose `Save and close group` (or click the header save button). TMTO writes the links under `Other Bookmarks / TMTO Saved / <Category> / <Bundle>` and closes the non-protected tabs.
- **Open (Keep) vs Open & Clear:** In **Bookmarks -> Saved & Unloaded**, click **Open (Keep)** to restore tabs while keeping the bookmark bundle, or **Open & Clear** to restore the tabs and delete the saved bundle (reversible with **Undo**).
- **Window restart rehydration (`0 ms`):** When Chrome restarts or restores a window, TMTO compares open URLs against saved window fingerprints and restores your category layout automatically as soon as `60%` or more of the URLs match.
- **Recently Closed Windows:** Expand **Recently Closed Windows** inside **Saved & Unloaded** to click `Reopen window`, `Open here` on an individual tab, or `Dismiss` (`Dismiss closed window`).

---

## 8. Managing and Reorganizing Bookmarks

Open the **Bookmarks** view from the top bar to manage native Chrome bookmarks alongside TMTO saved bundles.

### Four Top-Level Sections

1. **Saved & Unloaded:** Houses `TMTO Saved` bundles and **Recently Closed Windows**.
2. **Bookmarks Toolbar:** Mirrors Chrome's bookmarks bar with drag-and-drop reordering across folders.
3. **Other Bookmarks:** Mirrors your remaining bookmark folders while hiding internal `TMTO Saved` and `TMTO Backups` folders from normal folder clutter.
4. **Mobile Bookmarks:** Starts collapsed by default to keep your desktop view clean.

### Folder Controls and Colors

- **Drag-and-drop:** Drag bookmarks or folders across sections and hover over collapsed folders for **500 ms spring-loaded** auto-expand.
- **Folder color:** Right-click any folder and choose **Folder color** to pick `Grey (default)` or one of 8 chromatic swatches.
- **Protect from Reorganize:** Toggle the lock in a folder's context menu so **Reorganize** leaves that folder untouched.
- **Inline folder chips:** Use `Subgroup` to open a folder as a live subgroup, `Open in` to choose a target category, or `Auto-Sort` to open links directly into matching categories.

### Bookmark Reorganize Workflow

1. Click **Reorganize** in the Bookmarks top bar to open the scope sheet.
2. Select a structure mode: `Existing`, `Category`, or `Category + Purpose`.
3. Toggle scope options (`Drain loose & Read Later`, `Merge duplicate URLs`, `Purpose subfolders (3+)`, `Rename existing folders`, `Include Bookmarks Bar`, `Include Mobile`, and `Keep quick-launch links on Toolbar root`).
4. Set `Max depth` (`1`, `2`, or `3`), **Subgroup size** (**Min** and **Soft max**), and optional `Guidance...`.
5. Click **Preview** to inspect the dry-run proposal. Review the **Kept on Toolbar Root** section using `File` or `Keep on bar` overrides, then choose **Accept**, **Tweak**, or **Reject**.
6. Every accepted pass creates a rolling snapshot under `TMTO Backups` (retaining up to 2 backups) before moving any bookmark.

---

## 9. Multi-Window and Multi-Device Sync

Keep tabs reachable across multiple desktop windows and personal machines without a separate vendor account.

1. Open **Settings & Activity** and locate **This Device & Sync**.
2. Enter a clear **Device Label** (for example, `Workstation` or `Travel Laptop`) and click **Sync now** when you want an immediate `chrome.storage.sync` flush.
3. At the bottom of the side panel, expand **Other Windows and Devices** to inspect open tabs on local windows (`Window N`) or synced personal devices.
4. Click a window header to focus it, or pull individual tabs into your active window.

---

## 10. Customizing Categories, Protected Tabs, and Optional Gemini 4 Key

All behavior settings live in **Settings & Activity** with zero browser-history permission prompts.

### Nine Default Categories

| Category | Color | Default Scope | Typical Contents |
| --- | --- | --- | --- |
| **Productivity** | Blue | Tabs + Bookmarks | Docs, spreadsheets, slides, cloud drives, notes, AI tools, dev consoles |
| **Inbox** | Cyan | `Tabs only` | Email, calendars, team chat, calls, direct-message portals |
| **Social** | Pink | Tabs + Bookmarks | Social feeds, community forums, Reddit, discussion threads |
| **Shopping** | Orange | Tabs + Bookmarks | Store listings, marketplaces, price checks, carts, order tracking |
| **Finance** | Green | Tabs + Bookmarks | Banking, budgets, bills, taxes, insurance, healthcare and government portals |
| **Research** | Purple | Tabs + Bookmarks | Long-form articles, wikis, tutorials, reference guides, recipes |
| **News** | Grey | Tabs + Bookmarks | Breaking and daily news digests, weather radar, transit alerts, daily scores |
| **Entertainment** | Red | Tabs + Bookmarks | Streaming video, music, podcasts, gaming, live sports |
| **Travel** | Yellow | Tabs + Bookmarks | Maps, flights, hotels, transit, restaurants, event tickets |

### Category Editor, Hierarchy, Protected Tabs, and Gemini 4 Key

- **Category cards:** Expand any category to edit `Name`, `Color`, `Applies to` (`Tabs` / `Bookmarks`), `What belongs here`, `Keep out (route elsewhere)`, `Pinned domains`, and `Learned domains`.
- **Hierarchy controls:** Below the category list, set `Live Tabs depth` (`Flat` or `Subgroups`), `Bookmarks depth` (`1`, `2`, or `3`), and **Subgroup size** (**Min** `3` default, **Soft max** `12` default).
- **Protected Tabs:** Toggle `Ignore pinned` and `Ignore audible`, and add internal host patterns (such as `*.internal` or `intranet.internal`) so TMTO never moves or closes critical tabs.
- **Optional Gemini 4 Key:** Paste a Gemini API key under **Gemini 4 Model & API Key** to enable `+ Intents` and Bookmark **Reorganize** AI passes. The key stays strictly in local storage (`chrome.storage.local`), and you can use **Show**, **Verify**, **Clear**, and the model selector defaulting to `gemini-4-helium`.

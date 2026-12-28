# Pillar 2 — Workflows & Human Experience

This document defines the human experience of Too Many Tabs Open (TMTO) for **Wave 2 / 2B (`v0.2.0`)**: the **Left Side Panel Tab & Intent Manager** styled in native Chrome Refresh (CR2023) light and dark themes, real Chrome cached favicons with wireframe globe fallback, calm `28px` rows, four custom `16px` hover icons, full tab-reopen Undo with a floating bottom Chrome snackbar, `TMTO Saved` Bookmark bundles, contextual cross-window and cross-device cherry-picking, and scoped Wave 4–5 capabilities. Technical permissions, module budgets, storage keys, and AI contracts live in `docs/SPECIFICATIONS.md`.

---

## 1. Terminology Glossary

| Term | Definition |
| --- | --- |
| **Virtual Two-Level Tab Tree** | TMTO's in-panel hierarchy (top-level Loose Tabs, 8 one-word Categories, and nested Intent Subgroups) that keeps real Chrome tabs sorted contiguously without creating native Chrome Saved Tab Groups or closed-group zombie chips |
| **Category** | Level-1 anchor bucket (default 8 one-word categories: `Productivity`, `Inbox`, `Social`, `Shopping`, `Finance`, `Research`, `Media`, `Travel`), each identified by an accent dot and paired with a `TMTO Saved` Bookmark folder |
| **Intent Subgroup** | Level-2 task cluster nested inside a Category along a thin `1px` `40%` guide rail (for example, `12V Solar Panel` inside `Shopping`), created via **Split into Intents** or restored from a multi-tab Bookmark bundle |
| **Loose Tab** | A new blank tab opened via the top-bar **`+`** button (or uncategorized tab) rendered directly at the top of the panel without an `Ungrouped` heading, bypassing automatic opener inheritance |
| **Protected Tabs** | Pinned tabs, tabs actively playing audio, and user-listed domains left untouched by organize, split, save-and-close, and close actions |
| **Saved Bundle** | A timestamped subfolder under Chrome's `Other Bookmarks / TMTO Saved / <Category>` created when running **Save and Close** on a Category or Subgroup |
| **Other Windows and Devices** | Flat borderless collapsible row at the bottom of an active Category surfacing matching tabs from other local windows, other synced computers, and saved Bookmark bundles |
| **Saved and Other Devices Rollup** | Pinned flat borderless footer listing only categories with zero open tabs in the current window that have saved bundles or remote device tabs |
| **Device Label** | Editable human name for the current browser profile (e.g., `Workstation`, `Travel Laptop`) shown on cross-device tab matches |
| **Undo Snackbar & 5-Step Ring** | Floating bottom Chrome snackbar (`6000 ms` auto-dismiss pausing on hover or focus) paired with a 5-step session history restoring tab positions, reopening closed tabs (including single-tab closes, skipping blank new tabs) into exact Categories/Subgroups, and removing newly created Bookmark folders |
| **Dwell Staging *(Wave 4)*** | Optional background context capture after viewing a tab for `1500 ms` (search origin, opener chain, and compact preview thumbnail) |
| **Correction Ledger *(Wave 5)*** | Dormant opt-in log of manual tab drags across Categories used for prompt grounding and 3-repeat rule graduation |

---

## 2. Visual & Interaction Principles (Native Chrome Refresh — CR2023)

- **Side Panel First (`Alt+Shift+G` or Toolbar Click):** Clicking the TMTO toolbar icon or pressing **`Alt+Shift+G`** toggles the native Chrome Side Panel. Chrome **Settings -> Appearance -> Side panel position** docks the panel on the left.
- **Native CR2023 Light & Dark Theme:** Follows Chrome Refresh (CR2023) surface and elevation tokens with automatic light/dark switching, a tonal pill **`Organize Window`** primary button, circular `28px` secondary icon buttons (no Undo count bubble; count shown in tooltip with **`Ctrl+Z`** / **`Cmd+Z`** shortcut), a borderless capsule search bar (inline clear **`X`** and **`Escape`** clear), and flat borderless rows across cross-source lists and Settings.
- **Zero Native Group Zombie Chips:** Organizing tabs sorts real Chrome tabs contiguously in the browser strip inside TMTO's virtual tree without invoking native Chrome Tab Groups. A one-click **Ungroup Native Strip** helper in Settings flattens any legacy native tab groups.
- **Calm At-Rest `28px` Rows & Guide Rail:** Each open tab renders as a compact `28px` row showing a real Chrome local-cache favicon (with a monochrome wireframe globe fallback — zero letter-circle avatars), title, **rounded pill active tab selection**, and a **clickable speaker mute/unmute toggle**. Single-click focuses the tab; middle-click or hover **`X`** executes an Undo-backed close (skipping blank new tabs and respecting protected tabs); drag-and-drop reorders or moves tabs; newly middle-clicked tabs inherit their opener's Category and Subgroup unless opened via **`+`**. Nested Intent Subgroups align along a thin `1px` `40%`-opacity vertical guide rail.
- **Zero-Clutter Headers & Four Custom 16px Hover SVG Icons:** Category and Subgroup headers display **zero action buttons at rest** and reveal three `16px` inline SVG controls on hover or keyboard focus:
  - **Sideways Left-to-Right Two-Headed Fork (`Split into Intents`):** Category header action splitting mixed tabs into Intent Subgroups.
  - **Single-Stroke Bookmark Ribbon with Corner `X` (`Save and Close`):** Category or Subgroup header action archiving non-protected tabs to `Other Bookmarks / TMTO Saved / <Category>` and closing them.
  - **Upward Arrow with `X` (`Dissolve Subgroup Up`):** Subgroup header action promoting all tabs back up into the parent Category.
  - **Plain `X` (`Close`):** Category or Subgroup header action closing its non-protected open tabs.
- **Cross-Source Row Click, Hover Pills & Live Bulk Count:** Flat borderless rows in **Other windows and devices** and **Saved and Other Devices** execute their primary item action on row click and reveal action pills (`Pull here`, `Open here`, `Restore`, `Restore and clear`) on hover; checking `14px` selection boxes updates the live **`Restore selected (N)`** bulk button.
- **Surface Exclusions:**
  - Zero dark-slate SaaS gradients, promotional banners, streak counters, or guilt messages.
  - Zero floating overlays injected onto web pages.
  - Zero `window.confirm` dialogs; destructive resets use inline two-step confirmations.

---

## 3. Side Panel Surface & Action Flow

```mermaid
flowchart TD
    Top["Top Bar: Tonal Pill Organize Window (Caret) | 28px Circular Undo (Tooltip + Ctrl/Cmd+Z) | + Loose Tab | Gear Settings"] --> Search["Borderless Capsule Search (Clear X & Escape): Open Tabs + Other Windows + Other Devices + Saved Bundles"]
    Search --> Tree["Virtual Two-Level Tab Tree"]
    Tree --> Loose["Loose Tabs Directly at Top (No Ungrouped Heading | 28px Rows | Rounded Pill Active Tab)"]
    Tree --> Cat["Category Header (Hover: Fork Split | Ribbon Save+Close | X Close)"]
    Cat --> Sub["Subgroup Header (1px 40% Guide Rail | Double-Click Rename | Hover: Up-Arrow Dissolve | Ribbon Save+Close | X Close)"]
    Cat --> Context["Flat Borderless Other Windows and Devices (14px Checkboxes | Row Click + Hover Pills | Restore selected (N))"]
    Tree --> Rollup["Pinned Flat Borderless Footer: Saved and Other Devices (Zero-Open-Tab Categories Only)"]
    Tree --> Snackbar["Floating Bottom Chrome Snackbar (6000 ms Auto-Dismiss, Pauses on Hover/Focus)"]
    Top -->|Gear Toggle| Settings["Flat Borderless Settings & Activity View: Categories | Gemini 4 Key & Models | Device Label | Protected Domains | Ungroup Native Strip | Activity Log"]
```

---

## 4. Workflows by Target Wave (`WF-01` – `WF-06`)

| Workflow | Target Wave | Surface | Summary |
| --- | --- | --- | --- |
| **`WF-05`** | **Wave 1 *(Shipped `v0.1.0`)*** | Toolbar dropdown popup | Three-tab `420×580px` popup (**Organize**, **Gemini & Rules**, **Activity**) — superseded in **Wave 2** by the Left Side Panel |
| **`WF-03`** | **Wave 2 / 2B (`v0.2.0`)** | Left Side Panel | CR2023 light/dark tree, tonal pill `Organize Window`, circular `28px` buttons (`Ctrl+Z`/`Cmd+Z`), capsule search, loose tabs at top, `_favicon/` + globe fallback, rounded pill active tab, `1px` `40%` guide rail, speaker toggle, middle-click close, floating `6000 ms` Undo snackbar |
| **`WF-02`** | **Wave 2 / 2B (`v0.2.0`)** | Category hover fork icon | **Split into Intents** using Gemini 4 Helium (`MINIMAL` thinking) with local domain/title clustering fallback *(Wave 4 adds on-device AI priority)* |
| **`WF-04`** | **Wave 2 / 2B (`v0.2.0`)** | Bookmarks & Chrome Sync | `Save and Close` to `TMTO Saved`, flat borderless **Other windows and devices** with hover pills + row click + `Restore selected (N)`, **Saved and Other Devices** footer rollup, debounced per-device sync |
| **`WF-01`** | **Wave 4 *(Planned)*** | Background + Side Panel | Optional zero-token `1500 ms` dwell staging, search origin capture, and compact tab preview thumbnails |
| **`WF-06`** | **Wave 5 *(Planned, Dormant)*** | Background + Settings | Opt-in manual drag correction tracking, prompt grounding, and 3-repeat deterministic rule graduation |

### `WF-03` — Left Side Panel Tab & Intent Manager *(Wave 2 / 2B)*

1. **Open & Dock:** Clicking the toolbar button or pressing **`Alt+Shift+G`** toggles the Side Panel. Chrome's **Appearance -> Side panel position** docks TMTO along the left edge beside the vertical or horizontal tab strip.
2. **Top Bar & Capsule Search:**
   - **Tonal Pill `Organize Window` Button (Split Caret):** Primary click runs **Organize Window** (or **Organize All Windows** when switched via the caret menu), assigning eligible tabs into the 8 Categories and sorting the real Chrome tab strip contiguously.
   - **Circular `28px` Undo Button (`Ctrl+Z` / `Cmd+Z`):** Renders with no count bubble; tooltip displays remaining Undo steps (`0–5`), and pressing **`Ctrl+Z`** (or **`Cmd+Z`** on macOS) reverses the latest action.
   - **Circular `28px` `+` Loose Tab Button:** Opens a new blank tab directly at the top of the panel (without an `Ungrouped` heading) and disables automatic opener inheritance for that window briefly so quick lookups do not hijack the active Category.
   - **Circular `28px` Gear Button:** Toggles the flat borderless **Settings & Activity** view containing the Categories editor (`+ Add Category`, inline description/exclude hints edit, **Reset defaults** with inline **Confirm reset** / **Cancel**), Gemini 4 API key + **Verify and Load Models** (defaulting to **Helium**), freedom-mode selector, editable **Device Label** + **Sync Now**, **Ungroup Native Strip** migration button, protection toggles & **Protected Domains**, and the live **Activity** feed (up to `60` entries with **Clear**).
   - **Borderless Capsule Search Input:** Filters open tabs in the current window alongside matches in other local windows, other synced devices, and `TMTO Saved` Bookmark bundles in real time; includes an inline clear **`X`** button and clears on **`Escape`**.
3. **Calm `28px` Rows, Subgroup Guide Rail & Header Controls:**
   - Tab rows (`28px`) show a real Chrome local-cache favicon with a monochrome wireframe globe fallback (zero letter-circle avatars), title, **rounded pill active tab selection**, and a **clickable speaker mute/unmute toggle**. Single-click focuses; middle-click or hover **`X`** runs an Undo-backed single-tab close (skipping blank new tabs and respecting protected tabs); dragging reorders tabs or moves them across Categories/Subgroups.
   - Category headers reveal **Split into Intents** (fork), **Save and Close** (ribbon-X), and **Close** (`X`) only on hover/focus.
   - Subgroup headers align along a thin `1px` `40%`-opacity vertical guide rail, support **double-click inline rename** (`2–36` characters), and reveal **Dissolve Subgroup Up** (upward arrow-X), **Save and Close** (ribbon-X), and **Close** (`X`) on hover/focus.
4. **Floating Bottom Chrome Snackbar & 5-Step Undo Ring:**
   - Multi-tab operations (**Organize**, **Split into Intents**, **Dissolve Subgroup Up**, **Close**, **Save and Close**) and single-tab closes (via middle-click or hover `X`, skipping blank new tabs and respecting protected tabs) display a **floating bottom Chrome snackbar** (`6000 ms` auto-dismiss pausing on hover or focus).
   - Triggering **Undo** (via snackbar button, circular top-bar button, or `Ctrl+Z` / `Cmd+Z`) restores virtual tree membership and tab positions, **reopens closed tabs** back into their exact Category and Subgroup, and **deletes newly created Bookmark bundle folders** when reversing **Save and Close**.
5. **Empty / Missing Key / Protected States:**
   - Missing or unverified Gemini key keeps local fast-rule matching and manual drag-and-drop fully usable with a readable inline notice in Settings.
   - Protected tabs (pinned, active audio, or matching **Protected Domains**) are never moved or closed by organize, split, save-and-close, or close actions.

### `WF-02` — Split into Intents *(Wave 2, Wave 4 Local AI Enhancement)*

1. **Trigger:** Hover a crowded Category header (such as `Shopping` or `Research`) and click the sideways two-headed fork icon (**Split into Intents**).
2. **Grouping Execution:** TMTO runs in the background worker using Gemini 4 Helium (`MINIMAL` thinking) over the Category's non-protected tabs, or falls back to local domain and title clustering when offline or unconfigured.
3. **In-Panel Result:** Tabs inside the Category cluster into named Intent Subgroups (e.g., `12V Solar Panel`, `27in OLED Monitor`) along the `1px` `40%` guide rail and reorder contiguously inside that Category's slice of the Chrome tab strip.
4. **Adjustment & Reversal:** Users can double-click a Subgroup title to rename it, drag tabs between Subgroups, click **Dissolve Subgroup Up** (upward arrow-X) to merge tabs back into the parent Category, or click **Undo** on the floating bottom snackbar (`Ctrl+Z` / `Cmd+Z`).
5. **Wave 4 Enhancement:** When Chrome Built-in AI (`LanguageModel`) is available on desktop, Wave 4 evaluates local dwell context before falling back to batched Gemini 4 requests.

### `WF-04` — Bookmark Bundles, Cross-Source Cherry-Pick & Per-Device Sync *(Wave 2 / 2B)*

1. **Save and Close (`TMTO Saved`):** Clicking the bookmark-ribbon-`X` icon on a Category or Subgroup writes non-protected tabs into `Other Bookmarks / TMTO Saved / <Category> / <Bundle>` and closes those live tabs, displaying the floating bottom **Undo** snackbar.
2. **Contextual "Other windows and devices" Dropdown:** Every active Category with matching external items displays a flat borderless expandable footer row with a total count badge, `14px` selection checkboxes, live **`Restore selected (N)`** bulk label, row-click primary item action, hover-only item action pills, and three source groups:
   - **Other Local Windows:** Lists tabs grouped under the same Category in other open Chrome windows with row click / hover **`Pull here`** pill and **`Pull all`** / selected actions that move live tabs into the current window and Category.
   - **Other Computers:** Lists redacted open tabs synced from other devices (tagged with their **Device Label**) with row click / hover **`Open here`** pill and **`Open selected`** actions.
   - **Saved Bookmark Bundles:** Lists subfolders under `Other Bookmarks / TMTO Saved / <Category>` with row click / hover **`Restore`** pill (reopens a single tab while keeping the bookmark) and **`Restore and clear`** (recreates an Intent Subgroup automatically when restoring `2+` tabs and removes the consumed bookmarks/folder).
3. **Bottom "Saved and Other Devices" Rollup:** A pinned flat borderless collapsible footer lists **only** categories that currently have `0` open tabs in this window while holding saved Bookmark bundles or remote device tabs, keeping active workspace rows focused.
4. **Anti-Fracturing Chrome Sync:** Shared Category definitions and per-device open tab snapshots sync automatically through Chrome's built-in profile sync on a `30s` debounce (scrubbing URL secrets and emails; Gemini API keys never leave local device storage).

### `WF-05` — Three-Tab Toolbar Dropdown Popup *(Wave 1 Baseline, `v0.1.0`)*

Shipped at commit `5ee7c1b` as the `420×580px` three-tab popup (**Organize**, **Gemini & Rules**, **Activity**) using native Chrome Tab Groups. Superseded in **Wave 2 (`v0.2.0`)** by the Left Side Panel virtual two-level tree (`WF-03`), while retaining the **Ungroup Native Strip** helper in Settings to migrate existing native Chrome groups.

### `WF-01` — Silent Zero-Token Dwell Staging *(Wave 4, Planned)*

1. **Dwell Capture (`1500 ms`):** Staying on an active tab for `1500 ms` records parent search query, opener ancestry, and—when the optional host permission toggle is enabled—a compact local preview thumbnail.
2. **Placeholder State:** Background tabs not yet viewed for `1500 ms` display a neutral unviewed placeholder card with favicon and title.
3. **Restricted Pages:** Browser-internal or restricted URLs render favicon, title, and origin without errors.

### `WF-06` — Opt-In Drag Correction & Rule Graduation *(Wave 5, Dormant)*

1. **Dormant by Default:** Manual tab drags inside the Side Panel move tabs without recording training entries until Wave 5 is enabled in Settings.
2. **3-Repeat Graduation:** Once opted in, three repeated manual corrections moving the same site pattern from Category `A` to Category `B` present a one-line inline graduation prompt (`Save Rule` / `Not now`) to promote the pattern into a deterministic local rule.

---

## 5. Responsive Verification Matrix (`390px` / `900px` / `1440px`)

Every Wave 2+ UI release is verified across three viewport widths using headless DOM geometry checks (`0px` horizontal overflow, visible unclipped controls, zero console errors) in both light and dark themes.

| Workflow | `390px` Side Panel | `900px` Split View | `1440px` Wide View |
| --- | --- | --- | --- |
| **`WF-03` Side Panel Tree *(W2/W2B)*** | Single-column top bar (tonal pill `Organize Window` split-caret, circular `28px` `Undo`/`+`/`Gear`), capsule search (`X`/`Escape`), loose tabs at top without `Ungrouped` heading, `28px` rows (real favicon + wireframe globe fallback, rounded pill active tab, speaker toggle, middle-click close), floating bottom `6000 ms` snackbar, flat borderless Settings (`<= 60` entries), `0px` horizontal overflow | Two-column flat borderless Settings grid for Category descriptions and Protected Domains; tree rows keep readable title truncation, speaker toggle, and full hover icon hit targets | Wide desktop inspection layout with aligned tree hierarchy, `1px` `40%` subgroup guide rail, inline subgroup rename field, and unclipped Activity timestamp rows |
| **`WF-02` Split into Intents *(W2/W4)*** | Fork hover icon triggers background split; Subgroup headers indent along `1px` `40%` guide rail with inline double-click rename and `Dissolve Subgroup Up` icon | Parent Category and nested Subgroup headers display contiguous tab ordering and floating bottom snackbar | Full multi-subgroup tree comparison with Settings Activity log showing model tier (`MINIMAL`) and elapsed ms |
| **`WF-04` Cherry-Pick & Sync *(W2/W2B)*** | Flat borderless **Other windows and devices** row wraps `14px` checkboxes, device labels, row-click items, hover-only action pills, and live **`Restore selected (N)`** cleanly inside `390px`; **Saved and Other Devices** rollup pinned at bottom | Cross-window, cross-device, and Bookmark bundle sections align with `14px` checkboxes, hover pills, and unclipped **`Restore selected (N)`** bulk button | Full cross-device matrix showing zero-open-tab rollup categories alongside active Category cherry-pick lists |
| **`WF-01` Dwell Staging *(W4)*** | Neutral unviewed placeholder cards and restricted-URL fallback fit inside single-column Side Panel | 2-column thumbnail preview strip with fixed aspect ratio and `< 12%` sticky header | Multi-column preview grid with collapsed diagnostics disclosure |
| **`WF-06` Self-Correction *(W5)*** | Compact one-line graduation banner (`Save Rule` / `Not now`) wraps cleanly inside `390px` | Correction ledger rows wrap domain/path stems with visible **Remove** / **Graduate** actions | Full Settings ledger table with repeat counts and rule status |

### State Coverage Checklist
- [x] **Missing / invalid Gemini key** *(W1+)* — readable inline verification notice in Settings; local rules and manual tree remain usable
- [x] **Protected tabs untouched** *(W1+)* — pinned, audio, and protected domain tabs excluded from organize, split, save-and-close, and close (including single-tab close)
- [x] **5-step Undo ring, single-tab reopen & snackbar** *(W2/W2B)* — floating bottom snackbar (`6000 ms`, pauses on hover/focus) and `Ctrl+Z`/`Cmd+Z` restore virtual tree, reopen closed tabs (skipping blank new tabs) into exact Category/Subgroup, and remove Undo-targeted Bookmark folders
- [x] **Empty / zero-open-tab Categories** *(W2)* — hidden from active tree and surfaced only inside **Saved and Other Devices** rollup when bundles or remote tabs exist
- [x] **Offline / quota fallback** *(W1–W2)* — zero lost or closed tabs; local rule fallback and debounced background sync retry notice
- [ ] **Unviewed tab & restricted URL** *(W4)* — neutral placeholder card, zero console errors
- [ ] **Wave 5 dormant default** *(W5)* — zero drag correction logging until explicitly enabled

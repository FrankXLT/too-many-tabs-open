# Pillar 2 — Workflows & Human Experience

This document defines the human experience of Too Many Tabs Open (TMTO) for **Wave 2 (`v0.2.0`)**: the **Left Side Panel Tab & Intent Manager**, calm at-rest rows, four custom 16px hover icons, full tab-reopen Undo, `TMTO Saved` Bookmark bundles, contextual cross-window and cross-device cherry-picking, and scoped Wave 4–5 capabilities. Technical permissions, module budgets, storage keys, and AI contracts live in `docs/SPECIFICATIONS.md`.

---

## 1. Terminology Glossary

| Term | Definition |
| --- | --- |
| **Virtual Two-Level Tab Tree** | TMTO's in-panel hierarchy (Ungrouped, 8 one-word Categories, and nested Intent Subgroups) that keeps real Chrome tabs sorted contiguously without creating native Chrome Saved Tab Groups or closed-group zombie chips |
| **Category** | Level-1 anchor bucket (default 8 one-word categories: `Productivity`, `Inbox`, `Social`, `Shopping`, `Finance`, `Research`, `Media`, `Travel`), each identified by an accent dot and paired with a `TMTO Saved` Bookmark folder |
| **Intent Subgroup** | Level-2 task cluster nested inside a Category (for example, `12V Solar Panel` inside `Shopping`), created via **Split into Intents** or restored from a multi-tab Bookmark bundle |
| **Loose Tab** | A new blank tab opened via the top-bar **`+`** button that stays in **Ungrouped** by bypassing automatic opener inheritance |
| **Protected Tabs** | Pinned tabs, tabs actively playing audio, and user-listed domains left untouched by organize, split, save-and-close, and close actions |
| **Saved Bundle** | A timestamped subfolder under Chrome's `Other Bookmarks / TMTO Saved / <Category>` created when running **Save and Close** on a Category or Subgroup |
| **Other Windows and Devices** | Contextual collapsible row at the bottom of an active Category surfacing matching tabs from other local windows, other synced computers, and saved Bookmark bundles |
| **Saved and Other Devices Rollup** | Pinned collapsible footer listing only categories with zero open tabs in the current window that have saved bundles or remote device tabs |
| **Device Label** | Editable human name for the current browser profile (e.g., `Workstation`, `Travel Laptop`) shown on cross-device tab matches |
| **Undo Toast & 5-Step Ring** | Dark inline notification bar below the search box paired with a 5-step session history capable of restoring tab positions, reopening closed tabs into exact Categories/Subgroups, and removing newly created Bookmark folders |
| **Dwell Staging *(Wave 4)*** | Optional background context capture after viewing a tab for `1500 ms` (search origin, opener chain, and compact preview thumbnail) |
| **Correction Ledger *(Wave 5)*** | Dormant opt-in log of manual tab drags across Categories used for prompt grounding and 3-repeat rule graduation |

---

## 2. Visual & Interaction Principles (Calm Daylight Chrome)

- **Side Panel First (`Alt+Shift+G` or Toolbar Click):** Clicking the TMTO toolbar icon or pressing **`Alt+Shift+G`** toggles the native Chrome Side Panel. Users can dock it on the left via Chrome **Settings -> Appearance -> Side panel position**.
- **Zero Native Group Zombie Chips:** Organizing tabs sorts real Chrome tabs contiguously in the browser strip inside TMTO's virtual tree without invoking native Chrome Tab Groups. A one-click **Ungroup Native Strip** helper in Settings flattens any legacy native tab groups.
- **Calm At-Rest Rows (`28px` Tab Rows):** Each open tab renders as a compact `28px` row showing a favicon (with a crisp letter fallback), title, active blue left indicator bar, and audio indicator. Single-click focuses the tab; middle-click or the hover `X` closes it; drag-and-drop reorders or moves tabs across Categories and Subgroups; newly middle-clicked tabs automatically inherit their opener's Category and Subgroup unless opened via **`+`**.
- **Zero-Clutter Headers & Four Custom 16px Hover SVG Icons:** Category and Subgroup headers display **zero action buttons at rest** and reveal three `16px` inline SVG controls on hover or keyboard focus:
  - **Sideways Left-to-Right Two-Headed Fork (`Split into Intents`):** Category header action splitting mixed tabs into Intent Subgroups.
  - **Single-Stroke Bookmark Ribbon with Corner `X` (`Save and Close`):** Category or Subgroup header action archiving non-protected tabs to `Other Bookmarks / TMTO Saved / <Category>` and closing them.
  - **Upward Arrow with `X` (`Dissolve Subgroup Up`):** Subgroup header action promoting all tabs back up into the parent Category.
  - **Plain `X` (`Close`):** Category or Subgroup header action closing its non-protected open tabs.
- **Surface Exclusions:**
  - Zero dark-slate SaaS gradients, promotional banners, streak counters, or guilt messages.
  - Zero floating overlays injected onto web pages.
  - Zero `window.confirm` dialogs; destructive resets use inline two-step confirmations.

---

## 3. Side Panel Surface & Action Flow

```mermaid
flowchart TD
    Top["Top Bar: Split-Caret Organize | Undo (Badge) | + Loose Tab | Gear Settings"] --> Search["Live Search: Open Tabs + Other Windows + Other Devices + Saved Bundles"]
    Search --> Toast["Dark Inline Undo Toast (Reopen Closed Tabs + Rollback Bookmarks)"]
    Toast --> Tree["Virtual Two-Level Tab Tree"]
    Tree --> Ungrouped["Ungrouped Section (28px Tab Rows)"]
    Tree --> Cat["Category Header (Hover: Fork Split | Ribbon Save+Close | X Close)"]
    Cat --> Sub["Subgroup Header (Double-Click Rename | Hover: Up-Arrow Dissolve | Ribbon Save+Close | X Close)"]
    Cat --> Context["Contextual Dropdown: Other Windows and Devices (14px Checkboxes + Pull / Open / Restore)"]
    Tree --> Rollup["Pinned Footer: Saved and Other Devices (Zero-Open-Tab Categories Only)"]
    Top -->|Gear Toggle| Settings["Settings & Activity View: Categories | Gemini 4 Key & Models | Device Label | Protected Domains | Ungroup Native Strip | Activity Log"]
```

---

## 4. Workflows by Target Wave (`WF-01` – `WF-06`)

| Workflow | Target Wave | Surface | Summary |
| --- | --- | --- | --- |
| **`WF-05`** | **Wave 1 *(Shipped `v0.1.0`)*** | Toolbar dropdown popup | Three-tab `420×580px` popup (**Organize**, **Gemini & Rules**, **Activity**) — superseded in **Wave 2** by the Left Side Panel |
| **`WF-03`** | **Wave 2 (`v0.2.0`)** | Left Side Panel | Virtual two-level tab tree, top-bar organize/undo/loose-tab/settings controls, calm at-rest rows, hover icons, full tab-reopen Undo toast |
| **`WF-02`** | **Wave 2 (`v0.2.0`)** | Category hover fork icon | **Split into Intents** using Gemini 4 Helium (`MINIMAL` thinking) with local domain/title fallback *(Wave 4 adds on-device AI priority)* |
| **`WF-04`** | **Wave 2 (`v0.2.0`)** | Bookmarks & Chrome Sync | `Save and Close` to `TMTO Saved`, contextual **Other windows and devices** cherry-picker, `Restore` / `Restore and clear`, `Saved and Other Devices` footer rollup, debounced per-device sync |
| **`WF-01`** | **Wave 4 *(Planned)*** | Background + Side Panel | Optional zero-token `1500 ms` dwell staging, search origin capture, and compact tab preview thumbnails |
| **`WF-06`** | **Wave 5 *(Planned, Dormant)*** | Background + Settings | Opt-in manual drag correction tracking, prompt grounding, and 3-repeat deterministic rule graduation |

### `WF-03` — Left Side Panel Tab & Intent Manager *(Wave 2)*

1. **Open & Dock:** Clicking the toolbar button or pressing **`Alt+Shift+G`** toggles the Side Panel. Chrome's **Appearance -> Side panel position** docks TMTO along the left edge beside the vertical or horizontal tab strip.
2. **Top Bar & Live Search:**
   - **Split-Caret Organize Button:** Primary click runs **Organize Window** (or **Organize All Windows** when switched via the caret menu), assigning eligible tabs into the 8 Categories and sorting the real Chrome tab strip contiguously.
   - **Undo Button & Step Badge:** Shows remaining steps (`0–5`); clicking reverses the latest action.
   - **`+` Loose Tab Button:** Opens a new blank tab inside **Ungrouped** and disables automatic opener inheritance for that window briefly so quick lookups do not hijack the active Category.
   - **Gear Button:** Toggles the in-panel **Settings & Activity** view containing the Categories editor (`+ Add Category`, inline description/exclude hints edit, **Reset defaults** with inline **Confirm reset** / **Cancel**), Gemini 4 API key + **Verify and Load Models** (defaulting to **Helium**), freedom-mode selector, editable **Device Label** + **Sync Now**, **Ungroup Native Strip** migration button, protection toggles & **Protected Domains**, and the live **Activity** feed (up to `60` entries with **Clear**).
   - **Live Search Input:** Filters open tabs in the current window alongside matches in other local windows, other synced devices, and `TMTO Saved` Bookmark bundles in real time.
3. **Calm At-Rest Rows & Header Controls:**
   - Tab rows (`28px`) show favicon/letter fallback, title, active blue left bar, and audio badge. Clicking focuses; middle-clicking or clicking hover `X` closes; dragging reorders tabs or moves them across Categories/Subgroups.
   - Category headers reveal **Split into Intents** (fork), **Save and Close** (ribbon-X), and **Close** (`X`) only on hover/focus.
   - Subgroup headers support **double-click inline rename** (`2–36` characters) and reveal **Dissolve Subgroup Up** (upward arrow-X), **Save and Close** (ribbon-X), and **Close** (`X`) on hover/focus.
4. **Full Tab-Reopen Undo Toast & 5-Step Ring:**
   - Destructive or multi-tab operations (**Organize**, **Split into Intents**, **Dissolve Subgroup Up**, **Close**, **Save and Close**) display a dark inline **Undo** toast bar directly beneath the search input.
   - Triggering **Undo** restores virtual tree membership and tab positions, **reopens closed tabs** back into their exact Category and Subgroup, and **deletes newly created Bookmark bundle folders** when reversing **Save and Close**.
5. **Empty / Missing Key / Protected States:**
   - Missing or unverified Gemini key keeps local fast-rule matching and manual drag-and-drop fully usable with a readable inline notice in Settings.
   - Protected tabs (pinned, active audio, or matching **Protected Domains**) are never moved or closed by organize, split, save-and-close, or close actions.

### `WF-02` — Split into Intents *(Wave 2, Wave 4 Local AI Enhancement)*

1. **Trigger:** Hover a crowded Category header (such as `Shopping` or `Research`) and click the sideways two-headed fork icon (**Split into Intents**).
2. **Grouping Execution:** TMTO runs in the background worker using Gemini 4 Helium (`MINIMAL` thinking) over the Category's non-protected tabs, or falls back seamlessly to local domain and title clustering when offline or unconfigured.
3. **In-Panel Result:** Tabs inside the Category cluster into named Intent Subgroups (e.g., `12V Solar Panel`, `27in OLED Monitor`) and reorder contiguously inside that Category's slice of the Chrome tab strip.
4. **Adjustment & Reversal:** Users can double-click a Subgroup title to rename it, drag tabs between Subgroups, click **Dissolve Subgroup Up** (upward arrow-X) to merge tabs back into the parent Category, or click **Undo** on the dark inline toast.
5. **Wave 4 Enhancement:** When Chrome Built-in AI (`LanguageModel`) is available on desktop, Wave 4 evaluates local dwell context before falling back to batched Gemini 4 requests.

### `WF-04` — Bookmark Bundles, Cross-Source Cherry-Pick & Per-Device Sync *(Wave 2)*

1. **Save and Close (`TMTO Saved`):** Clicking the bookmark-ribbon-`X` icon on a Category or Subgroup writes non-protected tabs into `Other Bookmarks / TMTO Saved / <Category> / <Bundle>` and closes those live tabs, displaying the dark inline **Undo** toast.
2. **Contextual "Other windows and devices" Dropdown:** Every active Category with matching external items displays a muted expandable footer row with a total count badge, `14px` selection checkboxes, and three source groups:
   - **Other Local Windows:** Lists tabs grouped under the same Category in other open Chrome windows with **Pull here** (single tab) and **Pull all** / selected actions that move live tabs into the current window and Category.
   - **Other Computers:** Lists redacted open tabs synced from other devices (tagged with their **Device Label**) with **Open here** and **Open selected** actions.
   - **Saved Bookmark Bundles:** Lists subfolders under `Other Bookmarks / TMTO Saved / <Category>` with **Restore** (reopens a single tab while keeping the bookmark) and **Restore and clear** (recreates an Intent Subgroup automatically when restoring `2+` tabs and removes the consumed bookmarks/folder).
3. **Bottom "Saved and Other Devices" Rollup:** A pinned collapsible footer lists **only** categories that currently have `0` open tabs in this window while holding saved Bookmark bundles or remote device tabs, keeping active workspace rows focused.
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

Every Wave 2+ UI release is verified across three viewport widths using headless DOM geometry checks (`0px` horizontal overflow, visible unclipped controls, zero console errors).

| Workflow | `390px` Side Panel | `900px` Split View | `1440px` Wide View |
| --- | --- | --- | --- |
| **`WF-03` Side Panel Tree *(W2)*** | Single-column top bar (`Organize` split-caret, `Undo` badge, `+`, `Gear`), live search, dark Undo toast, `28px` tab rows, calm zero-button headers revealing 3 `16px` hover icons, Settings & Activity drawer (`<= 60` entries) with `0px` horizontal overflow | Two-column Settings grid for Category descriptions and Protected Domains; tree rows keep readable title truncation and full hover icon hit targets | Wide desktop inspection layout with aligned tree hierarchy, inline subgroup rename field, and unclipped Activity timestamp rows |
| **`WF-02` Split into Intents *(W2/W4)*** | Fork hover icon triggers background split; Subgroup headers indent cleanly under parent Category with inline double-click rename and `Dissolve Subgroup Up` icon | Parent Category and nested Subgroup headers display contiguous tab ordering and inline Undo toast below search | Full multi-subgroup tree comparison with Settings Activity log showing model tier (`MINIMAL`) and elapsed ms |
| **`WF-04` Cherry-Pick & Sync *(W2)*** | Expandable **Other windows and devices** row wraps checkboxes, device labels, **Pull here**, **Open here**, **Restore**, and **Restore and clear** cleanly inside `390px`; **Saved and Other Devices** rollup pinned at bottom | Cross-window, cross-device, and Bookmark bundle sections align with `14px` checkboxes and unclipped bulk action buttons | Full cross-device matrix showing zero-open-tab rollup categories alongside active Category cherry-pick lists |
| **`WF-01` Dwell Staging *(W4)*** | Neutral unviewed placeholder cards and restricted-URL fallback fit inside single-column Side Panel | 2-column thumbnail preview strip with fixed aspect ratio and `< 12%` sticky header | Multi-column preview grid with collapsed diagnostics disclosure |
| **`WF-06` Self-Correction *(W5)*** | Compact one-line graduation banner (`Save Rule` / `Not now`) wraps cleanly inside `390px` | Correction ledger rows wrap domain/path stems with visible **Remove** / **Graduate** actions | Full Settings ledger table with repeat counts and rule status |

### State Coverage Checklist
- [x] **Missing / invalid Gemini key** *(W1+)* — readable inline verification notice in Settings; local rules and manual tree remain usable
- [x] **Protected tabs untouched** *(W1+)* — pinned, audio, and protected domain tabs excluded from organize, split, save-and-close, and close
- [x] **5-step Undo ring & reopen toast** *(W2)* — restores virtual tree, reopens closed tabs into exact Category/Subgroup, removes Undo-targeted Bookmark folders
- [x] **Empty / zero-open-tab Categories** *(W2)* — hidden from active tree and surfaced only inside **Saved and Other Devices** rollup when bundles or remote tabs exist
- [x] **Offline / quota fallback** *(W1–W2)* — zero lost or closed tabs; local rule fallback and debounced background sync retry notice
- [ ] **Unviewed tab & restricted URL** *(W4)* — neutral placeholder card, zero console errors
- [ ] **Wave 5 dormant default** *(W5)* — zero drag correction logging until explicitly enabled

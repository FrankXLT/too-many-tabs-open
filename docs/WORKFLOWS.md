# Pillar 2 — Workflows & Human Experience

This document describes the step-by-step human experience of Too Many Tabs Open (TMTO) across daily headless browsing, keyboard shortcuts, right-click actions, and the on-demand **380px Chrome Side Panel**. Internal module boundaries, storage schemas, and API contracts live in Pillars 3 and 4.

---

## 1. Common Terms Glossary

| Term | Plain-Language Meaning |
| --- | --- |
| **Native Tab Group** | Chrome's built-in collapsible colored tab group in either horizontal or vertical tab layout |
| **Standing Category** | Long-lived anchor group (e.g., `Shopping`, `Home Lab`) paired 1:1 with a Chrome Bookmark folder |
| **Ephemeral Pursuit** | Short-lived subgroup split off from a standing category (e.g., `Shopping - 12V Solar Panel`) carrying its parent color |
| **Dwell Staging** | Silent local memory capture triggered after viewing a tab for **1500 ms**—recording its search origin, opener chain, and preview image with zero cloud AI calls |
| **Unviewed Placeholder** | Calm neutral preview box shown for a tab opened in the background that the user has not yet viewed for 1500 ms |
| **Parked Group** | A group whose live tabs have been closed to free memory while keeping its purpose note, links, and preview snapshots ready to reopen across machines |
| **Bookmark Baseline** | The canonical tabs stored in a standing category's paired Chrome Bookmark folder |
| **Inspect Drawer** | Collapsed, opt-in footer disclosure inside the Side Panel showing optional diagnostics (opener links, staging status, AI mode used, sync time) |

---

## 2. Visual & Interaction Principles (Calm Daylight Native Chrome)

- **Native Chrome Tabs Primary (95% Daily Use):** The **380px Chrome Side Panel** stays closed during ordinary browsing. It occupies zero screen width and zero background UI memory until explicitly opened.
- **Calm Daylight Material Aesthetic:** Clean white and soft-neutral surfaces matching native Chrome menus, crisp hairline dividers, dark neutral text, and Chrome's own 9 tab-group swatch dots for identity.
- **Hard Visual Exclusions:**
  - Zero dark-slate SaaS gradients or promotional banners.
  - Zero colored pill-badge clutter, streak counters, or guilt messages ("You have too many tabs!").
  - Zero floating overlays injected onto web pages.
- **Progressive Disclosure:** Primary views show only group names, tab previews, and calm inline actions (**Split by intent**, **Park**, **Reload baseline**, **+** bookmark promote, **Undo**). Diagnostics live solely inside the collapsed **Inspect** footer disclosure; overflow actions live in lightweight dismissible menus.

---

## 3. Daily Headless Controls (Side Panel Closed)

Users stay inside native Chrome horizontal or vertical tabs using three low-friction surfaces:

1. **Keyboard Shortcuts (4 Bound Shortcuts Max):**
   - **Split active group by intent** — splits the current tab's group in place and shows a subtle Undo prompt when the Side Panel is opened or via brief action badge check.
   - **Park active group** — saves snapshot & closes live tabs in the current group.
   - **Reload active group baseline** — resets standing category to its Bookmark folder tabs (prompts confirmation when unsaved tabs exist).
   - **Toggle Side Panel** — opens or closes the on-demand 380px panel.
2. **Right-Click Page / Tab Context Menu:**
   - **Split this group by intent**
   - **Park this group**
   - **Promote tab to category bookmarks (+)**
   - **Reload category baseline**
3. **Toolbar Icon Quiet Counter:**
   - Displays a quiet neutral numeric count of **unsaved tabs** in the current window (tabs not yet promoted to a Bookmark baseline or parked). Shows empty when the window matches its baseline.

---

## 4. Core User Workflows (`WF-01` – `WF-04`)

### `WF-01` — Silent Zero-Token Dwell Staging

**Goal:** Capture enough browsing context locally so future splits and parked groups make sense—at zero cloud AI cost and zero UI clutter.

1. **Normal Browsing:** User works inside a native group such as `Shopping`, runs a search (e.g., `"12v trailcam solar panel kit"`), and middle-clicks five result tabs into the background.
2. **Zero Cloud Activity:** No cloud AI request fires, no sidebar pops open, and no tab moves.
3. **Unviewed State:** Background tabs not yet focused for 1500 ms display a **calm unviewed placeholder** thumbnail (soft neutral outline with favicon and page title) if the user opens the Side Panel early.
4. **Dwell Capture at 1500 ms:** Once the user stays on an opened tab for **1500 ms**, TMTO records its parent search query, opener relationship, and—if automatic visual previews are enabled—a compact visible-page thumbnail locally.
5. **Restricted Page Handling:** On browser-internal or restricted pages where previews are unavailable, TMTO keeps a calm neutral card showing favicon, title, and origin without flashing errors.
6. **Quiet Counter Update:** The toolbar icon updates its quiet numeric count of unsaved tabs.
7. **Empty Window State:** Opening the Side Panel in a brand-new empty window displays a single calm prompt offering two direct actions: **Open a Bookmark folder** or **Restore a parked group**.

### `WF-02` — On-Demand Split by Intent

**Goal:** Untangle mixed pursuits inside one crowded group into color-matched subgroups with instant Undo and safe offline degradation.

1. **Trigger:** Inside a crowded `Shopping` group containing 12V solar kit tabs and 27-inch OLED monitor tabs, the user invokes **Split by intent** via keyboard shortcut, right-click menu, or Side Panel button.
2. **In-Progress Calm Feedback:** Button text updates gently to *"Grouping..."* without blocking scrolling or hiding tabs.
3. **Primary On-Device Path (Zero Token Cost):** On eligible desktop Chrome installations, Chrome Built-in AI evaluates staged titles, domains, and parent search queries locally.
4. **Batched Cloud Fallback:** If on-device AI is unavailable and a user-provided Gemini API key is configured, TMTO executes **one batched request** covering the group's staged metadata.
5. **Color-Matched Result:** Chrome splits tabs into sibling native Tab Groups sharing `Shopping`'s color:
   - `Shopping` (standing base tabs retained)
   - `Shopping - 12V Solar Panel`
   - `Shopping - 27in OLED Monitor`
6. **One-Click Undo:** An inline **Undo last split** link appears calmly inside the Side Panel header (and Undo restores exact original group membership, titles, and colors in one click).
7. **Offline or Quota Fallback (Error State):** If the machine is offline, out of API quota, or has no AI configured, **zero tabs are closed or lost**. A calm inline notice explains: *"Using local domain & search grouping (AI unavailable)."* and clusters tabs using deterministic domain rules and opener chains—still offering one-click **Undo**.
8. **Optional Inspect Drawer:** Expanding the collapsed **Inspect** footer shows which engine grouped the tabs (On-Device / Flash / Local Rules), tab count moved, and opener-chain edges.

### `WF-03` — Park Group & Cross-Machine Reopen

**Goal:** Free workstation RAM when pausing a pursuit, then resume it cleanly on a travel laptop without cross-machine window collisions.

1. **Trigger:** User clicks **Park** (Side Panel row action, right-click menu, or keyboard shortcut) on `Shopping - 12V Solar Panel`.
2. **Optional Purpose Note:** User can add or accept a short one-line purpose note (e.g., *"Comparing 10W vs 20W kits with LiFePO4 controller"*).
3. **Memory Reclaim & Save:** TMTO writes the group's purpose note, tab links, parent category, color, search origins, and cached thumbnails to the per-file Google Drive store, **then** closes the live tabs only after the snapshot is safely persisted locally (and queued/uploaded to Drive).
4. **Travel Laptop Discovery:** Opening the Side Panel on the travel laptop lists `Shopping - 12V Solar Panel` under **Parked Groups** with its swatch dot, tab count, thumbnail strip, and purpose note. Active browser windows from the workstation never appear or collide here.
5. **One-Click Reopen:** Clicking **Reopen** recreates the native Chrome Tab Group with the exact parent color, restores all saved tabs, and keeps the parked record available (or marks it restored) with no window overwrite.
6. **Offline / Save Failure Guard:** If Google Drive is unreachable when parking, the snapshot stays safely queued locally, live tabs close only if local persistence succeeded, and a calm inline notice says *"Parked locally — syncs when online."*

### `WF-04` — Reload Baseline & Bookmark Synergy

**Goal:** Promote worthwhile discoveries into permanent Bookmarks and reset noisy standing categories back to a clean canonical baseline.

1. **1:1 Pairing:** Every standing category (e.g., `Shopping`, `Home Lab`) maps directly to a Chrome Bookmark folder of the same name.
2. **Promote a New Tab (`+`):** Hovering or viewing a worthwhile tab inside a standing category or ephemeral split reveals a compact **bookmark-plus (`+`)** control (also reachable via right-click menu). Clicking it saves the tab permanently into the paired Chrome Bookmark folder, updates the unsaved counter, and confirms inline (*"Saved to Shopping bookmarks"*).
3. **Reload Baseline:** When a standing category fills with drifted rabbit-hole tabs, the user clicks **Reload baseline** (or runs the shortcut/right-click action).
4. **Safety Check:** If unsaved tabs are present, TMTO presents a calm inline confirmation showing the count of unsaved tabs (*"Close 6 unsaved tabs and restore 4 baseline tabs?"*) with two quiet options: **Park unsaved first** or **Reload anyway**.
5. **Clean Respawn:** Confirming closes the drifted tabs inside that standing category and respawns the canonical tabs straight from the paired Bookmark folder.
6. **Empty Bookmark Folder Edge Case:** If the paired Bookmark folder has zero URLs, TMTO refuses to close live tabs blindly and displays an inline prompt to promote a tab or choose a populated folder.

---

## 5. Responsive Verification Matrix (`WF-01` – `WF-04`)

Every Wave 1+ UI change is verified across three viewports and all critical interaction states using headless DOM geometry checks (`0px` horizontal overflow, visible unclipped controls, zero console errors) plus 1:1 screenshots saved outside the repo.

| Workflow | `390px` Side Panel (Primary Panel) | `900px` Split View (Half-Screen / Narrow) | `1440px` Desktop (Options / Full Manager) |
| --- | --- | --- | --- |
| **`WF-01` Dwell Staging** | Single-column active group list; 2-col compact preview grid; unviewed placeholders align evenly; empty-window prompt fits above the fold without scroll; collapsed **Inspect** drawer at bottom | Fluid 2–3-col preview grid; group header stays single-row (`< 12%` height); unviewed placeholders retain fixed aspect ratio; zero clipped labels | Centered calm workspace column (`max-width` readable) with multi-col thumbnail strip; clear empty-window onboarding state; **Inspect** footer stays collapsed by default |
| **`WF-02` Split by Intent** | Single-row header action **Split by intent**; post-split **Undo** link visible without horizontal wrap; inline offline/quota notice wraps cleanly within 390px with zero pill clutter | Side-by-side parent + split child group sections with matching Chrome color swatch dots; **Undo** & fallback notice span comfortably above fold | Full grouped comparison view showing `Shopping`, `Shopping - 12V Solar Panel`, and `Shopping - 27in OLED Monitor` color-matched sections + expandable **Inspect** opener details |
| **`WF-03` Park & Reopen** | Stacked Parked Group cards showing swatch dot, title, 1-line purpose note, mini thumbnail strip, and full-width/aligned **Reopen** button; offline-queued notice visible inline | 2-column Parked Group grid; action buttons (`Reopen`, overflow menu) stay unclipped inside card bounds; no sticky header stacking | Multi-column Parked Group library with purpose notes, origin machine label (plain text, zero SaaS badges), and one-click **Reopen** / archive menu |
| **`WF-04` Reload Baseline** | Compact row showing paired Bookmark folder name, unsaved count, **bookmark-plus (`+`)** button, and **Reload baseline** action; inline confirm (`Park unsaved first` / `Reload anyway`) fits cleanly at 390px | Inline bookmark promotion confirmation & Reload baseline guard stay aligned with zero clipped input placeholders or overflowing buttons | Side-by-side Standing Categories vs. Paired Bookmark Folders matrix with empty-folder warning state and clean baseline tab list |

### Mandatory State Coverage Checklist
- [ ] **Empty window** (zero open groups, zero parked groups -> calm setup guidance)
- [ ] **Unviewed tab** (opened in background `< 1500 ms` -> neutral placeholder card)
- [ ] **Active unsaved count** (quiet numeric toolbar badge + matching panel count)
- [ ] **Undo state** (post-split one-click Undo link restores exact prior group state)
- [ ] **Offline / Quota error state** (calm inline notice + deterministic local fallback, zero lost tabs)
- [ ] **Restricted URL** (`chrome://` / non-capturable page -> graceful favicon/title fallback)
- [ ] **Empty Bookmark folder** (Reload baseline refuses blind close and prompts user)
- [ ] **Inspect drawer** (collapsed by default; expands cleanly without horizontal overflow)

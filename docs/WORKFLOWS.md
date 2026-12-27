# Pillar 2 — Workflows & Human Experience

This document describes the step-by-step human experience of Too Many Tabs Open (TMTO) across daily headless browsing, the **Wave 1 toolbar dropdown popup**, keyboard shortcuts, right-click actions, and the **Wave 3+ on-demand 380px Chrome Side Panel**. Internal module boundaries, storage schemas, and API contracts live in Pillars 3 and 4.

---

## 1. Common Terms Glossary

| Term | Meaning |
| --- | --- |
| **Native Tab Group** | Chrome's built-in collapsible colored tab group in either horizontal or vertical tab layout |
| **Standing Category** | Long-lived anchor group (e.g., `Shopping`, `Home Lab`) paired 1:1 with a Chrome Bookmark folder |
| **Category Description** | One-sentence semantic hint telling the organizer what belongs inside a category |
| **Exclude Hints** | Optional note stating what does *not* belong inside a category (e.g., keeping cloud billing out of `Home Lab`) |
| **Protected Tabs** | Pinned tabs, tabs playing audio or live calls, and user-listed local admin domains left untouched by grouping |
| **Window Profile** | Optional label distinguishing a browser window's role (e.g., workstation, travel laptop, finance) |
| **Assignment Provenance** | Record of whether a tab was placed into its current group by a local rule, AI grouping, or the user |
| **Correction Ledger** | Opt-in log of manual user tab-group moves used as examples for future grouping and rule graduation |
| **Ephemeral Pursuit** | Short-lived subgroup split off from a standing category (e.g., `Shopping - 12V Solar Panel`) carrying its parent color |
| **Dwell Staging** | Silent local capture triggered after viewing a tab for **1500 ms**—recording search origin, opener chain, and preview image with zero cloud AI calls |
| **Unviewed Placeholder** | Calm neutral preview box shown for a background tab not yet viewed for 1500 ms |
| **Parked Group** | A group whose live tabs have been closed to free memory while keeping its purpose note, links, and preview snapshots ready to reopen across machines |
| **Bookmark Baseline** | Canonical tabs stored in a standing category's paired Chrome Bookmark folder |
| **Inspect Drawer** | Collapsed, opt-in footer disclosure inside the Side Panel showing optional diagnostics (opener links, staging status, AI mode used, sync time) |

---

## 2. Visual & Interaction Principles (Calm Daylight Native Chrome)

- **Native Chrome Tabs Primary (95% Daily Use):** Wave 1 opens only a tiny toolbar dropdown popup on click. Starting in Wave 3, the **380px Chrome Side Panel** stays closed during ordinary browsing, occupying zero screen width and zero background UI memory until opened.
- **Calm Daylight Material Aesthetic:** Clean white and soft-neutral surfaces matching native Chrome menus, crisp hairline dividers, dark neutral text, and Chrome's own 9 tab-group swatch dots for identity.
- **Form & Label Hygiene:** Every input, dropdown, and toggle carries a visible label; disabled buttons remain readable (`>= 3:1` contrast) with a brief inline reason explaining why the action is gated (e.g., *"Add a Gemini API key to enable AI grouping"*).
- **Hard Visual Exclusions:**
  - Zero dark-slate SaaS gradients or promotional banners.
  - Zero colored pill-badge clutter, streak counters, chrome emojis, or guilt messages ("You have too many tabs!").
  - Zero floating overlays injected onto web pages.
- **Progressive Disclosure:** Primary views show only group names, tab previews, and calm inline actions (**Group Tabs**, **Split by intent**, **Park**, **Reload baseline**, **+** bookmark promote, **Undo**). Diagnostics live solely inside the collapsed **Inspect** footer disclosure; overflow actions live in lightweight dismissible menus.

---

## 3. Daily Headless Controls (Wave 3+, Side Panel Closed)

Users stay inside native Chrome horizontal or vertical tabs using three low-friction surfaces:

1. **Keyboard Shortcuts (4 Bound Shortcuts Max):**
   - **Split active group by intent** *(Wave 4)* — splits the current tab's group in place.
   - **Park active group** *(Wave 3)* — saves snapshot and closes live tabs in the current group.
   - **Reload active group baseline** *(Wave 2/3)* — resets standing category to its Bookmark folder tabs (prompts confirmation when unsaved tabs exist).
   - **Toggle Side Panel** *(Wave 3)* — opens or closes the on-demand 380px panel.
2. **Right-Click Page / Tab Context Menu *(Wave 3+)*:**
   - **Split this group by intent**
   - **Park this group**
   - **Promote tab to category bookmarks (+)**
   - **Reload category baseline**
3. **Toolbar Icon Quiet Counter:**
   - Displays a quiet neutral numeric count of **unsaved tabs** in the current window once Bookmark baselines activate (empty when matching baseline).

---

## 4. Workflows Tagged by Target Wave (`WF-01` – `WF-06`)

| Workflow | Target Wave | Surface | Summary |
| --- | --- | --- | --- |
| **`WF-05`** | **Wave 1 (MVP)** | Three-tab toolbar dropdown popup | `420×580px` popup — Tab 1 (**Organize**): Freedom mode, split-action **Organize Ungrouped** caret, **Undo**, compact 8-category checklist, **+ Add Category** / **Reset defaults**; Tab 2 (**Gemini & Rules**): API key, **Verify and Load Models** (Helium-first Gemini 4 text-generation models), protection toggles, **Protected Domains**; Tab 3 (**Activity**): live dot indicator, chronological session feed, **Clear** |
| **`WF-04`** | **Wave 2** | Popup / Options + Drive | Synced categories & rules + 1:1 Bookmark folder pairing, promote (`+`), Reload baseline |
| **`WF-03`** | **Wave 3** | On-demand 380px Side Panel | Park Group to Drive & 1-click cross-machine reopen |
| **`WF-01`** | **Wave 4** | Background + Side Panel | Silent zero-token 1500 ms dwell staging, opener chains, unviewed placeholders |
| **`WF-02`** | **Wave 4** | Hotkey / Menu / Side Panel | Color-matched **Split by intent** (on-device Nano first, batched Flash fallback) |
| **`WF-06`** | **Wave 5** | Background + Side Panel | Opt-in manual-drag self-correction ledger & 3-move rule graduation |

### `WF-05` — Three-Tab Toolbar Dropdown Popup MVP *(Wave 1)*

**Goal:** Deliver immediate, debuggable tab grouping on Day One without any Side Panel, background dwell capture, or Google Drive sign-in.

1. **Open Popup:** Clicking the TMTO toolbar icon opens a fixed **`420×580px`** native Chrome dropdown organized into three balanced single-line tabs: **Organize**, **Gemini & Rules**, and **Activity** (carrying a live dot indicator while a background run is active).
2. **Tab 1 — Organize:**
   - **Top Action Bar:** Holds one compact freedom-mode dropdown (**Balanced** default, **Strict**, or **Flexible**), one split-action primary button reading **Organize Ungrouped** with a right-hand down-caret menu switching the button mode across **Organize Ungrouped**, **Clean This Window**, and **Clean All Windows** (clicking the main button runs immediately), and one **Undo** button beside it.
   - **Category Checklist & Footer:** Uses compact `15–16px` desktop checkboxes so all eight all-enabled one-word default categories across all eight chromatic Chrome tab-group colors fit with zero vertical scrollbar at `420×580px`: **Productivity** [blue], **Inbox** [cyan], **Social** [pink], **Shopping** [orange], **Finance** [green], **Research** [purple], **Media** [red], and **Travel** [yellow]. Each row carries a checkbox toggle, color swatch dot, and inline edit pencil (for label, description, and exclude hints). Below the list sits one footer row with **`+ Add Category`** on the left and a subtle inline **`Reset defaults`** button across from it; clicking **`Reset defaults`** opens an inline two-step confirmation (**`Confirm reset`** / **`Cancel`**, never `window.confirm`) that restores the eight default categories and logs an entry to **Activity**.
3. **Tab 2 — Gemini & Rules:**
   - **Key & Live Model Discovery:** Masked, labeled Gemini API key field (stored locally only) paired with a **Verify and Load Models** button that checks the key live, strictly filters to **Gemini 4 text-generation models** (Helium, Hydrogen, Carbon, Neon; excluding Gemini 1.x/2.x/3.x, deprecated `gemini-4-argon`, non-Gemini families, media/live/vision/robotics/computer-use/research/tuning variants, and duplicate `-latest`/dated aliases; re-filtered on cache read), sorts fastest-first (**Helium** [`Fastest default · Minimal thinking`], **Hydrogen** [`Fast · Low thinking`], **Carbon** [`Balanced · Low thinking`], **Neon** [`Deep reasoning · Low thinking`]) while caching locally, defaults to `gemini-4-helium` (**Fastest default · Minimal thinking**), automatically migrates legacy non-Gemini-4 saved selections to `gemini-4-helium`, and populates the live **Model Selector** dropdown. No Google sign-in prompt appears.
   - **Protection Toggles & Protected Domains:** Matching `15–16px` protection-toggle checkboxes and an editable **Protected Domains** list confirming pinned tabs, active audio/call tabs, and user-protected local admin domains stay untouched.
4. **Tab 3 — Activity:**
   - **Chronological Progress Feed:** Displays up to `60` session entries in chronological timestamped order with a **Clear** button, showing window scan counts, chosen model, active thinking tier (`MINIMAL` or `LOW`), freedom mode, `MINIMAL` -> `LOW` HTTP 400 fallback retry or plain-JSON schema retry if triggered, plan elapsed ms and group counts, applied groups, exact sanitized API error details on fallback, model verification, category default resets, and Undo restores.
5. **Background Worker Execution, Wire Payload Hygiene & Current-Group Gravity:** Organize, Undo, and model verification execute in the background service worker (`25s` timeout, lowest Gemini 4 thinking tier—`MINIMAL` on Helium and `LOW` on Hydrogen/Carbon/Neon/other Gemini 4—with automatic HTTP 400 `MINIMAL` -> `LOW` fallback plus a single plain-JSON schema retry within the `25s` timeout, thought-part skipping, and markdown fence stripping) so closing the popup mid-run never aborts an active request. Before transmitting tab cues to Gemini, TMTO scrubs URL secrets and email addresses in tab titles to `redacted`, omits titles that merely duplicate the page's subdomain host, and omits redundant neighboring-tab domains when adjacent tabs are already listed consecutively in the same window. Grouping shows *"Grouping..."* inline, uses existing manual Chrome Tab Groups as valid destination targets alongside checked categories, and obeys the chosen freedom mode (**Strict**: checked categories + existing manual groups only; **Balanced**: at most 1–2 new topic groups when 3+ leftover tabs share a topic; **Flexible**: new topic groups of 2+ tabs). **Clean This Window** and **Clean All Windows** apply **Current-Group Gravity**, keeping already-grouped tabs put unless directly contradicted (e.g., a tutorial video inside `Productivity` stays put while a stray bank tab moves to `Finance`).
6. **5-Step Undo:** Clicking **Undo** reverses the most recent grouping pass (up to 5 steps per browser session), restoring original tab groups, titles, colors, order, and collapsed state.
7. **Empty / Missing Key / Error States:**
   - Missing or invalid API key shows a calm inline verification error on Tab 2 and keeps local rules usable (*"Verify your Gemini API key or run local rules"*).
   - Empty window with zero eligible tabs displays *"No ungrouped tabs to organize."* with a readable disabled button.
   - Offline or quota errors show a calm inline fallback notice without closing or losing any tab.

### `WF-04` — Reload Baseline & Bookmark Synergy *(Wave 2)*

**Goal:** Sync category descriptions and domain rules across machines, promote worthwhile discoveries into permanent Bookmarks, and reset noisy standing categories back to a canonical baseline.

1. **1:1 Pairing:** Every standing category (e.g., `Shopping`, `Home Lab`) maps directly to a Chrome Bookmark folder of the same name.
2. **Promote a New Tab (`+`):** Hovering or viewing a worthwhile tab reveals a compact **bookmark-plus (`+`)** control. Clicking it saves the tab permanently into the paired Chrome Bookmark folder, updates the unsaved counter, and confirms inline (*"Saved to Shopping bookmarks"*).
3. **Reload Baseline:** When a standing category fills with drifted rabbit-hole tabs, the user triggers **Reload baseline**.
4. **Safety Check:** If unsaved or protected tabs are present, TMTO presents an inline confirmation showing the count of unsaved tabs (*"Close 6 unsaved tabs and restore 4 baseline tabs?"*) with two options: **Park unsaved first** *(Wave 3+)* or **Reload anyway**. Pinned tabs, active audio/call tabs, and protected local admin domains remain open and untouched (add muted video-call domains to **Protected tabs** if desired).
5. **Baseline Respawn:** Confirming closes only eligible drifted tabs inside that standing category and respawns canonical tabs straight from the paired Bookmark folder.
6. **Empty Bookmark Folder Edge Case:** If the paired Bookmark folder has zero URLs, TMTO refuses to close live tabs blindly and displays an inline prompt to promote a tab or choose a populated folder.

### `WF-03` — Park Group & Cross-Machine Reopen *(Wave 3)*

**Goal:** Introduce the on-demand **380px Side Panel**, free workstation RAM when pausing a pursuit, and resume it on a travel laptop without cross-machine window collisions.

1. **Trigger:** User clicks **Park** (Side Panel row action, right-click menu, or keyboard shortcut) on `Shopping - 12V Solar Panel`.
2. **Optional Purpose Note:** User can add or accept a one-line purpose note (e.g., *"Comparing 10W vs 20W kits with LiFePO4 controller"*).
3. **Memory Reclaim & Save:** TMTO persists the purpose note, tab links, parent category, color, and available snapshots locally and to per-file Google Drive storage, **then** closes only non-protected live tabs after local persistence succeeds (pinned, active audio/call, and protected-domain tabs stay open with an inline note).
4. **Travel Laptop Discovery:** Opening the Side Panel on the travel laptop lists `Shopping - 12V Solar Panel` under **Parked Groups** with its swatch dot, tab count, thumbnail strip (populated once Wave 4 previews exist), last-active time, and purpose note. Active workstation windows never collide here.
5. **One-Click Reopen:** Clicking **Reopen** recreates the native Chrome Tab Group with the exact parent color and restores saved tabs without overwriting the other machine.
6. **Offline / Save Failure Guard:** If Google Drive is unreachable when parking, the snapshot stays safely queued locally, and a calm inline notice reads *"Parked locally — syncs when online."*

### `WF-01` — Silent Zero-Token Dwell Staging *(Wave 4)*

**Goal:** Capture browsing context locally so future splits and parked groups retain meaning—at zero cloud AI cost and zero UI clutter.

1. **Normal Browsing:** User works inside a native group such as `Shopping`, runs a search (e.g., `"12v trailcam solar panel kit"`), and middle-clicks five result tabs into the background.
2. **Zero Cloud Activity:** No cloud AI request fires, no sidebar opens, and no tab moves.
3. **Unviewed State:** Background tabs not yet focused for 1500 ms display a **calm unviewed placeholder** thumbnail (neutral outline with favicon and page title) if the user opens the Side Panel early.
4. **Dwell Capture at 1500 ms:** Staying on a tab for **1500 ms** records its parent search query, opener relationship, and—if automatic visual previews are opted in—a compact visible-page thumbnail locally.
5. **Restricted Page Handling:** On browser-internal or restricted pages where previews are unavailable, TMTO shows a neutral card with favicon, title, and origin without flashing errors.
6. **Empty Window State:** Opening the Side Panel in an empty window displays one calm prompt offering two direct actions: **Open a Bookmark folder** or **Restore a parked group**.

### `WF-02` — On-Demand Split by Intent *(Wave 4)*

**Goal:** Untangle mixed pursuits inside one crowded group into color-matched subgroups with instant Undo and safe offline degradation.

1. **Trigger:** Inside a crowded `Shopping` group containing 12V solar kit tabs and 27-inch OLED monitor tabs, the user invokes **Split by intent** via keyboard shortcut, right-click menu, or Side Panel button.
2. **In-Progress Feedback:** Button text updates gently to *"Grouping..."* without blocking scrolling or hiding tabs.
3. **On-Device First (Zero Token Cost):** On eligible desktop Chrome installations, Chrome Built-in AI evaluates staged titles, domains, and parent search queries locally.
4. **Batched Cloud Fallback:** If on-device AI is unavailable and a Gemini API key is configured, TMTO executes **one batched request** covering the group's staged metadata.
5. **Color-Matched Result:** Chrome splits tabs into sibling native Tab Groups sharing `Shopping`'s color: `Shopping`, `Shopping - 12V Solar Panel`, and `Shopping - 27in OLED Monitor`.
6. **One-Click Undo:** An inline **Undo last split** link appears inside the Side Panel header (backed by the same 5-step session Undo ring).
7. **Offline or Quota Fallback:** If offline, out of quota, or unconfigured, **zero tabs are closed or lost**. A calm inline notice reads *"Using local domain & search grouping (AI unavailable)."* and clusters tabs using local rules and opener chains—still supporting **Undo**.
8. **Optional Inspect Drawer:** Expanding the collapsed **Inspect** footer shows which engine grouped the tabs (On-Device / Flash / Local Rules), tabs moved, and opener-chain edges.

### `WF-06` — Opt-In Self-Correction & Rule Graduation *(Wave 5, Dormant Until Enabled)*

**Goal:** Let users teach TMTO their personal category boundaries by dragging misplaced tabs inside native Chrome—without writing URL rules or regexes.

1. **Dormant by Default:** Before Wave 5 is enabled in Settings, manual tab drags record nothing.
2. **Human Drag Detection:** Once enabled, dragging a tab that TMTO previously grouped from one standing category group (e.g., `Home Lab`) into another (e.g., `Finance`) logs one compact correction entry (domain, path prefix, title keywords, parent search query, source category, destination category). Extension-initiated moves and Undo operations are never miscounted as user corrections.
3. **Subtle Feedback Only:** Zero popup interruptions appear on drag. Expanding the optional **Inspect** footer or opening Settings shows recent corrections with a **Remove** link if a drag was temporary.
4. **Prompt Grounding:** Subsequent Gemini grouping requests automatically include recent human corrections as compact few-shot boundary examples.
5. **Rule Graduation at 3 Repeats:** After **three repeated identical corrections** (same site/pattern moved from `A` to `B`), a calm one-line prompt appears next time the popup or Side Panel opens: *"Always group `billing.example.com` under Finance? [Save Rule] [Not now]"*.
6. **Zero-Token Fast Rule & Reversal:** Clicking **Save Rule** promotes the pattern into an instant zero-token deterministic rule synced across machines *(Wave 2+ Drive)*; users can delete graduated rules anytime in Settings.

---

## 5. Responsive Verification Matrix (`WF-01` – `WF-06`)

Every Wave 1+ UI change is verified across three viewports and all critical interaction states using headless DOM geometry checks (`0px` horizontal overflow, visible unclipped controls, zero console errors) plus 1:1 screenshots saved outside the repo.

| Workflow | `390px` Popup / Side Panel | `900px` Split View | `1440px` Desktop / Options |
| --- | --- | --- | --- |
| **`WF-05` Popup MVP *(W1)*** | Fixed `420×580px` three-tab popup (**Organize**, **Gemini & Rules**, **Activity** with live dot): Tab 1 fits freedom dropdown, split-action **Organize Ungrouped** caret, **Undo**, all 8 one-word categories via compact `15–16px` desktop checkboxes (swatch, pencil), and the **`+ Add Category`** / **`Reset defaults`** footer row (`Confirm reset` / `Cancel` inline confirm) with zero vertical scrollbar; Tab 2 fits matching `15–16px` protection toggles, API key, **Verify and Load Models**, live model select, and **Protected Domains**; Tab 3 fits chronological feed (up to `60` entries) and **Clear** with zero overflow | Options/settings editor wraps category descriptions + exclude hints into 1–2 readable columns with labeled controls and readable disabled states | Centered calm settings sheet listing all 8 all-enabled one-word default categories, freedom/scope defaults, cached models, and protected domains |
| **`WF-04` Reload Baseline *(W2)*** | Compact row showing paired Bookmark folder, unsaved count, **+** button, and **Reload baseline**; inline confirm fits inside 390px | Inline bookmark promotion confirmation and empty-folder warning align with zero clipped labels or inputs | Side-by-side Standing Categories vs. Paired Bookmark Folders matrix with baseline tab list |
| **`WF-03` Park & Reopen *(W3)*** | Stacked Parked Group cards showing swatch dot, title, 1-line purpose note, last-active timestamp, thumbnail strip, and **Reopen** button; offline-queued notice inline | 2-column Parked Group grid; `Reopen` and overflow menu stay unclipped inside card bounds; single-row sticky header | Multi-column Parked Group library with purpose notes, origin machine label (plain text, zero SaaS badges), and **Reopen** / archive menu |
| **`WF-01` Dwell Staging *(W4)*** | Single-column active group list; 2-col preview grid; unviewed placeholders align evenly; empty-window prompt fits above fold; collapsed **Inspect** footer | Fluid 2–3-col preview grid; header stays `< 12%` height; fixed aspect ratio placeholders | Centered calm column with multi-col thumbnail strip; onboarding empty state; **Inspect** footer collapsed by default |
| **`WF-02` Split by Intent *(W4)*** | Single-row **Split by intent** action; post-split **Undo** link and offline/quota notice wrap cleanly at 390px with zero pill clutter | Side-by-side parent + split child group sections with matching Chrome swatch dots; **Undo** visible above fold | Full grouped comparison view showing `Shopping` and color-matched subgroups + expandable **Inspect** opener details |
| **`WF-06` Self-Correction *(W5)*** | Compact inline graduation banner (`Save Rule` / `Not now`) fits cleanly inside 390px; recent corrections list stays inside collapsed disclosure | Correction ledger table wraps path/domain cleanly with visible **Remove** / **Graduate** actions and zero horizontal scroll | Full Settings ledger view showing source -> target corrections, repeat counts, graduated status, and one-click rule removal |

### State Coverage Checklist
- [ ] **Missing / invalid Gemini key** *(W1+)* — readable disabled state or local-rule fallback notice
- [ ] **Protected tabs untouched** *(W1+)* — pinned, audio/call, and protected admin domain count shown
- [ ] **5-step Undo ring** *(W1+)* — covers both Wave 1 category grouping and Wave 4 intent splits
- [ ] **Empty window & empty Bookmark folder** *(W2–W4)* — calm guidance, zero blind tab closing
- [ ] **Unviewed tab & restricted URL** *(W4)* — neutral placeholder card, zero console errors
- [ ] **Offline / quota fallback** *(W1–W4)* — zero lost or closed tabs, calm inline notice
- [ ] **Inspect drawer & Wave 5 dormant default** *(W3–W5)* — collapsed by default; zero drag logging until enabled

# Pillar 1 — Use Cases

This document defines **who** uses Too Many Tabs Open (TMTO), **what** problems they solve, and **why** existing tools fail them. Technical schemas, storage formats, and browser APIs live strictly in Pillars 3 and 4.

---

## 1. User Personas

### 1.1 Multi-Machine Builder
- **Environment:** Switches daily between a high-memory desktop workstation (wide monitors, dozens of open tabs) and a travel laptop (constrained screen width, battery limits, intermittent Wi-Fi).
- **Daily Rhythm:** Maintains permanent reference tabs (cloud dashboards, home lab tools, documentation) alongside temporary troubleshooting branches that spike mid-task.
- **Core Frustration:** Leaving an investigation open on the workstation forces manual link-copying, email-to-self notes, mandatory cloud logins, or brittle tab mirroring that overwrites the other machine's open windows.

### 1.2 Comparison Shopper
- **Environment:** Researches multiple unrelated purchases concurrently across shared marketplaces, review sites, forums, and spec sheets.
- **Daily Rhythm:** Opens twelve-volt trailcam solar kits alongside twenty-seven-inch OLED monitors inside a single `Shopping` category until thirty-five horizontal browser tabs shrink into illegible favicons.
- **Core Frustration:** Flat domain grouping fails when one marketplace hosts solar panels, monitors, cables, and household supplies at the same time, and native horizontal tab strips hide full page titles.

### 1.3 Deep-Dive Researcher
- **Environment:** Works through multi-day technical, product, or policy investigations spawned from branching web searches.
- **Daily Rhythm:** Opens six search results from one query, drills three levels deeper on promising leads, and keeps trailing tabs open to preserve why each branch started.
- **Core Frustration:** Flat URL lists erase search lineage and visual page context, while closing native browser tab groups leaves unremovable stale chips cluttering the toolbar.

---

## 2. Concrete Real-World Objectives

1. **Organize in a Left Side Panel Without Native Group Clutter:** Read full page titles inside a collapsible left-side tab and intent manager while keeping live browser tabs contiguously ordered and free of native browser tab-group chips.
2. **Nest Ephemeral Intents Under Standing Categories:** Keep eight durable top-level categories clean while splitting crowded categories into nested intent subgroups on demand with instant reversal.
3. **Eliminate Zombie Saved-Group Chips:** Park or close a completed pursuit cleanly into synced bookmarks without leaving behind unremovable stale saved-group chips on the bookmarks bar or tab strip.
4. **Multi-Rig Cherry-Picking Without Cloud Sign-In:** Inspect live tab trees published by another machine and cherry-pick individual tabs or saved sessions onto the active machine with zero cloud OAuth onboarding and zero clobbering of remote windows.
5. **Separate Permanent Foundations from Temporary Drift:** Maintain curated baseline tabs per standing category, promote valuable discoveries into those baselines, and sweep away temporary rabbit holes in one action.
6. **Own Everything with Zero Subscription Lock-In:** Avoid mandatory vendor accounts, recurring monthly fees, proprietary cloud silos, and surprise background AI usage charges.
7. **Leave Protected Tabs Undisturbed:** Pinned tabs, tabs playing audio or running live calls, and user-protected admin dashboards stay clearly marked and are never moved, grouped, or closed automatically.

---

## 3. Standing Categories, Grouping Freedom & Self-Correction

Bare folder names force guesswork on ambiguous tabs. TMTO ships with eight active one-word standing categories, pairs each with human-readable boundary guidance, and evolves via opt-in manual corrections without requiring regular expressions or page-body scraping.

- **Eight Universal Default Categories:** `Productivity`, `Inbox`, `Social`, `Shopping`, `Finance`, `Research`, `Media`, and `Travel` start enabled with distinct color accents (`blue`, `cyan`, `pink`, `orange`, `green`, `purple`, `red`, `yellow`), clear inclusion descriptions, and negative exclude hints (for example, routing cloud billing portals to `Finance` rather than `Productivity`).
- **Contiguous Browser Strip Ordering:** Organizing tabs in the two-level side panel tree sorts the corresponding live browser tabs into contiguous blocks matching the tree order—without creating native browser tab-group chips.
- **Existing Subgroups First & Three Freedom Levels:** User-created intent subgroups always stay valid destinations alongside standing categories. Three freedom levels control subgroup creation: **Strict** (enabled categories and existing subgroups only), **Balanced** (default; creates new intent subgroups only when three or more tabs share a distinct pursuit), or **Flexible** (new subgroups from two or more tabs).
- **Current-Scope Gravity:** Window cleanup preserves a tab's existing category or subgroup unless the tab directly contradicts that assignment.
- **Zero-Scraping Structural Context:** Classification inspects lightweight browser cues (page title, domain and non-secret path, opener lineage, and neighboring positions)—never scraping full page text or tracking browsing history in the background.
- **Opt-In Drag-Correction Graduation (Future Wave):** Dragging a misplaced tab between categories or subgroups in the side panel feeds personal boundary examples; after three identical corrections for a site, TMTO offers to graduate that fix into an instant local rule.

---

## 4. Standing Categories vs. Nested Intent Subgroups

TMTO separates permanent workspace anchors from temporary pursuits using a two-level virtual tree rather than a flat single-level tab strip.

| Dimension | Standing Category (Level 1) | Nested Intent Subgroup (Level 2) |
| --- | --- | --- |
| **Lifespan** | Months to years (recurring workspace anchor) | Hours to weeks (active purchase, debug session, or research branch) |
| **Naming & Color Accent** | Canonical category label (`Shopping`, `Productivity`, `Research`) with fixed color accent | Concise pursuit label (`12V Solar Panel`, `27in OLED Monitor`) inheriting parent color accent |
| **Browser Strip Effect** | Contiguous block of live tabs in window order (zero native group chips) | Contiguous sub-block nested inside the parent category's window range |
| **Bookmark Relationship** | Paired one-to-one with a curated baseline bookmark folder | Temporary workspace; valuable links promote to baseline or park to saved bookmarks |
| **End-of-Life Action** | **Reload Baseline** restores foundation tabs | **Park** exports links to synced saved bookmarks and closes live tabs cleanly (zero zombie chips) |

### Concrete Examples

- **`Shopping` (Standing Category)**
  - Baseline bookmarks: Order history, active wish list, price tracker.
  - Nested intent subgroups inside the side panel:
    - `12V Solar Panel` (charge controllers, trailcam battery specs, weatherproof mounts)
    - `27in OLED Monitor` (panel burn-in tests, calibration reviews, competing product pages)
- **`Productivity` (Standing Category)**
  - Baseline bookmarks: Local router dashboard, backup console, task tracker.
  - Nested intent subgroup during an outage:
    - `UPS Battery Alert` (vendor manual, forum diagnostics, replacement battery sizing)
- **`Research` (Standing Category)**
  - Baseline bookmarks: Reference library, saved reading queue.
  - Nested intent subgroup for a weekend build:
    - `Solar Enclosure Ventilation` (weatherproofing guides, thermal specs, passive vent diagrams)

---

## 5. Competitive Gaps (Why Existing Approaches Fall Short)

| Alternative Approach | What It Gets Right | Competitive Gap for TMTO Users |
| --- | --- | --- |
| **Native Browser Tab Groups & Saved Groups** | Built-in color labels and strip collapse | Flat single-level grouping only; narrow horizontal chips hide titles; closing a named group auto-persists an unremovable Saved Tab Group "zombie chip" that pollutes the bookmarks bar |
| **Subscription Workspace Apps** | Cross-device spaces and visual cards | Monthly fees, mandatory vendor logins, proprietary cloud silos, and heavy always-open dual-identity browsing models |
| **Pure Domain-Rule Groupers** | Instant, offline, predictable, zero cost | Blind to human intent; one retail, forum, or video domain hosts unrelated pursuits simultaneously |
| **Dumb Session Snapshots** | Quick URL list dump on tab close | Flat walls of stale page titles with no two-level hierarchy, no baseline separation, and no multi-rig live cherry-picking |
| **Always-On Background AI Organizers** | Automatic labeling without clicks | Burns AI quotas on every new tab, shuffles tabs mid-focus, risks moving active calls or pinned tabs, and drains laptop battery |
| **Scolding Tab-Limit Extensions** | Enforces low open-tab counts | Treats legitimate multi-thread research as failure via guilt prompts and aggressive auto-closing |

---

## 6. Non-Goals (Explicitly Out of Scope)

- **Not a replacement browser or custom window-tiling OS:** Standard browser tabs remain authoritative; the collapsible left side panel manages tab hierarchy without forcing proprietary webviews.
- **Not a full-text web clipper or read-it-later archive:** Only compact context (link, title, search origin, purpose note, and optional lightweight visual preview) is retained—never full web pages or PDFs.
- **Not a team collaboration suite or SaaS workspace:** Built strictly for one individual across their own personal devices.
- **Not an autonomous tab-closing nanny:** TMTO never closes, moves, or mutates pinned tabs, active calls or audible tabs, or protected domains, and never sends tab metadata to cloud AI without explicit user invocation.


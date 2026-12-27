# Pillar 1 — Use Cases

This document defines **who** uses Too Many Tabs Open (TMTO), **what** problems they solve, and **why** existing tools fail them. It intentionally excludes technical schemas, storage formats, and browser programming interfaces—those live in Pillars 3 and 4.

---

## 1. User Personas

### 1.1 Multi-Machine Builder
- **Environment:** Switches daily between a high-memory desktop workstation (multiple monitors, dozens of tabs) and a travel laptop (constrained screen width, battery, intermittent Wi-Fi).
- **Daily Rhythm:** Keeps long-lived reference tabs open for recurring domains (cloud dashboards, home lab, documentation) alongside temporary troubleshooting rabbitholes that spike mid-task.
- **Core Frustration:** Leaving a problem half-solved on the workstation forces manual link-copying, messy email-to-self notes, or brittle cloud sync tabs that overwrite the other computer's open windows.

### 1.2 Comparison Shopper
- **Environment:** Researches multiple unrelated purchases concurrently across shared big-box marketplaces, review sites, forums, and spec sheets.
- **Daily Rhythm:** Starts everything inside a single catch-all `Shopping` group—opening twelve-volt trailcam solar panel kits alongside twenty-seven-inch OLED monitors—until thirty-five tabs blur together into tiny illegible favicons.
- **Core Frustration:** Grouping purely by website fails completely because one marketplace contains solar panels, monitors, cables, and household supplies all at once.

### 1.3 Deep-Dive Researcher
- **Environment:** Works through multi-day technical, product, or policy investigations spawned from branching web searches.
- **Daily Rhythm:** Opens six result tabs from one search query, drills three levels deeper on two promising leads, reads half immediately, and leaves the rest open "so I don't forget why I opened this."
- **Core Frustration:** Flat URL lists erase *which search started the branch* and *what the page actually looked like*, turning yesterday's open tabs into unrecognizable titles tomorrow.

---

## 2. Concrete Real-World Objectives

1. **Stay in Native Browser Tabs All Day:** Organize tabs directly inside the browser's native horizontal or vertical tab strip without dedicating permanent screen space to a second sidebar.
2. **Untangle Mixed Groups Only When They Get Crowded:** Browse freely without interruption, then split a noisy group into clear intent-based clusters on demand with instant reversal if a split feels wrong.
3. **Preserve Thought Context Without Consuming Memory:** Temporarily close an entire line of inquiry while keeping its short purpose note, links, and visual page snapshots ready to resume days later—even on a different laptop.
4. **Separate Permanent Foundations from Temporary Drift:** Keep clean, curated starting tabs for recurring areas of life and work, promote genuinely valuable discoveries into that permanent set, and sweep away accumulated rabbit holes in one click.
5. **Own Everything with Zero Subscription Lock-In:** Avoid mandatory vendor accounts, recurring monthly fees, proprietary cloud silos, or unpredictable background AI usage charges.
6. **Leave Critical Tabs Undisturbed:** Pinned tabs, tabs playing audio or running live calls, and user-protected local admin dashboards stay untouched whenever grouping or splitting runs.

---

## 3. Universal Default Categories, Grouping Freedom & Self-Correction

Bare category names like `Work` or `Reference` force guesswork on ambiguous tabs. TMTO ships with eight universal starter categories (seven enabled by default and `School and Learning` optional), pairs each with human-readable guidance, and learns organically from manual fixes—without asking users to write regular expressions or scrape page content.

- **Eight Universal Default Categories (Pass-One Descriptions):** `Work and Projects`, `Shopping and Deals`, `Finance and Bills`, `Reading and Research`, `Inbox and Social`, `Media and Entertainment`, and `Travel and Plans` start enabled; `School and Learning` starts unchecked for optional toggle. Each carries a short description stating what belongs (plus optional exclude hints stating what does *not*, such as keeping cloud billing portals inside `Finance and Bills` instead of `Work and Projects`).
- **Existing Manual Groups First & Three Freedom Levels:** User-created native Chrome Tab Groups always stay valid destinations alongside enabled categories. Users dial how freely new groups may appear: **Strict** (enabled categories and existing groups only), **Balanced** (default; at most one or two new topic groups when three or more leftover tabs share a clear pursuit), or **Flexible** (new topic groups of two or more tabs).
- **Current-Group Gravity During Window Cleanup:** Cleaning a window keeps an already-grouped tab in its current group unless it clearly contradicts that group—so a tutorial video opened inside `Work and Projects` stays put while a stray bank tab moves to `Finance and Bills`.
- **Zero-Scraping Structural Context:** Grouping relies strictly on lightweight browser cues (page title, subdomain and site path without secrets, current and parent-opener group names, and neighboring tab positions)—never reading full page text or tracking browsing history in the background.
- **Learning by Dragging (Self-Correction):** When the user drags a misplaced tab from one native Chrome Tab Group into another, TMTO treats that manual fix as feedback. Future grouping requests see recent human corrections as personal boundary examples, reducing repeat mistakes.
- **Graduating Repeated Fixes into Permanent Rules:** Once the user corrects the same site-to-category move three times, TMTO offers to turn that pattern into a permanent instant local rule—eliminating future ambiguity and cloud token usage for that site altogether.

---

## 4. Standing Categories vs. Ephemeral Pursuits

TMTO distinguishes two fundamentally different kinds of tab groups so permanent structure and temporary curiosity stop fighting each other.

| Dimension | Standing Category | Ephemeral Pursuit |
| --- | --- | --- |
| **Lifespan** | Months to years (recurring workspace) | Hours to weeks (active project, purchase, or debug session) |
| **Naming Pattern** | Short canonical label (e.g., `Shopping`, `Home Lab`, `Research`) | Parent category plus intent (e.g., `Shopping - 12V Solar Panel`, `Shopping - 27in OLED Monitor`) |
| **Visual Identity** | Anchor color chosen once | Inherits the parent category's color for instant peripheral scanning |
| **Relationship to Bookmarks** | Paired one-to-one with a curated Bookmark folder | Temporary; promoted selectively or parked out of memory when paused |
| **End-of-Life Action** | **Reload baseline** restores canonical tabs | **Park** for cross-machine resume, or close once finished |

### Concrete Examples

- **Shopping (Standing Category)**
  - Baseline bookmark tabs: Order history, active wish list, price tracker.
  - Ephemeral splits that emerge mid-week:
    - `Shopping - 12V Solar Panel` (charge controllers, trailcam battery specs, weatherproof mount reviews)
    - `Shopping - 27in OLED Monitor` (panel burn-in tests, calibration reviews, competing product pages)
- **Home Lab (Standing Category)**
  - Baseline bookmark tabs: Local router dashboard, backup console, automation home page.
  - Ephemeral split during an outage:
    - `Home Lab - UPS Battery Alert` (vendor manual, forum post, replacement battery sizing calculator)
- **Research (Standing Category)**
  - Baseline bookmark tabs: Reference library, saved reading queue.
  - Ephemeral split for a weekend project:
    - `Research - Solar Enclosure Ventilation` (weatherproofing articles, thermal specs, passive vent diagrams)

---

## 5. Why Existing Approaches Fall Short

| Alternative Approach | What It Gets Right | Where It Breaks Down for TMTO Users |
| --- | --- | --- |
| **Subscription Workspace Apps** | Polished cross-device spaces and rich card views | Lock-in behind monthly fees and vendor clouds; hijacks the entire browsing model with always-open sidebars and duplicate identities |
| **Pure Domain-Rule Groupers** | Instant, offline, predictable, zero cost | Blind to human *intent* and requires hand-maintaining fragile URL rules: one retail, forum, or video site hosts unrelated pursuits simultaneously |
| **Dumb Session Snapshots** | Quick way to close tabs and dump URLs to a list | Produces flat walls of stale page titles with no parent search context, no visual previews, no distinction between standing baselines and drift, and no safe split/undo loop |
| **Always-On Background AI Organizers** | Automated labeling without manual drag-and-drop | Burns free-tier usage limits on every tab open, interrupts focus by reshuffling tabs unexpectedly, risks moving active calls or pinned tabs, and drains laptop battery |
| **Scolding Tab-Limit Extensions** | Forces low open-tab counts | Treats legitimate multi-thread research as bad behavior through guilt copy, red warning counters, and aggressive auto-closing |

---

## 6. Non-Goals (Explicitly Out of Scope)

- **Not a replacement browser or custom window manager:** Native horizontal/vertical Chrome tab strips stay authoritative.
- **Not a full-text web clipper or read-it-later archive:** Only compact context (link, title, search origin, purpose note, small preview image) is kept to jog memory—not entire saved web pages or PDFs.
- **Not a team collaboration suite or SaaS workspace:** Designed strictly for one individual across their own machines.
- **Not an autonomous tab-closing nanny:** TMTO never closes, moves, touches pinned/active-call tabs, or sends tabs to a cloud AI service without explicit user action.

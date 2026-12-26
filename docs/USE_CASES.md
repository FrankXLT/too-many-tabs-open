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

---

## 3. Standing Categories vs. Ephemeral Pursuits

TMTO distinguishes two fundamentally different kinds of tab groups so permanent structure and temporary curiosity stop fighting each other.

| Dimension | Standing Category | Ephemeral Pursuit |
| --- | --- | --- |
| **Lifespan** | Months to years (recurring workspace) | Hours to weeks (active project, purchase, or debug session) |
| **Naming Pattern** | Short canonical label (e.g., `Shopping`, `Home Lab`, `Research`) | Parent category plus intent (e.g., `Shopping - 12V Solar Panel`, `Shopping - 27in OLED Monitor`) |
| **Visual Identity** | Anchor color chosen once | Inherits the parent category's color for instant peripheral scanning |
| **Relationship to Bookmarks** | Paired one-to-one with a curated Bookmark folder | Temporary; promoted selectively or parked out of memory when paused |
| **End-of-Life Action** | **Reload baseline** restores clean canonical tabs | **Park** for cross-machine resume, or close once finished |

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

## 4. Why Existing Approaches Fall Short

| Alternative Approach | What It Gets Right | Where It Breaks Down for TMTO Users |
| --- | --- | --- |
| **Subscription Workspace Apps** | Polished cross-device spaces and rich card views | Lock-in behind monthly fees and vendor clouds; hijacks the entire browsing model with always-open sidebars and duplicate identities |
| **Pure Domain-Rule Groupers** | Instant, offline, predictable, zero cost | Blind to human *intent*: a single retail, forum, or video website hosts unrelated pursuits simultaneously, lumping OLED monitors together with solar panels |
| **Dumb Session Snapshots** | Quick way to close tabs and dump URLs to a list | Produces flat walls of stale page titles with no parent search context, no visual previews, no distinction between standing baselines and drift, and no safe split/undo loop |
| **Always-On Background AI Organizers** | Automated labeling without manual drag-and-drop | Burns free-tier usage limits on every tab open, interrupts focus by reshuffling tabs unexpectedly, risks leaking browsing history to third-party servers, and degrades battery life on travel laptops |
| **Scolding Tab-Limit Extensions** | Forces low open-tab counts | Treats legitimate multi-thread research as bad behavior through guilt copy, red warning counters, and aggressive auto-closing |

---

## 5. Non-Goals (Explicitly Out of Scope)

- **Not a replacement browser or custom window manager:** Native horizontal/vertical Chrome tab strips stay authoritative.
- **Not a full-text web clipper or read-it-later archive:** Only compact context (link, title, search origin, purpose note, small preview image) is kept to jog memory—not entire saved web pages or PDFs.
- **Not a team collaboration suite or SaaS workspace:** Designed strictly for one individual across their own machines.
- **Not an autonomous tab-closing nanny:** TMTO never closes, moves, or sends tabs to a cloud AI service without explicit user action.

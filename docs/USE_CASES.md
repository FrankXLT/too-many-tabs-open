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
2. **Nest Adaptive Subgroups Under Standing Categories:** Keep standing top-level categories clean (starting from eight defaults and staying within a twelve-category Live Tabs cap) with per-surface **`Tabs`** and **`Bookmarks`** applicability toggles, while splitting crowded categories into adaptive **Subcategory**, **Purpose**, or **Intent** subgroups with instant reversal.
3. **Eliminate Zombie Saved-Group Chips:** Park or close a completed pursuit cleanly into synced bookmarks without leaving behind unremovable stale saved-group chips on the bookmarks bar or tab strip.
4. **Multi-Rig Cherry-Picking Without Cloud Sign-In:** Inspect live tab trees published by another machine and cherry-pick individual tabs or saved sessions onto the active machine with zero cloud OAuth sign-in and zero clobbering of remote windows.
5. **Separate Foundations from Drift & Configure Flat Settings:** Maintain curated baseline folders per category, sweep temporary rabbit holes in one action, and configure category scopes, subgroup bounds, and protected domains inside flat native Chrome CR2023 Settings with zero history-permission prompts.
6. **Own Everything with Zero Subscription Lock-In:** Avoid mandatory vendor accounts, recurring monthly fees, proprietary cloud silos, and surprise background AI usage charges.
7. **Leave Protected Tabs Undisturbed:** Pinned tabs, tabs playing audio or running live calls, and user-protected admin dashboards stay clearly marked and are never moved, grouped, or closed automatically.

---

## 3. Standing Categories, Surface Scopes & Adaptive Hierarchy

Bare folder names force guesswork on ambiguous tabs. TMTO ships with eight active one-word standing categories, pairs each with human-readable boundary guidance and per-surface applicability toggles, and adapts cleanly through manual drags and flat native Chrome CR2023 Settings without requiring regular expressions or page-body scraping.

- **Eight Universal Default Categories:** `Productivity`, `Inbox`, `Social`, `Shopping`, `Finance`, `Research`, **`Entertainment`** *(seamlessly migrated from legacy `Media`)*, and `Travel` start enabled with distinct color accents (`blue`, `cyan`, `pink`, `orange`, `green`, `purple`, `red`, `yellow`), clear inclusion descriptions, and negative exclude hints (for example, routing cloud billing portals to `Finance` rather than `Productivity`).
- **Per-Category `Tabs` and `Bookmarks` Scope Toggles:** Categories declare independent applicability for **`Tabs`** and **`Bookmarks`**. For example, `Inbox` defaults to **`Tabs` only** (ephemeral mail, chat, and calendar portals rarely belong in a long-term bookmark vault), whereas archival or reference vaults such as `Archives`, `Manuals`, or `Taxes` can be configured as **`Bookmarks` only** so they never clutter the Live Tabs strip.
- **Contiguous Browser Strip Ordering:** Organizing tabs in the side panel tree sorts the corresponding live browser tabs into contiguous blocks matching the tree order—without creating native browser tab-group chips.
- **Unified Adaptive Layer-2+ Hierarchy (`Max Depth`, `Min` & `Soft max`):** Rather than forcing one rigid label style across live tabs and bookmark vaults, subgroups adapt across three complementary lenses—**Subcategory** (durable subject slice such as `Solar Power`), **Purpose** (functional role such as `Dashboards` or `Manuals`), and **Intent** (active pursuit or tethered search such as `12V Solar Panel`). Configurable **`Max Depth`** (`1` | `2` on Live Tabs; `1` | `2` | `3` on Bookmarks) bounds nesting, while a paired **`Min` + `Soft max`** subgroup ceiling (**`3` + `12` default**) applies both **loose-remainder pressure** (preventing 2-item header clutter, keeping 2-tab tethered pairs contiguously adjacent without creating a 2-tab subgroup header, and rejecting generic `"Misc"` subgroups) and **oversized-split pressure** (prompting subgroups above `Soft max` to split cleanly when depth permits).
- **Three-Part Category Split Guardrail:** High tab or bookmark volume inside a category does not trigger runaway top-level category sprawl:
  - *Stage 1 (Flat-List Overflow):* `9+` loose live tabs or `12+` loose bookmarks inside a category trigger internal Layer-2 subgrouping rather than creating a new top-level category.
  - *Stage 2 (Durable Category Promotion):* Promoting a breakaway Subcategory into its own top-level category requires all three guards under a **`12`-category Live Tabs cap**: parent dominance (`15+` live tabs or `30+` bookmarks, representing `>= 35%` of total eligible items), a durable Subcategory slice (`5+` live tabs or `10+` bookmarks, representing `>= 25%` of the parent category), and anti-binge multi-session persistence (`2+` sessions or days, or corroboration by an existing bookmark folder). Qualified suggestions appear calmly in the Live Tabs banner and bookmark **`Reorganize ▾`** card.
- **Multi-Topic Sites & Drag Graduation:** Broad multi-purpose platforms (such as Google Drive/Docs, GitHub, Notion, Figma, YouTube, or Reddit) carry a **`Multi-topic`** badge and quarantine broad host-wide pinning in favor of scoped rules tied to a repository, workspace, or folder. Dragging a misplaced tab between categories locks its session placement and counts toward three-drag rule graduation (offering scoped or broad promotion after three identical moves).
- **Flat Native Chrome CR2023 Settings & Zero History Permission:** Category editing, `Tabs` / `Bookmarks` scope toggles, `Max Depth`, and paired **`Min` + `Soft max`** controls live inside flat native Chrome CR2023 Settings without multi-step onboarding wizards, first-run tuning banners, or browser-history permission prompts.

---

## 4. Standing Categories vs. Adaptive Layer-2+ Subgroups

TMTO separates permanent workspace anchors from nested Layer-2+ clusters rather than flattening everything into a single-level tab strip.

| Dimension | Standing Category (Level 1) | Adaptive Subgroup (Layer 2+: Subcategory, Purpose, or Intent) |
| --- | --- | --- |
| **Lifespan** | Months to years (recurring workspace anchor; up to `12` in Live Tabs) | Hours to months (durable subject **Subcategory**, functional **Purpose**, or active **Intent**) |
| **Surface Scope** | Independent **`Tabs`** and **`Bookmarks`** toggles (`Inbox` = `Tabs` only; archival vaults = `Bookmarks` only) | Inherits parent category surface and respects **`Max Depth`** (`1`\|`2` Live Tabs; `1`\|`2`\|`3` Bookmarks) |
| **Naming & Color Accent** | Canonical category label (`Shopping`, `Productivity`, `Entertainment`) with fixed color accent | Specific label (`12V Solar Panel`, `Dashboards`, `Solar Power`) obeying paired **`Min` + `Soft max`** (`3` + `12` default; loose-remainder & oversized-split pressure, no `"Misc"`) |
| **Browser Strip Effect** | Contiguous block of live tabs in window order (zero native group chips) | Contiguous sub-block nested inside parent range; 2-tab tethered pairs stay adjacent without header clutter |
| **Growth & Graduation** | Expands only when the **Three-Part Category Split Guardrail** passes | Handles Stage 1 overflow (`9+` live / `12+` bookmarks); durable Subcategories can promote via calm user approval |
| **End-of-Life Action** | **Reload Baseline** restores foundation tabs; **Save and Close** archives directly to category root | **Park / Save and Close** exports links to synced saved bookmarks; **Dissolve Subgroup Up** flattens back to parent |

### Concrete Examples

- **`Shopping` (Standing Category — `Tabs` + `Bookmarks`)**
  - Baseline bookmarks: Order history, active wish list, price tracker.
  - Nested adaptive subgroups inside the side panel:
    - `12V Solar Panel` *(Intent)* — charge controllers, trailcam battery specs, weatherproof mounts
    - `27in OLED Monitor` *(Intent)* — panel burn-in tests, calibration reviews, competing product pages
- **`Productivity` (Standing Category — `Tabs` + `Bookmarks`)**
  - Nested functional & incident subgroups:
    - `Dashboards` *(Purpose)* — local router console, backup status, monitoring panels
    - `UPS Battery Alert` *(Intent)* — vendor manual, forum diagnostics, replacement battery sizing
- **`Archives` or `Manuals` (Custom Vault Category — `Bookmarks` only)**
  - Kept hidden from Live Tabs via its **`Bookmarks`-only** scope toggle while organizing deep reference trees up to **`Max Depth` 3**.

---

## 5. Competitive Gaps

| Alternative Approach | What It Gets Right | Competitive Gap for TMTO Users |
| --- | --- | --- |
| **Native Browser Tab Groups & Saved Groups** | Built-in color labels and strip collapse | Flat single-level grouping only; narrow horizontal chips hide titles; closing a named group auto-persists an unremovable Saved Tab Group "zombie chip" that pollutes the bookmarks bar |
| **Subscription Workspace Apps** | Cross-device spaces and visual cards | Monthly fees, mandatory vendor logins, proprietary cloud silos, and heavy always-open dual-identity browsing models |
| **Pure Domain-Rule Groupers** | Instant, offline, predictable, zero cost | Blind to human intent and **`Multi-Topic Sites`**; one retail, code host, or video domain hosts unrelated pursuits simultaneously |
| **Dumb Session Snapshots** | Quick URL list dump on tab close | Flat walls of stale page titles with no adaptive multi-depth hierarchy, no `Tabs` vs `Bookmarks` scope separation, and no multi-rig live cherry-picking |
| **Always-On Background AI Organizers** | Automatic labeling without clicks | Burns AI quotas on every new tab, shuffles tabs mid-focus, risks moving active calls or pinned tabs, and drains laptop battery (TMTO reserves optional on-device `LanguageModel` inference for **Wave 8 (`v0.8.0`)**) |
| **Scolding Tab-Limit Extensions** | Enforces low open-tab counts | Treats legitimate multi-thread research as failure via guilt prompts and aggressive auto-closing |

---

## 6. Non-Goals

- **Not a replacement browser or custom window-tiling OS:** Standard browser tabs remain authoritative; the collapsible left side panel manages tab hierarchy without forcing proprietary webviews.
- **Not a full-text web clipper or read-it-later archive:** Only compact structural context (link, title, search lineage, and optional user guidance) is retained—never full web pages or PDFs.
- **Not a team collaboration suite or SaaS workspace:** Built strictly for one individual across their own personal devices.
- **Not an autonomous tab-closing nanny:** TMTO never closes, moves, or mutates pinned tabs, active calls or audible tabs, or protected domains, never requests browser history permissions, and never sends tab metadata to cloud AI without explicit user invocation.


# Pillar 3 — System Architecture

This document maps TMTO's **physical-world bridge**, runtime boundaries, AI fallback ladder, and security/sync invariants across two physical machines. Formal permissions, file budgets, and JSON schemas live in Pillar 4 (`docs/SPECIFICATIONS.md`).

---

## 1. Physical-World Bridge

TMTO connects **local-only ephemeral browser state** on each physical machine to **non-sensitive durable state** inside the user's own Google Drive, with Chrome Bookmarks acting as the canonical anchor for standing categories.

```mermaid
flowchart TB
    subgraph WS["Workstation Chrome (Local)"]
        WT["Native Tab Groups (ephemeral IDs)"]
        WB["Chrome Bookmarks (Chrome Sync)"]
        WC["Local Preview Cache (storage.local)"]
        WN["Chrome Built-in AI (Gemini Nano, optional)"]
    end

    subgraph LT["Travel Laptop Chrome (Local)"]
        LTT["Native Tab Groups (ephemeral IDs)"]
        LTB["Chrome Bookmarks (Chrome Sync)"]
        LTC["Local Preview Cache (storage.local)"]
    end

    subgraph CLOUD["External Boundaries (Zero Vendor Server)"]
        GD["Google Drive Per-File Store (drive.file)"]
        GF["Gemini Flash API (optional BYOK, 1 batch)"]
    end

    WT <--> WB
    WT --> WC
    WT -. "on-demand only" .-> WN
    WT -. "on-demand fallback" .-> GF
    WC -- "explicit Park" --> GD
    GD -- "explicit Reopen" --> LTT
    LTT <--> LTB
    LTB -. "Chrome Sync" .- WB
    LTT --> LTC
```

### Key Architectural Invariant
**There is zero TMTO backend server.** No telemetry server, no proxy server, no database hosted by a third party, and no shared live-window state between Workstation Chrome and Travel Laptop Chrome.

---

## 2. Boundary & Data Ownership Matrix

| Boundary | Owns | Persisted Where | Leaves Device? |
| --- | --- | --- | --- |
| **Native Chrome Tab Groups** | Live open windows, active tab IDs, group IDs, collapse state, strip order | Browser runtime (per machine) | **Never** (only explicit Park snapshots export) |
| **Chrome Bookmarks** | Canonical baseline URLs per standing category | Chrome's built-in Bookmark store | Via user's own Chrome Sync (paired by folder path, not ID) |
| **Local Browser Cache** | 1500 ms dwell thumbnails, opener chains, pending search queries, undo stack, LRU index | `chrome.storage.local` + `chrome.storage.session` | Only thumbnails/URLs/purpose notes of explicitly **Parked** groups |
| **Local Secret Slot** | User-supplied optional Gemini Flash API key, local device UUID | `chrome.storage.local` (device-scoped key) | **Never synced to Google Drive** |
| **On-Device AI (Gemini Nano)** | On-demand grouping proposals on eligible desktop hardware | Browser local model runtime | **Never** (0 cloud tokens) |
| **Gemini Flash API (Optional)** | Single-batch fallback grouping (Wave 1 `WF-05` & Wave 4 `WF-02`) | Stateless HTTPS request (`generativelanguage.googleapis.com`) | Only category `description`/`excludeHints`, optional W5 `recentCorrections`, and redacted tab metadata (`i`, `domain`, `title`, `searchQuery`, `opener`, `isBaseline`) |
| **Google Drive (`drive.file`)** | Taxonomy config, lightweight parked index, immutable per-group parked snapshots, optional thumbnail blobs | User's own Google Drive (`TMTO/` folder) | Owned exclusively by the user's Google account |

---

## 3. Non-Sensitive Per-File Google Drive (`drive.file`) & CASA Avoidance

### Why `drive.file` Instead of `drive` or `drive.readonly`
Google classifies broad Drive scopes (`drive`, `drive.readonly`) as **Restricted**, triggering costly annual third-party **CASA Tier 2 / Tier 3** security audits and strict Google OAuth verification delays.

TMTO requests **strictly `https://www.googleapis.com/auth/drive.file`**, which Google classifies as **Non-Sensitive**:
- TMTO can **only** read, modify, or delete files and folders created or explicitly opened by TMTO itself.
- TMTO **cannot** browse, list, search, or read any unrelated file in the user's Google Drive.
- Eliminates CASA Tier 2/Tier 3 third-party assessment gates while preserving full user ownership (files are plain readable JSON inside the user's own `TMTO/` folder).

### Cross-Machine Discovery Subtlety (Verified Design Requirement)
Under `drive.file`, access is scoped per **Google Cloud OAuth client / app project**, **not** per physical laptop. For Travel Laptop Chrome to discover files created by Workstation Chrome:
- Both installations MUST authenticate against the **same Google Cloud OAuth Client ID** and share a **consistent extension ID** (via Chrome Web Store distribution, or a pinned `manifest.key` for unpacked developer installs).
- If an unpacked copy uses a randomly generated extension ID without `manifest.key`, Chrome's `identity.getAuthToken()` fails or diverges unless using `chrome.identity.launchWebAuthFlow()` with PKCE. *(Flagged as a Wave 2 validation item below.)*

---

## 4. Preventing Cross-Rig Active-Window Collisions

Live window mirroring fails whenever a desktop stays awake while a laptop wakes from airplane mode—causing duplicate groups, lost tabs, or last-write-wins overwrites. TMTO prevents collisions structurally:

1. **No Live-Window Sync:** Open tabs, window positions, and ephemeral browser integers (`tabId`, `windowId`, `groupId`) are strictly machine-local and **never** written to Drive.
2. **Per-Group Immutable Snapshots:** Parking a group writes a standalone file (`tmto-park-<groupUuid>.json`) keyed by a random UUID rather than rewriting one giant monolith containing every group. Two machines parking two different groups at the same second write to two different files with **zero merge conflict**.
3. **Optimistic Index Concurrency:** A tiny `tmto-index.json` catalog carries a monotonic `revision`, `updatedAt`, and `originDeviceId`. Because Google Drive API v3 `files.update` does not enforce HTTP `If-Match` ETags directly, the client checks Drive `version`/`headRevisionId` metadata before writing; if a concurrent update occurred, it refetches, merges disjoint parked UUIDs (union-by-UUID, tombstone-aware delete), and rewrites cleanly.
4. **Bookmark Pairing by Path, Not Numeric ID:** Chrome assigns different numeric `bookmarkFolderId` values on different machines even when Chrome Sync mirrors the same bookmarks. Standing categories pair via canonical normalized `folderPath` (e.g., `Bookmarks bar/TMTO/Shopping`) plus a stable `categoryKey`, resolving local numeric IDs dynamically on each machine.
5. **Reopen Never Mutates Other Machines:** Reopening a parked group on the laptop creates a fresh local native Tab Group on the laptop while leaving the workstation completely untouched.

---

## 5. On-Demand AI Execution & Fallback Ladder

During normal browsing (**WF-01**), **zero** rungs of the AI ladder run. Only an explicit **Split by intent** trigger (**WF-02**) enters the ladder:

```mermaid
flowchart TD
    T["User invokes Split by intent (WF-02)"] --> S0{"Chrome Built-in AI available?"}
    S0 -- "Yes (available)" --> N["Rung 1: Gemini Nano (0 tokens, local)"]
    S0 -- "No / Error" --> S1{"BYOK Gemini key + online?"}
    S1 -- "Yes" --> F["Rung 2: Single Batched Gemini Flash JSON"]
    S1 -- "No / 429 / Timeout" --> R["Rung 3: Deterministic Domain + Opener Graph"]
    N -- "Invalid JSON / Error" --> S1
    F -- "Invalid JSON / Error" --> R
    N --> V["Validate Partition + Apply Color-Matched Groups"]
    F --> V
    R --> V
    V --> U["Persist Atomic Undo Snapshot Locally"]
```

### Safety Properties of the Ladder
- **Privacy Minimization:** Rung 2 sends only minimal metadata (`i`, `title`, `domain`, `searchQuery`, `opener`, `isBaseline`) for the single targeted group—**never** full URLs with query-string auth tokens, cookies, page body HTML, or screenshots.
- **Zero Quota-Burning Loops:** HTTP `429` or offline errors never retry automatically; they drop straight to Rung 3 with a calm inline notice.
- **Zero Tab Loss Guarantee:** Every valid split plan must partition the exact input tab set (missing indices remain in the parent standing category; hallucinated indices are dropped client-side).

---

## 6. MV3 Service Worker Resilience

Chrome Manifest V3 terminates idle service workers after roughly 30 seconds. TMTO is designed as a stateless event-driven coordinator:

- **Immediate Persistence:** Every `tabs.onCreated` opener link, captured search query, and pre-split Undo snapshot writes immediately to `chrome.storage.session` / `chrome.storage.local` rather than trusting in-memory maps.
- **Bounded Dwell Timers:** The 1500 ms dwell capture timer is well inside the 30-second worker lifetime, cancelled immediately on tab switch/close, and rate-limited strictly below Chrome's global `captureVisibleTab` ceiling.
- **No DOM Assumptions in Service Worker:** Thumbnail resizing/compression uses `createImageBitmap` + `OffscreenCanvas` (or a lazily spun offscreen helper only if a future codec requires DOM canvas support).
- **Storage Quota Discipline:** Default `chrome.storage.local` ceiling is **10 MB**. A **6 MB thumbnail LRU budget** evicts the oldest unparked/closed-tab thumbnails automatically before quota exhaustion can ever break state writes.

---

## 7. Five-Wave Progressive Activation Boundaries

Rather than shipping every permission and surface at once, TMTO activates capabilities in five testable waves over one forward-compatible data model:

```mermaid
flowchart LR
    W1["W1: Popup + BYOK Gemini + Rules (WF-05)"] --> W2["W2: drive.file + Bookmarks (WF-04)"]
    W2 --> W3["W3: Side Panel + Park + Shortcuts (WF-03)"]
    W3 --> W4["W4: Dwell Previews + Nano/Flash Splits (WF-01, WF-02)"]
    W4 --> W5["W5: Provenance Drag Listener + Ledger (WF-06)"]
```

| Wave | Active Runtime Capabilities | Still Dormant / Excluded |
| --- | --- | --- |
| **Wave 1** | Toolbar popup, local Gemini BYOK + model picker, preloaded category descriptions/exclude hints, protected-tab guards, 5-step session Undo ring | No Side Panel, no Drive OAuth, no Bookmarks mutations, no `<all_urls>`, no dwell capture, no Nano, no drag listener |
| **Wave 2** | `drive.file` OAuth (pinned `manifest.key`), synced taxonomy/rules envelope, 1:1 Bookmark pairing & baseline reload | No Side Panel, no Park snapshots, no dwell capture, no drag listener |
| **Wave 3** | On-demand 380px Side Panel, context menu, 4 top-level shortcuts, immutable per-group Park/Reopen files | No automatic dwell thumbnails, no Nano, no drag listener |
| **Wave 4** | Opt-in `<all_urls>` 1500 ms dwell thumbnailer, opener-graph staging, **Split by intent** (Nano first, batched Flash fallback) | Self-correction drag listener dormant unless toggled on |
| **Wave 5** | Manual-drag provenance diffing, append-only correction ledger, prompt few-shot injection, 3-repeat rule graduation | Still zero background AI polling |

---

## 8. Day-One Dormant Schema Hooks (Zero Migration Cost)

To avoid breaking storage migrations between Workstation Chrome and Travel Laptop Chrome as Waves 2–5 roll out, Wave 1 initializes lightweight dormant envelopes at **zero runtime token cost**:

- **Versioned Unknown-Field Preservation:** Every synced and local JSON envelope carries `schemaVersion: 1`. Clients preserve unrecognized top-level and item-level keys on read-modify-write so an older Travel Laptop client never strips fields written by an upgraded Workstation client.
- **Assignment Provenance Map (Session-Scoped):** A lightweight per-tab session record tracks `assignedBy` (`rule`, `ai`, or `user`), `assignedGroupKey`, and an in-flight extension-mutation guard. Wave 1 populates it during **Group Tabs**; Wave 5 reads it to distinguish genuine human drag-and-drop corrections from extension moves or Undo operations.
- **Negative Category Hints & Protected-Tab Policy:** `excludeHints`, `ignorePinned`, `ignoreAudible`, `protectedDomains`, and optional `windowProfile` tags ship active in Wave 1 models and remain uniform when Drive sync arrives in Wave 2.
- **Dormant Correction Ledger & Timestamps:** `correctionLedger` (empty capped array in Wave 1) and per-group `lastActiveAt` timestamps sit harmlessly in the envelope until Wave 3 (parking freshness) and Wave 5 (drag learning) consume them.
- **Unified Five-Step Session Undo Ring:** One session-scoped ring buffer serves both Wave 1 category grouping Undo and Wave 4 intent-split Undo.

---

## 9. Verified Facts vs. Wave 1–5 Validation Hypotheses

| Item | Status | Notes |
| --- | --- | --- |
| `drive.file` is classified non-sensitive and avoids restricted CASA audits | **Verified** | Confirmed against Google Drive API & OAuth verification guidance |
| `chrome.tabGroups` has exactly 9 fixed colors; `commands` caps `suggested_key` at 4 | **Verified** | Confirmed in Chrome MV3 extension API references |
| `chrome.storage.local` default quota is 10 MB; `captureVisibleTab` caps at 2 calls/sec globally | **Verified** | Confirmed in Chrome MV3 docs |
| `LanguageModel.availability()` returns `'available'`, `'downloadable'`, `'downloading'`, or `'unavailable'` | **Verified (volatile)** | Single-browser Chrome API; user gesture required for `'downloadable'` / `'downloading'` |
| `drive.file` cross-machine file visibility with identical unpacked `manifest.key` & OAuth client ID | **Hypothesis (Wave 2 spike)** | Test live between Workstation Chrome and Travel Laptop Chrome with same GCP project before finalizing auth helper |
| Drive API v3 optimistic concurrency using `version` / `headRevisionId` refetch-and-merge | **Hypothesis (Wave 2 spike)** | Verify concurrent update race behavior across two machines; Drive v3 does not enforce HTTP `If-Match` |
| `captureVisibleTab` latency & Wayland/Linux Chrome screenshot reliability on background/PDF tabs | **Hypothesis (Wave 4 spike)** | Measure on Linux desktop Chrome during Wave 4 `WF-01` implementation |
| On-device Gemini Nano availability & latency on the user's travel laptop hardware | **Hypothesis (Wave 4 spike)** | Laptop may report `'unavailable'` or `'downloadable'`; Rung 2 / Rung 3 must be rock-solid |
| Distinguishing manual Chrome tab-group drags from extension/Undo moves via `tabs.onUpdated` + session provenance mutex | **Hypothesis (Wave 5 spike)** | Verify Chrome emits consistent `groupId` update events without false positives on session restore |
| Strip-query URL redaction before Rung 2 Gemini Flash calls & Drive parking | **Design Requirement** | Strip OAuth/session query parameters on Drive park; send `domain` + title + `searchQuery` only to Gemini Flash |

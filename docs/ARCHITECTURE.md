# Pillar 3 — System Architecture

This document defines TMTO's **physical-world bridge**, runtime boundaries, virtual two-level tree rationale, zero-OAuth sync architecture, AI fallback ladder, and Wave 1–5 activation boundaries across personal machines. Formal permissions, file budgets, and full field-by-field schemas live in Pillar 4 (`docs/SPECIFICATIONS.md`).

---

## 1. Physical-World Bridge

TMTO separates **machine-local live browser runtime** on each device from **zero-OAuth cross-device state** carried by native Chrome Sync (`chrome.storage.sync` + `Other Bookmarks / TMTO Saved`), deferring optional Google Drive (`drive.file`) backup past Wave 2.

```mermaid
flowchart TB
    subgraph WS["Workstation Chrome (Local)"]
        WSP["Left Side Panel (Virtual 2-Level Tree)"]
        WLT["Live Chrome Tabs (Ungrouped, Contiguous)"]
        WLC["Local Cache & Secrets (storage.local)"]
        WNA["Chrome Built-in AI (LanguageModel, Wave 4)"]
    end

    subgraph LT["Travel Laptop Chrome (Local)"]
        LSP["Left Side Panel (Virtual 2-Level Tree)"]
        LLT["Live Chrome Tabs (Ungrouped, Contiguous)"]
        LLC["Local Cache & Secrets (storage.local)"]
    end

    subgraph SYNC["Native Chrome Sync Bridge (Zero OAuth, Zero Vendor Server)"]
        CSS["Per-Device Keys (chrome.storage.sync)"]
        CBM["Bookmarks (Other Bookmarks / TMTO Saved)"]
    end

    subgraph OPT["Optional External Boundaries (On-Demand / Deferred)"]
        GFA["Gemini Flash API (Optional BYOK, 1 Batch)"]
        GDR["Google Drive Backup (drive.file, Deferred Post-Wave 2)"]
    end

    WSP <-- "tabs.move()" --> WLT
    WSP --> WLC
    WSP -. "Wave 4 gated" .-> WNA
    WSP -. "on-demand fallback" .-> GFA
    WSP -- "write own device slot" --> CSS
    CSS -- "read-only cherry-pick" --> LSP
    WSP -- "Park / Baseline" --> CBM
    CBM -- "Reopen locally" --> LSP
    LSP <-- "tabs.move()" --> LLT
    LSP --> LLC
    WLC -. "optional post-Wave 2" .-> GDR
```

### Key Architectural Invariant
**There is zero TMTO backend server and zero mandatory Wave 2 cloud OAuth.** No telemetry server, no proxy server, no third-party database, and no mutable cross-rig window mirroring exist between Workstation Chrome and Travel Laptop Chrome.

---

## 2. Boundary & Data Ownership Matrix

| Runtime Boundary | Owned State | Persisted Where | Cross-Device Behavior |
| --- | --- | --- | --- |
| **Live Chrome Tabs** | Open windows, tab indices, pinned/audible flags, active tab state | Browser runtime (per machine) | **Never mirrored directly**; sorted contiguously via `chrome.tabs.move()` |
| **Left Side Panel Virtual Tree** | 8 Standing Categories, nested Intent subgroups, protected-tab badges, tree collapse state | Owner's `chrome.storage.sync` device slot + `chrome.storage.local` mirror | Peer machines read remote `device` slots strictly read-only for **cherry-picking** |
| **Chrome Bookmarks (`TMTO Saved`)** | Parked intent sessions and canonical category baselines | `Other Bookmarks / TMTO Saved` tree | Synced via native Chrome Bookmarks Sync; paired by normalized folder path |
| **Local Browser Cache** | Opener chains, pending search queries, 5-step Undo ring, local device ID, optional Wave 3 dwell thumbnails | `chrome.storage.local` + `chrome.storage.session` | **Never synced** (thumbnails capped at 6 MB LRU inside 10 MB `storage.local` quota) |
| **Local Secret Slot** | Optional BYOK Gemini Flash API key | `chrome.storage.local` (device-local key) | **Never synced** |
| **On-Device AI (`LanguageModel`)** | Wave 4 on-demand intent splitting gated behind `LanguageModel.availability()` | Browser local model runtime | **Never leaves device** (0 cloud tokens) |
| **Gemini Flash API (Optional BYOK)** | Single-batch fallback classification (Wave 1 `WF-05` & Wave 4 intent split) | Stateless HTTPS request (`generativelanguage.googleapis.com`) | Sends only category hints and minimal redacted tab metadata |
| **Google Drive (`drive.file`, Deferred)** | Optional post-Wave 2 archive for large thumbnail bundles or historical snapshots | User's Google Drive (`TMTO/` folder) | **Deferred past Wave 2**; zero mandatory OAuth in Wave 2 |

---

## 3. Virtual Two-Level Tree Rationale (Replacing Native Chrome Tab Groups)

Wave 1 (`v0.1.0` at `5ee7c1b`) targeted native `chrome.tabGroups`. Wave 2 (`v0.2.0`) replaces native browser grouping with a **Virtual Two-Level Tree** rendered inside `chrome.sidePanel` for three architectural reasons:

1. **The Chrome Saved Tab Group Zombie-Chip Trap:** Closing a named native `chrome.tabGroups` group in modern Chrome automatically persists it as a Chrome Saved Tab Group chip on the bookmarks bar. Chrome provides **zero extension API** to read, hide, manage, or delete closed Saved Tab Group chips—leaving permanent stale "zombie chips" behind whenever TMTO closes or parks a group.
2. **Flat Single-Level Native Constraint:** `chrome.tabGroups` supports only one flat level of colored labels. Separating permanent **Standing Categories** from ephemeral **Intent Subgroups** required awkward concatenated titles (`Shopping - 12V Solar Panel`) and unreadable horizontal tab-strip chips.
3. **Contiguous Real-Tab Ordering Without Group Chips:** The Left Side Panel owns the two-level hierarchy (**8 Standing Categories** at Level 1, dynamic **Intent Subgroups** at Level 2). Real Chrome tabs stay ungrouped (`TAB_GROUP_ID_NONE`) while TMTO maintains visual continuity in the browser tab strip by sorting tabs contiguously via `chrome.tabs.move()`. Protected tabs (pinned, audible/active-call, and protected-domain tabs) stay flagged and untouched by automatic moves.

---

## 4. Zero-OAuth Cross-Device Sync & Collision Prevention

Live window mirroring breaks whenever a workstation stays awake while a laptop wakes offline—causing duplicate tabs, lost work, or last-write-wins overwrites. Wave 2 avoids mandatory Google Cloud OAuth and prevents sync races structurally:

1. **Isolated Per-Device `chrome.storage.sync` Keys:** Each machine generates a persistent local device identifier and writes **exclusively** to its own per-device sync key, while sharing a lightweight taxonomy/rules key. Workstation Chrome never writes to Travel Laptop Chrome's device slot, and Travel Laptop Chrome reads Workstation Chrome's slot strictly read-only to power **Multi-Rig Cherry-Picking**.
2. **Compact Sync Quota Discipline:** `chrome.storage.sync` enforces an **8,192-byte per-item ceiling** and **102,400-byte total quota**. Per-device sync payloads store compact tab projections (title, sanitized URL, category/subgroup mapping, timestamp) rather than thumbnails or full session histories.
3. **Durable Parking via `Other Bookmarks / TMTO Saved`:** Parking an intent subgroup exports its tabs into a dedicated subfolder under `Other Bookmarks / TMTO Saved` and closes the live browser tabs with zero native Saved Tab Group zombie chips. Reopening a parked subfolder creates live local tabs on the active rig without mutating any remote machine.
4. **Bookmark Pairing by Normalized Path, Not Numeric ID:** Chrome assigns different numeric folder IDs per machine even under Chrome Sync. Standing category baselines and `TMTO Saved` sessions resolve via canonical normalized `folderPath` rather than machine-local folder integers.
5. **Deferred Optional Google Drive (`drive.file`) Backup:** Deferring `drive.file` past Wave 2 removes Google Cloud OAuth client setup, `identity.getAuthToken()` / `launchWebAuthFlow()` PKCE complexity, unpacked `manifest.key` pinning, and OAuth verification gates from Wave 2 onboarding. When introduced later as an opt-in backup module, `drive.file` remains non-sensitive (avoiding restricted `drive` / `drive.readonly` CASA Tier 2/3 audits) and handles heavy thumbnail/archive snapshots that exceed `chrome.storage.sync` limits.

---

## 5. On-Demand AI Execution & Fallback Ladder

During normal browsing, **zero** rungs of the AI ladder execute. Only explicit user invocation (Wave 1 `WF-05` classify or Wave 4 **Split by intent**) enters the ladder:

```mermaid
flowchart TD
    T["User invokes Split by intent (Wave 4)"] --> S0{"LanguageModel.availability() == available?"}
    S0 -- "Yes" --> N["Rung 1: Chrome Built-in AI (0 cloud tokens)"]
    S0 -- "No / Error" --> S1{"BYOK Gemini key + online?"}
    S1 -- "Yes" --> F["Rung 2: Single Batched Gemini Flash JSON"]
    S1 -- "No / 429 / Timeout" --> R["Rung 3: Deterministic Domain + Opener Graph"]
    N -- "Invalid JSON / Error" --> S1
    F -- "Invalid JSON / Error" --> R
    N --> V["Validate Partition + Update Virtual 2-Level Tree"]
    F --> V
    R --> V
    V --> U["Sort Contiguously via tabs.move() + Persist Undo"]
```

### Safety Properties of the Ladder
- **Privacy Minimization:** Rung 2 transmits only category hints and minimal redacted tab metadata (index, domain, title, search query, opener index, baseline flag)—**never** auth query tokens, cookies, page HTML, or screenshots.
- **Zero Quota-Burning Loops:** HTTP `429` or network timeouts never auto-retry; execution drops immediately to Rung 3 with an inline status notice.
- **Zero Tab Loss Guarantee:** Every valid split plan partitions the exact input tab set; omitted indices stay in the parent standing category, and hallucinated indices are discarded client-side.

---

## 6. MV3 Service Worker Resilience

Chrome Manifest V3 suspends idle service workers after roughly 30 seconds. TMTO operates as a stateless event-driven coordinator:

- **Immediate Durable Persistence:** Opener links, captured search queries, virtual-tree mappings, and the 5-step Undo ring flush immediately to `chrome.storage.session` / `chrome.storage.local` rather than relying on volatile service-worker memory.
- **Bounded Dwell Timers (Wave 3):** Optional 1500 ms dwell thumbnail timers stay well inside the 30-second worker window, cancel immediately on tab switch or close, and respect Chrome's global `captureVisibleTab` rate limit.
- **Offscreen-Safe Image Compression (Wave 3):** Thumbnail downscaling uses `createImageBitmap` + `OffscreenCanvas` without DOM assumptions in the service worker.
- **Dual Storage Quota Discipline:** Local thumbnails obey a **6 MB LRU budget** inside the **10 MB `chrome.storage.local` quota**, while per-device live rig projections respect the **8,192-byte per-item `chrome.storage.sync` limit**.

---

## 7. Five-Wave Progressive Activation Boundaries

TMTO activates capabilities progressively across five waves over one forward-compatible local/sync data model:

```mermaid
flowchart LR
    W1["W1 (v0.1.0): Popup + BYOK + Rules"] --> W2["W2 (v0.2.0): Side Panel + Virtual Tree + Zero-OAuth Sync"]
    W2 --> W3["W3: Optional Dwell Previews + Optional Drive Backup"]
    W3 --> W4["W4: LanguageModel Availability + Intent Split"]
    W4 --> W5["W5: Opt-In Drag Correction + Graduation"]
```

| Wave | Active Runtime Capabilities | Still Dormant / Excluded |
| --- | --- | --- |
| **Wave 1 (`v0.1.0` `5ee7c1b`)** | Toolbar popup, local BYOK Gemini + model picker, 8 starter categories with descriptions/exclude hints, protected-tab guards, 5-step session Undo ring | No Side Panel, no virtual tree sync, no `TMTO Saved` bookmarks, no dwell capture, no `LanguageModel`, no drag listener |
| **Wave 2 (`v0.2.0` Target)** | Left Side Panel (`chrome.sidePanel`) virtual two-level tree (8 Categories + nested Intent subgroups), contiguous `chrome.tabs.move()` ordering without `chrome.tabGroups` zombie chips, zero-OAuth isolated per-device `chrome.storage.sync` keys (multi-rig cherry-picking), `Other Bookmarks / TMTO Saved` park/reopen & baseline pairing, 4 shortcuts | No automatic dwell thumbnails, no `drive.file` OAuth, no `LanguageModel` intent splitting, no drag-correction learning |
| **Wave 3** | Opt-in `<all_urls>` 1500 ms dwell thumbnailer (6 MB LRU), optional deferred Google Drive (`drive.file`) backup for oversized archives/thumbnails | No `LanguageModel` local inference, no drag-correction graduation |
| **Wave 4** | Opener-graph staging + **Split by intent** (`LanguageModel` gated behind `availability()` -> single-batch BYOK Flash fallback -> deterministic Rung 3) | Drag-correction provenance listener dormant unless opted in |
| **Wave 5** | Opt-in manual-drag provenance diffing in the side panel tree, append-only correction ledger, prompt few-shot injection, 3-repeat rule graduation | Still zero background AI polling |

---

## 8. Day-One Dormant Envelope Hooks (Zero Migration Cost)

To prevent breaking migrations between Workstation Chrome and Travel Laptop Chrome across Waves 1–5, Wave 2 initializes lightweight dormant hooks at zero runtime token cost:

- **Versioned Unknown-Field Preservation:** Synced and local envelopes carry a schema version tag and preserve unrecognized keys on read-modify-write so an older client never strips fields written by a newer wave.
- **Session Assignment Provenance Record:** A lightweight per-tab session record tracks assignment origin (`rule`, `ai`, or `user`), target category/subgroup key, and an extension-mutation guard so Wave 5 distinguishes genuine user side-panel drags from extension moves or Undo operations.
- **Negative Category Hints & Protected-Tab Policy:** Exclusion hints, pinned/audible guards, and protected domain lists remain active in Wave 1/Wave 2 envelopes without schema rewrites.
- **Dormant Correction Ledger & Freshness Timestamps:** An empty capped correction ledger and per-subgroup activity timestamps sit harmlessly in the envelope until Wave 3–5 features consume them.
- **Unified Five-Step Session Undo Ring:** One session-scoped ring buffer serves Wave 1 grouping Undo, Wave 2 virtual-tree/move Undo, and Wave 4 intent-split Undo.

---

## 9. Verified Facts vs. Validation Hypotheses

| Item | Status | Notes |
| --- | --- | --- |
| Closing named native `chrome.tabGroups` persists Chrome Saved Tab Groups with zero extension API to read or delete closed zombie chips | **Verified (Wave 2 pivot driver)** | Motivated replacing native `tabGroups` with Left Side Panel virtual two-level tree + `tabs.move()` |
| `chrome.storage.sync` enforces 8,192 bytes/item, 102,400 bytes total, and 512 max items | **Verified** | Confirmed in Chrome MV3 `storage.sync` documentation |
| `chrome.tabGroups` supports 9 fixed colors; `commands` caps `suggested_key` at 4 | **Verified** | Confirmed in Chrome MV3 extension API references |
| `chrome.storage.local` default quota is 10 MB; `captureVisibleTab` caps at 2 calls/sec globally | **Verified** | Confirmed in Chrome MV3 docs |
| `LanguageModel.availability()` returns `'available'`, `'downloadable'`, `'downloading'`, or `'unavailable'` | **Verified (volatile, Wave 4)** | Single-browser Chrome API; user gesture required for `'downloadable'` / `'downloading'` |
| `drive.file` is non-sensitive and avoids restricted CASA audits | **Verified (Deferred post-Wave 2)** | Eliminates mandatory OAuth from Wave 2 while preserving an optional future backup path |
| Compact per-device `chrome.storage.sync` slot stays reliably under 8,192 bytes across realistic active window counts | **Hypothesis (Wave 2 spike)** | Verify projection size and multi-key sharding threshold for users with >40 open tabs |
| `Other Bookmarks / TMTO Saved` path resolution pairs cleanly across Chrome Sync machines | **Hypothesis (Wave 2 spike)** | Verify duplicate-folder edge cases when Chrome Sync merges simultaneous bookmark edits |
| `captureVisibleTab` latency & Wayland/Linux Chrome screenshot reliability on background/PDF tabs | **Hypothesis (Wave 3 spike)** | Measure on Linux desktop Chrome during Wave 3 dwell-preview rollout |
| On-device `LanguageModel` availability & latency on travel laptop hardware | **Hypothesis (Wave 4 spike)** | Laptop may report `'unavailable'` or `'downloadable'`; Rung 2 / Rung 3 must remain rock-solid |
| Side-panel drag-correction provenance diffing without Undo or tab-restore false positives | **Hypothesis (Wave 5 spike)** | Verify clean event ordering between side-panel tree mutations and `tabs.onMoved` |


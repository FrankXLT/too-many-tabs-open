# Changelog

All notable changes to **Too Many Tabs Open (TMTO)** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.0] - 2026-12-31

Adds an active offline Chrome Built-in AI (`LanguageModel` — Gemini Nano) tier inside the Side Panel alongside a local-first 4-mode **AI Engine** setting, download progress controls, and zero new Manifest V3 permissions.

### Added

- **Offline Chrome Built-in AI (`LanguageModel` — Gemini Nano):** Added a Side Panel Chrome Built-in AI adapter and per-category `<= 25`-item chunked planner requiring zero API key, zero Google Account sign-in, and zero network access after the one-time browser model download.
- **Local-first 4-mode AI Engine setting:** Added **Auto**, **Built-in Chrome AI (Offline)**, **Gemini API Key (Cloud)**, and **Off (Local Rules Only)** modes—preferring offline Built-in AI for up to `40` unresolved items in **Auto**, routing `> 40` items or failovers to a saved **Gemini 4 Helium** key, and falling back to `0 ms` local rules.
- **CR2023 AI Engine Settings & download UI:** Added a flat CR2023 **AI Engine** Settings row showing 4 live availability states, a **Download Local AI** action, a non-blocking `Offline Chrome AI available — Download` toast, and a `0–100%` bottom status footer progress bar with **Cancel**.

### Changed

- **Conditional Gemini API key card:** Collapsed and hidden the Gemini key card when **AI Engine** is set to **Built-in Chrome AI (Offline)** (`builtin`) or **Off (Local Rules Only)** (`off`).

### Security

- **Zero new MV3 permissions:** Kept the manifest at the exact 7 permissions and 1 single-origin `host_permissions` entry (`https://generativelanguage.googleapis.com/*`) with offline Built-in AI enabled.

## [0.7.0] - 2026-12-30

Local release-ready build introducing scoped provenance routing, the 9-category taxonomy, adaptive subgroup sizing, and flat Chrome-aligned controls. No separate `0.6.0` tag was cut, so provenance, **Multi-Topic Sites**, four-section Bookmarks, and folder color updates ship inside this release.

### Added

- **Provenance and Multi-Topic Sites:** Added `1500 ms` dwell ancestry, Search Epochs, Co-Dwell tracking, and **Multi-Topic Sites** (`Multi-topic` badge) with scoped rules.
- **Three-drag rule graduation:** Moving tabs into a category three times automatically graduates a learned scoped or domain rule.
- **News category and scope toggles:** Added **News** to the 9 default categories alongside per-category **Live Tabs** and **Bookmarks** scopes (**Inbox** defaults to `Tabs only`).
- **Adaptive subgroup sizing:** Added **Subgroup size:** **Min** (`3` default) and **Soft max** (`12` default), configurable depth limits (`1–2` live, `1–3` bookmarks), and two-stage split suggestions.
- **Four-section Bookmarks View enhancements:** Added **Mobile Bookmarks**, folder colors, protected folders, bookmark drag-and-drop reordering, and **Kept on Toolbar Root** smart retention.
- **Unloaded category drop shelf:** Added the sticky **Drop into** unloaded-category drag shelf and the **Move to category** picker popover.
- **Universal drag auto-expand:** Added **500 ms spring-loaded** auto-expand when dragging tabs or bookmarks over collapsed folders.
- **Chrome-aligned right-click context menus:** Added native-style right-click menus across Live Tabs and Bookmarks rows.
- **Live group rebinding and Undo:** Upgraded **Sync to Mobile (Chrome Group)** and **Mobile ×** (**Ungroup from Chrome & Mobile**) with live group rebinding and 5-step Undo support.

### Changed

- **Entertainment taxonomy migration:** Migrated legacy `Media` rules, saved bundles, and defaults to **Entertainment** across the 9 default categories.
- **Flat Chrome Refresh Settings:** Redesigned Settings into a flat layout covering category scopes, **Subgroup size**, **Multi-Topic Sites**, and sync controls.

### Removed

- **Unused history permission:** Removed the `history` permission from the extension manifest.
- **Onboarding Tune banners:** Removed first-run onboarding Tune banners from the Side Panel.

### Security

- **Zero browsing history access:** Eliminated extension access to `chrome.history` while keeping API keys restricted to `chrome.storage.local`.

## [0.5.0] - 2026-12-29

### Added

- **Guided Bookmark Reorganize:** Added a dry-run **Reorganize** preview with **Accept · Tweak · Reject** controls before applying bookmark tree changes.
- **Rolling bookmark backups:** Added automatic `TMTO Backups` retention keeping the two most recent snapshots before reorganization.
- **Unified toolbar slices:** Grouped Bookmarks Toolbar items into clean reviewable slices during reorganization passes.

### Security

- **Prompt redaction and Undo hardening:** Strengthened URL and email secret redaction before Gemini calls and hardened Undo state restoration.

## [0.4.0] - 2026-12-29

### Added

- **Full-panel Bookmarks and Saved View:** Added a dedicated Bookmarks View surfacing **Saved & Unloaded**, **Bookmarks Toolbar**, and **Other Bookmarks**.
- **Inline Open in and Auto-Sort:** Added an inline **Open in** category picker and an **Auto-Sort** action capped at 40 tabs per pass.
- **External link drop:** Enabled dropping dragged links directly from web pages into the Side Panel tree.

### Changed

- **Undo bookmark restore safety:** Added atomic mutation locking and safer bookmark restoration during 5-step Undo actions.

## [0.3.0] - 2026-12-28

### Added

- **Synced 350-rule domain cache:** Shared up to 350 learned and pinned domain rules across devices through `chrome.storage.sync`.
- **Single-call Organize + Intents:** Batched category and subgroup assignment into one **Gemini 4 Helium** (`gemini-4-helium`) call with local fallback.
- **Live status strip timer:** Added a bottom status strip showing active organize phases beside a ticking `0.1s` timer.
- **Restart rehydration and closed windows:** Added `0 ms` window restart rehydration and a **Recently Closed Windows** archive.
- **Initial Mobile Group bridge:** Added opt-in on-demand native Chrome Tab Group wrapping for mobile tab sync.

## [0.2.0] - 2026-12-28

### Added

- **Dockable Left Side Panel:** Replaced the toolbar popup with the **TMTO - Tab Manager** Side Panel (`Alt+Shift+G`).
- **Virtual two-level tab tree:** Organized open tabs inside a virtual tree with real favicons, drag reordering, and Undo reopen.
- **Bookmark-backed bundles:** Added **Save and close** and **Open & Clear** workflows backed by Chrome Bookmarks.
- **Zero-OAuth per-device sync:** Synced window snapshots across machines using `chrome.storage.sync` without external accounts.
- **Ungroup Native Strip and Activity switcher:** Added an **Ungroup Native Strip** cleanup helper and a **Settings | Activity** header switcher.

## [0.1.0] - 2026-12-27

### Added

- **Initial toolbar popup prototype:** Launched the first Manifest V3 popup supporting 8 default categories and native Chrome Tab Groups.
- **Bring-your-own Gemini 4 Helium key:** Added optional **Gemini 4 Helium** grouping with deterministic local fallback.
- **Safety and recovery basics:** Added URL and email secret redaction, Protected Tabs guards, a 5-step Undo ring, and an Activity log.

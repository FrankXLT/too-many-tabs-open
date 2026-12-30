# Technical Specifications

**TMTO - Tab Manager** (`TMTO`, version `0.7.0`) runs as a Chrome Manifest V3 extension with a Left Side Panel interface. It organizes live tabs inside a virtual two-level tree, tracks bookmark folders, and supports optional Bring-Your-Own-Key (BYOK) Gemini 4 grouping. All storage, redaction, and fallback classification execute locally on the user's device.

---

## 1. Manifest V3 Configuration & Permissions

The extension declares minimal MV3 permissions in `wxt.config.ts` with no install-time broad host warnings.

- **Name:** `TMTO - Tab Manager` (`short_name`: `TMTO`)
- **Version:** `0.7.0` (`manifest_version`: `3`)
- **Side Panel:** `side_panel.default_path` points to `sidepanel.html` (`openPanelOnActionClick: true`, no `action.default_popup`)
- **Host Permissions (`1`):** `https://generativelanguage.googleapis.com/*` (single-origin grant for optional BYOK Gemini REST requests)
- **Excluded Permissions:** Zero `optional_permissions`, zero `<all_urls>`, zero content scripts, zero `history`, and zero Google OAuth (`identity` / `drive.file`)
- **Commands (`1` of max `4` `suggested_key` bindings):** `_execute_action` uses `Alt+Shift+G` on both `default` and `mac` to toggle the Side Panel

| Permission | Reason | Scope & Guardrails |
| --- | --- | --- |
| `tabs` | Read tab metadata and reorder, focus, open, or close tabs | Enforces protected-tab filters before any move or close |
| `tabGroups` | Create and dissolve native tab strips on user request | Used for **Sync to Mobile (Chrome Group)**, **Mobile ×**, and native strip ungrouping |
| `storage` | Persist local, session, and synced extension state | Isolates secrets in `local`; shards sync payloads under Chrome quotas |
| `sidePanel` | Register the Left Side Panel UI surface | Binds toolbar action click and `Alt+Shift+G` toggle |
| `bookmarks` | Read, save, open, edit, and reorganize Chrome bookmarks | Manages `TMTO Saved` and `TMTO Backups` under `Other Bookmarks` |
| `alarms` | Schedule service-worker-safe debounced sync flushes | Runs `tmto:syncFlush` and `tmto:rulesSyncFlush` across worker suspensions |
| `favicon` | Serve Chrome local `/_favicon/?pageUrl=...&size=32` icons | Falls back to a wireframe globe icon when unavailable |

---

## 2. Taxonomy & Hierarchy Defaults

### 2.1 Default Categories & Palette

New profiles initialize 9 enabled starter categories. During migration, `LEGACY_CATEGORY_KEY_ALIASES` maps legacy key `media` to `entertainment`.

| `categoryKey` | `label` | `color` | `appliesToTabs` | `appliesToBookmarks` | `bookmarkFolderPath` |
| --- | --- | --- | --- | --- | --- |
| `productivity` | **Productivity** | `blue` | `true` | `true` | `Other Bookmarks/TMTO Saved/Productivity` |
| `inbox` | **Inbox** | `cyan` | `true` | `false` | `Other Bookmarks/TMTO Saved/Inbox` |
| `social` | **Social** | `pink` | `true` | `true` | `Other Bookmarks/TMTO Saved/Social` |
| `shopping` | **Shopping** | `orange` | `true` | `true` | `Other Bookmarks/TMTO Saved/Shopping` |
| `finance` | **Finance** | `green` | `true` | `true` | `Other Bookmarks/TMTO Saved/Finance` |
| `research` | **Research** | `purple` | `true` | `true` | `Other Bookmarks/TMTO Saved/Research` |
| `news` | **News** | `grey` | `true` | `true` | `Other Bookmarks/TMTO Saved/News` |
| `entertainment` | **Entertainment** | `red` | `true` | `true` | `Other Bookmarks/TMTO Saved/Entertainment` |
| `travel` | **Travel** | `yellow` | `true` | `true` | `Other Bookmarks/TMTO Saved/Travel` |

Chrome tab group colors (`TAB_GROUP_COLORS` / `TAB_GROUP_COLOR_HEX`) map to daylight Material hex swatches:

| `TabGroupColor` | Hex Code | `TabGroupColor` | Hex Code | `TabGroupColor` | Hex Code |
| --- | --- | --- | --- | --- | --- |
| `grey` | `#5F6368` | `yellow` | `#F9AB00` | `purple` | `#9334E6` |
| `blue` | `#1A73E8` | `green` | `#1E8E3E` | `cyan` | `#12B5CB` |
| `red` | `#D93025` | `pink` | `#E52592` | `orange` | `#E8710A` |

### 2.2 Hierarchy & Split Guardrail Constants

User preferences control **Subgroup size** (**Min** `3`, **Soft max** `12` by default) and nesting depth. Generic labels in `JUNK_SUBGROUP_LABELS` (`misc`, `miscellaneous`, `other`, `others`, `general`, `various`, `assorted`, `stuff`, `uncategorized`, `unsorted`) are rejected during validation and pruning.

| Constant | Value | Contract |
| --- | --- | --- |
| `MIN_SUBGROUP_FLOOR` / `MIN_SUBGROUP_MAX` | `3` / `8` | Clamped integer bounds for minimum subgroup items |
| `DEFAULT_MIN_SUBGROUP_ITEMS` | `3` | Default **Min** value for **Subgroup size** |
| `SOFT_MAX_SUBGROUP_OPTIONS` | `[8, 10, 12, 15, 20]` | Allowed values for **Soft max** (`softMax >= 2 * min` enforced) |
| `DEFAULT_SOFT_MAX_SUBGROUP_ITEMS` | `12` | Default **Soft max** value for **Subgroup size** |
| `DEFAULT_LIVE_MAX_DEPTH` | `2` | Live tab nesting depth (`1` or `2`) |
| `DEFAULT_BOOKMARKS_MAX_DEPTH` | `2` | Bookmark nesting depth (`1`, `2`, or `3`) |
| `LIVE_TABS_CATEGORY_CAP` | `12` | Maximum active categories enabled on live tabs |
| `MAX_TAXONOMY_CATEGORIES` | `24` | Hard cap across all taxonomy categories |
| `STAGE1_LIVE_OVERFLOW` / `STAGE1_BOOKMARK_OVERFLOW` | `9` / `12` | Stage 1 overflow trigger counts per category |
| `STAGE2_LIVE_MIN_CAT_ITEMS` / `STAGE2_BOOKMARK_MIN_CAT_ITEMS` | `15` / `30` | Stage 2 minimum total items in parent category |
| `STAGE2_MIN_TOTAL_SHARE` | `0.35` (`35%`) | Minimum share of all items held by the parent category |
| `STAGE2_LIVE_MIN_SLICE_ITEMS` / `STAGE2_BOOKMARK_MIN_SLICE_ITEMS` | `5` / `10` | Stage 2 minimum items in the candidate split slice |
| `STAGE2_MIN_SLICE_SHARE` | `0.25` (`25%`) | Minimum share of parent items held by the split slice |
| `STAGE2_MIN_SESSIONS` | `2` | Minimum distinct sessions (`>= 2`) before proposing a split |

---

## 3. Storage & Sync Key Contracts (`schemaVersion: 1`)

All persisted JSON envelopes use `schemaVersion: 1` and preserve unrecognized properties via `WithUnknownFields<T>`, `parseEnvelope`, and `mergeByKey` during read-modify-write cycles. Internal legacy identifiers such as `tmto:chameleonHubs`, `tmto:wave7State`, and `tmto:wave7SessionId` remain unchanged on disk for backward compatibility.

### 3.1 `chrome.storage.local` (12 Keys)

| Storage Key | Type / Shape | Contents |
| --- | --- | --- |
| `tmto:device` | `DeviceInfo` | Local `deviceId`, `deviceLabel` (1-32 chars), and `windowProfile` |
| `tmto:secrets` | `SecretsStore` | Local-only `geminiApiKey` and `geminiModel` |
| `tmto:modelCache` | `ModelCache` | Verified Gemini 4 text models (`verifiedAt`, `models`) |
| `tmto:preferences` | `Preferences` | Freedom, scope, intent, drag-learning, and hierarchy bounds |
| `tmto:taxonomy` | `TaxonomyEnvelope` | Protected-tab rules, category entries, and revision clock |
| `tmto:correctionLedger` | `CorrectionLedgerEnvelope` | Manual drag corrections and graduation flags |
| `tmto:syncQueue` | `SyncQueueState` | Pending sync state (`pendingParkUuids`, `taxonomyDirty`) |
| `tmto:domainRules` | `DomainRulesEnvelope` | Compact 5-tuple host rules and 7-tuple scoped rules |
| `tmto:windowFingerprints` | `WindowFingerprintsEnvelope` | Active window snapshots and closed-window archive |
| `tmto:chameleonHubs` | `Wave6ChameleonHubsEnvelope` | User-added **Multi-Topic Sites** hostnames (max `64`) |
| `tmto:bookmarkFolderColors` | `BookmarkFolderColorsEnvelope` | Path-keyed `TabGroupColor` overrides for bookmark folders |
| `tmto:wave7State` | `Wave7StateEnvelope` | Subcategory persistence counters, dismissed splits, kept IDs, protected folder keys |

### 3.2 `chrome.storage.session` (10 Keys)

| Storage Key | Type / Shape | Contents |
| --- | --- | --- |
| `tmto:provenance` | `Record<string, ProvenanceEntry>` | Per-tab `assignedBy`, `assignedGroupKey`, and timestamp |
| `tmto:undoStack` | `UndoSnapshot[]` | 5-step Undo ring buffer |
| `tmto:mutationLock` | `MutationLock` | Batch mutation guard (`token`, `expiresAt`) |
| `tmto:activityLog` | `ActivityEntry[]` | Timestamped Side Panel log entries (max `60`) |
| `tmto:activeRun` | `ActiveRunState` | Running task kind, phase, and timing state |
| `tmto:virtualTree` | `VirtualTreeState` | Per-window categories, subgroups, tab assignments, and local `mobileGroups` |
| `tmto:looseTabWindow` | `{ windowId, expiresAt }` | Short-lived guard suppressing opener inheritance on `+` tabs |
| `tmto:dwellProvenance` | `DwellProvenanceState` | Active dwell timers, search epochs, co-dwell bonds, and drag locks |
| `tmto:wave7SessionId` | `string` | Unique session ID for split-persistence counting |
| `tmto:sessionBootId` | `string` | Unique boot ID distinguishing browser restarts from closed windows |

### 3.3 `chrome.storage.sync` & Forbidden Sync Keys

Sync storage holds four logical datasets, sharded automatically when needed:

- **Taxonomy:** `tmto:sync:taxonomy` when UTF-8 payload is `<= 7,600 B`; otherwise `tmto:sync:taxonomy:meta` plus `tmto:sync:taxonomy:c0..cN`.
- **Per-Device Live Tabs:** `tmto:sync:dev:<deviceId>:meta` plus `tmto:sync:dev:<deviceId>:c0..cN`.
- **Domain & Scoped Rules:** `tmto:sync:rules:meta` plus `tmto:sync:rules:c0..c2` (maximum 3 shards).
- **Bookmark Folder Colors:** `tmto:sync:folderColors`.

The sync writer refuses any payload containing keys in `FORBIDDEN_SYNC_KEYS`:
`geminiApiKey`, `geminiModel`, `modelCache`, `tabId`, `windowId`, `groupId`, `bookmarkFolderId`.

---

## 4. Sync Budget & Alarm Limits

All `chrome.storage.sync` writers enforce Chrome's hard quota and item ceilings and debounce bursts through MV3 alarms.

| Constant / Alarm | Value | Purpose |
| --- | --- | --- |
| `SYNC_QUOTA_BYTES` | `102,400 B` | Total `chrome.storage.sync` quota ceiling |
| `SYNC_ITEM_MAX_BYTES` | `8,192 B` | Hard per-key Chrome sync limit |
| `SYNC_CHUNK_SAFE_BYTES` | `7,600 B` | Target UTF-8 byte ceiling per sharded chunk |
| `SYNC_DEBOUNCE_MINUTES` | `0.5` (`30 s`) | Debounce delay for sync alarms |
| `SYNC_DEVICE_MAX_TABS` | `80` | Maximum live tabs exported per device snapshot |
| `SYNC_TITLE_MAX_LEN` | `80` | Maximum characters per synced tab or subgroup title |
| `SYNC_URL_MAX_LEN` | `300` | Maximum characters per sanitized synced URL |
| `DOMAIN_RULES_MAX` | `350` | Shared cap across 5-tuple host and 7-tuple scoped rules |
| `DOMAIN_RULES_MAX_SHARDS` | `3` | Maximum `tmto:sync:rules:c0..c2` shards |
| `BOOKMARK_FOLDER_COLORS_MAX` | `128` | Maximum persisted folder color overrides |
| `ALARM_NAMES.syncFlush` | `tmto:syncFlush` | Debounced alarm flushing taxonomy and device tab snapshots |
| `ALARM_NAMES.rulesSyncFlush` | `tmto:rulesSyncFlush` | Debounced alarm flushing sharded rule tuples |

---

## 5. 5-Step Undo Ring

`tmto:undoStack` retains up to `UNDO_STACK_MAX = 5` `UndoSnapshot` entries in `chrome.storage.session`. Each `UndoSnapshot` captures `kind`, optional `label`, `createdAt`, `tabs` (`UndoTabRecord[]`), `previousProvenance`, and operation-specific fields (`previousVirtualTree`, `closedTabs`, `createdBookmarkFolderIds`, `createdBookmarkTitle`, `previousCategoryOrder`, `openedTabIds`, `restoredBundleBackup`, `bookmarkUndo`, `mobileUndo`).

| `UndoSnapshotKind` | Triggering Operation | Restored State |
| --- | --- | --- |
| `wave1-group` | Legacy native strip grouping | Native tab group membership and strip order |
| `wave2-organize` | Virtual tree organize pass | Previous virtual tree, provenance, and tab indices |
| `wave2-split` | Category subgroup split | Pre-split virtual tree and subgroup structure |
| `wave2-dissolve` | Subgroup dissolve action | Dissolved subgroup and member tab assignments |
| `wave2-close-tab` | Single tab close | Reopens closed tab at original index and subgroup |
| `wave2-close-group` | Category or subgroup close | Reopens all closed tabs with subgroup metadata |
| `wave2-save-close` | Save and close group | Reopens closed tabs and removes created bookmark folder |
| `wave2-move` | Tab drag, category move, or reorder | Restores previous virtual assignment or category order |
| `wave4-split` | One-pass combined intent split | Reverts split assignments and created subgroups |
| `wave4-open-bookmarks` | Open bookmarks or bundle | Closes opened tabs and restores cleared bundle if applicable |
| `wave5-bookmark-edit` | Bookmark CRUD, slice, or reorg | Restores bookmark positions, folders, and backup state |
| `wave7-mobile-push` | **Sync to Mobile (Chrome Group)** | Ungroups created Chrome tab group via `mobileUndo` |
| `wave7-mobile-dissolve` | **Mobile ×** dissolve | Recreates dissolved Chrome tab group via `mobileUndo` |

---

## 6. Multi-Topic Sites, Provenance & Graduation Contracts

### 6.1 Multi-Topic Sites & Scoped Rules

**Multi-Topic Sites** prevent broad host-level rules from collapsing unrelated tasks on multi-project platforms.

- **11 Built-In Hosts:** `drive.google.com` (`drive`), `docs.google.com` (`drive`), `sheets.google.com` (`drive`), `slides.google.com` (`drive`), `github.com` (`code`), `gitlab.com` (`code`), `youtube.com` (`media`), `reddit.com` (`forum`), `notion.so` (`notes`), `wikipedia.org` (`wiki`), `amazon.com` (`shopping`).
- **Aliases & Subdomains:** `old.reddit.com` and `new.reddit.com` normalize to `reddit.com`; `m.youtube.com` and `music.youtube.com` normalize to `youtube.com`; `*.wikipedia.org` maps to `wikipedia.org`; regional `amazon.*` domains classify as `shopping`.
- **Dynamic `lan_port` & Custom Hubs:** `localhost`, loopback (`127.0.0.1`, `::1`), RFC 1918 private IPs, and `.lan`, `.local`, `.home.arpa`, or `.internal` hosts with non-default ports classify as `lan_port`. Users may add up to `CUSTOM_HUBS_MAX = 64` `custom` hosts.
- **Candidate Order & Matching Precedence:** Scoped candidate extraction evaluates `['h', 'p', 't', 'r']` (host:port, owner/repo or `r/subreddit` path, normalized title entity token, and resource ID). Rule matching precedence ranks `r: 4 > h: 3 > p: 2 > t: 1`.

### 6.2 Quarantine, Provenance & 4-Tier Precedence

- **Neutral Launchpads:** 14 webmail and chat hosts (`mail.google.com`, `outlook.live.com`, `outlook.office.com`, `outlook.office365.com`, `proton.me`, `mail.proton.me`, `fastmail.com`, `app.fastmail.com`, `chat.google.com`, `slack.com`, `app.slack.com`, `discord.com`, `teams.microsoft.com`, `teams.live.com`) never create cross-tab intent bonds or inherit tether targets.
- **Auth Sinks:** 7 identity hosts (`accounts.google.com`, `login.microsoftonline.com`, `auth0.com`, `okta.com`, `id.atlassian.com`, `appleid.apple.com`, `auth.wikimedia.org`) plus `/oauth`, `/sso`, `/saml`, `/signin`, `/oidc`, `/login/callback`, and `/auth/callback` paths never overwrite tab provenance or search epochs.
- **4-Tier Classification Precedence:** Local classification evaluates `(1)` session manual drag lock, `(2)` scoped rule, `(3)` active cross-domain intent tether (inheriting non-launchpad Tier 1/2 peers), and `(4)` broad host rule on standalone cold tabs.

```mermaid
flowchart LR
  T["Eligible Tab"] --> T1{"Tier 1: Session Drag Lock"}
  T1 -- "Match" --> P1["Pin to User Category"]
  T1 -- "Miss" --> T2{"Tier 2: Scoped Rule (r > h > p > t)"}
  T2 -- "Match" --> P2["Assign Scoped Rule Category"]
  T2 -- "Miss" --> T3{"Tier 3: Active Tether Peer"}
  T3 -- "Non-Launchpad Peer" --> P3["Inherit Peer Category"]
  T3 -- "Cold Tab" --> T4{"Tier 4: Host Domain Rule"}
  T4 -- "Match" --> P4["Assign Host Category"]
  T4 -- "Miss" --> AI["Send Redacted Signal to AI / Local Fallback"]
```

| Constant | Value | Purpose |
| --- | --- | --- |
| `DWELL_MS` | `1500` (`1.5 s`) | Minimum active focus time before qualifying dwell provenance |
| `CO_DWELL_WINDOW_MS` | `600,000` (`10 min`) | Rolling window for detecting alternating co-dwell tab pairs |
| `CO_DWELL_MAX_SWITCHES` | `24` | Maximum recent switch samples retained per window |
| `PROVENANCE_MAX_TABS` | `250` | Maximum live tab provenance records in `tmto:dwellProvenance` |
| `PROVENANCE_MAX_BONDS` | `64` | Maximum co-dwell bonds retained in session provenance |
| `DRAG_GRADUATION_THRESHOLD` | `3` | Repeated manual drags before prompting rule graduation |
| `CORRECTION_LEDGER_MAX` | `100` | Maximum entries retained in `tmto:correctionLedger` |
| `GRADUATIONS_MAX` | `200` | Maximum tracked graduation signatures |

---

## 7. Gemini 4 Helium AI Contracts & Redaction

### 7.1 Endpoint, Thinking Level & Retry Policy

- **Default Model:** `gemini-4-helium` (`DEFAULT_GEMINI_MODEL`), sorted fastest-first (`Helium`, `Hydrogen`, `Carbon`, `Neon`; deprecated `gemini-4-argon` and non-Gemini-4 models excluded).
- **Endpoints:** `GET /v1beta/models?pageSize=1000` (paginated model discovery) and `POST /v1beta/models/{modelId}:generateContent` under `https://generativelanguage.googleapis.com/v1beta`.
- **Auth & Timeout:** Sends `x-goog-api-key` header (never in URL query parameters) with a hard `GEMINI_TIMEOUT_MS = 25,000` `AbortController` deadline.
- **Thinking Config:** Uses `thinkingConfig: { thinkingLevel: 'MINIMAL', includeThoughts: false }` for Helium models and `'LOW'` for non-Helium Gemini 4 models; strips any `thought: true` response parts.
- **HTTP 400 Retry:** Runs at most 3 attempts within the 25-second deadline: downgrades `MINIMAL` to `LOW` if thinking config is rejected, and drops `responseJsonSchema` (embedding the schema text in `systemInstruction`) if structured schema enforcement is rejected. Auth (`401`, `403`), quota (`429`), timeout, and network errors fail without retry.
- **Output Caps:** `MAX_GROUPS_TOTAL = 20`, `MAX_SPLIT_GROUPS = 8`, `MAX_COMBINED_GROUPS = 20`, `MAX_INTENTS_PER_CATEGORY = 8`, and `INTENT_SPLIT_MIN_TABS = 4` (automatic local intent clustering requires `max(INTENT_SPLIT_MIN_TABS, minSubgroupItems)`; the manual **Split into Intents** context menu appears on categories with `>= 3` tabs).

### 7.2 JSON Output Schemas

`COMPACT_GROUP_PLAN_SCHEMA` (group mode, 0-based tab indices):

```json
{
  "type": "object",
  "properties": {
    "groups": {
      "type": "array",
      "minItems": 1,
      "maxItems": 20,
      "items": {
        "type": "object",
        "properties": {
          "target": { "type": "string" },
          "tabs": { "type": "array", "minItems": 1, "items": { "type": "integer", "minimum": 0 } }
        },
        "required": ["target", "tabs"],
        "additionalProperties": false
      }
    }
  },
  "required": ["groups"],
  "additionalProperties": false
}
```

`GROUPING_PLAN_SCHEMA` (split mode, 0-based tab indices):

```json
{
  "type": "object",
  "properties": {
    "groups": {
      "type": "array",
      "minItems": 1,
      "maxItems": 20,
      "items": {
        "type": "object",
        "properties": {
          "categoryKey": { "type": "string" },
          "title": { "type": "string" },
          "isStandingBase": { "type": "boolean" },
          "purposeNote": { "type": "string" },
          "tabIndices": { "type": "array", "minItems": 1, "items": { "type": "integer", "minimum": 0 } }
        },
        "required": ["categoryKey", "title", "isStandingBase", "purposeNote", "tabIndices"],
        "additionalProperties": false
      }
    }
  },
  "required": ["groups"],
  "additionalProperties": false
}
```

`COMBINED_GROUP_AND_SPLIT_SCHEMA` (one-pass combined grouping and splitting, 1-based tab indices):

```json
{
  "type": "object",
  "properties": {
    "groups": {
      "type": "array",
      "minItems": 1,
      "maxItems": 20,
      "items": {
        "type": "object",
        "properties": {
          "target": { "type": "string" },
          "tabs": { "type": "array", "items": { "type": "integer", "minimum": 1 } },
          "intents": {
            "type": "array",
            "maxItems": 8,
            "items": {
              "type": "object",
              "properties": {
                "label": { "type": "string" },
                "tabs": { "type": "array", "minItems": 1, "items": { "type": "integer", "minimum": 1 } }
              },
              "required": ["label", "tabs"],
              "additionalProperties": false
            }
          }
        },
        "required": ["target", "tabs", "intents"],
        "additionalProperties": false
      }
    }
  },
  "required": ["groups"],
  "additionalProperties": false
}
```

`buildReorgJsonSchema` (bookmark reorganization, dynamically unrolled up to `maxDepth` `1`, `2`, or `3`; `subfolders` omitted at leaf depth and in `category` mode or `maxDepth === 1`):

```json
{
  "type": "object",
  "properties": {
    "folders": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "title": { "type": "string" },
          "originalTitle": { "type": "string" },
          "categoryKey": { "type": ["string", "null"] },
          "isPurposeSubfolder": { "type": "boolean" },
          "bookmarkIds": { "type": "array", "items": { "type": "string" } },
          "subfolders": { "type": "array", "items": { "type": "object", "description": "Unrolled folder object down to maxDepth" } }
        },
        "required": ["title", "bookmarkIds"],
        "additionalProperties": false
      }
    }
  },
  "required": ["folders"],
  "additionalProperties": false
}
```

### 7.3 URL, Title & API-Key Redaction Rules

- **Query & Hash Stripping:** Strips URL userinfo (`username:password@`) and removes all 28 keys in `SENSITIVE_QUERY_PARAMS` and `SENSITIVE_HASH_KEYS` (`access_token`, `id_token`, `token`, `code`, `api_key`, `apikey`, `key`, `api-key`, `x-api-key`, `x-goog-api-key`, `sig`, `signature`, `session`, `session_id`, `sessionid`, `auth`, `authorization`, `jwt`, `secret`, `password`, `passwd`, `oauth_token`, `refresh_token`, `client_secret`, `x-amz-signature`, `x-amz-security-token`, `x-goog-signature`, `x-goog-credential`). Sync and window persistence also strip `email`, `e`, `state`, and `nonce`.
- **Path Segment Scrubbing:** Limits `pathStem` to `MAX_PATH_SEGMENTS = 4` and `MAX_PATH_STEM_LEN = 80`. Replaces `AIza...` keys, `eyJ...` JWTs, emails, UUIDs, 8+ hex IDs, 4+ digit numeric IDs, and opaque mixed-alphanumeric or base64url tokens with `redacted`.
- **Title & Error Scrubbing:** Caps tab titles at `TAB_TITLE_MAX_LEN = 160` and bookmark titles at `TITLE_MAX_LEN = 80`. Scrubs `AIza...` keys (including URL-encoded and JSON-escaped variants), JWTs, and emails from titles and API error text.

---

## 8. Bookmarks, Toolbar Root Retention & Performance Invariants

### 8.1 Bookmark Roots & Toolbar Retention Scoring

- **Managed Roots:** `TMTO Saved` holds category bookmark bundles (`BOOKMARK_REORG_PURPOSE_MIN = 3` links required for Level-2 purpose subfolders). `TMTO Backups` retains at most `BOOKMARK_BACKUPS_MAX = 2` rolling backups and stays hidden from the UI tree and AI reorganization.
- **Open Safety Cap:** Opening a bookmark folder caps live tab creation at `BOOKMARK_FOLDER_OPEN_MAX = 40`.
- **UI Interaction Terms:** Side Panel interactions support **Drop into** category/subgroup targets, **Move to category** actions, **500 ms spring-loaded** auto-expand (`SPRING_EXPAND_DELAY_MS = 500`) on collapsed headers, and **Chrome-aligned right-click context menus**.
- **Toolbar Root Retention (`RETAIN_SCORE_THRESHOLD = 0.5`):** Direct Bookmarks Bar leaves scoring `>= 0.5` are marked **Kept on Toolbar Root** (`retain_at_root`); items scoring `< 0.5` are filed into categories (`file_into_category`).

| Signal Condition | Score Delta | Rationale |
| --- | --- | --- |
| `hasFollowingFolder === true` | `+3.0` | Interleaved before a toolbar folder |
| `rootIndex <= 2` | `+2.0` | First three front-pinned toolbar slots |
| `rootIndex <= 5` and not trailing | `+1.0` | Front toolbar cluster |
| `isAppOrPortal` (shallow path, LAN/IP, or mail/chat/monitor host) | `+2.0` | Daily web application or status portal |
| `isConciseTitle` (`1..28` chars) | `+1.5` | Short quick-launch label |
| `isPinnedTab === true` | `+2.0` | Matches an actively pinned tab |
| `isTrailing` (after last folder or `rootIndex > 10`) | `-3.5` | Trailing overflow tail |
| `rootIndex > 10` and no following folder | `-1.0` | Deep toolbar tail |
| `isDeepProductOrArticle` (`dp`, `wiki`, SKU param, or `>= 3` path/query parts) | `-2.5` | Saved article or product page |
| `title.length > 35` | `-2.0` | Long page title |
| `title.length > 55` | `-0.5` | Extra penalty for very long titles |

### 8.2 Module, Timing & Rehydration Invariants

| Invariant / Constant | Value | Enforcement Scope |
| --- | --- | --- |
| Source module size target / ceiling | `<= 500` lines / `650` lines | Keeps TypeScript modules focused and reviewable |
| Function size target | `<= 100` lines | Enforces single-purpose helpers |
| `SPRING_EXPAND_DELAY_MS` | `500` ms | **500 ms spring-loaded** hover delay on collapsed drag targets |
| `MUTATION_LOCK_TTL_MS` | `30,000` ms | Prevents listener feedback loops during batch tab moves |
| `ACTIVITY_LOG_MAX` | `60` entries | Caps `tmto:activityLog` in `chrome.storage.session` |
| `LOOSE_TAB_GUARD_TTL_MS` | `4,000` ms | Window for suppressing opener inheritance on `+` tabs |
| `WINDOW_FINGERPRINTS_ACTIVE_MAX` | `12` windows | Maximum tracked active window fingerprints |
| `CLOSED_WINDOWS_MAX` | `3` snapshots | Maximum retained recently closed window snapshots |
| `WINDOW_REHYDRATE_OVERLAP_MIN` | `0.6` (`60%`) | Minimum URL overlap to rehydrate a restored window |
| `STATUS_COMPLETE_HOLD_MS` | `5,000` ms | Duration the completed status footer remains visible |
| `GROUP_TITLE_MIN_LEN` / `GROUP_TITLE_MAX_LEN` | `2` / `36` chars | Validated bounds for group and subgroup titles |
| `PURPOSE_NOTE_MAX_LEN` | `120` chars | Maximum length for AI-generated purpose notes |

> **Internal Identifier Note:** Legacy identifiers such as `tmto:chameleonHubs`, `tmto:wave7State`, `tmto:wave7SessionId`, and `wave1-group` appear strictly as verbatim code literals inside backticks for storage and snapshot compatibility.

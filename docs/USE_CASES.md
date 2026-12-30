# TMTO Use Cases

Too Many Tabs Open (TMTO) organizes active tabs, saved sessions, and long-term bookmarks inside Chrome's native side panel without vendor accounts or native strip clutter.

---

## 1. Multi-Machine Engineer

An engineer splits time between a multi-monitor desktop workstation and a travel laptop while running local services and documentation tabs.

- **Instant restart recovery:** Reopening Chrome after a reboot triggers `0 ms` window restart rehydration against stored fingerprints, restoring categories as soon as `60%` or more URLs match.
- **Cross-machine cherry-picking:** From the laptop, the engineer expands **Other Windows and Devices** to pull an active `docs.example` specification or troubleshooting tab from the workstation without overwriting remote windows.
- **Port-aware local routing:** Local services share one hostname across ports, so a `Host:port` scoped rule keeps `intranet.internal:8080` in **Productivity** while sending another port elsewhere.
- **Internal safety net:** Adding `*.internal` under **Protected Tabs** guarantees critical admin panels stay untouched during any cleanup or close action.

---

## 2. Comparison Shopper Across Multi-Topic Sites

A shopper compares unrelated purchases—such as camera gear and desk monitors—across shared marketplaces, video reviews, and forum threads.

- **Intent splitting instead of one bucket:** Running `Organize + Intents` separates `shop.example`, YouTube, and Reddit tabs by active purchase intent under **Shopping** rather than dumping every product into one flat group.
- **Multi-Topic Sites protection:** Built-in platforms like `amazon.com`, `youtube.com`, and `reddit.com` carry the `Multi-topic` badge so broad host-wide pinning never pulls unrelated videos or threads into **Shopping**.
- **Scoped rule graduation:** Dragging three tabs for the same item or subreddit into **Shopping** triggers the graduation banner with `Save Scoped` (`Title token` or `Path / repo`), `All <hub>`, and `Not now`.
- **Clean wrap-up:** Once an order ships, clicking `Save and close group` archives the remaining links to `TMTO Saved` and frees browser memory.

---

## 3. Long-Term Bookmark Curator

A curator inherits years of unsorted links spread across **Bookmarks Toolbar** and **Other Bookmarks** without wanting a destructive one-click rewrite.

- **Toolbar quick launchers stay put:** During a **Reorganize** preview, **Kept on Toolbar Root** retains frequent launchers at the bar root while offering `File` and `Keep on bar` buttons for per-item overrides.
- **Curated folders stay locked:** Right-clicking an active project folder and enabling **Protect from Reorganize** prevents any automated pass from altering its contents or **Folder color**.
- **Dry-run review and rollback:** Every **Reorganize** run presents a full proposal with **Accept · Tweak · Reject** controls, and accepted changes first write a rolling snapshot (up to 2 backups) inside `TMTO Backups`.
- **Bookmarks-only reference vaults:** Custom archival categories such as `Manuals` or `Taxes` toggle `Bookmarks` on and `Tabs` off so deep 3-level bookmark vaults never crowd Live Tabs.

---

## 4. Desktop-to-Phone Handoff

A traveler plans an itinerary at a desk and wants only that trip's tabs available on Chrome for Android or iOS on the way out the door.

1. Right-click the **Travel** category or trip subgroup header and select **Sync to Mobile (Chrome Group)**.
2. TMTO wraps those non-protected tabs in a collapsed native Chrome Tab Group so Chrome Sync pushes them to the phone.
3. Back at the desk, click the **`Mobile ×`** pill (**Ungroup from Chrome & Mobile**) while the group remains open.
4. TMTO dissolves the native Chrome Tab Group immediately, keeping the tabs organized in the side panel with zero zombie chips left on the strip or bookmarks bar.

---

## 5. Default Category Boundaries

TMTO ships with nine default categories, each tuned with explicit inclusion criteria and negative routing boundaries.

| Category | Color | Default Scope | Covers | Keeps Out |
| --- | --- | --- | --- | --- |
| **Productivity** | Blue | Tabs + Bookmarks | Docs, sheets, slides, cloud drives, notes, AI tools, dev consoles | Email inboxes, social feeds, store checkouts |
| **Inbox** | Cyan | `Tabs only` | Email, calendars, team chat, calls, direct-message portals | Social feeds, public forums, discussion threads |
| **Social** | Pink | Tabs + Bookmarks | Social feeds, posts, comments, community forums, Reddit, discussions | Email inboxes, direct-message portals |
| **Shopping** | Orange | Tabs + Bookmarks | Store listings, marketplaces, price checks, carts, buyer reviews, orders | — |
| **Finance** | Green | Tabs + Bookmarks | Banking, budgets, bills, taxes, insurance, healthcare and government portals | — |
| **Research** | Purple | Tabs + Bookmarks | Long-form articles, wikis, tutorials, reference guides, recipes, how-tos | Breaking news, daily headlines, weather forecasts, traffic alerts |
| **News** | Grey | Tabs + Bookmarks | Breaking and daily news digests, weather radar, transit alerts, daily scores | Technical docs, how-to tutorials, reference manuals, discussion forums |
| **Entertainment** | Red | Tabs + Bookmarks | Streaming video, music, podcasts, gaming, live sports | — |
| **Travel** | Yellow | Tabs + Bookmarks | Maps, flights, hotels, transit, restaurants, event tickets, outings | — |

---

## 6. Protected-Tab Guarantees

TMTO skips protected tabs and system folders before executing moves, grouping, mobile sync, or close actions.

- **Pinned tabs (`Ignore pinned`):** Browser-pinned tabs stay anchored on the left of Chrome's tab strip and never move or close during batch actions.
- **Audible and call tabs (`Ignore audible`):** Tabs playing audio or hosting active calls remain undisturbed across organization and group-close commands.
- **Protected domains:** Configured patterns (such as `*.internal` or `intranet.internal`) stay exempt from automated grouping, closing, and rule pinning.
- **Protected bookmark roots and links:** `TMTO Saved`, `TMTO Backups`, folders marked **Protect from Reorganize**, and `javascript:` bookmarklets are excluded from **Reorganize** mutations.

---

## 7. Where TMTO Fits

| Tool Category | Strength | Limitation vs. TMTO |
| --- | --- | --- |
| **Native Chrome Tab Groups** | Built-in strip colors and Chrome Sync | Flat single-level strip hides titles and leaves persistent saved-group chips behind. |
| **Cloud Tab-Workspace SaaS** | Rich web cards and team sharing | Requires vendor accounts, monthly subscriptions, and remote cloud storage of your browsing. |
| **Flat List Managers** | Quick URL dumps into one list | Discards category structure, intent subgroups, and live cross-window cherry-picking. |
| **TMTO** | Local `0 ms` rules, nested subgroups, optional AI, native Chrome Sync | Runs directly in Chrome's side panel with local storage, scoped rules, and **Chrome-aligned right-click context menus**. |

/**
 * Wave 7 onboarding discovery and taxonomy merge engine.
 */
import { BOOKMARK_BACKUPS_ROOT_NAME, BOOKMARK_SAVED_ROOT_NAME, TAB_GROUP_COLORS, WAVE7_HIERARCHY } from '../config/constants';
import type { CategoryEntry, TabGroupColor, TaxonomyEnvelope } from '../models/types';
import type {
  OnboardingApplySelection, OnboardingHistoryDomainCount, OnboardingProposedCategory,
  OnboardingProposedRule, OnboardingScanResult, OnboardingSource, SubcategoryPersistenceEntry, Wave7AppliedCounts,
} from '../models/wave7Types';
import { getRegistrableDomain, normalizeHostname } from '../utils/urlUtils';
import { evaluateCategorySplits, type SplitCategoryCandidate, type SplitSliceCandidate } from './categorySplitAdvisor';
import { classifyChameleonHub, isAuthSink, isNeutralLaunchpad } from './chameleonHubs';
import { inferSubgroupLens } from './hierarchyPolicy';
import { isBookmarkCategoryEnabled, isTabCategoryEnabled, nextUnusedTabGroupColor, resolveCategoryKeyAlias, slugifyCategoryKey } from '../storage/taxonomyMigration';

/** Optional Chrome API adapter for deterministic unit testing of onboarding scans. */
export interface OnboardingBrowserApi {
  getBookmarkTree?: () => Promise<chrome.bookmarks.BookmarkTreeNode[]>; queryTabs?: () => Promise<chrome.tabs.Tab[]>;
  queryTabGroups?: () => Promise<chrome.tabGroups.TabGroup[]>; requestHistoryPermission?: () => Promise<boolean>;
  removeHistoryPermission?: () => Promise<boolean>;
  searchHistory?: (q: { text: string; startTime: number; maxResults: number }) => Promise<Array<{ url?: string; visitCount?: number }>>;
}
/** Input payload for pure browser onboarding analysis. */
export interface AnalyzeBrowserOnboardingInput {
  taxonomy: TaxonomyEnvelope; existingDomains?: ReadonlySet<string>; bookmarkTree?: chrome.bookmarks.BookmarkTreeNode[];
  openTabs?: chrome.tabs.Tab[]; tabGroups?: chrome.tabGroups.TabGroup[]; historyCounts?: OnboardingHistoryDomainCount[];
  historyScanned?: boolean; historyRevoked?: boolean; persistenceBySliceKey?: Record<string, SubcategoryPersistenceEntry>; customHubs?: string[];
}
/** Options controlling live browser onboarding scan execution. */
export interface RunOnboardingScanOptions {
  includeHistory?: boolean; api?: OnboardingBrowserApi; existingDomains?: ReadonlySet<string>;
  persistenceBySliceKey?: Record<string, SubcategoryPersistenceEntry>; customHubs?: string[];
}
/** Pure merge output combining updated taxonomy and applied summary counts. */
export interface MergeOnboardingSelectionResult { taxonomy: TaxonomyEnvelope; applied: Wave7AppliedCounts; }

const DURABLE_FOLDERS = new Set(['archives', 'archive', 'manuals', 'manual', 'taxes', 'tax', 'receipts', 'reference', 'books', 'recipes', 'legal', 'medical', 'warranty', 'guides']);
const TMTO_SUBTREES = new Set([BOOKMARK_SAVED_ROOT_NAME.toLowerCase(), BOOKMARK_BACKUPS_ROOT_NAME.toLowerCase()]);
const SKIPPED_ROOTS = new Set(['', 'bookmarks bar', 'other bookmarks', 'mobile bookmarks', ...TMTO_SUBTREES]);
const DOMAIN_HINTS: Readonly<Record<string, string>> = {
  'github.com': 'productivity', 'gitlab.com': 'productivity', 'linear.app': 'productivity', 'figma.com': 'productivity', 'notion.so': 'productivity',
  'docs.google.com': 'productivity', 'drive.google.com': 'productivity', 'sheets.google.com': 'productivity', 'slides.google.com': 'productivity',
  'mail.google.com': 'inbox', 'calendar.google.com': 'inbox', 'slack.com': 'inbox', 'discord.com': 'inbox', 'reddit.com': 'social', 'x.com': 'social',
  'news.ycombinator.com': 'social', 'amazon.com': 'shopping', 'ebay.com': 'shopping', 'target.com': 'shopping', 'chase.com': 'finance', 'irs.gov': 'finance',
  'fidelity.com': 'finance', 'wikipedia.org': 'research', 'stackoverflow.com': 'research', 'developer.mozilla.org': 'research',
  'youtube.com': 'entertainment', 'netflix.com': 'entertainment', 'spotify.com': 'entertainment', 'airbnb.com': 'travel', 'booking.com': 'travel',
};
const VALID_COLORS = new Set<TabGroupColor>(TAB_GROUP_COLORS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
let historyScanInFlight = false;
const isLoopback = (h: string): boolean => h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0';
const addCount = <K>(map: Map<K, number>, key: K, delta = 1): void => { map.set(key, (map.get(key) ?? 0) + delta); };
const topDomains = (m: Map<string, number>): string[] => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([d]) => d);

function isValidLanAdmin(host: string): boolean {
  if (host.endsWith('.lan') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return true;
  const nums = host.split('.').map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.length !== 4 || nums.some((n) => n < 0 || n > 255)) return false;
  const [a = -1, b = -1] = nums;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function extractCandidateDomain(rawUrlOrDomain: string | undefined, customHubs?: string[]): string | null {
  const trimmed = rawUrlOrDomain?.trim();
  if (!trimmed) return null;
  let host = ''; let port = '';
  if (trimmed.includes('://')) {
    let parsed: URL;
    try { parsed = new URL(trimmed); } catch { return null; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    host = normalizeHostname(parsed.hostname);
    port = parsed.port && parsed.port !== '80' && parsed.port !== '443' ? parsed.port : '';
  } else {
    const hostPart = trimmed.split(/[/?#\\]/, 1)[0] ?? '';
    if (!hostPart || hostPart.includes('@')) return null;
    host = normalizeHostname(hostPart);
  }
  if (!host || isLoopback(host)) return null;
  if (isValidLanAdmin(host) && !port) return host;
  const hub = classifyChameleonHub(trimmed, customHubs);
  if (hub && !isLoopback(hub.hubHost.split(':')[0] ?? '')) return hub.hubHost;
  const reg = getRegistrableDomain(host);
  return reg && !isLoopback(reg) ? reg : null;
}

/** Requests temporary `history` permission inside user gesture, counts domains, and revokes in `finally`. */
export async function scanHistoryDomainsWithTempPermission(api?: OnboardingBrowserApi, days = 30): Promise<{ counts: OnboardingHistoryDomainCount[]; granted: boolean; revoked: boolean; error?: string }> {
  if (historyScanInFlight) {
    return { counts: [], granted: false, revoked: false, error: 'A history scan is already in progress.' };
  }
  historyScanInFlight = true;
  const reqFn = api?.requestHistoryPermission ?? (() => (typeof chrome !== 'undefined' && chrome.permissions?.request ? chrome.permissions.request({ permissions: ['history'] }) : Promise.resolve(false)));
  const remFn = api?.removeHistoryPermission ?? (() => (typeof chrome !== 'undefined' && chrome.permissions?.remove ? chrome.permissions.remove({ permissions: ['history'] }) : Promise.resolve(false)));
  const searchFn = api?.searchHistory ?? ((q) => (typeof chrome !== 'undefined' && chrome.history?.search ? chrome.history.search(q) : Promise.resolve([])));
  let granted = false; let revoked = false; let counts: OnboardingHistoryDomainCount[] = []; let error: string | undefined;
  try {
    granted = Boolean(await reqFn());
    if (granted) {
      const startTime = Date.now() - (Number.isFinite(days) && days > 0 ? days : 30) * 86_400_000;
      const totals = new Map<string, number>();
      for (const e of await searchFn({ text: '', startTime, maxResults: 5000 })) {
        const domain = extractCandidateDomain(e.url);
        if (domain) addCount(totals, domain, typeof e.visitCount === 'number' && e.visitCount > 0 ? Math.round(e.visitCount) : 1);
      }
      counts = [...totals.entries()].map(([domain, visitCount]) => ({ domain, visitCount })).sort((a, b) => b.visitCount - a.visitCount || a.domain.localeCompare(b.domain)).slice(0, 40);
    }
  } catch (err) { error = err instanceof Error ? err.message : String(err); }
  finally {
    if (granted) { try { revoked = Boolean(await remFn()); } catch { revoked = false; } }
    historyScanInFlight = false;
  }
  return error !== undefined ? { counts, granted, revoked, error } : { counts, granted, revoked };
}
type DomainHint = { label: string; key: string; count: number };
type FolderDraft = { title: string; isDurable: boolean; itemCount: number; domains: Map<string, number>; existingMatch?: CategoryEntry };
type Lookup = { byKey: Map<string, CategoryEntry>; byLabel: Map<string, CategoryEntry>; usedKeys: Set<string> };
type BmStats = { folderCount: number; bookmarkCount: number; domainCounts: Map<string, number>; domainHints: Map<string, DomainHint>; folderNames: Set<string>; folderDrafts: FolderDraft[]; parentSlices: Map<string, { totalCount: number; slices: Map<string, SplitSliceCandidate> }>; };
function buildLookup(categories: readonly CategoryEntry[]): Lookup {
  const byKey = new Map<string, CategoryEntry>(); const byLabel = new Map<string, CategoryEntry>(); const usedKeys = new Set<string>();
  for (const cat of categories) {
    const resolved = resolveCategoryKeyAlias(cat.categoryKey);
    byKey.set(cat.categoryKey.toLowerCase(), cat); byKey.set(resolved, cat);
    byLabel.set(cat.label.trim().toLowerCase(), cat); usedKeys.add(cat.categoryKey); usedKeys.add(resolved);
  }
  return { byKey, byLabel, usedKeys };
}

function findCat(title: string, lookup: Lookup): CategoryEntry | undefined {
  const norm = title.trim().toLowerCase();
  if (!norm) return undefined;
  const byLabel = lookup.byLabel.get(norm);
  if (byLabel) return byLabel;
  const slug = norm.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? (lookup.byKey.get(resolveCategoryKeyAlias(slug)) ?? lookup.byKey.get(slug)) : undefined;
}

function scanBookmarkNode(
  node: chrome.bookmarks.BookmarkTreeNode, parentCat: CategoryEntry | undefined, directParentCat: CategoryEntry | undefined,
  lookup: Lookup, customHubs: string[] | undefined, stats: BmStats,
): { domains: Map<string, number>; bookmarkIds: string[]; count: number } {
  const localDomains = new Map<string, number>(); const localIds: string[] = [];
  if (node.url) {
    stats.bookmarkCount += 1; localIds.push(node.id);
    const domain = extractCandidateDomain(node.url, customHubs);
    if (domain) { addCount(stats.domainCounts, domain); addCount(localDomains, domain); }
    return { domains: localDomains, bookmarkIds: localIds, count: 1 };
  }
  const title = node.title.trim(); const norm = title.toLowerCase();
  if (TMTO_SUBTREES.has(norm)) return { domains: localDomains, bookmarkIds: localIds, count: 0 };
  const isRoot = SKIPPED_ROOTS.has(norm);
  const matchedCat = !isRoot ? findCat(title, lookup) : undefined;
  if (!isRoot) { stats.folderCount += 1; stats.folderNames.add(title); }
  let localCount = 0;
  for (const child of node.children ?? []) {
    const sub = scanBookmarkNode(child, matchedCat ?? parentCat, matchedCat, lookup, customHubs, stats);
    localCount += sub.count; localIds.push(...sub.bookmarkIds);
    for (const [d, c] of sub.domains) addCount(localDomains, d, c);
  }
  if (!isRoot && localCount > 0) {
    const target = matchedCat ?? parentCat;
    const hint = { label: target?.label ?? title, key: target?.categoryKey ?? slugifyCategoryKey(title, new Set()) };
    for (const [d, c] of localDomains) { const prev = stats.domainHints.get(d); if (!prev || c > prev.count) stats.domainHints.set(d, { ...hint, count: c }); }
    if (matchedCat) {
      const entry = stats.parentSlices.get(matchedCat.categoryKey) ?? { totalCount: 0, slices: new Map() };
      entry.totalCount += localCount;
      stats.parentSlices.set(matchedCat.categoryKey, entry);
    } else if (directParentCat) {
      const entry = stats.parentSlices.get(directParentCat.categoryKey) ?? { totalCount: 0, slices: new Map() };
      const prevSl = entry.slices.get(title);
      const domains = [...new Set([...(prevSl?.domains ?? []), ...localDomains.keys()])];
      const bookmarkIds = [...(prevSl?.bookmarkIds ?? []), ...localIds];
      const itemCount = (prevSl?.itemCount ?? 0) + localCount;
      const lens = inferSubgroupLens({ surface: 'bookmarks', label: title, domains });
      entry.slices.set(title, { label: title, lens, itemCount, domains, bookmarkIds });
      stats.parentSlices.set(directParentCat.categoryKey, entry);
    }
    stats.folderDrafts.push({ title, isDurable: DURABLE_FOLDERS.has(norm), itemCount: localCount, domains: localDomains, existingMatch: matchedCat });
  }
  return { domains: localDomains, bookmarkIds: localIds, count: localCount };
}

const makeCat = (
  categoryKey: string, label: string, color: TabGroupColor, description: string,
  matchDomains: string[], appliesToTabs: boolean, appliesToBookmarks: boolean,
): CategoryEntry => ({
  categoryKey, label, enabled: appliesToTabs || appliesToBookmarks, description, excludeHints: [], color,
  bookmarkFolderPath: `Other Bookmarks/${BOOKMARK_SAVED_ROOT_NAME}/${label}`,
  matchDomains, keywords: [], lastActiveAt: null, appliesToTabs, appliesToBookmarks,
});

function proposeCategories(
  taxonomy: TaxonomyEnvelope, lookup: Lookup, folderDrafts: readonly FolderDraft[],
  tabGroups: readonly chrome.tabGroups.TabGroup[], groupDomains: Map<number, Map<string, number>>, groupCounts: Map<number, number>,
): OnboardingProposedCategory[] {
  const out: OnboardingProposedCategory[] = []; const seen = new Set<string>();
  const usedKeys = new Set(lookup.usedKeys); const colors = [...taxonomy.categories];
  let live = taxonomy.categories.filter(isTabCategoryEnabled).length;
  const takeLive = (): boolean => (live < WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP ? ((live += 1), true) : false);
  const addNew = (label: string, color: TabGroupColor, source: OnboardingSource, itemCount: number, domains: Map<string, number>, forceBmOnly: boolean, reason: string): void => {
    const key = slugifyCategoryKey(label, usedKeys); usedKeys.add(key); seen.add(label.trim().toLowerCase());
    const appliesToTabs = !forceBmOnly && takeLive();
    colors.push(makeCat(key, label, color, '', [], appliesToTabs, true));
    out.push({ key, label, color, appliesToTabs, appliesToBookmarks: true, reason, source, itemCount, sampleDomains: topDomains(domains) });
  };
  for (const g of tabGroups) {
    const title = g.title?.trim() ?? '';
    if (!title) continue;
    const color: TabGroupColor = VALID_COLORS.has(g.color) ? g.color : nextUnusedTabGroupColor(colors);
    const existing = findCat(title, lookup);
    const domains = groupDomains.get(g.id) ?? new Map<string, number>(); const count = groupCounts.get(g.id) ?? 0;
    if (existing) {
      if (existing.color !== color) out.push({ key: existing.categoryKey, label: existing.label, color, appliesToTabs: true, appliesToBookmarks: isBookmarkCategoryEnabled(existing), reason: `Adopt Chrome Tab Group color "${color}" for existing category "${existing.label}".`, source: 'tabGroups', itemCount: count, sampleDomains: topDomains(domains), adoptionOfExistingKey: existing.categoryKey });
      seen.add(title.toLowerCase()); continue;
    }
    if (seen.has(title.toLowerCase()) || taxonomy.categories.length + out.length >= WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES) continue;
    const willLive = live < WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP;
    addNew(title, color, 'tabGroups', count, domains, false, willLive ? `Matches your active Chrome Tab Group "${title}".` : `Bookmarks-only from Tab Group "${title}" because live tab groups are capped at ${WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP}.`);
  }
  for (const f of [...folderDrafts].sort((a, b) => b.itemCount - a.itemCount)) {
    const norm = f.title.trim().toLowerCase();
    if (seen.has(norm) || (f.isDurable ? f.itemCount < 2 : f.itemCount < 4)) continue;
    if (f.existingMatch) {
      if (!f.existingMatch.enabled || !isBookmarkCategoryEnabled(f.existingMatch)) out.push({ key: f.existingMatch.categoryKey, label: f.existingMatch.label, color: f.existingMatch.color, appliesToTabs: isTabCategoryEnabled(f.existingMatch), appliesToBookmarks: true, reason: `Enable bookmarks scope on "${f.existingMatch.label}" (${f.itemCount} bookmarks found).`, source: 'bookmarks', itemCount: f.itemCount, sampleDomains: topDomains(f.domains), adoptionOfExistingKey: f.existingMatch.categoryKey });
      continue;
    }
    if (taxonomy.categories.length + out.length >= WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES) break;
    const color = nextUnusedTabGroupColor(colors); const willLive = !f.isDurable && live < WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP;
    addNew(f.title, color, 'bookmarks', f.itemCount, f.domains, f.isDurable, f.isDurable ? `Durable reference folder (${f.itemCount} bookmarks) — kept bookmarks-only to keep live tabs quiet.` : willLive ? `Bookmark folder "${f.title}" has ${f.itemCount} bookmarks.` : `Bookmark folder "${f.title}" (${f.itemCount} bookmarks) — bookmarks-only to keep live tabs within the ${WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP}-category cap.`);
  }
  return out;
}

function buildStarterRules(
  taxonomy: TaxonomyEnvelope, lookup: Lookup, proposedCats: readonly OnboardingProposedCategory[],
  existingDomains: ReadonlySet<string>, bmStats: BmStats, tabCounts: Map<string, number>,
  tgHints: Map<string, DomainHint>, historyCounts: readonly OnboardingHistoryDomainCount[], customHubs?: string[],
): OnboardingProposedRule[] {
  const skip = new Set([...existingDomains].map(normalizeHostname));
  for (const cat of taxonomy.categories) for (const d of cat.matchDomains) skip.add(normalizeHostname(d));
  const historyMap = new Map<string, number>();
  for (const e of historyCounts) { const d = extractCandidateDomain(e.domain, customHubs); if (d) addCount(historyMap, d, e.visitCount); }
  const allDomains = new Set([...bmStats.domainCounts.keys(), ...tabCounts.keys(), ...historyMap.keys()]);
  const proposedByKey = new Map(proposedCats.map((c) => [c.key, c]));
  const fallback = lookup.byKey.get('research') ?? taxonomy.categories.find((c) => c.enabled) ?? taxonomy.categories[0];
  const rules: OnboardingProposedRule[] = [];

  for (const domain of allDomains) {
    if (skip.has(domain) || isAuthSink(domain) || isNeutralLaunchpad(domain)) continue;
    const bm = bmStats.domainCounts.get(domain) ?? 0; const tab = tabCounts.get(domain) ?? 0; const hist = historyMap.get(domain) ?? 0;
    if (bm + tab < 2 && hist < 5) continue;
    const tg = tgHints.get(domain); const bmHint = bmStats.domainHints.get(domain);
    const known = DOMAIN_HINTS[domain] ? lookup.byKey.get(resolveCategoryKeyAlias(DOMAIN_HINTS[domain]!)) : undefined;
    let categoryKey = fallback?.categoryKey ?? 'research'; let categoryLabel = fallback?.label ?? 'Research';
    let confidence = 0.6; let source: OnboardingSource = tab >= bm && tab > 0 ? 'tabs' : bm > 0 ? 'bookmarks' : 'history';
    if (tg) { ({ key: categoryKey, label: categoryLabel } = tg); confidence = 0.92; source = 'tabGroups'; }
    else if (bmHint && (lookup.byKey.has(bmHint.key) || proposedByKey.has(bmHint.key))) { ({ key: categoryKey, label: categoryLabel } = bmHint); confidence = 0.85; source = 'bookmarks'; }
    else if (known) { categoryKey = known.categoryKey; categoryLabel = known.label; confidence = 0.8; }

    const hub = classifyChameleonHub(domain, customHubs);
    const isMultiTopic = hub !== null;
    if (isMultiTopic) confidence = Math.min(confidence, 0.5);
    const evidence = bm + tab >= 2 ? `${bm} bookmarks and ${tab} open tabs` : `${hist} recent visits`;
    const reason = isMultiTopic ? `Multi-topic site (${hub.shortLabel}) with ${evidence} — pin only if you want all ${hub.shortLabel} tabs routed to ${categoryLabel}.` : `Seen across ${evidence}.`;
    rules.push({ domain, categoryKey, categoryLabel, confidence, ...(isMultiTopic ? { isMultiTopic: true } : {}), reason, source });
  }
  return rules.sort((a, b) => Number(Boolean(a.isMultiTopic)) - Number(Boolean(b.isMultiTopic)) || b.confidence - a.confidence || a.domain.localeCompare(b.domain)).slice(0, 40);
}

/** Pure onboarding analyzer combining Bookmarks, open tabs, Tab Groups, and optional history. */
export function analyzeBrowserForOnboarding(input: AnalyzeBrowserOnboardingInput): OnboardingScanResult {
  const { taxonomy, customHubs } = input;
  const lookup = buildLookup(taxonomy.categories);
  const bmStats: BmStats = { folderCount: 0, bookmarkCount: 0, domainCounts: new Map(), domainHints: new Map(), folderNames: new Set(), folderDrafts: [], parentSlices: new Map() };
  for (const root of input.bookmarkTree ?? []) scanBookmarkNode(root, undefined, undefined, lookup, customHubs, bmStats);

  const openTabs = input.openTabs ?? []; const tabGroups = input.tabGroups ?? [];
  const groupById = new Map(tabGroups.map((g) => [g.id, g]));
  const tabCounts = new Map<string, number>(); const groupDomains = new Map<number, Map<string, number>>();
  const groupCounts = new Map<number, number>(); const tgHints = new Map<string, DomainHint>();

  for (const tab of openTabs) {
    const gid = typeof tab.groupId === 'number' && tab.groupId >= 0 ? tab.groupId : -1;
    if (gid >= 0) addCount(groupCounts, gid);
    const domain = extractCandidateDomain(tab.url, customHubs);
    if (!domain) continue;
    addCount(tabCounts, domain);
    const group = gid >= 0 ? groupById.get(gid) : undefined;
    const gTitle = group?.title?.trim() ?? '';
    if (group && gTitle) {
      const gMap = groupDomains.get(group.id) ?? new Map<string, number>();
      addCount(gMap, domain); groupDomains.set(group.id, gMap);
      const matched = findCat(gTitle, lookup);
      const prev = tgHints.get(domain); const count = gMap.get(domain) ?? 1;
      if (!prev || count > prev.count) tgHints.set(domain, { label: matched?.label ?? gTitle, key: matched?.categoryKey ?? slugifyCategoryKey(gTitle, new Set(lookup.usedKeys)), count });
    }
  }

  const splitCategories: SplitCategoryCandidate[] = []; let totalSplitEligible = 0;
  for (const [catKey, info] of bmStats.parentSlices) {
    const cat = lookup.byKey.get(catKey);
    if (cat) { totalSplitEligible += info.totalCount; splitCategories.push({ categoryKey: cat.categoryKey, categoryLabel: cat.label, itemCount: info.totalCount, slices: [...info.slices.values()] }); }
  }
  const splitSuggestions = evaluateCategorySplits({
    surface: 'onboarding', totalEligibleItems: totalSplitEligible, categories: splitCategories,
    activeTabsCategoryCount: taxonomy.categories.filter(isTabCategoryEnabled).length, totalTaxonomyCategoryCount: taxonomy.categories.length,
    existingColors: taxonomy.categories.map((c) => c.color),
    existingKeys: new Set(taxonomy.categories.map((c) => c.categoryKey.toLowerCase())),
    persistenceBySliceKey: input.persistenceBySliceKey ?? {}, bookmarkFolderNames: bmStats.folderNames,
  });
  const splitLabels = new Set(splitSuggestions.map((s) => s.subcategoryLabel.trim().toLowerCase()));
  const splitKeys = new Set(splitSuggestions.map((s) => s.proposedCategoryKey.toLowerCase()));
  const proposedCategories = proposeCategories(taxonomy, lookup, bmStats.folderDrafts, tabGroups, groupDomains, groupCounts)
    .filter((c) => !splitKeys.has(c.key.toLowerCase()) && !splitLabels.has(c.label.trim().toLowerCase()));
  const proposedRules = buildStarterRules(taxonomy, lookup, proposedCategories, input.existingDomains ?? new Set(), bmStats, tabCounts, tgHints, input.historyCounts ?? [], customHubs);
  return {
    summary: {
      bookmarkFolderCount: bmStats.folderCount, bookmarkCount: bmStats.bookmarkCount, openTabCount: openTabs.length,
      tabGroupCount: tabGroups.filter((g) => Boolean(g.title?.trim())).length, historyDomainCount: (input.historyCounts ?? []).length,
      historyScanned: Boolean(input.historyScanned), historyRevoked: Boolean(input.historyRevoked),
    },
    proposedCategories, proposedRules, splitSuggestions, warnings: [],
  };
}

/** Runs a live browser onboarding scan, scanning temporary `history` FIRST when enabled. */
export async function runOnboardingBrowserScan(taxonomy: TaxonomyEnvelope, options: RunOnboardingScanOptions = {}): Promise<OnboardingScanResult> {
  const warnings: string[] = []; let historyCounts: OnboardingHistoryDomainCount[] = []; let historyScanned = false; let historyRevoked = false;
  if (options.includeHistory === true) {
    const hr = await scanHistoryDomainsWithTempPermission(options.api);
    historyCounts = hr.counts; historyScanned = hr.granted; historyRevoked = hr.revoked;
    if (hr.error) warnings.push(`History scan did not complete (${hr.error}); bookmarks and tabs were still scanned.`);
    else if (!hr.granted) warnings.push('History permission was not granted; continuing with bookmarks and open tabs.');
  }
  const getBm = options.api?.getBookmarkTree ?? (() => (typeof chrome !== 'undefined' && chrome.bookmarks?.getTree ? chrome.bookmarks.getTree() : Promise.resolve([])));
  const getTabs = options.api?.queryTabs ?? (() => (typeof chrome !== 'undefined' && chrome.tabs?.query ? chrome.tabs.query({}) : Promise.resolve([])));
  const getGroups = options.api?.queryTabGroups ?? (() => (typeof chrome !== 'undefined' && chrome.tabGroups?.query ? chrome.tabGroups.query({}) : Promise.resolve([])));
  const [bmRes, tabRes, grpRes] = await Promise.allSettled([getBm(), getTabs(), getGroups()]);
  if (bmRes.status === 'rejected') warnings.push('Bookmarks could not be read during onboarding scan.');
  if (tabRes.status === 'rejected') warnings.push('Open tabs could not be queried during onboarding scan.');
  if (grpRes.status === 'rejected') warnings.push('Chrome tab groups could not be queried during onboarding scan.');
  const result = analyzeBrowserForOnboarding({
    taxonomy, existingDomains: options.existingDomains, bookmarkTree: bmRes.status === 'fulfilled' ? bmRes.value : [],
    openTabs: tabRes.status === 'fulfilled' ? tabRes.value : [], tabGroups: grpRes.status === 'fulfilled' ? grpRes.value : [],
    historyCounts, historyScanned, historyRevoked, persistenceBySliceKey: options.persistenceBySliceKey, customHubs: options.customHubs,
  });
  return { ...result, warnings: [...warnings, ...result.warnings] };
}

function appendDomainsUnique(existing: readonly string[], additions: readonly string[]): string[] {
  const seen = new Set(existing.map((d) => d.trim().toLowerCase()).filter(Boolean));
  const merged = [...existing];
  for (const raw of additions) { const c = raw.trim().toLowerCase(); if (c && !seen.has(c)) { seen.add(c); merged.push(c); } }
  return merged;
}

/** Purely merges confirmed onboarding categories, split promotions, and rules into `TaxonomyEnvelope`. */
export function mergeOnboardingSelectionIntoTaxonomy(taxonomy: TaxonomyEnvelope, selection: OnboardingApplySelection): MergeOnboardingSelectionResult {
  const categories: CategoryEntry[] = taxonomy.categories.map((c) => ({ ...c, excludeHints: [...c.excludeHints], matchDomains: [...c.matchDomains], keywords: [...c.keywords] }));
  const usedKeys = new Set([...categories.map((c) => c.categoryKey.toLowerCase()), ...FORBIDDEN_KEYS]);
  let liveCount = categories.filter(isTabCategoryEnabled).length;
  let categoriesAdded = 0; let rulesAdded = 0; let splitsPromoted = 0;
  const takeLive = (want: boolean): boolean => (want && liveCount < WAVE7_HIERARCHY.LIVE_TABS_CATEGORY_CAP ? ((liveCount += 1), true) : false);
  const addCategory = (rawKey: string, rawLabel: string, rawColor: TabGroupColor, reason: string, domains: string[], wantTabs: boolean, wantBm: boolean): boolean => {
    if (categories.length >= WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES) return false;
    const rawTrimmed = rawKey.trim().toLowerCase();
    if (!rawTrimmed || FORBIDDEN_KEYS.has(rawTrimmed)) return false;
    const label = rawLabel.trim() || rawKey.trim();
    const resolved = resolveCategoryKeyAlias(rawKey).toLowerCase();
    if (FORBIDDEN_KEYS.has(resolved)) return false;
    const baseKey = slugifyCategoryKey(resolved, new Set());
    if (FORBIDDEN_KEYS.has(baseKey)) return false;
    const key = usedKeys.has(baseKey) ? slugifyCategoryKey(label, usedKeys) : baseKey;
    if (FORBIDDEN_KEYS.has(key)) return false;
    usedKeys.add(key);
    const color = VALID_COLORS.has(rawColor) ? rawColor : nextUnusedTabGroupColor(categories);
    const nextTabs = takeLive(wantTabs);
    categories.push(makeCat(key, label, color, reason, appendDomainsUnique([], domains), nextTabs, wantBm));
    return true;
  };
  for (const p of selection.categories) {
    if (p.adoptionOfExistingKey) {
      const adoptKey = resolveCategoryKeyAlias(p.adoptionOfExistingKey).toLowerCase();
      const idx = categories.findIndex((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === adoptKey);
      if (idx >= 0) {
        const cur = categories[idx]!;
        const nextTabs = p.appliesToTabs && (isTabCategoryEnabled(cur) || takeLive(true));
        const nextBookmarks = p.appliesToBookmarks;
        categories[idx] = { ...cur, enabled: nextTabs || nextBookmarks, color: VALID_COLORS.has(p.color) ? p.color : cur.color, appliesToTabs: nextTabs, appliesToBookmarks: nextBookmarks };
        continue;
      }
    }
    if (addCategory(p.key, p.label, p.color, p.reason || `Organizes ${p.label} items.`, p.sampleDomains, p.appliesToTabs, p.appliesToBookmarks)) categoriesAdded += 1;
  }
  for (const s of selection.promoteSplits) {
    const splitKey = resolveCategoryKeyAlias(s.proposedCategoryKey).toLowerCase();
    const idx = categories.findIndex((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === splitKey);
    if (idx >= 0) { categories[idx] = { ...categories[idx]!, matchDomains: appendDomainsUnique(categories[idx]!.matchDomains, s.matchingDomains) }; splitsPromoted += 1; continue; }
    if (addCategory(s.proposedCategoryKey, s.subcategoryLabel, s.proposedColor, s.reason || `Promoted from ${s.parentCategoryLabel}.`, s.matchingDomains, s.appliesToTabs, s.appliesToBookmarks)) splitsPromoted += 1;
  }
  for (const r of selection.rules) {
    const domain = normalizeHostname(r.domain);
    if (!domain) continue;
    const targetKey = resolveCategoryKeyAlias(r.categoryKey).toLowerCase();
    const idx = categories.findIndex((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase() === targetKey || c.label.trim().toLowerCase() === r.categoryLabel.trim().toLowerCase());
    if (idx < 0) continue;
    const next = appendDomainsUnique(categories[idx]!.matchDomains, [domain]);
    if (next.length > categories[idx]!.matchDomains.length) { categories[idx] = { ...categories[idx]!, matchDomains: next }; rulesAdded += 1; }
  }
  return { taxonomy: { ...taxonomy, revision: taxonomy.revision + 1, updatedAt: new Date().toISOString(), categories }, applied: { categoriesAdded, rulesAdded, splitsPromoted } };
}

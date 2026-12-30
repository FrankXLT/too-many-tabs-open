/**
 * Wave 7 onboarding discovery and taxonomy merge engine.
 */
import { BOOKMARK_BACKUPS_ROOT_NAME, BOOKMARK_SAVED_ROOT_NAME, TAB_GROUP_COLORS, WAVE7_HIERARCHY } from '../config/constants';
import type { CategoryEntry, TabGroupColor, TaxonomyEnvelope } from '../models/types';
import type {
  OnboardingAiDecision, OnboardingApplySelection, OnboardingConsolidatedFolder, OnboardingHistoryDomainCount,
  OnboardingProposedCategory, OnboardingProposedRule, OnboardingScanResult, OnboardingSource,
  OnboardingUnmatchedFolderCandidate, SubcategoryPersistenceEntry, Wave7AppliedCounts,
} from '../models/wave7Types';
import { getRegistrableDomain, normalizeHostname } from '../utils/urlUtils';
import { evaluateCategorySplits, type SplitCategoryCandidate, type SplitSliceCandidate } from './categorySplitAdvisor';
import { classifyChameleonHub, isAuthSink, isNeutralLaunchpad } from './chameleonHubs';
import { inferSubgroupLens } from './hierarchyPolicy';
import {
  consolidateProposals, type ConsolidateProposalInput, formatConsolidationSummaryNote, isJunkOnboardingFolder,
  matchSemanticParentCategory, ONBOARDING_THRESHOLDS, resolveAiFolderDecisions, shouldExcludeTabGroup,
} from './onboardingConsolidator';
import { isBookmarkCategoryEnabled, isTabCategoryEnabled, nextUnusedTabGroupColor, resolveCategoryKeyAlias, slugifyCategoryKey } from '../storage/taxonomyMigration';

/** Optional Chrome API adapter for deterministic unit testing of onboarding scans. */
export interface OnboardingBrowserApi {
  getBookmarkTree?: () => Promise<chrome.bookmarks.BookmarkTreeNode[]>; queryTabs?: () => Promise<chrome.tabs.Tab[]>;
  queryTabGroups?: () => Promise<chrome.tabGroups.TabGroup[]>; requestHistoryPermission?: () => Promise<boolean>;
  removeHistoryPermission?: () => Promise<boolean>;
  searchHistory?: (q: { text: string; startTime: number; maxResults: number }) => Promise<Array<{ url?: string; visitCount?: number }>>;
}
type SharedScanFields = {
  existingDomains?: ReadonlySet<string>; persistenceBySliceKey?: Record<string, SubcategoryPersistenceEntry>; customHubs?: string[];
  trackedMobileGroupIds?: ReadonlySet<number>; existingSubgroupLabels?: ReadonlySet<string>;
  aiConsolidationDecisions?: readonly OnboardingAiDecision[]; aiConsolidated?: boolean;
};
/** Input payload for pure browser onboarding analysis. */
export interface AnalyzeBrowserOnboardingInput extends SharedScanFields {
  taxonomy: TaxonomyEnvelope; bookmarkTree?: chrome.bookmarks.BookmarkTreeNode[]; openTabs?: chrome.tabs.Tab[];
  tabGroups?: chrome.tabGroups.TabGroup[]; historyCounts?: OnboardingHistoryDomainCount[]; historyScanned?: boolean; historyRevoked?: boolean;
}
/** Options controlling live browser onboarding scan execution. */
export interface RunOnboardingScanOptions extends SharedScanFields { includeHistory?: boolean; api?: OnboardingBrowserApi; }
/** Pure merge output combining updated taxonomy and applied summary counts. */
export interface MergeOnboardingSelectionResult { taxonomy: TaxonomyEnvelope; applied: Wave7AppliedCounts; }

const DURABLE_FOLDERS = new Set(['archives', 'archive', 'manuals', 'manual', 'taxes', 'tax', 'receipts', 'reference', 'books', 'recipes', 'legal', 'medical', 'warranty', 'guides']);
const TMTO_SUBTREES = new Set([BOOKMARK_SAVED_ROOT_NAME.toLowerCase(), BOOKMARK_BACKUPS_ROOT_NAME.toLowerCase()]);
const SKIPPED_ROOTS = new Set(['', 'bookmarks bar', 'other bookmarks', 'mobile bookmarks', ...TMTO_SUBTREES]);
const DOMAIN_HINTS: Readonly<Record<string, string>> = {
  'github.com': 'productivity', 'gitlab.com': 'productivity', 'linear.app': 'productivity', 'figma.com': 'productivity', 'notion.so': 'productivity',
  'docs.google.com': 'productivity', 'drive.google.com': 'productivity', 'sheets.google.com': 'productivity', 'slides.google.com': 'productivity',
  'mail.google.com': 'inbox', 'calendar.google.com': 'inbox', 'slack.com': 'inbox', 'discord.com': 'inbox', 'reddit.com': 'social', 'x.com': 'social',
  'news.ycombinator.com': 'social', 'amazon.com': 'shopping', 'ebay.com': 'shopping', 'target.com': 'shopping',
  'chase.com': 'finance', 'irs.gov': 'finance', 'fidelity.com': 'finance', 'allstate.com': 'finance', 'vanguard.com': 'finance',
  'schwab.com': 'finance', 'bankofamerica.com': 'finance', 'wellsfargo.com': 'finance', 'coinbase.com': 'finance', 'paypal.com': 'finance',
  'wikipedia.org': 'research', 'stackoverflow.com': 'research', 'developer.mozilla.org': 'research',
  'youtube.com': 'entertainment', 'netflix.com': 'entertainment', 'spotify.com': 'entertainment', 'airbnb.com': 'travel', 'booking.com': 'travel',
};
const VALID_COLORS = new Set<TabGroupColor>(TAB_GROUP_COLORS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_HOST_RE = /[:/?#\\@\s]/;
let historyScanInFlight = false;
const isLoopback = (h: string): boolean => h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0';
const addCount = <K>(map: Map<K, number>, key: K, delta = 1): void => { map.set(key, (map.get(key) ?? 0) + delta); };
const topDomains = (m: Map<string, number>, limit = 5): string[] => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([d]) => d);

function toTopBareHostnames(m: Map<string, number>): string[] {
  const out: string[] = [];
  for (const [raw] of [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    const bare = normalizeHostname(raw.split(':')[0] ?? raw);
    if (bare && !UNSAFE_HOST_RE.test(bare) && !out.includes(bare)) { out.push(bare); if (out.length >= 3) break; }
  }
  return out;
}
function isValidLanAdmin(host: string): boolean {
  if (host.endsWith('.lan') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return true;
  const nums = host.split('.').map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  const [a = -1, b = -1] = nums;
  return nums.length === 4 && !nums.some((n) => n < 0 || n > 255) && (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168));
}
function extractCandidateDomain(rawUrlOrDomain: string | undefined, customHubs?: string[]): string | null {
  const trimmed = rawUrlOrDomain?.trim(); if (!trimmed) return null;
  let host = ''; let port = '';
  if (trimmed.includes('://')) {
    let p: URL; try { p = new URL(trimmed); } catch { return null; }
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return null;
    host = normalizeHostname(p.hostname); port = p.port && p.port !== '80' && p.port !== '443' ? p.port : '';
  } else {
    const hp = trimmed.split(/[/?#\\]/, 1)[0] ?? ''; if (!hp || hp.includes('@')) return null;
    host = normalizeHostname(hp);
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
  if (historyScanInFlight) return { counts: [], granted: false, revoked: false, error: 'A history scan is already in progress.' };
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
  finally { if (granted) { try { revoked = Boolean(await remFn()); } catch { revoked = false; } } historyScanInFlight = false; }
  return error !== undefined ? { counts, granted, revoked, error } : { counts, granted, revoked };
}

type DomainHint = { label: string; key: string; count: number };
type ExactFolderAdoption = { category: CategoryEntry; itemCount: number; domains: Map<string, number> };
type UnmatchedFolderEntry = { id: string; title: string; isDurable: boolean; itemCount: number; domains: Map<string, number> };
type Lookup = { byKey: Map<string, CategoryEntry>; byLabel: Map<string, CategoryEntry>; usedKeys: Set<string>; semanticKeys: Set<string> };
type BmStats = { folderCount: number; bookmarkCount: number; domainCounts: Map<string, number>; domainHints: Map<string, DomainHint>; folderNames: Set<string>; unmatchedFolders: UnmatchedFolderEntry[]; consolidatedFolders: OnboardingConsolidatedFolder[]; exactAdoptions: ExactFolderAdoption[]; parentSlices: Map<string, { totalCount: number; slices: Map<string, SplitSliceCandidate> }> };
type NodeScanResult = { domains: Map<string, number>; bookmarkIds: string[]; count: number; matchedKey?: string; claimedCount: number };

function buildLookup(categories: readonly CategoryEntry[]): Lookup {
  const byKey = new Map<string, CategoryEntry>(); const byLabel = new Map<string, CategoryEntry>(); const usedKeys = new Set<string>(); const semanticKeys = new Set<string>();
  for (const cat of categories) {
    const r = resolveCategoryKeyAlias(cat.categoryKey).toLowerCase();
    byKey.set(cat.categoryKey.toLowerCase(), cat); byKey.set(r, cat); byLabel.set(cat.label.trim().toLowerCase(), cat);
    usedKeys.add(cat.categoryKey); usedKeys.add(r); semanticKeys.add(cat.categoryKey.toLowerCase()); semanticKeys.add(r);
  }
  return { byKey, byLabel, usedKeys, semanticKeys };
}
function findCat(title: string, lookup: Lookup): CategoryEntry | undefined {
  const norm = title.trim().toLowerCase(); if (!norm) return undefined;
  const byLabel = lookup.byLabel.get(norm); if (byLabel) return byLabel;
  const slug = norm.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug ? (lookup.byKey.get(resolveCategoryKeyAlias(slug)) ?? lookup.byKey.get(slug)) : undefined;
}
const recordHint = (hints: Map<string, DomainHint>, domains: Map<string, number>, key: string, label: string): void => {
  for (const [d, c] of domains) { const prev = hints.get(d); if (!prev || c > prev.count) hints.set(d, { key, label, count: c }); }
};

function scanBookmarkNode(
  node: chrome.bookmarks.BookmarkTreeNode, parentCat: CategoryEntry | undefined, directExactCat: CategoryEntry | undefined,
  hasUnmatchedParent: boolean, lookup: Lookup, customHubs: string[] | undefined, stats: BmStats,
): NodeScanResult {
  if (node.url) {
    stats.bookmarkCount += 1; const domains = new Map<string, number>();
    const domain = extractCandidateDomain(node.url, customHubs);
    if (domain) { addCount(stats.domainCounts, domain); addCount(domains, domain); }
    return { domains, bookmarkIds: [node.id], count: 1, claimedCount: 0 };
  }
  const title = node.title.trim(); const norm = title.toLowerCase();
  if (TMTO_SUBTREES.has(norm)) return { domains: new Map(), bookmarkIds: [], count: 0, claimedCount: 0 };
  const isRoot = SKIPPED_ROOTS.has(norm); const isJunk = !isRoot && isJunkOnboardingFolder(title);
  if (!isRoot) { stats.folderCount += 1; if (!isJunk) stats.folderNames.add(title); }
  const exactCat = !isRoot && !isJunk ? findCat(title, lookup) : undefined;
  const semanticKey = !isRoot && !isJunk && !exactCat ? matchSemanticParentCategory(title, lookup.semanticKeys) : null;
  const semanticCat = semanticKey ? lookup.byKey.get(semanticKey) : undefined;
  const matchedCat = exactCat ?? semanticCat;
  const effectiveParent = isJunk ? parentCat : (matchedCat ?? parentCat);
  const childHasUnmatchedParent = !matchedCat && (hasUnmatchedParent || (!isRoot && !isJunk && !parentCat));
  const directDomains = new Map<string, number>(); const unclaimedDomains = new Map<string, number>(); const allIds: string[] = [];
  let directCount = 0; let childSubCount = 0; let claimedByMatchedChildren = 0;
  for (const child of node.children ?? []) {
    if (child.url) {
      stats.bookmarkCount += 1;
      if (isJunk) continue;
      directCount += 1; allIds.push(child.id);
      const d = extractCandidateDomain(child.url, customHubs);
      if (d) { addCount(stats.domainCounts, d); addCount(directDomains, d); addCount(unclaimedDomains, d); }
    } else {
      const sub = scanBookmarkNode(child, effectiveParent, isJunk ? undefined : exactCat, childHasUnmatchedParent, lookup, customHubs, stats);
      childSubCount += sub.count; allIds.push(...sub.bookmarkIds);
      claimedByMatchedChildren += sub.claimedCount;
      if (!sub.matchedKey) for (const [d, c] of sub.domains) addCount(unclaimedDomains, d, c);
    }
  }
  const totalCount = directCount + childSubCount;
  if (isRoot || isJunk || totalCount === 0) return { domains: unclaimedDomains, bookmarkIds: allIds, count: isJunk ? 0 : totalCount, claimedCount: 0 };
  if (matchedCat) {
    recordHint(stats.domainHints, unclaimedDomains, matchedCat.categoryKey, matchedCat.label);
    if (exactCat) {
      const entry = stats.parentSlices.get(exactCat.categoryKey) ?? { totalCount: 0, slices: new Map() };
      entry.totalCount += parentCat?.categoryKey === exactCat.categoryKey ? directCount : totalCount;
      stats.parentSlices.set(exactCat.categoryKey, entry);
      if ((!exactCat.enabled || !isBookmarkCategoryEnabled(exactCat)) && totalCount >= (DURABLE_FOLDERS.has(norm) ? 2 : 4)) stats.exactAdoptions.push({ category: exactCat, itemCount: totalCount, domains: unclaimedDomains });
    } else if (totalCount - claimedByMatchedChildren > 0) {
      stats.consolidatedFolders.push({ folderTitle: title, targetCategoryKey: matchedCat.categoryKey, targetCategoryLabel: matchedCat.label, itemCount: totalCount - claimedByMatchedChildren });
    }
    return { domains: new Map(), bookmarkIds: allIds, count: totalCount, matchedKey: matchedCat.categoryKey, claimedCount: totalCount };
  }
  if (parentCat) {
    recordHint(stats.domainHints, directDomains, parentCat.categoryKey, parentCat.label);
    if (directExactCat) {
      const entry = stats.parentSlices.get(directExactCat.categoryKey) ?? { totalCount: 0, slices: new Map() }; const prevSl = entry.slices.get(title);
      const domains = [...new Set([...(prevSl?.domains ?? []), ...unclaimedDomains.keys()])];
      entry.slices.set(title, { label: title, lens: inferSubgroupLens({ surface: 'bookmarks', label: title, domains }), itemCount: (prevSl?.itemCount ?? 0) + totalCount, domains, bookmarkIds: [...(prevSl?.bookmarkIds ?? []), ...allIds] });
      stats.parentSlices.set(directExactCat.categoryKey, entry);
    }
    return { domains: unclaimedDomains, bookmarkIds: allIds, count: totalCount, claimedCount: claimedByMatchedChildren };
  }
  const unclaimedCount = totalCount - claimedByMatchedChildren;
  if (!hasUnmatchedParent && unclaimedCount > 0) stats.unmatchedFolders.push({ id: `f${stats.unmatchedFolders.length}`, title, isDurable: DURABLE_FOLDERS.has(norm), itemCount: unclaimedCount, domains: unclaimedDomains });
  return { domains: unclaimedDomains, bookmarkIds: allIds, count: totalCount, claimedCount: claimedByMatchedChildren };
}

function collectBookmarkData(taxonomy: TaxonomyEnvelope, bookmarkTree: readonly chrome.bookmarks.BookmarkTreeNode[] | undefined, customHubs?: string[]): { lookup: Lookup; bmStats: BmStats } {
  const lookup = buildLookup(taxonomy.categories);
  const bmStats: BmStats = { folderCount: 0, bookmarkCount: 0, domainCounts: new Map(), domainHints: new Map(), folderNames: new Set(), unmatchedFolders: [], consolidatedFolders: [], exactAdoptions: [], parentSlices: new Map() };
  for (const root of bookmarkTree ?? []) scanBookmarkNode(root, undefined, undefined, false, lookup, customHubs, bmStats);
  return { lookup, bmStats };
}

/** Extracts unmatched non-junk bookmark folder candidates (`id: "f0"`, ...) for optional AI consolidation. */
export function extractUnmatchedFolderCandidates(input: Pick<AnalyzeBrowserOnboardingInput, 'taxonomy' | 'bookmarkTree' | 'customHubs'>): OnboardingUnmatchedFolderCandidate[] {
  return collectBookmarkData(input.taxonomy, input.bookmarkTree, input.customHubs).bmStats.unmatchedFolders.map((f) => ({ id: f.id, title: f.title, itemCount: f.itemCount, topDomains: toTopBareHostnames(f.domains) }));
}

const makeCat = (categoryKey: string, label: string, color: TabGroupColor, description: string, matchDomains: string[], appliesToTabs: boolean, appliesToBookmarks: boolean): CategoryEntry => ({
  categoryKey, label, enabled: appliesToTabs || appliesToBookmarks, description, excludeHints: [], color,
  bookmarkFolderPath: `Other Bookmarks/${BOOKMARK_SAVED_ROOT_NAME}/${label}`, matchDomains, keywords: [], lastActiveAt: null, appliesToTabs, appliesToBookmarks,
});

type ProposalCtx = { usedKeys: Set<string>; colorModels: CategoryEntry[]; seenLabels: Set<string>; out: ConsolidateProposalInput[] };
function pushNewProposal(
  ctx: ProposalCtx, label: string, color: TabGroupColor | undefined, source: OnboardingSource, itemCount: number, domains: Map<string, number>,
  appliesToTabs: boolean, reason: string, extra?: Pick<ConsolidateProposalInput, 'sources' | 'isMergedSibling'>,
): string {
  const key = slugifyCategoryKey(label, ctx.usedKeys); ctx.usedKeys.add(key); ctx.seenLabels.add(label.trim().toLowerCase());
  const c = color ?? nextUnusedTabGroupColor(ctx.colorModels);
  ctx.colorModels.push(makeCat(key, label, c, '', [], appliesToTabs, true));
  ctx.out.push({ key, label, color: c, appliesToTabs, appliesToBookmarks: true, reason, source, itemCount, sampleDomains: topDomains(domains), ...extra });
  return key;
}

function collectTabGroupProposals(
  input: AnalyzeBrowserOnboardingInput, lookup: Lookup, ctx: ProposalCtx,
  groupDomains: Map<number, Map<string, number>>, groupCounts: Map<number, number>, tgHints: Map<string, DomainHint>,
): void {
  for (const g of input.tabGroups ?? []) {
    const title = g.title?.trim() ?? ''; if (!title) continue;
    const count = groupCounts.get(g.id) ?? 0; const domains = groupDomains.get(g.id) ?? new Map<string, number>();
    const existing = findCat(title, lookup);
    const excl = shouldExcludeTabGroup({ groupId: g.id, title, tabCount: count, trackedMobileGroupIds: input.trackedMobileGroupIds, existingSubgroupLabels: input.existingSubgroupLabels, matchedExistingCategoryKey: existing?.categoryKey ?? null });
    const color: TabGroupColor = VALID_COLORS.has(g.color) ? g.color : nextUnusedTabGroupColor(ctx.colorModels);
    const adoptExisting = (colorOnly: boolean): void => {
      const labelNorm = existing?.label.trim().toLowerCase() ?? '';
      if (!existing || existing.color === color || ctx.seenLabels.has(labelNorm)) return;
      ctx.seenLabels.add(labelNorm);
      ctx.out.push({ key: existing.categoryKey, label: existing.label, color, appliesToTabs: colorOnly ? isTabCategoryEnabled(existing) : true, appliesToBookmarks: isBookmarkCategoryEnabled(existing), reason: `Adopt Chrome Tab Group color "${color}" for existing category "${existing.label}".`, source: 'tabGroups', itemCount: count, sampleDomains: topDomains(domains), adoptionOfExistingKey: existing.categoryKey });
    };
    if (excl.exclude) { if (excl.allowColorAdoptionOnly) { adoptExisting(true); ctx.seenLabels.add(title.toLowerCase()); } continue; }
    if (existing) { adoptExisting(false); recordHint(tgHints, domains, existing.categoryKey, existing.label); ctx.seenLabels.add(title.toLowerCase()); continue; }
    if (ctx.seenLabels.has(title.toLowerCase()) || isJunkOnboardingFolder(title)) continue;
    const key = pushNewProposal(ctx, title, color, 'tabGroups', count, domains, true, `Matches your active Chrome Tab Group "${title}".`, { sources: ['tabs', 'tabGroups'] });
    recordHint(tgHints, domains, key, title);
  }
}

function applyAiFolderDecisions(
  bmStats: BmStats, lookup: Lookup, ctx: ProposalCtx, decisions: readonly OnboardingAiDecision[], consolidatedFolders: OnboardingConsolidatedFolder[],
): Set<string> {
  const byId = new Map(bmStats.unmatchedFolders.map((f) => [f.id, f])); const handledIds = new Set<string>();
  const resolved = resolveAiFolderDecisions(bmStats.unmatchedFolders.map((f) => ({ id: f.id, title: f.title, itemCount: f.itemCount, topDomains: toTopBareHostnames(f.domains) })), decisions, lookup.byKey);
  const roll = (f: UnmatchedFolderEntry, t: CategoryEntry): void => { recordHint(bmStats.domainHints, f.domains, t.categoryKey, t.label); consolidatedFolders.push({ folderTitle: f.title, targetCategoryKey: t.categoryKey, targetCategoryLabel: t.label, itemCount: f.itemCount }); };
  for (const [id, targetKey] of resolved.mapToExisting) { const f = byId.get(id); const t = lookup.byKey.get(targetKey.toLowerCase()); if (f && t) { handledIds.add(id); roll(f, t); } }
  for (const merge of resolved.merges) {
    const members = merge.folderIds.map((id) => byId.get(id)).filter((f): f is UnmatchedFolderEntry => Boolean(f));
    if (members.length === 0) continue;
    const existing = findCat(merge.mergedLabel, lookup) ?? (() => { const sk = matchSemanticParentCategory(merge.mergedLabel, lookup.semanticKeys); return sk ? lookup.byKey.get(sk) : undefined; })();
    if (existing) { for (const m of members) { handledIds.add(m.id); roll(m, existing); } continue; }
    const mergedNorm = merge.mergedLabel.toLowerCase();
    if (ctx.seenLabels.has(mergedNorm)) {
      const existingProp = ctx.out.find((p) => !p.adoptionOfExistingKey && p.label.trim().toLowerCase() === mergedNorm);
      if (existingProp) {
        for (const m of members) {
          existingProp.itemCount += m.itemCount;
          recordHint(bmStats.domainHints, m.domains, existingProp.key, existingProp.label);
          consolidatedFolders.push({ folderTitle: m.title, targetCategoryKey: existingProp.key, targetCategoryLabel: existingProp.label, itemCount: m.itemCount });
          handledIds.add(m.id);
        }
      }
      continue;
    }
    for (const m of members) handledIds.add(m.id);
    const combinedDomains = new Map<string, number>(); let itemCount = 0; let allDurable = true;
    for (const m of members) { itemCount += m.itemCount; if (!m.isDurable) allDurable = false; for (const [d, c] of m.domains) addCount(combinedDomains, d, c); }
    const key = pushNewProposal(ctx, merge.mergedLabel, undefined, 'bookmarks', itemCount, combinedDomains, !allDurable, `Consolidated ${members.map((m) => `"${m.title}"`).join(', ')} (${itemCount} bookmarks).`, { isMergedSibling: true });
    recordHint(bmStats.domainHints, combinedDomains, key, merge.mergedLabel);
    for (const m of members) consolidatedFolders.push({ folderTitle: m.title, targetCategoryKey: key, targetCategoryLabel: merge.mergedLabel, itemCount: m.itemCount });
  }
  for (const id of resolved.ignoredIds) {
    const f = byId.get(id); if (!f) continue;
    handledIds.add(id);
    for (const [d, c] of f.domains) { const n = (bmStats.domainCounts.get(d) ?? 0) - c; if (n > 0) bmStats.domainCounts.set(d, n); else bmStats.domainCounts.delete(d); }
  }
  return handledIds;
}

function resolveFolderProposals(
  bmStats: BmStats, lookup: Lookup, ctx: ProposalCtx, decisions: readonly OnboardingAiDecision[] | undefined,
): OnboardingConsolidatedFolder[] {
  for (const a of bmStats.exactAdoptions) {
    const norm = a.category.label.trim().toLowerCase(); if (ctx.seenLabels.has(norm)) continue;
    ctx.seenLabels.add(norm);
    ctx.out.push({ key: a.category.categoryKey, label: a.category.label, color: a.category.color, appliesToTabs: isTabCategoryEnabled(a.category), appliesToBookmarks: true, reason: `Enable bookmarks scope on "${a.category.label}" (${a.itemCount} bookmarks found).`, source: 'bookmarks', itemCount: a.itemCount, sampleDomains: topDomains(a.domains), adoptionOfExistingKey: a.category.categoryKey });
  }
  const consolidatedFolders = [...bmStats.consolidatedFolders];
  const handledIds = decisions && decisions.length > 0 ? applyAiFolderDecisions(bmStats, lookup, ctx, decisions, consolidatedFolders) : new Set<string>();
  for (const f of [...bmStats.unmatchedFolders].sort((a, b) => b.itemCount - a.itemCount || a.title.localeCompare(b.title))) {
    if (handledIds.has(f.id) || ctx.seenLabels.has(f.title.trim().toLowerCase())) continue;
    const reason = f.isDurable ? `Durable reference folder (${f.itemCount} bookmarks) — kept bookmarks-only to keep live tabs quiet.` : `Bookmark folder "${f.title}" has ${f.itemCount} bookmarks.`;
    recordHint(bmStats.domainHints, f.domains, pushNewProposal(ctx, f.title, undefined, 'bookmarks', f.itemCount, f.domains, !f.isDurable, reason), f.title);
  }
  return consolidatedFolders;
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
    const hub = classifyChameleonHub(domain, customHubs); const isMultiTopic = hub !== null;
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
  const { lookup, bmStats } = collectBookmarkData(taxonomy, input.bookmarkTree, customHubs);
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
    if (group && group.title?.trim()) { const m = groupDomains.get(group.id) ?? new Map<string, number>(); addCount(m, domain); groupDomains.set(group.id, m); }
  }
  const splitCategories: SplitCategoryCandidate[] = []; let totalSplitEligible = 0;
  for (const [catKey, info] of bmStats.parentSlices) {
    const cat = lookup.byKey.get(catKey);
    if (cat) { totalSplitEligible += info.totalCount; splitCategories.push({ categoryKey: cat.categoryKey, categoryLabel: cat.label, itemCount: info.totalCount, slices: [...info.slices.values()] }); }
  }
  const liveCount = taxonomy.categories.filter(isTabCategoryEnabled).length;
  const splitSuggestions = evaluateCategorySplits({
    surface: 'onboarding', totalEligibleItems: totalSplitEligible, categories: splitCategories, activeTabsCategoryCount: liveCount,
    totalTaxonomyCategoryCount: taxonomy.categories.length, existingColors: taxonomy.categories.map((c) => c.color),
    existingKeys: new Set(taxonomy.categories.map((c) => c.categoryKey.toLowerCase())), persistenceBySliceKey: input.persistenceBySliceKey ?? {}, bookmarkFolderNames: bmStats.folderNames,
  });
  const splitLabels = new Set(splitSuggestions.map((s) => s.subcategoryLabel.trim().toLowerCase()));
  const splitKeys = new Set(splitSuggestions.map((s) => s.proposedCategoryKey.toLowerCase()));
  const ctx: ProposalCtx = { usedKeys: new Set(lookup.usedKeys), colorModels: [...taxonomy.categories], seenLabels: new Set<string>(), out: [] };
  collectTabGroupProposals(input, lookup, ctx, groupDomains, groupCounts, tgHints);
  const consolidatedFolders = resolveFolderProposals(bmStats, lookup, ctx, input.aiConsolidationDecisions);
  const consolidated = consolidateProposals({
    proposed: ctx.out.filter((c) => !splitKeys.has(c.key.toLowerCase()) && !splitLabels.has(c.label.trim().toLowerCase())),
    existingLiveTabCount: liveCount,
    maxNewProposals: Math.min(ONBOARDING_THRESHOLDS.MAX_PROPOSED_CATEGORIES, Math.max(0, WAVE7_HIERARCHY.MAX_TAXONOMY_CATEGORIES - taxonomy.categories.length)),
    consolidatedFolders,
  });
  const keptKeys = new Set(consolidated.proposedCategories.map((c) => c.key));
  const validConsolidated = consolidated.consolidatedFolders.filter((cf) => lookup.byKey.has(cf.targetCategoryKey.toLowerCase()) || keptKeys.has(cf.targetCategoryKey));
  const consolidatedSummaryNote = formatConsolidationSummaryNote(validConsolidated);
  const proposedRules = buildStarterRules(taxonomy, lookup, consolidated.proposedCategories, input.existingDomains ?? new Set(), bmStats, tabCounts, tgHints, input.historyCounts ?? [], customHubs);
  return {
    summary: {
      bookmarkFolderCount: bmStats.folderCount, bookmarkCount: bmStats.bookmarkCount, openTabCount: openTabs.length,
      tabGroupCount: tabGroups.filter((g) => Boolean(g.title?.trim())).length, historyDomainCount: (input.historyCounts ?? []).length,
      historyScanned: Boolean(input.historyScanned), historyRevoked: Boolean(input.historyRevoked),
      aiConsolidated: Boolean(input.aiConsolidated || (input.aiConsolidationDecisions && input.aiConsolidationDecisions.length > 0)),
    },
    proposedCategories: consolidated.proposedCategories, proposedRules, splitSuggestions, warnings: [],
    ...(validConsolidated.length > 0 ? { consolidatedFolders: validConsolidated } : {}), ...(consolidatedSummaryNote ? { consolidatedSummaryNote } : {}),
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
  const [bmRes, tabRes, grpRes] = await Promise.allSettled([
    (options.api?.getBookmarkTree ?? (() => (typeof chrome !== 'undefined' && chrome.bookmarks?.getTree ? chrome.bookmarks.getTree() : Promise.resolve([]))))(),
    (options.api?.queryTabs ?? (() => (typeof chrome !== 'undefined' && chrome.tabs?.query ? chrome.tabs.query({}) : Promise.resolve([]))))(),
    (options.api?.queryTabGroups ?? (() => (typeof chrome !== 'undefined' && chrome.tabGroups?.query ? chrome.tabGroups.query({}) : Promise.resolve([]))))(),
  ]);
  if (bmRes.status === 'rejected') warnings.push('Bookmarks could not be read during onboarding scan.');
  if (tabRes.status === 'rejected') warnings.push('Open tabs could not be queried during onboarding scan.');
  if (grpRes.status === 'rejected') warnings.push('Chrome tab groups could not be queried during onboarding scan.');
  const result = analyzeBrowserForOnboarding({
    ...options, taxonomy, bookmarkTree: bmRes.status === 'fulfilled' ? bmRes.value : [],
    openTabs: tabRes.status === 'fulfilled' ? tabRes.value : [], tabGroups: grpRes.status === 'fulfilled' ? grpRes.value : [],
    historyCounts, historyScanned, historyRevoked,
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

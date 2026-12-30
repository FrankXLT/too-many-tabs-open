import { GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN, WAVE7_HIERARCHY } from '../config/constants';
import type {
  CategoryEntry, EligibleTabInfo, GroupPlanInput, GroupProposal, GroupingPlan, ScopeMode,
} from '../models/types';
import { resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { slugifyCategoryKey } from '../utils/urlUtils';
import { truncateAtWordBoundary, validateGroupPlan } from '../ai/promptBuilder';
import { isAuthSink, isChameleonHub, isNeutralLaunchpad } from './chameleonHubs';
import { isJunkSubgroupLabel } from './hierarchyPolicy';

export interface BuiltinCategoryRule {
  domains: readonly string[];
  keywords: readonly string[];
}

export interface MatchResult {
  categoryKey: string;
  source: 'user-domain' | 'user-keyword' | 'builtin-domain' | 'builtin-keyword';
  score: number;
}

const BUILTIN_RULE_SPECS: ReadonlyArray<readonly [string, readonly string[], readonly string[]]> = [
  [
    'productivity',
    [
      'github.com', 'gitlab.com', 'linear.app', 'jira.atlassian.com', 'docs.google.com', 'sheets.google.com',
      'slides.google.com', 'drive.google.com', 'notion.so', 'figma.com', 'vercel.com', 'cloudflare.com',
      'gemini.google.com', 'claude.ai', 'chatgpt.com', 'localhost',
    ],
    [
      'spreadsheet', 'dashboard', 'pull request', 'project', 'roadmap', 'spec', 'docs', 'ticket', 'api', 'sdk',
      'console', 'admin', 'workspace', 'notebook',
    ],
  ],
  [
    'inbox',
    [
      'mail.google.com', 'outlook.live.com', 'outlook.office.com', 'calendar.google.com', 'slack.com', 'discord.com',
      'teams.microsoft.com', 'zoom.us', 'meet.google.com', 'messages.google.com', 'messenger.com',
      'facebook.com/messages', 'instagram.com/direct', 'x.com/messages', 'twitter.com/messages',
      'linkedin.com/messaging', 'reddit.com/message', 'reddit.com/chat',
    ],
    ['inbox', 'email', 'calendar', 'direct message', 'dm', 'messenger', 'chat', 'slack', 'call', 'meeting'],
  ],
  [
    'social',
    [
      'reddit.com', 'x.com', 'twitter.com', 'linkedin.com', 'facebook.com', 'instagram.com', 'threads.net',
      'bsky.app', 'mastodon.social', 'news.ycombinator.com',
    ],
    ['feed', 'post', 'comment', 'forum', 'thread', 'community', 'social', 'subreddit'],
  ],
  [
    'shopping',
    [
      'amazon.com', 'bestbuy.com', 'ebay.com', 'etsy.com', 'target.com', 'walmart.com', 'newegg.com',
      'homedepot.com', 'lowes.com', 'wirecutter.com',
    ],
    ['cart', 'checkout', 'price', 'review', 'order tracking', 'buy', 'deals', 'package tracking'],
  ],
  [
    'finance',
    [
      'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'citi.com', 'capitalone.com', 'americanexpress.com',
      'fidelity.com', 'vanguard.com', 'schwab.com', 'paypal.com', 'venmo.com', 'mint.com', 'irs.gov',
      'turbotax.intuit.com', 'usa.gov', 'ssa.gov', 'medicare.gov', 'healthcare.gov', 'mychart.com', 'cvs.com',
      'walgreens.com', 'uhc.com', 'aetna.com', 'cigna.com', 'anthem.com', 'kaiserpermanente.org',
      'benefitsolver.com', 'workday.com', 'gov',
    ],
    [
      'bank', 'budget', 'statement', 'invoice', 'billing', 'bill', 'tax', 'credit card', 'checking', 'savings',
      'insurance', 'mortgage', '401k', 'benefit', 'healthcare', 'pharmacy', 'prescription', 'license', 'dmv',
      'registration',
    ],
  ],
  [
    'research',
    [
      'wikipedia.org', 'arxiv.org', 'medium.com', 'substack.com', 'stackoverflow.com', 'mdn.io',
      'developer.mozilla.org', 'allrecipes.com', 'cooking.nytimes.com', 'developer.nytimes.com',
      'developer.bbc.co.uk',
    ],
    [
      'article', 'wiki', 'guide', 'tutorial', 'recipe', 'research', 'paper', 'essay', 'how to', 'reference',
      'datasheet', 'documentation', 'reference manual', 'diy', 'genealogy',
    ],
  ],
  [
    'news',
    [
      'foxnews.com', 'nytimes.com', 'wsj.com', 'washingtonpost.com', 'apnews.com', 'reuters.com', 'bbc.com',
      'bbc.co.uk', 'cnn.com', 'npr.org', 'thebaynet.com', 'slashdot.org', 'arstechnica.com', 'theverge.com',
      'techcrunch.com', 'weather.com', 'wunderground.com', 'accuweather.com', 'weather.gov',
      'chart.maryland.gov', 'mdot.maryland.gov/traffic', 'mta.maryland.gov/service-alerts',
    ],
    [
      'news', 'breaking', 'headlines', 'forecast', 'weather', 'radar', 'traffic', 'transit alert', 'sports score',
    ],
  ],
  [
    'entertainment',
    [
      'youtube.com', 'netflix.com', 'twitch.tv', 'spotify.com', 'soundcloud.com', 'disneyplus.com', 'hulu.com',
      'max.com', 'plex.tv', 'espn.com', 'imdb.com',
    ],
    ['watch', 'stream', 'podcast', 'playlist', 'movie', 'episode', 'music', 'game', 'sports', 'score'],
  ],
  [
    'travel',
    [
      'maps.google.com', 'google.com/maps', 'airbnb.com', 'booking.com', 'expedia.com', 'kayak.com',
      'tripadvisor.com', 'yelp.com', 'opentable.com', 'southwest.com', 'delta.com', 'united.com', 'aa.com',
    ],
    [
      'flight', 'hotel', 'maps', 'directions', 'itinerary', 'restaurant', 'reservation', 'booking', 'trip',
      'travel', 'transit', 'tickets',
    ],
  ],
];

/** Secondary starter domain & keyword fallback rules keyed by the default starter categories. */
export const BUILTIN_FALLBACK_RULES: Record<string, BuiltinCategoryRule> = Object.fromEntries(
  BUILTIN_RULE_SPECS.map(([key, domains, keywords]) => [key, { domains, keywords }]),
);

const NEWS_DOMAINS_SET = new Set(
  (BUILTIN_FALLBACK_RULES.news?.domains ?? []).map((domain) => domain.split('/')[0] ?? domain),
);

const WORK_COMPAT_HINTS = [
  'tutorial', 'guide', 'how to', 'docs', 'api', 'programming',
  'typescript', 'javascript', 'python', 'demo', 'review', 'walkthrough',
];

function isResearchSubdomainOfNews(subdomainHost: string): boolean {
  const hostLower = subdomainHost.trim().toLowerCase();
  if (!hostLower.startsWith('docs.') && !hostLower.startsWith('developer.')) return false;
  const rest = hostLower.replace(/^(?:docs|developer)\./, '');
  return NEWS_DOMAINS_SET.has(rest) || Array.from(NEWS_DOMAINS_SET).some((domain) => rest.endsWith(`.${domain}`));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeDomainPattern(rawPattern: string): { host: string; pathPrefix: string | null } | null {
  let clean = rawPattern.trim().toLowerCase().replace(/^[a-z][a-z\d+.-]*:\/\//, '');
  if (!clean) return null;
  if (clean.startsWith('*.')) clean = clean.slice(2);
  const slashIndex = clean.indexOf('/');
  const rawHost = (slashIndex >= 0 ? clean.slice(0, slashIndex) : clean).replace(/\.+$/, '');
  if (!rawHost) return null;
  if (slashIndex < 0) return { host: rawHost, pathPrefix: null };
  const rawPath = clean.slice(slashIndex).replace(/\/+$/, '');
  return { host: rawHost, pathPrefix: rawPath || null };
}

function matchDomainLength(subdomainHost: string, pathStem: string, rawPattern: string): number {
  const parsed = normalizeDomainPattern(rawPattern);
  const hostLower = subdomainHost.trim().toLowerCase();
  if (!parsed || !hostLower) return 0;
  if (hostLower !== parsed.host && !hostLower.endsWith(`.${parsed.host}`)) return 0;
  if (!parsed.pathPrefix) return parsed.host.length;
  const pathLower = pathStem.trim().toLowerCase();
  const pathMatches = pathLower === parsed.pathPrefix || pathLower.startsWith(`${parsed.pathPrefix}/`);
  return pathMatches ? parsed.host.length + parsed.pathPrefix.length : 0;
}

function longestDomainMatch(subdomainHost: string, pathStem: string, domains: readonly string[]): number {
  let best = 0;
  for (const pattern of domains) {
    const len = matchDomainLength(subdomainHost, pathStem, pattern);
    if (len > best) best = len;
  }
  return best;
}

function countKeywordHits(haystack: string, keywords: readonly string[]): { hits: number; phraseHits: number } {
  let hits = 0;
  let phraseHits = 0;
  for (const rawKeyword of keywords) {
    const kw = rawKeyword.trim().toLowerCase();
    if (!kw) continue;
    const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(kw)}(?:s|es|ing|ed)?(?:$|[^a-z0-9])`);
    if (pattern.test(haystack)) {
      hits += 1;
      if (/\s/.test(kw)) phraseHits += 1;
    }
  }
  return { hits, phraseHits };
}

function buildHaystack(title: string, subdomainHost: string, pathStem: string): string {
  return `${title} ${subdomainHost} ${pathStem}`.toLowerCase();
}

/** Checks if any excludeHint matches tab title, subdomainHost, or pathStem (case-insensitive). */
export function matchesExcludeHint(
  title: string,
  subdomainHost: string,
  pathStem: string,
  excludeHints: string[],
): boolean {
  const titleLower = title.toLowerCase();
  const hostLower = subdomainHost.toLowerCase();
  const pathLower = pathStem.toLowerCase();
  const hostPathLower = `${hostLower}${pathLower}`;

  for (const rawHint of excludeHints) {
    const hint = rawHint.trim().toLowerCase();
    if (!hint) continue;
    const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(hint)}(?:$|[^a-z0-9])`);
    if (
      pattern.test(titleLower)
      || pattern.test(hostLower)
      || pattern.test(pathLower)
      || pattern.test(hostPathLower)
    ) {
      return true;
    }
  }
  return false;
}

function scoreCategoryForTab(
  tab: { title: string; subdomainHost: string; pathStem: string },
  cat: CategoryEntry,
  haystack: string,
): MatchResult | null {
  if (matchesExcludeHint(tab.title, tab.subdomainHost, tab.pathStem, cat.excludeHints)) return null;

  const userDomainLen = longestDomainMatch(tab.subdomainHost, tab.pathStem, cat.matchDomains);
  if (userDomainLen > 0) return { categoryKey: cat.categoryKey, source: 'user-domain', score: 100 + userDomainLen };

  const userKw = countKeywordHits(haystack, cat.keywords);
  if (userKw.hits > 0) {
    return { categoryKey: cat.categoryKey, source: 'user-keyword', score: 50 + userKw.hits * 5 + userKw.phraseHits * 3 };
  }

  const canonicalKey = resolveCategoryKeyAlias(cat.categoryKey).toLowerCase();
  const builtin = BUILTIN_FALLBACK_RULES[canonicalKey];
  if (!builtin) return null;

  let builtinDomainLen = longestDomainMatch(tab.subdomainHost, tab.pathStem, builtin.domains);
  if (canonicalKey === 'research' && isResearchSubdomainOfNews(tab.subdomainHost)) {
    builtinDomainLen = Math.max(builtinDomainLen, tab.subdomainHost.trim().length);
  }
  if (builtinDomainLen > 0) return { categoryKey: cat.categoryKey, source: 'builtin-domain', score: 30 + builtinDomainLen };

  const builtinKw = countKeywordHits(haystack, builtin.keywords);
  if (builtinKw.hits > 0) {
    return { categoryKey: cat.categoryKey, source: 'builtin-keyword', score: 10 + builtinKw.hits * 3 + builtinKw.phraseHits * 4 };
  }

  return null;
}

/** Matches a tab against enabled categories (honoring excludeHints and domain/keyword priority). */
export function matchTabToCategory(
  tab: { title: string; subdomainHost: string; pathStem: string; registrableDomain: string },
  enabledCategories: CategoryEntry[],
): MatchResult | null {
  const haystack = buildHaystack(tab.title, tab.subdomainHost, tab.pathStem);
  let best: MatchResult | null = null;
  for (const cat of enabledCategories) {
    const candidate = scoreCategoryForTab(tab, cat, haystack);
    if (candidate && (!best || candidate.score > best.score)) best = candidate;
  }
  return best;
}

function hasCategoryOverlap(tab: EligibleTabInfo, cat: CategoryEntry): boolean {
  const haystack = buildHaystack(tab.title, tab.subdomainHost, tab.pathStem);
  if (scoreCategoryForTab(tab, cat, haystack) !== null) return true;
  return cat.categoryKey === 'productivity' && countKeywordHits(haystack, WORK_COMPAT_HINTS).hits > 0;
}

function isHighConfidenceMatch(match: MatchResult | null, targetKeyLower: string): boolean {
  if (!match || match.categoryKey.toLowerCase() !== targetKeyLower) return false;
  if (match.source === 'user-domain' || match.source === 'builtin-domain' || match.source === 'user-keyword') return true;
  return match.source === 'builtin-keyword' && match.score >= 16;
}

function shouldKeepInCurrentGroup(
  tab: EligibleTabInfo,
  proposed: GroupProposal,
  enabledCategories: CategoryEntry[],
  catByKey: Map<string, CategoryEntry>,
): boolean {
  if (!tab.currentGroupTitle) return false;
  const currentTitleLower = tab.currentGroupTitle.trim().toLowerCase();
  const currentKeyLower = tab.currentGroupKey?.trim().toLowerCase() ?? '';
  const propKeyLower = proposed.categoryKey.trim().toLowerCase();
  const propTitleLower = proposed.title.trim().toLowerCase();

  if ((currentKeyLower && propKeyLower === currentKeyLower) || propTitleLower === currentTitleLower) return true;

  const currentCat = tab.currentGroupKey ? catByKey.get(tab.currentGroupKey) : undefined;
  if (currentCat && matchesExcludeHint(tab.title, tab.subdomainHost, tab.pathStem, currentCat.excludeHints)) return false;

  const tabMatch = matchTabToCategory(tab, enabledCategories);
  if (tab.isManualGroup) {
    return !(tabMatch?.source === 'user-domain' && tabMatch.categoryKey.toLowerCase() === propKeyLower);
  }
  if (!currentCat) return false;
  if (hasCategoryOverlap(tab, currentCat)) return true;
  return !isHighConfidenceMatch(tabMatch, propKeyLower);
}

function createGroupAccumulator() {
  const groups: GroupProposal[] = [];
  const byKey = new Map<string, GroupProposal>();
  const add = (categoryKey: string, title: string, isStandingBase: boolean, purposeNote: string, idx: number) => {
    const id = `${categoryKey.toLowerCase()}::${title.toLowerCase()}`;
    let group = byKey.get(id);
    if (!group) {
      group = { categoryKey, title, isStandingBase, purposeNote, tabIndices: [] };
      byKey.set(id, group);
      groups.push(group);
    }
    group.tabIndices.push(idx);
  };
  return { groups, add };
}

/** Enforces Current-Group Gravity in clean modes so grouped tabs stay put unless clearly contradicted. */
export function applyCurrentGroupGravity(
  tabs: EligibleTabInfo[],
  plan: GroupingPlan,
  scopeMode: ScopeMode,
  enabledCategories: CategoryEntry[],
): GroupingPlan {
  if (scopeMode !== 'clean_window' && scopeMode !== 'clean_all_windows') return plan;

  const catByKey = new Map<string, CategoryEntry>(enabledCategories.map((c) => [c.categoryKey, c]));
  const acc = createGroupAccumulator();
  const seenIndices = new Set<number>();

  for (const proposal of plan.groups) {
    for (const idx of proposal.tabIndices) {
      if (seenIndices.has(idx)) continue;
      const tab = tabs[idx];
      if (!tab) continue;
      seenIndices.add(idx);

      if (tab.groupId !== -1 && tab.currentGroupTitle && shouldKeepInCurrentGroup(tab, proposal, enabledCategories, catByKey)) {
        const keptKey = tab.currentGroupKey ?? slugifyCategoryKey(tab.currentGroupTitle);
        acc.add(keptKey, tab.currentGroupTitle, Boolean(tab.currentGroupKey), 'Kept in existing group.', idx);
      } else {
        acc.add(proposal.categoryKey, proposal.title, proposal.isStandingBase, proposal.purposeNote, idx);
      }
    }
  }
  return { groups: acc.groups.filter((g) => g.tabIndices.length > 0) };
}

function formatDomainClusterTitle(registrableDomain: string): string {
  const clean = registrableDomain.trim().toLowerCase();
  if (!clean) return '';
  const firstLabel = clean.split('.')[0] ?? clean;
  const base = firstLabel.length >= GROUP_TITLE_MIN_LEN ? firstLabel : clean;
  const titled = base
    .split(/[-_]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return truncateAtWordBoundary(titled, GROUP_TITLE_MAX_LEN);
}

/** Deterministic offline grouper honoring user rules, builtin fallbacks, freedomMode, and gravity. */
export function buildLocalGroupPlan(
  input: GroupPlanInput,
  tabs: EligibleTabInfo[],
  enabledCategories: CategoryEntry[],
  customHubs?: readonly string[],
): GroupingPlan {
  const catByKey = new Map<string, CategoryEntry>(enabledCategories.map((c) => [c.categoryKey, c]));
  const acc = createGroupAccumulator();
  const leftoverByDomain = new Map<string, number[]>();

  tabs.forEach((tab, idx) => {
    const match = matchTabToCategory(tab, enabledCategories);
    const matchedCat = match ? catByKey.get(match.categoryKey) : undefined;
    if (match && matchedCat) {
      acc.add(matchedCat.categoryKey, matchedCat.label, true, `Matched local rules (${match.source}).`, idx);
      return;
    }
    if (input.scopeMode !== 'organize_ungrouped' && tab.groupId !== -1 && tab.currentGroupTitle) {
      acc.add(tab.currentGroupKey ?? slugifyCategoryKey(tab.currentGroupTitle), tab.currentGroupTitle, Boolean(tab.currentGroupKey), 'Kept in existing group.', idx);
      return;
    }
    if (
      tab.registrableDomain
      && !isChameleonHub(tab.url, customHubs)
      && !isNeutralLaunchpad(tab.url)
      && !isAuthSink(tab.url)
    ) {
      const bucket = leftoverByDomain.get(tab.registrableDomain) ?? [];
      bucket.push(idx);
      leftoverByDomain.set(tab.registrableDomain, bucket);
    }
  });

  if (input.freedomMode !== 'strict') {
    const minClusterSize = WAVE7_HIERARCHY.MIN_SUBGROUP_FLOOR;
    const clusters = Array.from(leftoverByDomain.entries())
      .filter(([, indices]) => indices.length >= minClusterSize)
      .sort((a, b) => b[1].length - a[1].length);
    const capped = input.freedomMode === 'balanced' ? clusters.slice(0, 2) : clusters;

    for (const [domain, indices] of capped) {
      const title = formatDomainClusterTitle(domain);
      if (title.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(title)) {
        const key = slugifyCategoryKey(title);
        const note = `Grouped ${indices.length} tabs from ${domain}.`;
        for (const idx of indices) acc.add(key, title, false, note, idx);
      }
    }
  }

  const gravityPlan = applyCurrentGroupGravity(tabs, { groups: acc.groups }, input.scopeMode, enabledCategories);
  return validateGroupPlan(gravityPlan, input);
}

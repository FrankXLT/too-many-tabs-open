/**
 * Wave 6 pure Chameleon Hub registry, Neutral Launchpad & Auth Sink classifiers,
 * search-epoch query & entity-token extractors, and scoped rule tuple helpers.
 * Zero storage, chrome.*, or AI imports.
 */

import type { DomainRuleTuple } from '../models/wave3Types';
import type {
  AnyRuleTuple,
  ChameleonHubDescriptor,
  ScopedCandidate,
  ScopedRule,
  ScopedRuleKind,
  ScopedRuleTuple,
} from '../models/wave6Types';
import {
  getRegistrableDomain,
  normalizeHostname,
  parseSearchQuery,
  scrubSecretsFromText,
} from '../utils/urlUtils';

/** Built-in Chameleon Hubs that host unrelated multi-project user intents. */
export const BUILTIN_CHAMELEON_HUBS: readonly ChameleonHubDescriptor[] = [
  { hubHost: 'drive.google.com', shortLabel: 'Drive', kind: 'drive', isCustom: false },
  { hubHost: 'docs.google.com', shortLabel: 'Docs', kind: 'drive', isCustom: false },
  { hubHost: 'sheets.google.com', shortLabel: 'Sheets', kind: 'drive', isCustom: false },
  { hubHost: 'slides.google.com', shortLabel: 'Slides', kind: 'drive', isCustom: false },
  { hubHost: 'github.com', shortLabel: 'github', kind: 'code', isCustom: false },
  { hubHost: 'gitlab.com', shortLabel: 'gitlab', kind: 'code', isCustom: false },
  { hubHost: 'youtube.com', shortLabel: 'YouTube', kind: 'media', isCustom: false },
  { hubHost: 'reddit.com', shortLabel: 'reddit', kind: 'forum', isCustom: false },
  { hubHost: 'notion.so', shortLabel: 'Notion', kind: 'notes', isCustom: false },
  { hubHost: 'wikipedia.org', shortLabel: 'Wikipedia', kind: 'wiki', isCustom: false },
  { hubHost: 'amazon.com', shortLabel: 'Amazon', kind: 'shopping', isCustom: false },
];

const BUILTIN_HUB_BY_HOST = new Map<string, ChameleonHubDescriptor>(
  BUILTIN_CHAMELEON_HUBS.map((desc) => [desc.hubHost, desc]),
);
const HUB_ALIAS_HOSTS: Record<string, string> = {
  'old.reddit.com': 'reddit.com',
  'new.reddit.com': 'reddit.com',
  'm.youtube.com': 'youtube.com',
  'music.youtube.com': 'youtube.com',
};
const AMAZON_REGIONAL_RE = /^amazon\.(com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2,3})$/;
const GOOGLE_SEARCH_HOST_RE = /^google\.[a-z]{2,}(?:\.[a-z]{2,})?$/;
const NEUTRAL_LAUNCHPAD_HOSTS = [
  'mail.google.com', 'outlook.live.com', 'outlook.office.com', 'outlook.office365.com',
  'proton.me', 'mail.proton.me', 'fastmail.com', 'app.fastmail.com',
  'chat.google.com', 'slack.com', 'app.slack.com', 'discord.com',
  'teams.microsoft.com', 'teams.live.com',
] as const;
const AUTH_SINK_HOSTS = [
  'accounts.google.com', 'login.microsoftonline.com', 'auth0.com', 'okta.com',
  'id.atlassian.com', 'appleid.apple.com', 'auth.wikimedia.org',
] as const;
const AUTH_SINK_PATH_RE = /(?:^|\/)(?:oauth2?|sso|saml|signin|oidc|login\/callback|auth\/callback)(?:\/|$)/i;

const SECRET_TOKEN_RE = /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{16,}|eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})*)(?![A-Za-z0-9])/i;
const SECRET_TOKEN_GLOBAL_RE = new RegExp(SECRET_TOKEN_RE.source, 'gi');
const RAW_EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const URL_IN_TEXT_RE = /https?:\/\/\S+/gi;
const LEADING_NOTIF_RE = /^\s*(?:\(\d+\+?\)|\[\d+\+?\])\s*/;
const HUB_SUFFIX_NOISE_RE = /\b(?:google\s+(?:drive|docs|sheets|slides)|amazon(?:\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2,3}))?|new\s+tab|github|gitlab|youtube|reddit|notion|wikipedia|home|dashboard|search|inbox)\b/gi;
const STOPWORD_TOKENS = new Set<string>([
  'the', 'and', 'for', 'with', 'from', 'your', 'that', 'this', 'page', 'file',
  'view', 'edit', 'open', 'tab', 'http', 'https', 'www', 'com', 'org', 'net',
  'html', 'php', 'app', 'web', 'docs', 'folder', 'drive', 'shared', 'untitled',
  'redacted', 'home', 'dashboard', 'search', 'inbox', 'new', 'login', 'signin',
]);
const GENERIC_PATH_SEGMENTS = new Set<string>([
  'drive', 'folders', 'file', 'document', 'spreadsheets', 'presentation', 'blob',
  'tree', 'issues', 'pull', 'pulls', 'wiki', 'dp', 'gp', 'watch', 'search',
  'u', '0', '1', 'd', 'r', 's', 'p', 'v', 'edit', 'view', 'users', 'user',
  'projects', 'repos', 'channels', 'shorts', 'comments', 'product', 'products',
]);
const RESERVED_CODE_OWNERS = new Set<string>([
  'search', 'settings', 'explore', 'notifications', 'marketplace', 'trending',
  'topics', 'login', 'signup', 'orgs', 'users', 'dashboard', 'pulls', 'issues',
  'sponsors', 'about', 'pricing', 'features', 'enterprise', 'security', 'new',
]);
const DRIVE_RESOURCE_RE = /\/(?:folders|file\/d|document\/d|spreadsheets\/d|presentation\/d)\/([A-Za-z0-9_-]{8,64})(?:[/?#]|$)/;
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

interface ParsedUrlOrHost {
  host: string;
  port: string;
  pathname: string;
  url: URL;
}

function parseUrlOrHost(input: string): ParsedUrlOrHost | null {
  const trimmed = input.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) return null;
  let parsed: URL;
  if (trimmed.includes('://')) {
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  } else {
    if (trimmed.includes('@') || /^[/?#\\]/.test(trimmed)) return null;
    try {
      parsed = new URL(`http://${trimmed}`);
    } catch {
      return null;
    }
  }
  let host = normalizeHostname(parsed.hostname);
  if (!host) return null;
  if (host.startsWith('www.') && host.length > 4) host = host.slice(4);
  const port = parsed.port && parsed.port !== '80' && parsed.port !== '443' ? parsed.port : '';
  return { host, port, pathname: parsed.pathname, url: parsed };
}

function formatHostPort(host: string, port: string): string {
  const bracketed = host.includes(':') ? `[${host}]` : host;
  return port ? `${bracketed}:${port}` : bracketed;
}

function isPrivateRfc1918Ipv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const a = nums[0] ?? -1;
  const b = nums[1] ?? -1;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isLanOrLoopbackHost(host: string): boolean {
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (isPrivateRfc1918Ipv4(host)) return true;
  return (
    host.endsWith('.lan')
    || host.endsWith('.local')
    || host.endsWith('.home.arpa')
    || host.endsWith('.internal')
  );
}

function deriveCustomHubLabel(host: string): string {
  const clean = host.replace(/^\[|\]$/g, '').split(':')[0] ?? host;
  return clean.split('.')[0] || host;
}

function containsUnsafeSecret(text: string): boolean {
  RAW_EMAIL_RE.lastIndex = 0;
  return SECRET_TOKEN_RE.test(text) || RAW_EMAIL_RE.test(text);
}

function scrubQueryOrTitleSecrets(text: string): string {
  return scrubSecretsFromText(text)
    .replace(URL_IN_TEXT_RE, ' ')
    .replace(SECRET_TOKEN_GLOBAL_RE, ' ')
    .replace(RAW_EMAIL_RE, ' ')
    .replace(/\bredacted\b/gi, ' ');
}

/** Returns normalized `<host>` or `<host>:<port>` (lowercase, `www.` stripped). */
export function getNormalizedHostPort(urlOrHost: string): string | null {
  const parsed = parseUrlOrHost(urlOrHost);
  return parsed ? formatHostPort(parsed.host, parsed.port) : null;
}

/** Strictly normalizes a user-entered custom hub host, rejecting paths, wildcards, emails, secrets, and bare TLDs. */
export function normalizeCustomHubHost(raw: string): string | null {
  if (containsUnsafeSecret(raw)) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || /[\s\x00-\x1f\x7f*\/?#\\@:]/.test(trimmed)) return null;
  let host = trimmed.replace(/\.+$/, '');
  if (host.startsWith('www.') && host.length > 4) host = host.slice(4);
  if (host.length > 253 || !HOST_LABEL_RE.test(host)) return null;
  const tld = host.split('.').pop() ?? '';
  if (tld.length < 2 || /^\d+$/.test(tld)) return null;
  return host;
}

/** Classifies a URL or host against built-in, LAN/port, and custom Chameleon Hubs. */
export function classifyChameleonHub(
  urlOrHost: string,
  customHubs?: readonly string[],
): ChameleonHubDescriptor | null {
  const parsed = parseUrlOrHost(urlOrHost);
  if (!parsed) return null;
  const { host, port } = parsed;
  const canonicalHost = HUB_ALIAS_HOSTS[host] ?? host;
  const exact = BUILTIN_HUB_BY_HOST.get(canonicalHost);
  if (exact) return exact;
  if (host === 'wikipedia.org' || host.endsWith('.wikipedia.org')) {
    return BUILTIN_HUB_BY_HOST.get('wikipedia.org') ?? null;
  }
  if (AMAZON_REGIONAL_RE.test(host)) {
    return { hubHost: host, shortLabel: 'Amazon', kind: 'shopping', isCustom: false };
  }
  if (host === 'localhost' || (port !== '' && isLanOrLoopbackHost(host))) {
    const hostPort = formatHostPort(host, port);
    return { hubHost: hostPort, shortLabel: hostPort, kind: 'lan_port', isCustom: false };
  }
  for (const rawCustom of customHubs ?? []) {
    const custom = normalizeCustomHubHost(rawCustom);
    if (custom && (host === custom || host.endsWith(`.${custom}`))) {
      return { hubHost: custom, shortLabel: deriveCustomHubLabel(custom), kind: 'custom', isCustom: true };
    }
  }
  return null;
}

/** Returns true when `urlOrHost` matches a built-in, LAN/port, or custom Chameleon Hub. */
export function isChameleonHub(urlOrHost: string, customHubs?: readonly string[]): boolean {
  return classifyChameleonHub(urlOrHost, customHubs) !== null;
}

/** Alias for `isChameleonHub` used by scoped-rule gating callers. */
export function isScopedHubHost(urlOrHost: string, customHubs?: readonly string[]): boolean {
  return classifyChameleonHub(urlOrHost, customHubs) !== null;
}

/** Returns true for neutral communication/inbox launchpads that should not create intent bonds. */
export function isNeutralLaunchpad(url: string): boolean {
  const parsed = parseUrlOrHost(url);
  if (!parsed) return false;
  return NEUTRAL_LAUNCHPAD_HOSTS.some(
    (lp) => parsed.host === lp || parsed.host.endsWith(`.${lp}`),
  );
}

/** Returns true for OAuth/SSO/SAML sign-in sinks that should never pollute tab provenance. */
export function isAuthSink(url: string): boolean {
  const parsed = parseUrlOrHost(url);
  if (!parsed) return false;
  const hostMatch = AUTH_SINK_HOSTS.some(
    (authHost) => parsed.host === authHost || parsed.host.endsWith(`.${authHost}`),
  );
  return hostMatch || AUTH_SINK_PATH_RE.test(parsed.pathname);
}

/** Extracts and scrubs a search-engine query from supported search URLs (max 60 chars). */
export function extractSearchEpochQuery(url: string): string | null {
  const parsed = parseUrlOrHost(url);
  if (!parsed) return null;
  const { host, pathname, url: parsedUrl } = parsed;
  let rawQuery: string | null = null;
  if (GOOGLE_SEARCH_HOST_RE.test(host) && pathname.startsWith('/search')) {
    rawQuery = parsedUrl.searchParams.get('q') ?? parseSearchQuery(url);
  } else if (host === 'duckduckgo.com') {
    rawQuery = parsedUrl.searchParams.get('q') ?? parseSearchQuery(url);
  } else if (
    (host === 'bing.com' || host === 'search.brave.com' || host === 'kagi.com' || host === 'github.com')
    && pathname.startsWith('/search')
  ) {
    rawQuery = parsedUrl.searchParams.get('q');
  } else if (host === 'perplexity.ai' && pathname.startsWith('/search')) {
    rawQuery = parsedUrl.searchParams.get('q');
    if (!rawQuery && pathname.length > '/search/'.length) {
      const rawSlug = pathname.slice('/search/'.length).split('/')[0] ?? '';
      let slug = rawSlug;
      try { slug = decodeURIComponent(rawSlug); } catch { slug = rawSlug; }
      rawQuery = slug.replace(/-(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{8,}$/, '').replace(/-/g, ' ');
    }
  }
  if (!rawQuery) return null;
  const cleaned = scrubQueryOrTitleSecrets(rawQuery).replace(/\s+/g, ' ').trim().slice(0, 60).trim();
  return cleaned.length > 0 ? cleaned : null;
}

function scrubTitleForTokens(title: string): string {
  let cleaned = title.replace(LEADING_NOTIF_RE, '').replace(LEADING_NOTIF_RE, '');
  cleaned = scrubQueryOrTitleSecrets(cleaned).replace(HUB_SUFFIX_NOISE_RE, ' ');
  return cleaned;
}

function pushCleanTokens(rawText: string, target: string[], seen: Set<string>, limit: number): void {
  const parts = rawText.toLowerCase().split(/[^a-z0-9]+/);
  for (const token of parts) {
    if (target.length >= limit) return;
    if (token.length < 2 || /^\d+$/.test(token) || /^[a-f0-9]{12,}$/.test(token)) continue;
    if (STOPWORD_TOKENS.has(token) || seen.has(token)) continue;
    seen.add(token);
    target.push(token);
  }
}

/** Extracts up to 8 distinctive lowercase entity tokens from tab title and safe URL segments. */
export function extractEntityTokens(title: string, url?: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  pushCleanTokens(scrubTitleForTokens(title), tokens, seen, 8);
  if (url && tokens.length < 8) {
    const parsed = parseUrlOrHost(url);
    if (parsed) {
      const regDomain = getRegistrableDomain(parsed.host);
      if (regDomain && parsed.host !== regDomain && parsed.host.endsWith(`.${regDomain}`)) {
        const subPart = parsed.host.slice(0, parsed.host.length - regDomain.length - 1);
        pushCleanTokens(subPart, tokens, seen, 8);
      }
      for (const seg of parsed.pathname.split('/')) {
        if (tokens.length >= 8) break;
        const lower = seg.toLowerCase();
        if (!lower || GENERIC_PATH_SEGMENTS.has(lower)) continue;
        if (/^(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{8,}$/.test(seg) || seg.length >= 20) continue;
        pushCleanTokens(scrubQueryOrTitleSecrets(seg), tokens, seen, 8);
      }
    }
  }
  return tokens;
}

/** Extracts a case-sensitive resource ID from Drive/Docs/Sheets/Slides (or fallback hub) URLs. */
export function extractResourceId(url: string): string | null {
  const parsed = parseUrlOrHost(url);
  if (!parsed) return null;
  const driveMatch = DRIVE_RESOURCE_RE.exec(parsed.pathname);
  if (driveMatch?.[1]) return driveMatch[1];
  if (parsed.host === 'youtube.com' || parsed.host === 'm.youtube.com') {
    const v = parsed.url.searchParams.get('v');
    if (v && /^[A-Za-z0-9_-]{8,64}$/.test(v)) return v;
    const shorts = /^\/shorts\/([A-Za-z0-9_-]{8,64})(?:\/|$)/.exec(parsed.pathname);
    if (shorts?.[1]) return shorts[1];
  }
  if (AMAZON_REGIONAL_RE.test(parsed.host)) {
    const asin = /\/(?:dp|gp\/product)\/([A-Z0-9]{8,16})(?:[/?#]|$)/.exec(parsed.pathname);
    if (asin?.[1]) return asin[1];
  }
  if (parsed.host === 'notion.so') {
    const notionId = /(?:^|[-/])([a-f0-9]{32})(?:\/|$)/.exec(parsed.pathname);
    if (notionId?.[1]) return notionId[1];
  }
  return null;
}

/** Formats a human-readable scoped rule label such as `Drive · "paperless"` or `github · owner/repo`. */
export function formatScopedRuleLabel(
  hubHost: string,
  scopeKind: ScopedRuleKind,
  scopeValue: string,
): string {
  if (scopeKind === 'h') return scopeValue;
  const desc = classifyChameleonHub(hubHost);
  const shortLabel = desc?.shortLabel ?? deriveCustomHubLabel(hubHost);
  if (scopeKind === 't') return `${shortLabel} · "${scopeValue}"`;
  if (scopeKind === 'p') return `${shortLabel} · ${scopeValue}`;
  const preview = scopeValue.length <= 10 ? scopeValue : `${scopeValue.slice(0, 8)}…`;
  return `${shortLabel} · ${preview}`;
}

function extractPathScopeValue(hub: ChameleonHubDescriptor, pathname: string): string | null {
  if (hub.kind === 'code') {
    const match = /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)(?:\/|$)/.exec(pathname);
    if (!match?.[1] || !match[2]) return null;
    const owner = match[1].toLowerCase();
    const repo = match[2].replace(/\.git$/i, '').toLowerCase();
    if (!repo || RESERVED_CODE_OWNERS.has(owner)) return null;
    const combined = `${owner}/${repo}`;
    return combined.length <= 64 ? combined : null;
  }
  if (hub.kind === 'forum') {
    const match = /^\/r\/([A-Za-z0-9_]{2,48})(?:\/|$)/i.exec(pathname);
    return match?.[1] ? `r/${match[1].toLowerCase()}` : null;
  }
  return null;
}

/** Extracts ordered scoped rule candidates (`'h'`, `'p'`, `'t'`, `'r'`) for a Chameleon Hub tab. */
export function extractScopedCandidates(
  url: string,
  title?: string,
  customHubs?: readonly string[],
): ScopedCandidate[] {
  const hub = classifyChameleonHub(url, customHubs);
  const parsed = parseUrlOrHost(url);
  if (!hub || !parsed) return [];
  const makeCandidate = (scopeKind: ScopedRuleKind, scopeValue: string): ScopedCandidate => ({
    hubHost: hub.hubHost,
    scopeKind,
    scopeValue,
    displayLabel: formatScopedRuleLabel(hub.hubHost, scopeKind, scopeValue),
  });
  const candidates: ScopedCandidate[] = [];
  if (hub.kind === 'lan_port' && parsed.port) {
    candidates.push(makeCandidate('h', hub.hubHost));
  }
  const pathScope = extractPathScopeValue(hub, parsed.pathname);
  if (pathScope && (hub.kind === 'code' || hub.kind === 'forum')) {
    candidates.push(makeCandidate('p', pathScope));
  }
  const titleTokens = title ? extractEntityTokens(title) : [];
  const firstToken = titleTokens[0];
  if (firstToken && firstToken.length >= 2 && firstToken.length <= 48) {
    candidates.push(makeCandidate('t', firstToken));
  }
  const resourceId = extractResourceId(url);
  if (resourceId) {
    candidates.push(makeCandidate('r', resourceId));
  }
  return candidates;
}

/** Returns the preferred scoped rule candidate for a Chameleon Hub tab, or null if none exists. */
export function extractScopedCandidate(
  url: string,
  title?: string,
  customHubs?: readonly string[],
): ScopedCandidate | null {
  return extractScopedCandidates(url, title, customHubs)[0] ?? null;
}

function isValidHostPortScope(value: string): boolean {
  if (!value || value.includes('://') || /[@/?#\\]/.test(value)) return false;
  const parsed = parseUrlOrHost(value);
  if (!parsed || !parsed.port || parsed.pathname !== '/') return false;
  if (parsed.url.username || parsed.url.password || parsed.url.search || parsed.url.hash) return false;
  if (formatHostPort(parsed.host, parsed.port).toLowerCase() !== value.toLowerCase()) return false;
  const portNum = Number(parsed.port);
  return Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
}

function isValidScopedValue(kind: ScopedRuleKind, value: string): boolean {
  if (!value || /[\x00-\x1f\x7f]/.test(value) || containsUnsafeSecret(value)) return false;
  if (kind === 'r') return /^[A-Za-z0-9_-]{4,64}$/.test(value);
  if (kind === 'h') return !/\s/.test(value) && isValidHostPortScope(value);
  if (kind === 'p') return value.length <= 64 && /^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(value);
  return (
    value.length >= 2
    && value.length <= 48
    && value === value.toLowerCase()
    && value === value.trim()
    && !/\s{2,}/.test(value)
    && /[a-z0-9].*[a-z0-9]/.test(value)
  );
}

/** Validates and parses either a 5-element domain rule tuple or a 7-element scoped rule tuple. */
export function parseAnyRuleTuple(raw: unknown): AnyRuleTuple | null {
  if (!Array.isArray(raw) || (raw.length !== 5 && raw.length !== 7)) return null;
  const [rawHost, categoryKey, hitCount, lastUsedEpochMin, pinnedFlag] = raw;
  if (typeof rawHost !== 'string' || typeof categoryKey !== 'string') return null;
  if (containsUnsafeSecret(rawHost)) return null;
  const host = rawHost.trim().toLowerCase();
  if (!host || host.length > 253 || /[\s\x00-\x1f\x7f/?#\\@]/.test(host)) return null;
  if (!categoryKey || categoryKey.length > 80 || /[\s\x00-\x1f\x7f]/.test(categoryKey) || containsUnsafeSecret(categoryKey)) {
    return null;
  }
  if (typeof hitCount !== 'number' || !Number.isInteger(hitCount) || hitCount < 0) return null;
  if (typeof lastUsedEpochMin !== 'number' || !Number.isFinite(lastUsedEpochMin) || lastUsedEpochMin < 0) return null;
  if (pinnedFlag !== 0 && pinnedFlag !== 1) return null;
  if (raw.length === 5) {
    return [host, categoryKey, hitCount, lastUsedEpochMin, pinnedFlag] satisfies DomainRuleTuple;
  }
  const [, , , , , scopeKind, scopeValue] = raw;
  if (scopeKind !== 'p' && scopeKind !== 'r' && scopeKind !== 'h' && scopeKind !== 't') return null;
  if (typeof scopeValue !== 'string' || !isValidScopedValue(scopeKind, scopeValue)) return null;
  return [host, categoryKey, hitCount, lastUsedEpochMin, pinnedFlag, scopeKind, scopeValue] satisfies ScopedRuleTuple;
}

/** Returns the canonical deduplication key for either a 5-element or 7-element rule tuple. */
export function getRuleIdentityKey(tuple: AnyRuleTuple): string {
  if (tuple.length === 5) return `host::${tuple[0].toLowerCase()}`;
  const normVal = tuple[5] === 'r' ? tuple[6] : tuple[6].toLowerCase();
  return `scoped::${tuple[0].toLowerCase()}::${tuple[5]}::${normVal}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Checks whether a tab URL and title satisfy a hydrated Wave 6 `ScopedRule`. */
export function matchesScopedRule(url: string, title: string, rule: ScopedRule): boolean {
  const parsed = parseUrlOrHost(url);
  if (!parsed) return false;
  if (rule.scopeKind === 'h') {
    const hostPort = formatHostPort(parsed.host, parsed.port).toLowerCase();
    const ruleHub = rule.hubHost.toLowerCase();
    return hostPort === rule.scopeValue.toLowerCase() && (ruleHub === hostPort || ruleHub === parsed.host);
  }
  const ruleHub = rule.hubHost.toLowerCase().replace(/^www\./, '');
  const urlCanonicalHost = HUB_ALIAS_HOSTS[parsed.host] ?? parsed.host;
  const hostMatches = urlCanonicalHost === ruleHub || urlCanonicalHost.endsWith(`.${ruleHub}`);
  if (!hostMatches) return false;
  if (rule.scopeKind === 'p') {
    const prefix = `/${rule.scopeValue.toLowerCase()}`;
    const lowerPath = parsed.pathname.toLowerCase();
    return lowerPath === prefix || lowerPath.startsWith(`${prefix}/`);
  }
  if (rule.scopeKind === 'r') {
    return extractResourceId(url) === rule.scopeValue;
  }
  const normalizedTitle = scrubTitleForTokens(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!normalizedTitle) return false;
  const boundaryRe = new RegExp(`(?:^|\\s)${escapeRegex(rule.scopeValue.toLowerCase())}(?:\\s|$)`);
  return boundaryRe.test(normalizedTitle);
}

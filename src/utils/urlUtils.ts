/**
 * URL normalization, secret redaction, eTLD+1 extraction, protected-domain
 * matching, and dormant search-query parsing utilities (zero imports).
 */

export const RESTRICTED_PROTOCOLS = [
  'chrome:', 'chrome-extension:', 'chrome-search:', 'edge:', 'devtools:',
  'about:', 'data:', 'blob:', 'javascript:', 'view-source:',
] as const;

export const SENSITIVE_QUERY_PARAMS = new Set<string>([
  'access_token', 'id_token', 'token', 'code', 'api_key', 'apikey', 'key',
  'api-key', 'x-api-key', 'x-goog-api-key',
  'sig', 'signature', 'session', 'session_id', 'sessionid', 'auth',
  'authorization', 'jwt', 'secret', 'password', 'passwd', 'oauth_token',
  'refresh_token', 'client_secret', 'x-amz-signature', 'x-amz-security-token',
  'x-goog-signature', 'x-goog-credential',
]);

export const SENSITIVE_HASH_KEYS = new Set<string>(SENSITIVE_QUERY_PARAMS);

export const MULTI_PART_PUBLIC_SUFFIXES = new Set<string>([
  'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'com.au', 'net.au', 'org.au',
  'edu.au', 'gov.au', 'co.jp', 'ne.jp', 'or.jp', 'co.nz', 'org.nz',
  'com.br', 'co.in', 'co.za', 'com.mx', 'co.kr',
]);

const GROUPABLE_PROTOCOLS = new Set<string>(['http:', 'https:', 'file:']);
const SEARCH_PARAM_KEYS = ['q', 'query', 'p', 'search_query'] as const;
const SEARCH_ENGINE_HOSTS = [
  'bing.com', 'duckduckgo.com', 'search.yahoo.com', 'youtube.com',
  'kagi.com', 'brave.com',
] as const;
const GOOGLE_HOST_PATTERN = /(^|\.)google\.[a-z]{2,}(\.[a-z]{2,})?$/;
const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;

export interface RedactUrlResult {
  sanitizedUrl: string;
  redacted: boolean;
}

export interface UrlSignals {
  subdomainHost: string;
  pathStem: string;
  registrableDomain: string;
  redacted: boolean;
  isRestricted: boolean;
}

function tryParseUrl(rawUrl: string): URL | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function decodeKeySafe(rawKey: string): string {
  try {
    return decodeURIComponent(rawKey);
  } catch {
    return rawKey;
  }
}

function hasSensitiveHashFragment(hash: string): boolean {
  if (!hash || hash.length <= 1) return false;
  for (const part of hash.slice(1).split(/[&?;#]/)) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = decodeKeySafe(part.slice(0, eqIndex)).trim().toLowerCase();
    if (SENSITIVE_HASH_KEYS.has(key)) return true;
  }
  return false;
}

/** Strips userinfo, sensitive query parameters, and sensitive hash fragments. */
export function redactUrl(rawUrl: string): RedactUrlResult {
  const parsed = tryParseUrl(rawUrl);
  if (!parsed) return { sanitizedUrl: rawUrl, redacted: false };

  let redacted = false;
  if (parsed.username !== '' || parsed.password !== '') {
    parsed.username = '';
    parsed.password = '';
    redacted = true;
  }

  const keysToDelete = new Set<string>();
  parsed.searchParams.forEach((_value, key) => {
    if (SENSITIVE_QUERY_PARAMS.has(key.trim().toLowerCase())) keysToDelete.add(key);
  });
  keysToDelete.forEach((key) => {
    parsed.searchParams.delete(key);
    redacted = true;
  });

  if (hasSensitiveHashFragment(parsed.hash)) {
    parsed.hash = '';
    redacted = true;
  }

  return { sanitizedUrl: redacted ? parsed.toString() : rawUrl, redacted };
}

/** Lowercases hostname, strips IPv6 brackets, strips `:port`, and strips trailing dots. */
export function normalizeHostname(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (!host) return '';

  if (host.startsWith('[')) {
    const closeBracket = host.indexOf(']');
    if (closeBracket > 0) host = host.slice(1, closeBracket);
  } else {
    const firstColon = host.indexOf(':');
    if (firstColon > -1 && firstColon === host.lastIndexOf(':')) {
      host = host.slice(0, firstColon);
    }
  }

  return host.replace(/\.+$/, '');
}

/** Extracts eTLD+1 using `MULTI_PART_PUBLIC_SUFFIXES`; preserves IPs, `localhost`, and `.lan` hosts. */
export function getRegistrableDomain(hostname: string): string {
  const normalized = normalizeHostname(hostname);
  if (!normalized) return '';
  if (IPV4_PATTERN.test(normalized) || normalized.includes(':')) return normalized;

  const labels = normalized.split('.').filter((label) => label.length > 0);
  if (labels.length <= 2) return normalized;

  const secondLast = labels[labels.length - 2];
  const last = labels[labels.length - 1];
  if (!secondLast || !last) return normalized;

  const lastTwo = `${secondLast}.${last}`;
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    const thirdLast = labels[labels.length - 3];
    return thirdLast ? `${thirdLast}.${lastTwo}` : lastTwo;
  }
  return lastTwo;
}

/** Returns `true` for groupable URLs (`http:`, `https:`, `file:`). */
export function isGroupableUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  const parsed = tryParseUrl(rawUrl);
  return parsed ? GROUPABLE_PROTOCOLS.has(parsed.protocol.toLowerCase()) : false;
}

const MAX_PATH_STEM_LEN = 80;
const MAX_PATH_SEGMENTS = 4;
const REDACTED_SEGMENT = 'redacted';

const JWT_SEGMENT_PATTERN = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/;
const GOOGLE_KEY_SEGMENT_RE = /AIza[0-9A-Za-z_-]{20,}/;
const EMAIL_SEGMENT_PATTERN = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/;
const UUID_SEGMENT_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID_SEGMENT_PATTERN = /^[0-9a-f]{8,}$/i;
const NUMERIC_ID_SEGMENT_PATTERN = /^\d{4,}$/;
const BASE64_CHARS_PATTERN = /^[A-Za-z0-9_+-]+=*$/;

function isOpaqueTokenPart(part: string): boolean {
  return (
    HEX_ID_SEGMENT_PATTERN.test(part) ||
    /^\d{6,}$/.test(part) ||
    (part.length >= 8 && /[A-Za-z]/.test(part) && /\d/.test(part)) ||
    (part.length >= 12 && countCaseTransitions(part) >= 4) ||
    (part.length >= 16 &&
      ((part.includes('_') && /[A-Z]/.test(part) && /[a-z]/.test(part)) ||
        /^[A-Z0-9_]{16,}$/.test(part)))
  );
}

function hasNaturalHyphenatedWord(segment: string): boolean {
  if (!segment.includes('-')) return false;
  const parts = segment.split('-').filter(Boolean);
  if (parts.some(isOpaqueTokenPart)) return false;
  return parts.some((part) => /^[A-Za-z]{3,}$/.test(part));
}

function countCaseTransitions(segment: string): number {
  return (segment.match(/[a-z][A-Z]|[A-Z][a-z]/g) ?? []).length;
}

function isOpaqueBase64Url(segment: string): boolean {
  if (segment.length < 16 || !BASE64_CHARS_PATTERN.test(segment)) return false;
  if (hasNaturalHyphenatedWord(segment)) return false;
  return (
    countCaseTransitions(segment) >= 4 ||
    (segment.includes('_') && /[A-Z]/.test(segment) && /[a-z]/.test(segment)) ||
    /^[A-Z0-9_]{16,}$/.test(segment)
  );
}

function isSensitivePathSegment(segment: string): boolean {
  if (GOOGLE_KEY_SEGMENT_RE.test(segment)) return true;
  if (EMAIL_SEGMENT_PATTERN.test(segment)) return true;
  if (JWT_SEGMENT_PATTERN.test(segment)) return true;
  if (UUID_SEGMENT_PATTERN.test(segment)) return true;
  if (HEX_ID_SEGMENT_PATTERN.test(segment)) return true;
  if (NUMERIC_ID_SEGMENT_PATTERN.test(segment)) return true;
  if (
    segment.length >= 8 &&
    BASE64_CHARS_PATTERN.test(segment) &&
    /[A-Za-z]/.test(segment) &&
    /\d/.test(segment) &&
    !hasNaturalHyphenatedWord(segment)
  ) {
    return true;
  }
  return isOpaqueBase64Url(segment);
}

/** Extracts redacted `subdomainHost`, 4-segment `pathStem` (<= 80 chars, opaque segments replaced with `redacted`), and `registrableDomain`. */
export function extractUrlSignals(rawUrl: string): UrlSignals {
  const parsed = tryParseUrl(rawUrl);
  const protocol = parsed?.protocol.toLowerCase() ?? '';
  const restricted = !parsed
    || (RESTRICTED_PROTOCOLS as readonly string[]).includes(protocol)
    || !GROUPABLE_PROTOCOLS.has(protocol);

  if (restricted || !parsed) {
    return { subdomainHost: '', pathStem: '', registrableDomain: '', redacted: false, isRestricted: true };
  }

  const { sanitizedUrl, redacted } = redactUrl(rawUrl);
  const cleanParsed = tryParseUrl(sanitizedUrl) ?? parsed;
  const subdomainHost = normalizeHostname(cleanParsed.hostname);
  const registrableDomain = getRegistrableDomain(subdomainHost);
  let pathRedacted = false;
  const mappedSegments = cleanParsed.pathname
    .split('/')
    .map((seg) => seg.split(';', 1)[0] ?? '')
    .filter((seg) => seg.length > 0)
    .slice(0, MAX_PATH_SEGMENTS)
    .map((seg) => {
      if (isSensitivePathSegment(seg) || isSensitivePathSegment(decodeKeySafe(seg))) {
        pathRedacted = true;
        return REDACTED_SEGMENT;
      }
      return seg;
    });

  const collapsedSegments: string[] = [];
  for (const seg of mappedSegments) {
    if (seg === REDACTED_SEGMENT && collapsedSegments[collapsedSegments.length - 1] === REDACTED_SEGMENT) {
      continue;
    }
    collapsedSegments.push(seg);
  }

  const rawPathStem = collapsedSegments.length > 0 ? `/${collapsedSegments.join('/')}` : '/';
  const pathStem =
    rawPathStem.length > MAX_PATH_STEM_LEN
      ? rawPathStem.slice(0, MAX_PATH_STEM_LEN).replace(/\/+$/, '') || '/'
      : rawPathStem;

  return {
    subdomainHost,
    pathStem,
    registrableDomain,
    redacted: redacted || pathRedacted,
    isRestricted: false,
  };
}

function canonicalizePatternHost(rawHost: string): string | null {
  const normalized = normalizeHostname(rawHost);
  if (!normalized) return null;
  const candidate = normalized.includes(':') ? `[${normalized}]` : normalized;
  const parsed = tryParseUrl(`http://${candidate}`);
  if (!parsed) return null;
  return normalizeHostname(parsed.hostname) || null;
}

/** Parses an exact or `*.suffix` protected-domain pattern into canonical punycode host form. */
export function parseProtectedPattern(pattern: string): { wildcard: boolean; host: string } | null {
  const trimmed = pattern.trim();
  if (!trimmed) return null;
  const withoutScheme = trimmed.replace(/^[a-zA-Z][a-zA-Z\d+.-]*:\/\//, '');
  const rawAuthority = withoutScheme.split(/[/?#\\]/, 1)[0] ?? '';
  const atIndex = rawAuthority.lastIndexOf('@');
  const authority = atIndex >= 0 ? rawAuthority.slice(atIndex + 1) : rawAuthority;
  if (!authority) return null;

  if (authority.startsWith('*.')) {
    const suffix = canonicalizePatternHost(authority.slice(2));
    return suffix ? { wildcard: true, host: suffix } : null;
  }
  const exact = canonicalizePatternHost(authority);
  return exact ? { wildcard: false, host: exact } : null;
}

/** Checks exact hostname match or `*.suffix` label-boundary wildcard match. */
export function matchesProtectedDomain(rawUrl: string, protectedDomains: string[]): boolean {
  const parsed = tryParseUrl(rawUrl);
  if (!parsed) return false;
  const host = normalizeHostname(parsed.hostname);
  if (!host) return false;

  for (const rawPattern of protectedDomains) {
    const entry = parseProtectedPattern(rawPattern);
    if (!entry) continue;
    if (entry.wildcard ? host.endsWith(`.${entry.host}`) : host === entry.host) {
      return true;
    }
  }
  return false;
}

/** Dormant Wave 4 helper extracting `q`, `query`, `p`, or `search_query` from search hosts. */
export function parseSearchQuery(rawUrl: string): string | null {
  const parsed = tryParseUrl(rawUrl);
  if (!parsed) return null;
  const host = normalizeHostname(parsed.hostname);
  const isSearchHost = GOOGLE_HOST_PATTERN.test(host)
    || SEARCH_ENGINE_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
  if (!isSearchHost) return null;

  for (const key of SEARCH_PARAM_KEYS) {
    const trimmed = parsed.searchParams.get(key)?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

/** Converts a category label into a lowercase alphanumeric slug (`'category'` fallback). */
export function slugifyCategoryKey(label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug : 'category';
}

const SECRET_EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const SECRET_GOOGLE_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;

/** Replaces email addresses, JWTs, and Google API keys in free text with `redacted`. */
export function scrubSecretsFromText(text: string): string {
  return text
    .replace(SECRET_GOOGLE_KEY_RE, 'redacted')
    .replace(SECRET_JWT_RE, 'redacted')
    .replace(SECRET_EMAIL_RE, 'redacted');
}

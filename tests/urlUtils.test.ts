import { describe, expect, it } from 'vitest';
import {
  extractUrlSignals,
  isGroupableUrl,
  matchesProtectedDomain,
  parseSearchQuery,
  redactUrl,
  slugifyCategoryKey,
} from '../src/utils/urlUtils';

describe('redactUrl', () => {
  it('strips user:pass@ userinfo and marks redacted true', () => {
    const result = redactUrl('https://alice:s3cr3t@app.example.com/dashboard');
    expect(result.redacted).toBe(true);
    expect(result.sanitizedUrl).toBe('https://app.example.com/dashboard');
    expect(result.sanitizedUrl).not.toContain('alice');
    expect(result.sanitizedUrl).not.toContain('s3cr3t');
  });

  it('strips sensitive query params case-insensitively while preserving safe params', () => {
    const raw =
      'https://example.com/search?q=solar&access_token=t1&ID_TOKEN=t2&Token=t3'
      + '&code=c4&Api_Key=k5&KEY=k6&sig=s7&SESSION=s8&Auth=a9&page=2&state=CA';
    const result = redactUrl(raw);
    expect(result.redacted).toBe(true);

    const parsed = new URL(result.sanitizedUrl);
    for (const key of [
      'access_token', 'ID_TOKEN', 'Token', 'code',
      'Api_Key', 'KEY', 'sig', 'SESSION', 'Auth',
    ]) {
      expect(parsed.searchParams.has(key)).toBe(false);
    }
    expect(parsed.searchParams.get('q')).toBe('solar');
    expect(parsed.searchParams.get('page')).toBe('2');
    expect(parsed.searchParams.get('state')).toBe('CA');
  });

  it('clears hash fragments with sensitive keys while keeping safe anchors', () => {
    const sensitive = redactUrl('https://app.example.com/callback#access_token=abc&expires_in=3600');
    expect(sensitive.redacted).toBe(true);
    expect(sensitive.sanitizedUrl).toBe('https://app.example.com/callback');

    const safe = redactUrl('https://docs.example.com/guide?page=2#section-2');
    expect(safe.redacted).toBe(false);
    expect(safe.sanitizedUrl).toBe('https://docs.example.com/guide?page=2#section-2');
  });

  it('handles invalid or empty URLs without throwing', () => {
    expect(redactUrl('')).toEqual({ sanitizedUrl: '', redacted: false });
    expect(redactUrl('not a valid url')).toEqual({
      sanitizedUrl: 'not a valid url',
      redacted: false,
    });
  });
});

describe('extractUrlSignals', () => {
  it('retains Google workspace subdomains', () => {
    expect(extractUrlSignals('https://mail.google.com/mail/u/0/').subdomainHost).toBe('mail.google.com');
    expect(extractUrlSignals('https://docs.google.com/document/d/123/edit').subdomainHost).toBe('docs.google.com');
    expect(extractUrlSignals('https://calendar.google.com/calendar/r').subdomainHost).toBe('calendar.google.com');
  });

  it('extracts pathStem capped at <= 4 segments with zero query or fragment', () => {
    const deep = extractUrlSignals('https://github.com/org/repo/issues/42/comments?token=secret#issue-1');
    expect(deep.pathStem).toBe('/org/repo/issues/42');
    expect(deep.redacted).toBe(true);
    expect(deep.isRestricted).toBe(false);

    const root = extractUrlSignals('https://example.com/?q=hello#top');
    expect(root.pathStem).toBe('/');
    expect(root.redacted).toBe(false);
  });

  it('redacts UUIDs, hex IDs, numeric IDs >= 4 digits, mixed opaque IDs, and base64url tokens while preserving natural slugs', () => {
    const uuidSignals = extractUrlSignals('https://logs.example.com/app/123e4567-e89b-12d3-a456-426614174000/logs');
    expect(uuidSignals.pathStem).toBe('/app/redacted/logs');
    expect(uuidSignals.redacted).toBe(true);

    const hex16 = extractUrlSignals('https://chat.example.com/c/674a1b2c3d4e5f60');
    expect(hex16.pathStem).toBe('/c/redacted');
    expect(hex16.redacted).toBe(true);

    const commitSha = extractUrlSignals('https://git.example.com/repo/commit/deadbeef1234');
    expect(commitSha.pathStem).toBe('/repo/commit/redacted');
    expect(commitSha.redacted).toBe(true);

    const longNum = extractUrlSignals('https://github.com/owner/repo/issues/1234');
    expect(longNum.pathStem).toBe('/owner/repo/issues/redacted');
    expect(longNum.redacted).toBe(true);

    for (const [url, expectedStem] of [
      ['https://github.com/owner/repo/issues/42', '/owner/repo/issues/42'],
      ['https://mail.google.com/mail/u/0', '/mail/u/0'],
      ['https://httpstat.example.com/status/202', '/status/202'],
    ] as const) {
      const shortNum = extractUrlSignals(url);
      expect(shortNum.pathStem).toBe(expectedStem);
      expect(shortNum.redacted).toBe(false);
    }

    const sheet = extractUrlSignals('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit');
    expect(sheet.pathStem).toBe('/spreadsheets/d/redacted/edit');
    expect(sheet.redacted).toBe(true);

    const asin = extractUrlSignals('https://shop.example.com/dp/B09G9FPHY6');
    expect(asin.pathStem).toBe('/dp/redacted');
    expect(asin.redacted).toBe(true);

    const video = extractUrlSignals('https://video.example.com/watch/dQw4w9WgXcQ');
    expect(video.pathStem).toBe('/watch/redacted');
    expect(video.redacted).toBe(true);

    const b64 = extractUrlSignals('https://files.example.com/share/AbCdEfGhIjKlMnOp/settings');
    expect(b64.pathStem).toBe('/share/redacted/settings');
    expect(b64.redacted).toBe(true);

    for (const slugPath of [
      '/blog/iphone-16-pro',
      '/docs/getting-started-with-typescript',
      '/blog/q4-2026-roadmap',
      '/privacy_policy_overview',
      '/acknowledgements',
      '/docs/GettingStartedGuide',
      '/files/report.pdf',
    ]) {
      const slugSignals = extractUrlSignals(`https://example.com${slugPath}`);
      expect(slugSignals.pathStem).toBe(slugPath);
      expect(slugSignals.redacted).toBe(false);
    }
  });

  it('redacts hyphenated tokens, Google API keys, padded base64, and percent-encoded segments while keeping filenames intact', () => {
    for (const token of [
      'xoxb-123456789-123456789-AbCdEfGhIjKl',
      'sk-proj-AbCdEf123456789012345678',
      '1Bxi-abc-9FMdKvBdBZjgmUUqptlbs74OgvE2upms',
      'tok-AbCdEfGhIjKlMnOp',
      'AIzaSyB9xK2m4pQ7-abc-rT5vW8yZ1n',
    ]) {
      const signals = extractUrlSignals(`https://api.example.com/v1/${token}/status`);
      expect(signals.pathStem).toBe('/v1/redacted/status');
      expect(signals.redacted).toBe(true);
    }

    const paddedB64 = extractUrlSignals('https://files.example.com/download/aB3dE5fG7hI9jK1lM2nO3pQ==');
    expect(paddedB64.pathStem).toBe('/download/redacted');
    expect(paddedB64.redacted).toBe(true);

    const encodedJwt = extractUrlSignals('https://app.example.com/auth/eyJhbGciOiJIUzI1NiJ9%2Epayload99');
    expect(encodedJwt.pathStem).toBe('/auth/redacted');
    expect(encodedJwt.redacted).toBe(true);

    const encodedUuid = extractUrlSignals('https://app.example.com/app/123e4567%2De89b%2D12d3%2Da456%2D426614174000/logs');
    expect(encodedUuid.pathStem).toBe('/app/redacted/logs');
    expect(encodedUuid.redacted).toBe(true);

    const filename = extractUrlSignals('https://cdn.example.com/files/report.pdf');
    expect(filename.pathStem).toBe('/files/report.pdf');
    expect(filename.redacted).toBe(false);
  });

  it('redacts email and percent-encoded email path segments', () => {
    for (const url of [
      'https://app.example.com/users/alice@example.com/profile',
      'https://app.example.com/users/alice%40example.com/profile',
    ]) {
      const signals = extractUrlSignals(url);
      expect(signals.pathStem).toBe('/users/redacted/profile');
      expect(signals.redacted).toBe(true);
    }
  });

  it('collapses consecutive redacted segments and caps pathStem at <= 80 chars', () => {
    const collapsed = extractUrlSignals('https://example.com/docs/12345/67890/settings');
    expect(collapsed.pathStem).toBe('/docs/redacted/settings');
    expect(collapsed.redacted).toBe(true);

    const veryLong = extractUrlSignals(
      `https://example.com/${'alpha-segment-'.repeat(3)}/${'beta-segment-'.repeat(3)}/tail`,
    );
    expect(veryLong.pathStem.length).toBeLessThanOrEqual(80);
    expect(veryLong.pathStem.endsWith('/')).toBe(false);

    const slashBoundary = extractUrlSignals(
      `https://example.com/${'g'.repeat(78)}/next/segment`,
    );
    expect(slashBoundary.pathStem).toBe(`/${'g'.repeat(78)}`);
    expect(slashBoundary.pathStem.length).toBe(79);
    expect(slashBoundary.redacted).toBe(false);
  });

  it('computes registrableDomain for multi-part suffixes, .lan hosts, IPv4, and localhost', () => {
    expect(extractUrlSignals('https://shop.bbc.co.uk/offers').registrableDomain).toBe('bbc.co.uk');
    expect(extractUrlSignals('https://app.example.com.au/home').registrableDomain).toBe('example.com.au');
    expect(extractUrlSignals('http://router.lan/admin').registrableDomain).toBe('router.lan');
    expect(extractUrlSignals('http://192.168.1.1:8080/status').registrableDomain).toBe('192.168.1.1');
    expect(extractUrlSignals('http://localhost:3000/app').registrableDomain).toBe('localhost');
  });

  it('marks restricted browser schemes and invalid URLs as isRestricted: true', () => {
    for (const url of [
      'chrome://settings/privacy',
      'chrome-extension://abcdef/popup.html',
      'about:blank',
      'not-a-url',
    ]) {
      expect(extractUrlSignals(url)).toEqual({
        subdomainHost: '',
        pathStem: '',
        registrableDomain: '',
        redacted: false,
        isRestricted: true,
      });
    }
  });
});

describe('matchesProtectedDomain', () => {
  it('matches exact hostnames case-insensitively with trailing dots or ports', () => {
    const rules = ['router.lan', 'Intranet.Example.COM'];
    expect(matchesProtectedDomain('http://ROUTER.LAN:8080/login', rules)).toBe(true);
    expect(matchesProtectedDomain('https://intranet.example.com./home', rules)).toBe(true);
    expect(matchesProtectedDomain('https://other.example.com/', rules)).toBe(false);
  });

  it('matches *.internal wildcard at label boundaries and rejects non-subdomain lookalikes', () => {
    const rules = ['*.internal'];
    expect(matchesProtectedDomain('https://foo.internal/api', rules)).toBe(true);
    expect(matchesProtectedDomain('https://a.b.internal:9443/ui', rules)).toBe(true);
    expect(matchesProtectedDomain('https://myinternal.com/', rules)).toBe(false);
    expect(matchesProtectedDomain('https://internal/', rules)).toBe(false);
  });

  it('rejects invalid and empty URLs', () => {
    expect(matchesProtectedDomain('', ['router.lan', '*.internal'])).toBe(false);
    expect(matchesProtectedDomain('not-a-url', ['router.lan', '*.internal'])).toBe(false);
  });

  it('canonicalizes IDN punycode and strips userinfo, query, and hash from protected patterns', () => {
    const rules = ['https://user:pass@router.lan?x=1#frag', 'münchen.de', '*.münchen.internal'];
    expect(matchesProtectedDomain('http://router.lan/admin', rules)).toBe(true);
    expect(matchesProtectedDomain('https://xn--mnchen-3ya.de/portal', rules)).toBe(true);
    expect(matchesProtectedDomain('https://app.xn--mnchen-3ya.internal/ui', rules)).toBe(true);
    expect(matchesProtectedDomain('https://user/login', rules)).toBe(false);
  });

  it('redacts nested hash/semicolon secrets, x-goog-api-key, matrix params, and JWT path segments', () => {
    const nested = redactUrl('https://app.example.com/#/cb#refresh_token=r1&x-goog-api-key=k2');
    expect(nested.redacted).toBe(true);
    expect(nested.sanitizedUrl).toBe('https://app.example.com/');

    const signals = extractUrlSignals('https://app.example.com/auth;jsessionid=abc/eyJhbGciOiJIUzI1NiJ9.payload99/view');
    expect(signals.redacted).toBe(true);
    expect(signals.pathStem).toBe('/auth/redacted/view');
    expect(signals.pathStem).not.toContain('jsessionid');
    expect(signals.pathStem).not.toContain('eyJhbGci');
  });
});

describe('isGroupableUrl, slugifyCategoryKey, and parseSearchQuery', () => {
  it('identifies groupable protocols only', () => {
    expect(isGroupableUrl('https://example.com')).toBe(true);
    expect(isGroupableUrl('http://localhost:5173')).toBe(true);
    expect(isGroupableUrl('file:///home/user/notes.html')).toBe(true);
    expect(isGroupableUrl('chrome://extensions')).toBe(false);
    expect(isGroupableUrl('about:blank')).toBe(false);
    expect(isGroupableUrl(undefined)).toBe(false);
  });

  it('slugifies category labels into lowercase hyphenated keys with fallback', () => {
    expect(slugifyCategoryKey('Work & Projects!')).toBe('work-projects');
    expect(slugifyCategoryKey('  Reading / Research 2026  ')).toBe('reading-research-2026');
    expect(slugifyCategoryKey('---!!!---')).toBe('category');
  });

  it('parses search queries from supported search engines and ignores non-search hosts', () => {
    expect(parseSearchQuery('https://www.google.com/search?q=solar+panels')).toBe('solar panels');
    expect(parseSearchQuery('https://duckduckgo.com/?q=vitest+config')).toBe('vitest config');
    expect(parseSearchQuery('https://www.youtube.com/results?search_query=ts+tips')).toBe('ts tips');
    expect(parseSearchQuery('https://search.yahoo.com/search?p=chrome+tabs')).toBe('chrome tabs');
    expect(parseSearchQuery('https://example.com/search?q=ignored')).toBeNull();
    expect(parseSearchQuery('invalid')).toBeNull();
  });
});

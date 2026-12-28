import { afterEach, describe, expect, it, vi } from 'vitest';
import { isSafeFaviconUrl, resolveFaviconCandidates } from '../src/ui/favicon';
import { createAutoDismissTimer } from '../src/ui/toastTimer';

describe('favicon URL resolver', () => {
  it('validates safe favicon URL schemes and rejects dangerous schemes', () => {
    expect(isSafeFaviconUrl('https://example.com/favicon.ico')).toBe(true);
    expect(isSafeFaviconUrl('http://ha-dev.lan/favicon.png')).toBe(true);
    expect(isSafeFaviconUrl('chrome-extension://abcdef/_favicon/?pageUrl=x&size=32')).toBe(true);
    expect(isSafeFaviconUrl('/_favicon/?pageUrl=x&size=32')).toBe(true);
    expect(isSafeFaviconUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isSafeFaviconUrl('data:image/svg+xml,<svg/>')).toBe(false);
    expect(isSafeFaviconUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeFaviconUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeFaviconUrl('chrome://settings')).toBe(false);
    expect(isSafeFaviconUrl('')).toBe(false);
    expect(isSafeFaviconUrl(undefined)).toBe(false);
  });

  it('prefers Chrome _favicon local cache URL first and deduplicates fallback', () => {
    const getUrl = (p: string) => `chrome-extension://tmto/${p}`;
    const list = resolveFaviconCandidates(
      'https://github.com/org/repo',
      'https://github.com/favicon.ico',
      32,
      getUrl,
    );
    expect(list).toEqual([
      'chrome-extension://tmto/_favicon/?pageUrl=https%3A%2F%2Fgithub.com%2Forg%2Frepo&size=32',
      'https://github.com/favicon.ico',
    ]);

    const deduped = resolveFaviconCandidates(
      'https://github.com/org/repo',
      'chrome-extension://tmto/_favicon/?pageUrl=https%3A%2F%2Fgithub.com%2Forg%2Frepo&size=32',
      32,
      getUrl,
    );
    expect(deduped).toHaveLength(1);
  });

  it('returns empty list for chrome:// URLs without safe fallback so globe icon renders', () => {
    const getUrl = (p: string) => `chrome-extension://tmto/${p}`;
    expect(resolveFaviconCandidates('chrome://settings', 'javascript:evil()', 32, getUrl)).toEqual([]);
    expect(resolveFaviconCandidates('chrome://settings', undefined, 32, getUrl)).toEqual([]);
  });

  it('falls back cleanly when chrome.runtime.getURL returns null', () => {
    expect(
      resolveFaviconCandidates('https://example.com', 'https://example.com/icon.png', 32, () => null),
    ).toEqual(['https://example.com/icon.png']);
  });
});

describe('createAutoDismissTimer (6000ms floating snackbar)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('auto-dismisses after 6000ms when undisturbed', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const timer = createAutoDismissTimer(onDismiss, 6_000);
    timer.start();
    vi.advanceTimersByTime(5_999);
    expect(onDismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(timer.isActive()).toBe(false);
  });

  it('pauses on hover/focus and resumes with exact remaining time', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const timer = createAutoDismissTimer(onDismiss, 6_000);
    timer.start();
    vi.advanceTimersByTime(2_500);
    timer.pause();
    expect(timer.isPaused()).toBe(true);
    expect(timer.remainingMs()).toBe(3_500);
    vi.advanceTimersByTime(15_000);
    expect(onDismiss).not.toHaveBeenCalled();
    timer.resume();
    vi.advanceTimersByTime(3_499);
    expect(onDismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('clears pending dismissal cleanly on manual dismiss or Undo', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const timer = createAutoDismissTimer(onDismiss, 6_000);
    timer.start();
    vi.advanceTimersByTime(1_000);
    timer.clear();
    vi.advanceTimersByTime(10_000);
    expect(onDismiss).not.toHaveBeenCalled();
    expect(timer.isActive()).toBe(false);
  });
});

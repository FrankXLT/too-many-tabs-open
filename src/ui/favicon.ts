/**
 * Chrome MV3 `_favicon/` local-cache URL resolver with strict scheme validation
 * and graceful fallback to `tab.favIconUrl` (and wireframe globe SVG in UI).
 */

const SAFE_EXTERNAL_FAVICON_RE = /^(?:https?:\/\/|data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)[;,])/i;
const SAFE_RUNTIME_FAVICON_RE = /^(?:chrome-extension:\/\/[^/]+\/_favicon\/|\/_favicon\/)/i;

/** Returns true only for safe raster/runtime favicon URLs (blocks `javascript:`, `file:`, `chrome:`, `data:image/svg+xml`, etc.). */
export function isSafeFaviconUrl(url: string | undefined | null): url is string {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  return SAFE_EXTERNAL_FAVICON_RE.test(trimmed) || SAFE_RUNTIME_FAVICON_RE.test(trimmed);
}

function defaultGetRuntimeUrl(path: string): string | null {
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
    try {
      return chrome.runtime.getURL(path);
    } catch {
      return null;
    }
  }
  return null;
}

/** Builds ordered, deduplicated favicon image URL candidates (Chrome local `_favicon` cache first). */
export function resolveFaviconCandidates(
  pageUrl: string | undefined,
  fallbackFavIconUrl?: string,
  size: number = 32,
  getRuntimeUrl: (path: string) => string | null = defaultGetRuntimeUrl,
): string[] {
  const candidates: string[] = [];
  const safeSize = Number.isFinite(size) && size >= 16 && size <= 64 ? Math.round(size) : 32;

  if (pageUrl && /^https?:\/\//i.test(pageUrl.trim())) {
    const query = `_favicon/?pageUrl=${encodeURIComponent(pageUrl.trim())}&size=${safeSize}`;
    const runtimeUrl = getRuntimeUrl(query);
    if (isSafeFaviconUrl(runtimeUrl)) candidates.push(runtimeUrl);
  }

  if (fallbackFavIconUrl && isSafeFaviconUrl(fallbackFavIconUrl)) {
    const trimmed = fallbackFavIconUrl.trim();
    if (!candidates.includes(trimmed)) candidates.push(trimmed);
  }

  return candidates;
}

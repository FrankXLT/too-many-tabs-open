import type { BackgroundResponse, FreedomMode, ScopeMode } from '../models/types';
import { isPlainObject } from '../storage/envelope';

/** Validates a scope mode message field. */
export function parseScopeMode(v: unknown): ScopeMode | undefined {
  return v === 'organize_ungrouped' || v === 'clean_window' || v === 'clean_all_windows' ? v : undefined;
}

/** Validates a freedom mode message field. */
export function parseFreedomMode(v: unknown): FreedomMode | undefined {
  return v === 'strict' || v === 'balanced' || v === 'flexible' ? v : undefined;
}

/** Validates an integer numeric value. */
export function parseIntVal(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) ? v : undefined;
}

/** Validates a non-negative integer window ID. */
export function parseWindowId(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
}

/** Validates a positive integer tab ID. */
export function parseTabId(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;
}

/** Validates and trims a required non-empty string. */
export function parseReqStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

/** Validates `null` or a trimmed non-empty string. */
export function parseNullStr(v: unknown): string | null | undefined {
  if (v === null) return null;
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

/** Validates an optional/nullable string, normalizing `undefined` to `null`. */
export function parseOptNullStr(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return typeof v === 'string' ? v : undefined;
}

/** Validates an array of positive integer tab IDs. */
export function parseTabIdArr(v: unknown): number[] | undefined {
  return Array.isArray(v) && v.every((x): x is number => parseTabId(x) !== undefined) ? v : undefined;
}

/** Validates an array of strings. */
export function parseStrArr(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x): x is string => typeof x === 'string') ? v : undefined;
}

/** Validates an array of remote device tab payloads. */
export function parseDeviceItems(v: unknown): Array<{ title: string; url: string; subgroupTitle: string | null }> | undefined {
  if (!Array.isArray(v)) return undefined;
  const items: Array<{ title: string; url: string; subgroupTitle: string | null }> = [];
  for (const item of v) {
    if (!isPlainObject(item) || typeof item.title !== 'string' || typeof item.url !== 'string') return undefined;
    if (item.subgroupTitle !== null && typeof item.subgroupTitle !== 'string') return undefined;
    items.push({ title: item.title, url: item.url, subgroupTitle: item.subgroupTitle });
  }
  return items;
}

/** Builds a standardized invalid-request background error response. */
export function invalidReq(msg: string): BackgroundResponse<unknown> {
  return { ok: false, error: msg };
}

/** Validates an `http:` or `https:` URL string, rejecting non-strings and any whitespace. */
export function parseHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || /\s/.test(value)) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

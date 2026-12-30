/**
 * Storage and cloud-sync module for Wave 5/6 bookmark folder color overrides.
 * Persists a versioned envelope in `chrome.storage.local` and mirrors a scrubbed
 * copy to `chrome.storage.sync` without using recursive `colors` merging.
 */

import {
  BOOKMARK_FOLDER_COLORS_MAX,
  SCHEMA_VERSION,
  STORAGE_KEYS,
  SYNC_CHUNK_SAFE_BYTES,
  TAB_GROUP_COLORS,
} from '../config/constants';
import type { TabGroupColor } from '../models/types';
import type { BookmarkFolderColorsEnvelope } from '../models/wave5Types';
import { isPlainObject } from './envelope';
import { ensureDeviceInfo } from './localStore';

const MAX_PATH_KEY_LEN = 256;
const LOCK_NAME = 'tmto:bookmarkFolderColors';
const WHITESPACE_OR_CTRL_RE = /\s|[\u0000-\u001f\u007f]/;
const FORBIDDEN_PROTO_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const KNOWN_ENVELOPE_KEYS = new Set<string>([
  'schemaVersion',
  'revision',
  'updatedAt',
  'originDeviceId',
  'colors',
]);
const CHROMATIC_COLORS = new Set<TabGroupColor>(TAB_GROUP_COLORS.filter((c) => c !== 'grey'));
const SECRET_KEY_PATTERNS: readonly RegExp[] = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  /(?:AIza[0-9A-Za-z_-]{8,}|ya29\.[0-9A-Za-z._-]+|ghp_[0-9A-Za-z_]{4,}|github_pat_[0-9A-Za-z_]{8,}|sk-[A-Za-z0-9_-]{8,}|xox[baprs]-[0-9A-Za-z-]{8,}|AKIA[0-9A-Z]{16}|eyJ[0-9A-Za-z_-]{3,}\.[0-9A-Za-z_-]+(?:\.[0-9A-Za-z_-]*)?)/,
  /\bbearer(?:[\s:_-]+|%20)[0-9A-Za-z._~+/-]{4,}/i,
  /(?:[?&](?:key|code|sig|signature|session|auth|token|secret|password|access_token|id_token|refresh_token|api_key|apikey)=|(?:access_token|id_token|refresh_token|oauth_token|client_secret|api_key|apikey|api-key|x-api-key|x-goog-api-key|authorization|token|jwt|secret|password|passwd|session_id|sessionid)=)[^\s&/]+/i,
];
const TEXT_ENCODER = new TextEncoder();

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const utf8ByteLength = (text: string): number => TEXT_ENCODER.encode(text).byteLength;
const safeDecode = (value: string): string => {
  try { return decodeURIComponent(value); } catch { return value; }
};

function setSafeOwnProp<T>(target: Record<string, T>, key: string, value: T): void {
  if (FORBIDDEN_PROTO_KEYS.has(key)) return;
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function createSerialQueue() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

const enqueueOp = createSerialQueue();

function withFolderColorsLock<T>(fn: () => Promise<T>): Promise<T> {
  return enqueueOp(async () =>
    typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
      ? navigator.locks.request(LOCK_NAME, fn)
      : fn(),
  );
}

function decodeCandidates(value: string, maxPasses = 3): string[] {
  const candidates: string[] = [value];
  let cur = value;
  for (let i = 0; i < maxPasses; i += 1) {
    const next = safeDecode(cur);
    if (next === cur) break;
    candidates.push(next);
    cur = next;
  }
  return candidates;
}

function hasForbiddenProtoSegment(pathKey: string): boolean {
  for (const candidate of decodeCandidates(pathKey)) {
    for (const seg of candidate.split('/')) {
      for (const decodedSeg of decodeCandidates(seg)) {
        if (decodedSeg.split('/').some((part) => FORBIDDEN_PROTO_KEYS.has(part))) return true;
      }
    }
  }
  return false;
}

function containsBookmarkFolderId(pathKey: string): boolean {
  return decodeCandidates(pathKey).some((c) => c.toLowerCase().includes('bookmarkfolderid'));
}

function getPathKeyError(pathKey: unknown): string | null {
  if (typeof pathKey !== 'string' || pathKey.length === 0) {
    return 'Folder pathKey must be a non-empty string.';
  }
  if (pathKey.length > MAX_PATH_KEY_LEN) {
    return `Folder pathKey must be <= ${MAX_PATH_KEY_LEN} characters.`;
  }
  if (WHITESPACE_OR_CTRL_RE.test(pathKey)) {
    return 'Folder pathKey must not contain whitespace or control characters.';
  }
  if (containsBookmarkFolderId(pathKey)) {
    return 'Folder pathKey must not reference bookmarkFolderId.';
  }
  if (hasForbiddenProtoSegment(pathKey)) {
    return 'Folder pathKey contains a forbidden prototype segment.';
  }
  return null;
}

/** Returns `true` when `pathKey` satisfies bookmark folder color key constraints. */
export function isValidFolderColorPathKey(pathKey: unknown): pathKey is string {
  return getPathKeyError(pathKey) === null;
}

/** Type guard returning `true` for valid `TabGroupColor` strings or `null`. */
export function isValidFolderColorInput(color: unknown): color is TabGroupColor | null {
  return color === null || color === 'grey' || (typeof color === 'string' && CHROMATIC_COLORS.has(color as TabGroupColor));
}

function validatePathKey(pathKey: string): string {
  const err = getPathKeyError(pathKey);
  if (err) throw new Error(err);
  return pathKey;
}

function validateColorInput(color: TabGroupColor | null): TabGroupColor | null {
  if (!isValidFolderColorInput(color)) throw new Error('Invalid bookmark folder color.');
  return color === 'grey' ? null : color;
}

function isSecretLikeKey(key: string): boolean {
  return decodeCandidates(key).some((candidate) => SECRET_KEY_PATTERNS.some((re) => re.test(candidate)));
}

function pickUnknownEnvelopeFields(raw: Record<string, unknown>): Record<string, unknown> {
  const extras: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (KNOWN_ENVELOPE_KEYS.has(key) || FORBIDDEN_PROTO_KEYS.has(key)) continue;
    if (key.toLowerCase().includes('bookmarkfolderid')) continue;
    if (value !== undefined) setSafeOwnProp(extras, key, value);
  }
  return extras;
}

function sanitizeColorsMap(
  rawColors: unknown,
  options?: { excludeSecrets?: boolean },
): Record<string, TabGroupColor> {
  const result: Record<string, TabGroupColor> = {};
  if (!isPlainObject(rawColors)) return result;
  let count = 0;
  for (const [key, value] of Object.entries(rawColors)) {
    if (FORBIDDEN_PROTO_KEYS.has(key) || !isValidFolderColorPathKey(key)) continue;
    if (typeof value !== 'string' || !CHROMATIC_COLORS.has(value as TabGroupColor)) continue;
    if (options?.excludeSecrets && isSecretLikeKey(key)) continue;
    if (count >= BOOKMARK_FOLDER_COLORS_MAX) break;
    setSafeOwnProp(result, key, value as TabGroupColor);
    count += 1;
  }
  return result;
}

function cloneColorsMap(colors: Record<string, TabGroupColor>): Record<string, TabGroupColor> {
  const copy: Record<string, TabGroupColor> = {};
  for (const [key, value] of Object.entries(colors)) {
    if (!FORBIDDEN_PROTO_KEYS.has(key)) setSafeOwnProp(copy, key, value);
  }
  return copy;
}

function parseEnvelopeRecord(
  raw: unknown,
  requireStrictSchema: boolean,
): BookmarkFolderColorsEnvelope | null {
  if (!isPlainObject(raw) || !isPlainObject(raw.colors)) return null;
  if (requireStrictSchema && raw.schemaVersion !== SCHEMA_VERSION) return null;
  if (typeof raw.revision !== 'number' || !Number.isFinite(raw.revision) || raw.revision < 0) return null;
  if (typeof raw.updatedAt !== 'string' || raw.updatedAt.length === 0) return null;
  if (requireStrictSchema && !Number.isFinite(Date.parse(raw.updatedAt))) return null;
  return {
    ...pickUnknownEnvelopeFields(raw),
    schemaVersion: SCHEMA_VERSION,
    revision: raw.revision,
    updatedAt: raw.updatedAt,
    originDeviceId:
      typeof raw.originDeviceId === 'string' && raw.originDeviceId.length > 0
        ? raw.originDeviceId
        : 'unknown-device',
    colors: sanitizeColorsMap(raw.colors, requireStrictSchema ? { excludeSecrets: true } : undefined),
  };
}

async function resolveOriginDeviceId(): Promise<string> {
  try {
    const info = await ensureDeviceInfo();
    return typeof info?.deviceId === 'string' && info.deviceId.trim().length > 0
      ? info.deviceId
      : 'unknown-device';
  } catch {
    return 'unknown-device';
  }
}

async function readLocalEnvelopeUnlocked(): Promise<BookmarkFolderColorsEnvelope | null> {
  if (typeof chrome === 'undefined' || typeof chrome.storage?.local?.get !== 'function') return null;
  const stored = await chrome.storage.local.get(STORAGE_KEYS.local.bookmarkFolderColors);
  return parseEnvelopeRecord(stored[STORAGE_KEYS.local.bookmarkFolderColors], false);
}

function isRemoteNewer(
  remote: BookmarkFolderColorsEnvelope,
  local: BookmarkFolderColorsEnvelope | null,
): boolean {
  if (!local) return true;
  if (remote.revision !== local.revision) return remote.revision > local.revision;
  const remoteMs = Date.parse(remote.updatedAt);
  const localMs = Date.parse(local.updatedAt);
  if (Number.isFinite(remoteMs) && Number.isFinite(localMs)) {
    return remoteMs !== localMs ? remoteMs > localMs : remote.updatedAt > local.updatedAt;
  }
  return remote.updatedAt > local.updatedAt;
}

/** Reads and sanitizes the persisted bookmark folder color map from `chrome.storage.local`. */
export async function getBookmarkFolderColors(): Promise<Record<string, TabGroupColor>> {
  const env = await readLocalEnvelopeUnlocked();
  return env ? cloneColorsMap(env.colors) : {};
}

/**
 * Sets or clears (`null` / `'grey'`) a bookmark folder color override under lock,
 * persisting locally and running best-effort cloud sync.
 */
export async function setBookmarkFolderColor(
  pathKey: string,
  color: TabGroupColor | null,
): Promise<Record<string, TabGroupColor>> {
  const validKey = validatePathKey(pathKey);
  const validColor = validateColorInput(color);

  return withFolderColorsLock(async () => {
    if (
      typeof chrome === 'undefined' ||
      typeof chrome.storage?.local?.get !== 'function' ||
      typeof chrome.storage?.local?.set !== 'function'
    ) {
      throw new Error('Local storage API unavailable.');
    }

    const current = await readLocalEnvelopeUnlocked();
    const currentColors = current?.colors ?? {};
    const keyExists = hasOwn(currentColors, validKey);

    if (validColor === null && !keyExists) {
      return cloneColorsMap(currentColors);
    }
    if (validColor !== null && !keyExists && Object.keys(currentColors).length >= BOOKMARK_FOLDER_COLORS_MAX) {
      throw new Error(
        `Folder color limit (${BOOKMARK_FOLDER_COLORS_MAX}) reached. Clear an unused folder color first.`,
      );
    }

    const nextColors: Record<string, TabGroupColor> = {};
    for (const [k, v] of Object.entries(currentColors)) {
      if (k === validKey || FORBIDDEN_PROTO_KEYS.has(k)) continue;
      setSafeOwnProp(nextColors, k, v);
    }
    if (validColor !== null) setSafeOwnProp(nextColors, validKey, validColor);

    const nextEnv: BookmarkFolderColorsEnvelope = {
      ...(current ? pickUnknownEnvelopeFields(current) : {}),
      schemaVersion: SCHEMA_VERSION,
      revision: (current?.revision ?? 0) + 1,
      updatedAt: new Date().toISOString(),
      originDeviceId: await resolveOriginDeviceId(),
      colors: nextColors,
    };

    await chrome.storage.local.set({ [STORAGE_KEYS.local.bookmarkFolderColors]: nextEnv });
    try {
      await syncFolderColorsToCloudUnlocked(nextEnv);
    } catch {
      // Best-effort cloud sync must not break local persistence.
    }
    return cloneColorsMap(nextColors);
  });
}

function isNewerRemoteSchema(rawRemote: unknown): boolean {
  return (
    isPlainObject(rawRemote) &&
    typeof rawRemote.schemaVersion === 'number' &&
    Number.isFinite(rawRemote.schemaVersion) &&
    rawRemote.schemaVersion > SCHEMA_VERSION
  );
}

async function syncFolderColorsToCloudUnlocked(
  env?: BookmarkFolderColorsEnvelope,
): Promise<{ synced: boolean; reason?: string }> {
  if (typeof chrome === 'undefined' || typeof chrome.storage?.sync?.set !== 'function') {
    return { synced: false, reason: 'Sync storage API unavailable' };
  }

  const source = env ?? (await readLocalEnvelopeUnlocked());
  if (!source) {
    return { synced: false, reason: 'No local folder colors to sync' };
  }

  if (!env && typeof chrome.storage?.sync?.get === 'function') {
    try {
      const stored = await chrome.storage.sync.get(STORAGE_KEYS.sync.bookmarkFolderColors);
      const rawRemote = stored?.[STORAGE_KEYS.sync.bookmarkFolderColors];
      if (isNewerRemoteSchema(rawRemote)) {
        return { synced: false, reason: 'Remote schema version is newer' };
      }
      const remote = parseEnvelopeRecord(rawRemote, true);
      if (remote && isRemoteNewer(remote, source)) {
        return { synced: false, reason: 'Remote folder colors are newer' };
      }
    } catch (err) {
      return {
        synced: false,
        reason: err instanceof Error ? err.message : 'Sync read failed',
      };
    }
  }

  const payload: BookmarkFolderColorsEnvelope = {
    ...pickUnknownEnvelopeFields(source),
    schemaVersion: SCHEMA_VERSION,
    revision:
      typeof source.revision === 'number' && Number.isFinite(source.revision)
        ? source.revision
        : 0,
    updatedAt:
      typeof source.updatedAt === 'string' && source.updatedAt.length > 0
        ? source.updatedAt
        : new Date().toISOString(),
    originDeviceId:
      typeof source.originDeviceId === 'string' && source.originDeviceId.length > 0
        ? source.originDeviceId
        : await resolveOriginDeviceId(),
    colors: sanitizeColorsMap(source.colors, { excludeSecrets: true }),
  };

  const totalBytes =
    utf8ByteLength(STORAGE_KEYS.sync.bookmarkFolderColors) +
    utf8ByteLength(JSON.stringify(payload));
  if (totalBytes > SYNC_CHUNK_SAFE_BYTES) {
    return {
      synced: false,
      reason: `Folder colors sync payload exceeds safe byte limit (${totalBytes} > ${SYNC_CHUNK_SAFE_BYTES})`,
    };
  }

  try {
    await chrome.storage.sync.set({ [STORAGE_KEYS.sync.bookmarkFolderColors]: payload });
    return { synced: true };
  } catch (err) {
    return {
      synced: false,
      reason: err instanceof Error ? err.message : 'Sync write failed',
    };
  }
}

/**
 * Scrubs secret-like keys and syncs the bookmark folder color envelope to `chrome.storage.sync`
 * if within `SYNC_CHUNK_SAFE_BYTES`.
 */
export async function syncFolderColorsToCloud(
  env?: BookmarkFolderColorsEnvelope,
): Promise<{ synced: boolean; reason?: string }> {
  return env
    ? syncFolderColorsToCloudUnlocked(env)
    : withFolderColorsLock(() => syncFolderColorsToCloudUnlocked());
}

/**
 * Pulls bookmark folder colors from `chrome.storage.sync` and applies them locally
 * iff the remote envelope is valid and monotonically newer than local state.
 */
export async function pullFolderColorsFromCloud(): Promise<{
  updated: boolean;
  colors: Record<string, TabGroupColor>;
  incompatibleSchema?: boolean;
}> {
  return withFolderColorsLock(async () => {
    const local = await readLocalEnvelopeUnlocked();
    const localColors = local ? cloneColorsMap(local.colors) : {};

    if (typeof chrome === 'undefined' || typeof chrome.storage?.sync?.get !== 'function') {
      return { updated: false, colors: localColors };
    }

    const stored = await chrome.storage.sync.get(STORAGE_KEYS.sync.bookmarkFolderColors);
    const rawRemote = stored[STORAGE_KEYS.sync.bookmarkFolderColors];
    if (isNewerRemoteSchema(rawRemote)) {
      return { updated: false, colors: localColors, incompatibleSchema: true };
    }

    const remote = parseEnvelopeRecord(rawRemote, true);
    if (!remote || !isRemoteNewer(remote, local)) {
      return { updated: false, colors: localColors };
    }

    const nextEnv: BookmarkFolderColorsEnvelope = {
      ...pickUnknownEnvelopeFields(remote),
      schemaVersion: SCHEMA_VERSION,
      revision: remote.revision,
      updatedAt: remote.updatedAt,
      originDeviceId:
        remote.originDeviceId !== 'unknown-device'
          ? remote.originDeviceId
          : await resolveOriginDeviceId(),
      colors: sanitizeColorsMap(remote.colors, { excludeSecrets: true }),
    };

    if (typeof chrome.storage?.local?.set === 'function') {
      await chrome.storage.local.set({ [STORAGE_KEYS.local.bookmarkFolderColors]: nextEnv });
    }
    return { updated: true, colors: cloneColorsMap(nextEnv.colors) };
  });
}

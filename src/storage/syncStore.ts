import {
  ALARM_NAMES, SCHEMA_VERSION, STORAGE_KEYS, SYNC_CHUNK_SAFE_BYTES, SYNC_DEBOUNCE_MINUTES,
  SYNC_DEVICE_MAX_TABS, SYNC_ITEM_MAX_BYTES, SYNC_QUOTA_BYTES, SYNC_TITLE_MAX_LEN, SYNC_URL_MAX_LEN,
} from '../config/constants';
import type {
  DeviceInfo, DeviceSyncSnapshot, SyncDeviceTab, TaxonomyEnvelope, VirtualTreeState,
} from '../models/types';
import { isGroupableUrl, redactUrl, SENSITIVE_QUERY_PARAMS } from '../utils/urlUtils';
import { redactEmailAddresses } from '../ai/promptBuilder';
import { isPlainObject } from './envelope';
import { ensureDeviceInfo, exportableTaxonomyPayload, getTaxonomy, saveTaxonomy } from './localStore';

const FORBIDDEN_SYNC_KEYS = new Set<string>([
  'geminiApiKey', 'geminiModel', 'modelCache', 'tabId', 'windowId', 'groupId', 'bookmarkFolderId',
]);
const EXTRA_SYNC_SENSITIVE_PARAMS = new Set<string>([
  'email', 'e', 'password', 'secret', 'id_token', 'refresh_token', 'state', 'nonce', 'client_secret',
]);
const GOOGLE_API_KEY_RE = /AIza[0-9A-Za-z_-]{20,}/g;
const JWT_TOKEN_RE = /eyJ[0-9A-Za-z_-]+\.[0-9A-Za-z_-]+\.[0-9A-Za-z_-]*/g;
const TEXT_ENCODER = new TextEncoder();

const hasSyncStorage = (): boolean =>
  typeof chrome !== 'undefined' &&
  typeof chrome.storage?.sync?.get === 'function' &&
  typeof chrome.storage?.sync?.set === 'function';

const scrubSyncSecrets = (text: string): string =>
  redactEmailAddresses(text).replace(JWT_TOKEN_RE, 'redacted').replace(GOOGLE_API_KEY_RE, 'redacted');

function tryDecodeUri(part: string): string {
  try { return decodeURIComponent(part); } catch { return part; }
}

function scrubDecoded(part: string): string {
  try {
    const decoded = decodeURIComponent(part);
    const scrubbed = scrubSyncSecrets(decoded);
    if (scrubbed !== decoded) return scrubbed;
  } catch { /* malformed percent-encoding */ }
  return scrubSyncSecrets(part);
}

function isSensitiveParamKey(key: string): boolean {
  const raw = key.trim().toLowerCase();
  const decoded = tryDecodeUri(key).trim().toLowerCase();
  return (
    EXTRA_SYNC_SENSITIVE_PARAMS.has(raw) || SENSITIVE_QUERY_PARAMS.has(raw) ||
    EXTRA_SYNC_SENSITIVE_PARAMS.has(decoded) || SENSITIVE_QUERY_PARAMS.has(decoded)
  );
}

function hasExtraSensitiveHash(hash: string): boolean {
  const check = (candidate: string): boolean =>
    candidate.length > 1 &&
    candidate.slice(1).split(/[&?;#]/).some((part) => {
      const eq = part.indexOf('=');
      return eq > 0 && isSensitiveParamKey(part.slice(0, eq));
    });
  return check(hash) || check(tryDecodeUri(hash));
}

function scrubSyncStrings<T>(value: T): T {
  if (typeof value === 'string') return scrubSyncSecrets(value) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => scrubSyncStrings(item)) as unknown as T;
  if (!isPlainObject(value)) return value;
  const clone: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) clone[key] = scrubSyncStrings(entry);
  }
  return clone as T;
}

function stripForbiddenSyncKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => stripForbiddenSyncKeys(item)) as unknown as T;
  if (!isPlainObject(value)) return value;
  const clone: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!FORBIDDEN_SYNC_KEYS.has(key) && entry !== undefined) clone[key] = stripForbiddenSyncKeys(entry);
  }
  return clone as T;
}

function hasForbiddenSyncKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasForbiddenSyncKey);
  return isPlainObject(value) && Object.entries(value).some(([k, v]) => FORBIDDEN_SYNC_KEYS.has(k) || hasForbiddenSyncKey(v));
}

const chunkKeyValueSize = (key: string, value: unknown): number =>
  utf8ByteLength(key) + utf8ByteLength(JSON.stringify(value) ?? '');

/** Returns exact UTF-8 byte length of a string. */
export const utf8ByteLength = (str: string): number => TEXT_ENCODER.encode(str).byteLength;

function sanitizeQueryParamValue(value: string, depth: number): string {
  if (/^https?:\/\//i.test(value)) return scrubDecoded(sanitizeUrlInner(value, depth + 1));
  const decoded = tryDecodeUri(value);
  if (/^https?:\/\//i.test(decoded)) return scrubDecoded(sanitizeUrlInner(decoded, depth + 1));
  return scrubDecoded(value);
}

function sanitizeUrlInner(rawUrl: string, depth: number): string {
  const base = redactUrl(rawUrl).sanitizedUrl;
  let parsed: URL | null = null;
  try { parsed = new URL(base); } catch { parsed = null; }
  if (!parsed) {
    let fallback = scrubDecoded(base);
    if (fallback.length > SYNC_URL_MAX_LEN) {
      const cut = fallback.search(/[?#]/);
      if (cut > 0) fallback = fallback.slice(0, cut);
    }
    return fallback.length > SYNC_URL_MAX_LEN ? fallback.slice(0, SYNC_URL_MAX_LEN) : fallback;
  }
  for (const key of Array.from(new Set(parsed.searchParams.keys()))) {
    if (isSensitiveParamKey(key) || scrubDecoded(key) !== key) {
      parsed.searchParams.delete(key);
      continue;
    }
    const values = parsed.searchParams.getAll(key);
    const scrubbed = values.map((v) => (depth < 4 ? sanitizeQueryParamValue(v, depth) : scrubDecoded(v)));
    if (scrubbed.some((v, idx) => v !== values[idx])) {
      parsed.searchParams.delete(key);
      for (const v of scrubbed) parsed.searchParams.append(key, v);
    }
  }
  parsed.pathname = scrubDecoded(parsed.pathname);
  parsed.hash = hasExtraSensitiveHash(parsed.hash) ? '' : scrubDecoded(parsed.hash);
  let result = parsed.toString();
  if (result.length > SYNC_URL_MAX_LEN) {
    parsed.search = '';
    parsed.hash = '';
    result = parsed.toString();
  }
  return result.length > SYNC_URL_MAX_LEN ? result.slice(0, SYNC_URL_MAX_LEN) : result;
}

/** Scrubs sensitive query params, emails, API keys, and JWTs, and enforces `SYNC_URL_MAX_LEN`. */
export function sanitizeUrlForSync(rawUrl: string): string {
  return sanitizeUrlInner(rawUrl, 0);
}

/** Scrubs emails, API keys, and JWTs from titles, collapses whitespace, and caps at `SYNC_TITLE_MAX_LEN`. */
export function sanitizeTitleForSync(rawTitle: string): string {
  const cleaned = scrubSyncSecrets(rawTitle).replace(/\s+/g, ' ').trim();
  return cleaned.length > SYNC_TITLE_MAX_LEN ? cleaned.slice(0, SYNC_TITLE_MAX_LEN).trimEnd() : cleaned;
}

/** Builds compact, deduplicated, redacted tab records for assigned groupable live tabs. */
export function buildDeviceSyncTabs(liveTabs: chrome.tabs.Tab[], tree: VirtualTreeState): SyncDeviceTab[] {
  const tabs: SyncDeviceTab[] = [];
  const seenUrls = new Set<string>();
  for (const tab of liveTabs) {
    if (tabs.length >= SYNC_DEVICE_MAX_TABS) break;
    if (typeof tab.id !== 'number' || typeof tab.windowId !== 'number') continue;
    if (!isGroupableUrl(tab.url) || !tab.url) continue;
    const winState = tree.windows[String(tab.windowId)];
    const assignment = winState?.assignments[String(tab.id)];
    if (!winState || !assignment || !assignment.categoryKey) continue;
    const u = sanitizeUrlForSync(tab.url);
    if (!u || seenUrls.has(u)) continue;
    const subgroup = assignment.subgroupId ? winState.subgroups[assignment.subgroupId] : undefined;
    const s = subgroup?.title ? sanitizeTitleForSync(subgroup.title) : null;
    const record: SyncDeviceTab = {
      c: assignment.categoryKey.slice(0, 40),
      s: s || null,
      t: sanitizeTitleForSync(tab.title ?? ''),
      u,
    };
    if (utf8ByteLength(JSON.stringify([record])) > SYNC_CHUNK_SAFE_BYTES) continue;
    seenUrls.add(u);
    tabs.push(record);
  }
  return tabs;
}

/** Splits an array into chunks whose `key + JSON.stringify(chunk)` stay within `maxChunkBytes`. */
export function shardArrayByBytes<T>(
  keyPrefix: string,
  items: readonly T[],
  maxChunkBytes: number = SYNC_CHUNK_SAFE_BYTES,
): T[][] {
  if (items.length === 0) return [];
  const limit = Math.min(maxChunkBytes, SYNC_ITEM_MAX_BYTES);
  const chunks: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    const candidate = [...current, item];
    if (current.length > 0 && chunkKeyValueSize(`${keyPrefix}${chunks.length}`, candidate) > limit) {
      chunks.push(current);
      current = [];
    }
    if (current.length === 0 && chunkKeyValueSize(`${keyPrefix}${chunks.length}`, [item]) > limit) {
      throw new Error('Sync item exceeds per-item quota');
    }
    current.push(item);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function sliceJsonForSync(keyPrefix: string, jsonText: string, maxChunkBytes: number): string[] {
  const limit = Math.min(maxChunkBytes, SYNC_ITEM_MAX_BYTES);
  const slices: string[] = [];
  for (let start = 0; start < jsonText.length; ) {
    const chunkKey = `${keyPrefix}${slices.length}`;
    let low = start + 1;
    let high = jsonText.length;
    let best = start + 1;
    while (low <= high) {
      let mid = Math.floor((low + high) / 2);
      if (mid < jsonText.length && jsonText.charCodeAt(mid - 1) >= 0xd800 && jsonText.charCodeAt(mid - 1) <= 0xdbff) {
        const next = jsonText.charCodeAt(mid);
        if (next >= 0xdc00 && next <= 0xdfff) mid = mid - 1 > start ? mid - 1 : mid + 1;
      }
      if (chunkKeyValueSize(chunkKey, jsonText.slice(start, mid)) <= limit) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    slices.push(jsonText.slice(start, best));
    start = best;
  }
  return slices;
}

async function getBytesInUseForKeys(allData: Record<string, unknown>, keys: string[]): Promise<number> {
  if (keys.length === 0) return 0;
  return typeof chrome.storage.sync.getBytesInUse === 'function'
    ? await chrome.storage.sync.getBytesInUse(keys)
    : keys.reduce((sum, key) => sum + chunkKeyValueSize(key, allData[key]), 0);
}

async function getSyncUsage(
  allData: Record<string, unknown>,
  isOwnKey: (key: string) => boolean,
): Promise<{ otherUsed: number; remainingBudget: number }> {
  const otherKeys = Object.keys(allData).filter((key) => !isOwnKey(key));
  const otherUsed = await getBytesInUseForKeys(allData, otherKeys);
  return { otherUsed, remainingBudget: Math.max(0, SYNC_QUOTA_BYTES - otherUsed) };
}

function isMigratingTaxonomyFormat(payload: Record<string, unknown>, staleKeys: string[]): boolean {
  if (staleKeys.includes(STORAGE_KEYS.sync.taxonomy) && STORAGE_KEYS.sync.taxonomyMeta in payload) return true;
  return (
    STORAGE_KEYS.sync.taxonomy in payload &&
    staleKeys.some((k) => k === STORAGE_KEYS.sync.taxonomyMeta || k.startsWith(STORAGE_KEYS.sync.taxonomyChunkPrefix))
  );
}

async function writePayloadAndPruneStale(
  payload: Record<string, unknown>,
  existingKeys: string[],
  allSync: Record<string, unknown>,
  otherUsed: number,
): Promise<void> {
  if (hasForbiddenSyncKey(payload)) throw new Error('Refusing to write forbidden local/secret key to chrome.storage.sync');
  const totalBytes = Object.entries(payload).reduce((sum, [k, v]) => sum + chunkKeyValueSize(k, v), 0);
  if (otherUsed + totalBytes > SYNC_QUOTA_BYTES) throw new Error('Sync storage quota exceeded');
  const writtenSet = new Set(Object.keys(payload));
  const staleKeys = existingKeys.filter((key) => !writtenSet.has(key));
  const unionBytes = totalBytes + (await getBytesInUseForKeys(allSync, staleKeys));
  if (isMigratingTaxonomyFormat(payload, staleKeys) || otherUsed + unionBytes > SYNC_QUOTA_BYTES) {
    if (staleKeys.length > 0) await chrome.storage.sync.remove(staleKeys);
    await chrome.storage.sync.set(payload);
    return;
  }
  try {
    await chrome.storage.sync.set(payload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('QUOTA_BYTES') || msg.includes('QUOTA_BYTES_PER_ITEM') || staleKeys.length === 0) throw err;
    await chrome.storage.sync.remove(staleKeys);
    await chrome.storage.sync.set(payload);
    return;
  }
  if (staleKeys.length > 0) await chrome.storage.sync.remove(staleKeys);
}

function packChunkPayload<T>(
  metaKey: string, meta: Record<string, unknown>, chunkPrefix: string, chunks: readonly T[],
): { payload: Record<string, unknown>; totalBytes: number } {
  const payload: Record<string, unknown> = { [metaKey]: meta };
  let totalBytes = chunkKeyValueSize(metaKey, meta);
  chunks.forEach((chunk, index) => {
    const key = `${chunkPrefix}${index}`;
    payload[key] = chunk;
    totalBytes += chunkKeyValueSize(key, chunk);
  });
  return { payload, totalBytes };
}

const isTaxonomySyncKey = (key: string): boolean =>
  key === STORAGE_KEYS.sync.taxonomy ||
  key === STORAGE_KEYS.sync.taxonomyMeta ||
  key.startsWith(STORAGE_KEYS.sync.taxonomyChunkPrefix);

const isValidTaxonomyShape = (raw: unknown): raw is TaxonomyEnvelope =>
  isPlainObject(raw) && typeof raw.revision === 'number' && Number.isFinite(raw.revision) &&
  typeof raw.updatedAt === 'string' && isPlainObject(raw.protectedTabs) && Array.isArray(raw.categories);

function isNewerTaxonomy(candidate: TaxonomyEnvelope, baseline: TaxonomyEnvelope): boolean {
  if (candidate.revision !== baseline.revision) return candidate.revision > baseline.revision;
  const candMs = Date.parse(candidate.updatedAt);
  const baseMs = Date.parse(baseline.updatedAt);
  return Number.isFinite(candMs) && (!Number.isFinite(baseMs) || candMs > baseMs);
}

function parseShardedTaxonomy(allSync: Record<string, unknown>): TaxonomyEnvelope | null {
  const meta = allSync[STORAGE_KEYS.sync.taxonomyMeta];
  if (!isPlainObject(meta) || typeof meta.chunkCount !== 'number' || !Number.isInteger(meta.chunkCount) || meta.chunkCount <= 0) return null;
  const parts: string[] = [];
  for (let i = 0; i < meta.chunkCount; i += 1) {
    const chunk = allSync[`${STORAGE_KEYS.sync.taxonomyChunkPrefix}${i}`];
    if (typeof chunk !== 'string') return null;
    parts.push(chunk);
  }
  try {
    const parsed: unknown = JSON.parse(parts.join(''));
    return isValidTaxonomyShape(parsed) ? stripForbiddenSyncKeys(parsed) : null;
  } catch { return null; }
}

function parseRemoteTaxonomy(allSync: Record<string, unknown>): TaxonomyEnvelope | null {
  const rawSingle = allSync[STORAGE_KEYS.sync.taxonomy];
  const single = isValidTaxonomyShape(rawSingle) ? stripForbiddenSyncKeys(rawSingle) : null;
  const sharded = parseShardedTaxonomy(allSync);
  if (!single) return sharded;
  if (!sharded) return single;
  return isNewerTaxonomy(sharded, single) ? sharded : single;
}

/** Updates local `deviceLabel` (`tmto:device`), trimmed to 1-32 chars, defaulting to `'Chrome Desktop'`. */
export async function updateDeviceLabel(label: string): Promise<DeviceInfo> {
  const current = await ensureDeviceInfo();
  const trimmed = label.trim().slice(0, 32).trim();
  const updated: DeviceInfo = { ...current, deviceLabel: trimmed.length > 0 ? trimmed : 'Chrome Desktop' };
  await chrome.storage.local.set({ [STORAGE_KEYS.local.device]: updated });
  return updated;
}

/** Syncs sanitized taxonomy to `chrome.storage.sync`, sharding when exceeding `SYNC_CHUNK_SAFE_BYTES`. */
export async function syncTaxonomyToCloud(taxonomy?: TaxonomyEnvelope): Promise<{ bytesWritten: number; chunks: number }> {
  if (!hasSyncStorage()) return { bytesWritten: 0, chunks: 0 };
  const clean = scrubSyncStrings(stripForbiddenSyncKeys(exportableTaxonomyPayload(taxonomy ?? (await getTaxonomy()))));
  if (hasForbiddenSyncKey(clean)) throw new Error('Forbidden key detected in taxonomy export');
  const allSync = await chrome.storage.sync.get(null);
  const existingKeys = Object.keys(allSync).filter(isTaxonomySyncKey);
  const { otherUsed, remainingBudget } = await getSyncUsage(allSync, isTaxonomySyncKey);
  const singleSize = chunkKeyValueSize(STORAGE_KEYS.sync.taxonomy, clean);
  if (singleSize <= SYNC_CHUNK_SAFE_BYTES) {
    if (singleSize > remainingBudget) throw new Error('Sync storage quota exceeded for taxonomy');
    await writePayloadAndPruneStale({ [STORAGE_KEYS.sync.taxonomy]: clean }, existingKeys, allSync, otherUsed);
    return { bytesWritten: singleSize, chunks: 1 };
  }
  const slices = sliceJsonForSync(STORAGE_KEYS.sync.taxonomyChunkPrefix, JSON.stringify(clean), SYNC_CHUNK_SAFE_BYTES);
  const meta = {
    schemaVersion: SCHEMA_VERSION, revision: clean.revision, updatedAt: clean.updatedAt,
    originDeviceId: clean.originDeviceId, chunkCount: slices.length,
  };
  const { payload, totalBytes } = packChunkPayload(STORAGE_KEYS.sync.taxonomyMeta, meta, STORAGE_KEYS.sync.taxonomyChunkPrefix, slices);
  if (totalBytes > remainingBudget) throw new Error('Sync storage quota exceeded for taxonomy');
  await writePayloadAndPruneStale(payload, existingKeys, allSync, otherUsed);
  return { bytesWritten: totalBytes, chunks: slices.length };
}

/** Pulls taxonomy from `chrome.storage.sync` if newer, merging via `saveTaxonomy` monotonically. */
export async function pullTaxonomyFromCloud(): Promise<TaxonomyEnvelope | null> {
  if (!hasSyncStorage()) return null;
  const remote = parseRemoteTaxonomy(await chrome.storage.sync.get(null));
  if (!remote) return null;
  const local = await getTaxonomy();
  if (!isNewerTaxonomy(remote, local)) return null;
  const saved = await saveTaxonomy(remote);
  if (saved.revision >= remote.revision) return saved;
  const remoteMs = Date.parse(remote.updatedAt);
  const monotonic: TaxonomyEnvelope = {
    ...saved, revision: remote.revision,
    updatedAt: Number.isFinite(remoteMs) && Date.parse(saved.updatedAt) < remoteMs ? remote.updatedAt : saved.updatedAt,
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.local.taxonomy]: monotonic });
  return monotonic;
}

function buildDevicePayload(device: DeviceInfo, candidateTabs: SyncDeviceTab[], ownPrefix: string, updatedAt: string) {
  const chunkPrefix = `${ownPrefix}c`;
  const chunks = shardArrayByBytes(chunkPrefix, candidateTabs, SYNC_CHUNK_SAFE_BYTES);
  const meta = {
    schemaVersion: SCHEMA_VERSION, deviceId: device.deviceId,
    deviceLabel: sanitizeTitleForSync(device.deviceLabel) || 'Chrome Desktop',
    updatedAt, chunkCount: chunks.length, tabCount: candidateTabs.length,
  };
  const { payload, totalBytes } = packChunkPayload(`${ownPrefix}meta`, meta, chunkPrefix, chunks);
  return { payload, chunks, totalBytes };
}

/** Writes this device's isolated tab snapshot into `chrome.storage.sync` within quota. */
export async function flushDeviceSnapshot(
  liveTabs: chrome.tabs.Tab[], tree: VirtualTreeState,
): Promise<{ deviceId: string; tabCount: number; chunks: number; bytesWritten: number }> {
  const device = await ensureDeviceInfo();
  if (!hasSyncStorage()) return { deviceId: device.deviceId, tabCount: 0, chunks: 0, bytesWritten: 0 };
  const ownPrefix = `${STORAGE_KEYS.sync.devicePrefix}${device.deviceId}:`;
  const allSync = await chrome.storage.sync.get(null);
  const { otherUsed, remainingBudget } = await getSyncUsage(allSync, (key) => key.startsWith(ownPrefix));
  const rawTabs = buildDeviceSyncTabs(liveTabs, tree);
  const perChunkLimit = Math.min(SYNC_CHUNK_SAFE_BYTES, SYNC_ITEM_MAX_BYTES);
  const worstKey = `${ownPrefix}c${Math.max(0, rawTabs.length - 1)}`;
  const candidateTabs = rawTabs.filter((tab) => chunkKeyValueSize(worstKey, [tab]) <= perChunkLimit);
  const updatedAt = new Date().toISOString();
  let built = buildDevicePayload(device, candidateTabs, ownPrefix, updatedAt);
  while (built.totalBytes > remainingBudget && candidateTabs.length > 0) {
    candidateTabs.pop();
    built = buildDevicePayload(device, candidateTabs, ownPrefix, updatedAt);
  }
  if (built.totalBytes > remainingBudget) return { deviceId: device.deviceId, tabCount: 0, chunks: 0, bytesWritten: 0 };
  await writePayloadAndPruneStale(built.payload, Object.keys(allSync).filter((key) => key.startsWith(ownPrefix)), allSync, otherUsed);
  return { deviceId: device.deviceId, tabCount: candidateTabs.length, chunks: built.chunks.length, bytesWritten: built.totalBytes };
}

function reassembleDeviceTabs(chunks: Map<number, unknown>, chunkCount: number | null): SyncDeviceTab[] {
  const indices = Array.from(chunks.keys())
    .filter((i) => chunkCount === null || i < chunkCount)
    .sort((a, b) => a - b);
  const tabs: SyncDeviceTab[] = [];
  for (const index of indices) {
    const rawChunk = chunks.get(index);
    if (!Array.isArray(rawChunk)) continue;
    for (const item of rawChunk) {
      if (!isPlainObject(item) || typeof item.u !== 'string' || typeof item.t !== 'string' || typeof item.c !== 'string') continue;
      if (item.s !== null && typeof item.s !== 'string') continue;
      tabs.push({
        u: sanitizeUrlForSync(item.u), t: sanitizeTitleForSync(item.t),
        c: item.c, s: item.s === null ? null : sanitizeTitleForSync(item.s),
      });
    }
  }
  return tabs;
}

/** Reassembles all synced device snapshots, skipping corrupt chunks safely. */
export async function readAllDeviceSnapshots(excludeDeviceId?: string): Promise<DeviceSyncSnapshot[]> {
  if (!hasSyncStorage()) return [];
  const allSync = await chrome.storage.sync.get(null);
  const byDevice = new Map<string, { meta?: unknown; chunks: Map<number, unknown> }>();
  for (const [key, value] of Object.entries(allSync)) {
    if (!key.startsWith(STORAGE_KEYS.sync.devicePrefix)) continue;
    const rest = key.slice(STORAGE_KEYS.sync.devicePrefix.length);
    const sep = rest.indexOf(':');
    if (sep <= 0) continue;
    const deviceId = rest.slice(0, sep);
    if (excludeDeviceId && deviceId === excludeDeviceId) continue;
    const suffix = rest.slice(sep + 1);
    const bucket = byDevice.get(deviceId) ?? { chunks: new Map<number, unknown>() };
    if (suffix === 'meta') bucket.meta = value;
    else if (/^c\d+$/.test(suffix)) bucket.chunks.set(Number.parseInt(suffix.slice(1), 10), value);
    byDevice.set(deviceId, bucket);
  }
  const snapshots: DeviceSyncSnapshot[] = [];
  for (const [deviceId, bucket] of byDevice.entries()) {
    if (!isPlainObject(bucket.meta) || typeof bucket.meta.updatedAt !== 'string') continue;
    const rawCount = bucket.meta.chunkCount;
    const chunkCount = typeof rawCount === 'number' && Number.isInteger(rawCount) && rawCount >= 0 ? rawCount : null;
    const rawLabel = typeof bucket.meta.deviceLabel === 'string' ? bucket.meta.deviceLabel : 'Chrome Desktop';
    snapshots.push({
      schemaVersion: SCHEMA_VERSION, deviceId,
      deviceLabel: sanitizeTitleForSync(rawLabel) || 'Chrome Desktop',
      updatedAt: bucket.meta.updatedAt,
      tabs: reassembleDeviceTabs(bucket.chunks, chunkCount),
    });
  }
  return snapshots.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

/** Schedules a debounced MV3 alarm (`tmto:syncFlush`) when `chrome.alarms` is available. */
export async function scheduleDeviceSync(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.alarms?.create) return;
  await Promise.resolve(chrome.alarms.create(ALARM_NAMES.syncFlush, { delayInMinutes: SYNC_DEBOUNCE_MINUTES }));
}

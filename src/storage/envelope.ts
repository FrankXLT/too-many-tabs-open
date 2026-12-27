/**
 * Unknown-field-preserving serializer and merger for `schemaVersion: 1`
 * JSON envelopes (zero imports to prevent circular dependencies).
 */

/** Type guard for plain JSON-compatible objects (excludes arrays, null, and class instances). */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    value === Object.prototype
  ) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function mergeObjectPreservingExtras(
  base: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (value === undefined) continue;
    const existingValue = result[key];
    if (isPlainObject(value) && isPlainObject(existingValue)) {
      result[key] = mergeObjectPreservingExtras(existingValue, value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Merges `incoming` array items against `existing` items matched by `keyField`,
 * preserving unrecognized keys from matching `existing` entries while keeping
 * `incoming` values authoritative.
 */
export function mergeByKey(
  existing: unknown,
  incoming: readonly Record<string, unknown>[],
  keyField: string,
): Record<string, unknown>[] {
  const existingByKey = new Map<unknown, Record<string, unknown>>();
  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (!isPlainObject(item)) continue;
      const key = item[keyField];
      if (key !== undefined && key !== null) {
        existingByKey.set(key, item);
      }
    }
  }

  return incoming.map((item) => {
    const key = item[keyField];
    const prior = key !== undefined && key !== null ? existingByKey.get(key) : undefined;
    return prior ? mergeObjectPreservingExtras(prior, item) : { ...item };
  });
}

function mergeArrayField(
  existing: unknown,
  incoming: unknown,
  keyField: string,
): Record<string, unknown>[] {
  if (!Array.isArray(incoming)) return [];
  const plainIncoming = incoming.filter(isPlainObject);
  return mergeByKey(existing, plainIncoming, keyField);
}

/**
 * Parses a raw envelope against `fallback` defaults while retaining all unknown
 * top-level, nested-object, and keyed array-item properties verbatim.
 * Forces `schemaVersion: 1` when missing or invalid.
 */
export function parseEnvelope<T extends Record<string, unknown>>(
  raw: unknown,
  fallback: T,
  arrayKeyFields?: Record<string, string>,
): T {
  if (!isPlainObject(raw)) {
    const fallbackCopy = mergeObjectPreservingExtras({}, fallback);
    fallbackCopy.schemaVersion = 1;
    return fallbackCopy as T;
  }

  const merged = mergeObjectPreservingExtras(fallback, raw);

  if (arrayKeyFields) {
    for (const [arrayKey, itemKeyField] of Object.entries(arrayKeyFields)) {
      const rawArray = raw[arrayKey];
      if (Array.isArray(rawArray)) {
        merged[arrayKey] = mergeArrayField(fallback[arrayKey], rawArray, itemKeyField);
      }
    }
  }

  if (merged.schemaVersion !== 1) {
    merged.schemaVersion = 1;
  }

  return merged as T;
}

/**
 * Applies a partial update to an existing envelope, incrementing `revision`,
 * stamping `updatedAt`, preserving `schemaVersion: 1`, and keeping all unknown
 * top-level, nested, and keyed array-item fields verbatim.
 */
export function updateEnvelope<T extends Record<string, unknown>>(
  current: unknown,
  patch: Partial<T>,
  fallback: T,
  arrayKeyFields?: Record<string, string>,
): T {
  const base = parseEnvelope(current, fallback, arrayKeyFields);
  const patchRecord: Record<string, unknown> = isPlainObject(patch) ? patch : {};
  const merged = mergeObjectPreservingExtras(base, patchRecord);

  if (arrayKeyFields) {
    for (const [arrayKey, itemKeyField] of Object.entries(arrayKeyFields)) {
      const patchArray = patchRecord[arrayKey];
      if (Array.isArray(patchArray)) {
        merged[arrayKey] = mergeArrayField(base[arrayKey], patchArray, itemKeyField);
      }
    }
  }

  const prevRevision =
    typeof base.revision === 'number' && Number.isFinite(base.revision) ? base.revision : 0;
  merged.revision = prevRevision + 1;
  merged.updatedAt = new Date().toISOString();
  merged.schemaVersion = 1;

  return merged as T;
}

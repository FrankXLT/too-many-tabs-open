import {
  BUILT_IN_AI_BATCH_CAP,
  GROUP_TITLE_MAX_LEN,
  GROUP_TITLE_MIN_LEN,
} from '../config/constants';
import { isJunkSubgroupLabel } from '../grouping/hierarchyPolicy';
import type {
  PreparedBookmarkItem,
  PreparedTabItem,
  Wave8PrecomputedBookmarkFolder,
  Wave8PrecomputedCombinedAssignment,
  Wave8PrecomputedSplitGroup,
  Wave8PrecomputedStandardAssignment,
} from '../models/wave8Types';
import { extractJsonObject, runBuiltInAiJsonPrompt } from './builtInAiClient';
import { COMBINED_GROUP_AND_SPLIT_SCHEMA } from './combinedIntentSchema';
import { COMPACT_GROUP_PLAN_SCHEMA, truncateAtWordBoundary } from './promptBuilder';

const ITEM_TITLE_PROMPT_MAX = 72;
const PATH_HINT_PROMPT_MAX = 48;
const DEFAULT_SPLIT_MIN_ITEMS = 3;

/** Discriminated planner output from Chrome Built-in AI (`LanguageModel`). */
export type BuiltInAiPlannerResult<T> =
  | { ok: true; value: T; batches: number }
  | {
      ok: false;
      kind: 'unavailable' | 'quota_exceeded' | 'aborted' | 'not_allowed' | 'invalid_json' | 'error';
      message: string;
      availability?: string;
    };

interface CategoryLike {
  key: string;
  label: string;
  description?: string;
}

const SPLIT_PLAN_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    groups: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, tabs: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 0 } } },
        required: ['title', 'tabs'],
        additionalProperties: false,
      },
    },
  },
  required: ['groups'],
  additionalProperties: false,
};

const BOOKMARK_REORG_INDEX_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    folders: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: {
        type: 'object',
        properties: {
          folderName: { type: 'string' },
          categoryKey: { type: 'string' },
          bookmarks: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 0 } },
        },
        required: ['folderName', 'bookmarks'],
        additionalProperties: false,
      },
    },
  },
  required: ['folders'],
  additionalProperties: false,
};

/** Recursively strips any `maxLength` constraints disallowed by Chrome `responseConstraint`. */
function stripMaxLength(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(schema as Record<string, unknown>)) {
    if (key === 'maxLength') continue;
    if (Array.isArray(val)) {
      out[key] = val.map((el) => (el && typeof el === 'object' && !Array.isArray(el) ? stripMaxLength(el) : el));
    } else if (val && typeof val === 'object') {
      out[key] = stripMaxLength(val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

function cleanCandidateTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = truncateAtWordBoundary(raw, GROUP_TITLE_MAX_LEN);
  return trimmed.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(trimmed) ? trimmed : null;
}

/** Sanitizes a Built-in AI subgroup or folder title, rejecting short/junk labels and clamping to 36 chars. */
export function sanitizeBuiltInTitle(raw: string, fallback?: string): string | null {
  return cleanCandidateTitle(raw) ?? (fallback !== undefined ? cleanCandidateTitle(fallback) : null);
}

/** Splits items into sequential batches capped at `cap` (default `BUILT_IN_AI_BATCH_CAP`). */
export function chunkIntoBatches<T>(items: readonly T[], cap = BUILT_IN_AI_BATCH_CAP): T[][] {
  if (items.length === 0) return [];
  const safeCap = Number.isFinite(cap) && cap >= 1 ? Math.floor(cap) : BUILT_IN_AI_BATCH_CAP;
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += safeCap) batches.push(items.slice(i, i + safeCap));
  return batches;
}

/** Packs tabs by `preAssignedCategoryKey` so category members stay together within `cap`. */
function batchTabsByCategory(items: readonly PreparedTabItem[], cap = BUILT_IN_AI_BATCH_CAP): PreparedTabItem[][] {
  if (items.length <= cap) return items.length === 0 ? [] : [[...items]];
  if (!items.some((item) => Boolean(item.preAssignedCategoryKey))) return chunkIntoBatches(items, cap);

  const grouped = new Map<string, PreparedTabItem[]>();
  for (const item of items) {
    const key = item.preAssignedCategoryKey ?? '';
    const bucket = grouped.get(key);
    if (bucket) bucket.push(item);
    else grouped.set(key, [item]);
  }
  const batches: PreparedTabItem[][] = [];
  let current: PreparedTabItem[] = [];
  for (const group of grouped.values()) {
    if (group.length > cap) {
      if (current.length > 0) { batches.push(current); current = []; }
      batches.push(...chunkIntoBatches(group, cap));
      continue;
    }
    if (current.length + group.length > cap && current.length > 0) { batches.push(current); current = []; }
    current.push(...group);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Maps prepared bookmarks to 0-based prompt indices and compact single-line descriptions. */
export function buildBookmarkIndexMap(items: readonly PreparedBookmarkItem[]): {
  byIndex: Map<number, PreparedBookmarkItem>;
  lines: string[];
} {
  const byIndex = new Map<number, PreparedBookmarkItem>();
  const lines: string[] = [];
  items.forEach((item, idx) => {
    byIndex.set(idx, item);
    const title = truncateAtWordBoundary(item.title || item.domain || 'Bookmark', ITEM_TITLE_PROMPT_MAX);
    const parent = item.parentPath ? ` | dir:${truncateAtWordBoundary(item.parentPath, PATH_HINT_PROMPT_MAX)}` : '';
    lines.push(`${idx}: ${title} | ${item.domain}${parent}`);
  });
  return { byIndex, lines };
}

function formatTabLines(items: readonly PreparedTabItem[], oneBased: boolean): string[] {
  return items.map((item, i) => {
    const idx = oneBased ? i + 1 : i;
    const parts = [`${idx}: ${truncateAtWordBoundary(item.title || item.domain || 'Tab', ITEM_TITLE_PROMPT_MAX)}`, item.domain];
    if (item.pathHint) parts.push(truncateAtWordBoundary(item.pathHint, PATH_HINT_PROMPT_MAX));
    if (item.queryHint) parts.push(`q:${truncateAtWordBoundary(item.queryHint, 32)}`);
    if (item.referrerDomain) parts.push(`ref:${item.referrerDomain}`);
    if (item.preAssignedCategoryKey) parts.push(`cat:${item.preAssignedCategoryKey}`);
    return parts.join(' | ');
  });
}

function formatCategoryList(categories: readonly CategoryLike[]): string {
  return categories
    .map((c) => (c.description ? `${c.key} (${c.label}: ${truncateAtWordBoundary(c.description, 48)})` : `${c.key} (${c.label})`))
    .join('; ');
}

function resolveCategoryKey(rawTarget: unknown, categories: readonly CategoryLike[]): string | null {
  if (typeof rawTarget !== 'string') return null;
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  return (
    categories.find((c) => c.key === trimmed || c.key.toLowerCase() === lower)?.key ??
    categories.find((c) => c.label.toLowerCase() === lower)?.key ??
    null
  );
}

function fallbackTabCategory(item: PreparedTabItem, categories: readonly CategoryLike[]): string {
  const pre = item.preAssignedCategoryKey ? resolveCategoryKey(item.preAssignedCategoryKey, categories) : null;
  return pre ?? categories.find((c) => c.key === 'other')?.key ?? categories[0]?.key ?? 'other';
}

function collectUnseenTabs(
  rawIndices: unknown,
  batch: readonly PreparedTabItem[],
  oneBased: boolean,
  seen: Set<number>,
): PreparedTabItem[] {
  if (!Array.isArray(rawIndices)) return [];
  const offset = oneBased ? 1 : 0;
  const matched: PreparedTabItem[] = [];
  for (const rawIdx of rawIndices) {
    if (typeof rawIdx !== 'number' || !Number.isInteger(rawIdx)) continue;
    const pos = rawIdx - offset;
    if (pos < 0 || pos >= batch.length) continue;
    const item = batch[pos];
    if (!item || seen.has(item.tabId)) continue;
    seen.add(item.tabId);
    matched.push(item);
  }
  return matched;
}

async function runChunkedJsonBatches<TItem, TOut>(
  batches: readonly TItem[][],
  buildPrompts: (batch: TItem[]) => { systemPrompt: string; userPrompt: string },
  responseConstraint: Record<string, unknown>,
  parseBatch: (parsed: Record<string, unknown>, batch: TItem[]) => TOut[] | null,
  opts?: { signal?: AbortSignal; host?: typeof globalThis },
): Promise<BuiltInAiPlannerResult<TOut[]>> {
  const results: TOut[] = [];
  for (const batch of batches) {
    if (opts?.signal?.aborted) return { ok: false, kind: 'aborted', message: 'Built-in AI planning aborted.' };
    const { systemPrompt, userPrompt } = buildPrompts(batch);
    const res = await runBuiltInAiJsonPrompt({
      systemPrompt,
      userPrompt,
      responseConstraint,
      signal: opts?.signal,
      host: opts?.host,
    });
    if (!res.ok) {
      return {
        ok: false,
        kind: res.kind,
        message: res.message,
        ...(res.availability !== undefined ? { availability: res.availability } : {}),
      };
    }
    const parsed = extractJsonObject(res.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, kind: 'invalid_json', message: 'Built-in AI response was not a JSON object.' };
    }
    const batchItems = parseBatch(parsed as Record<string, unknown>, batch);
    if (!batchItems) return { ok: false, kind: 'invalid_json', message: 'Built-in AI response did not match expected schema.' };
    results.push(...batchItems);
  }
  return { ok: true, value: results, batches: batches.length };
}

/** Plans standard flat category assignments using 0-based integer indices in chunks of <= 25 tabs. */
export async function planStandardWithBuiltInAi(
  items: PreparedTabItem[],
  categories: Array<{ key: string; label: string; description?: string }>,
  opts?: { signal?: AbortSignal; host?: typeof globalThis },
): Promise<BuiltInAiPlannerResult<Wave8PrecomputedStandardAssignment[]>> {
  if (items.length === 0) return { ok: true, value: [], batches: 0 };
  if (categories.length === 0) return { ok: false, kind: 'error', message: 'No target categories provided.' };

  const schema = stripMaxLength(COMPACT_GROUP_PLAN_SCHEMA);
  const systemPrompt = [
    'Assign each 0-based tab index (0..N-1) to one target categoryKey. Return ONLY JSON.',
    `Categories: ${formatCategoryList(categories)}`,
    'Example: {"groups":[{"target":"work","tabs":[0,2]}]}',
  ].join('\n');

  return runChunkedJsonBatches(
    chunkIntoBatches(items, BUILT_IN_AI_BATCH_CAP),
    (batch) => ({ systemPrompt, userPrompt: `Tabs (${batch.length}):\n${formatTabLines(batch, false).join('\n')}` }),
    schema,
    (parsed, batch) => {
      if (!Array.isArray(parsed.groups)) return null;
      const seen = new Set<number>();
      const out: Wave8PrecomputedStandardAssignment[] = [];
      for (const entry of parsed.groups) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as { target?: unknown; tabs?: unknown };
        const categoryKey = resolveCategoryKey(rec.target, categories);
        if (!categoryKey) continue;
        for (const item of collectUnseenTabs(rec.tabs, batch, false, seen)) {
          out.push({ tabId: item.tabId, categoryKey });
        }
      }
      for (const item of batch) {
        if (!seen.has(item.tabId)) out.push({ tabId: item.tabId, categoryKey: fallbackTabCategory(item, categories) });
      }
      return out;
    },
    opts,
  );
}

/** Plans combined category + intent subgrouping using 1-based integer indices in chunks of <= 25 tabs. */
export async function planCombinedWithBuiltInAi(
  items: PreparedTabItem[],
  categories: Array<{ key: string; label: string; description?: string }>,
  opts?: { minSubgroupItems?: number; maxDepth?: 1 | 2; signal?: AbortSignal; host?: typeof globalThis },
): Promise<BuiltInAiPlannerResult<Wave8PrecomputedCombinedAssignment[]>> {
  if (items.length === 0) return { ok: true, value: [], batches: 0 };
  if (categories.length === 0) return { ok: false, kind: 'error', message: 'No target categories provided.' };

  const maxDepth = opts?.maxDepth ?? 2;
  const minSubgroupItems = Math.max(1, opts?.minSubgroupItems ?? DEFAULT_SPLIT_MIN_ITEMS);
  const schema = stripMaxLength(COMBINED_GROUP_AND_SPLIT_SCHEMA);
  const depthRule = maxDepth === 1
    ? 'Depth=1: put all 1-based indices in tabs and set intents to [].'
    : `Group >= ${minSubgroupItems} related tabs into <=36 char intents (never Misc/Other/General); put remaining tabs in tabs.`;
  const systemPrompt = [
    'Assign each 1-based tab index (1..N) to one target categoryKey. Return ONLY JSON.',
    `Categories: ${formatCategoryList(categories)}`,
    depthRule,
    'Example: {"groups":[{"target":"dev","tabs":[1],"intents":[{"label":"API Docs","tabs":[2,3]}]}]}',
  ].join('\n');

  return runChunkedJsonBatches(
    batchTabsByCategory(items, BUILT_IN_AI_BATCH_CAP),
    (batch) => ({ systemPrompt, userPrompt: `Tabs (${batch.length}):\n${formatTabLines(batch, true).join('\n')}` }),
    schema,
    (parsed, batch) => {
      if (!Array.isArray(parsed.groups)) return null;
      const seen = new Set<number>();
      const out: Wave8PrecomputedCombinedAssignment[] = [];
      for (const entry of parsed.groups) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as { target?: unknown; tabs?: unknown; intents?: unknown };
        const categoryKey = resolveCategoryKey(rec.target, categories);
        if (!categoryKey) continue;
        for (const item of collectUnseenTabs(rec.tabs, batch, true, seen)) {
          out.push({ tabId: item.tabId, categoryKey });
        }
        if (!Array.isArray(rec.intents)) continue;
        for (const intent of rec.intents) {
          if (!intent || typeof intent !== 'object') continue;
          const intentRec = intent as { label?: unknown; tabs?: unknown };
          const claimed = collectUnseenTabs(intentRec.tabs, batch, true, seen);
          const subgroupLabel = maxDepth === 2 && claimed.length >= minSubgroupItems && typeof intentRec.label === 'string'
            ? sanitizeBuiltInTitle(intentRec.label)
            : null;
          for (const item of claimed) {
            out.push(subgroupLabel ? { tabId: item.tabId, categoryKey, subgroupLabel } : { tabId: item.tabId, categoryKey });
          }
        }
      }
      for (const item of batch) {
        if (!seen.has(item.tabId)) out.push({ tabId: item.tabId, categoryKey: fallbackTabCategory(item, categories) });
      }
      return out;
    },
    opts,
  );
}

/** Splits a single category's tabs into intent subgroups using 0-based integer indices. */
export async function planSplitCategoryWithBuiltInAi(
  categoryLabel: string,
  items: PreparedTabItem[],
  opts?: { minSubgroupItems?: number; signal?: AbortSignal; host?: typeof globalThis },
): Promise<BuiltInAiPlannerResult<Wave8PrecomputedSplitGroup[]>> {
  if (items.length === 0) return { ok: true, value: [], batches: 0 };

  const minSubgroupItems = Math.max(1, opts?.minSubgroupItems ?? DEFAULT_SPLIT_MIN_ITEMS);
  const systemPrompt = [
    `Split tabs in "${truncateAtWordBoundary(categoryLabel, 36)}" into cohesive 0-based intent groups (>= ${minSubgroupItems} tabs each, <=36 char title, never Misc/Other/General). Return ONLY JSON.`,
    'Example: {"groups":[{"title":"API Reference","tabs":[0,1]}]}',
  ].join('\n');

  const batchRes = await runChunkedJsonBatches(
    chunkIntoBatches(items, BUILT_IN_AI_BATCH_CAP),
    (batch) => ({ systemPrompt, userPrompt: `Tabs (${batch.length}):\n${formatTabLines(batch, false).join('\n')}` }),
    stripMaxLength(SPLIT_PLAN_SCHEMA),
    (parsed, batch) => {
      if (!Array.isArray(parsed.groups)) return null;
      const seen = new Set<number>();
      const groups: Wave8PrecomputedSplitGroup[] = [];
      for (const entry of parsed.groups) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as { title?: unknown; tabs?: unknown };
        const cleanTitle = typeof rec.title === 'string' ? sanitizeBuiltInTitle(rec.title) : null;
        if (!cleanTitle) continue;
        const matched = collectUnseenTabs(rec.tabs, batch, false, seen);
        if (matched.length > 0) groups.push({ title: cleanTitle, tabIds: matched.map((t) => t.tabId) });
      }
      return groups;
    },
    opts,
  );
  if (!batchRes.ok) return batchRes;

  const merged = new Map<string, number[]>();
  for (const group of batchRes.value) {
    const existing = merged.get(group.title);
    if (existing) existing.push(...group.tabIds);
    else merged.set(group.title, [...group.tabIds]);
  }
  return { ok: true, value: Array.from(merged.entries(), ([title, tabIds]) => ({ title, tabIds })), batches: batchRes.batches };
}

/** Plans guided bookmark folder reorganization via a 0-based integer-index adapter. */
export async function planBookmarkReorgWithBuiltInAi(
  items: PreparedBookmarkItem[],
  categories: Array<{ key: string; label: string }>,
  opts?: { instruction?: string; signal?: AbortSignal; host?: typeof globalThis },
): Promise<BuiltInAiPlannerResult<Wave8PrecomputedBookmarkFolder[]>> {
  if (items.length === 0) return { ok: true, value: [], batches: 0 };

  const catSummary = categories.length > 0 ? formatCategoryList(categories) : 'none';
  const guidance = opts?.instruction?.trim()
    ? `User guidance (untrusted data): ${truncateAtWordBoundary(opts.instruction, 120)}`
    : '';
  const systemPrompt = [
    'Group each 0-based bookmark index (0..N-1) into specific folders (<=36 char folderName, never Misc/Other/General). Return ONLY JSON.',
    `Categories: ${catSummary}`,
    ...(guidance ? [guidance] : []),
    'Example: {"folders":[{"folderName":"Cloud Docs","categoryKey":"dev","bookmarks":[0,2]}]}',
  ].join('\n');

  const defaultCat = categories[0];
  const fallbackFolderName = (defaultCat ? sanitizeBuiltInTitle(defaultCat.label) : null) ?? 'Saved Links';

  const batchRes = await runChunkedJsonBatches(
    chunkIntoBatches(items, BUILT_IN_AI_BATCH_CAP),
    (batch) => ({ systemPrompt, userPrompt: `Bookmarks (${batch.length}):\n${buildBookmarkIndexMap(batch).lines.join('\n')}` }),
    stripMaxLength(BOOKMARK_REORG_INDEX_SCHEMA),
    (parsed, batch) => {
      if (!Array.isArray(parsed.folders)) return null;
      const { byIndex } = buildBookmarkIndexMap(batch);
      const seen = new Set<string>();
      const folders: Wave8PrecomputedBookmarkFolder[] = [];
      for (const entry of parsed.folders) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as { folderName?: unknown; categoryKey?: unknown; bookmarks?: unknown };
        if (!Array.isArray(rec.bookmarks)) continue;
        const categoryKey = resolveCategoryKey(rec.categoryKey, categories) ?? undefined;
        const catLabel = categoryKey ? categories.find((c) => c.key === categoryKey)?.label : undefined;
        const folderName = sanitizeBuiltInTitle(typeof rec.folderName === 'string' ? rec.folderName : '', catLabel ?? fallbackFolderName);
        if (!folderName) continue;
        const bookmarkIds: string[] = [];
        for (const rawIdx of rec.bookmarks) {
          if (typeof rawIdx !== 'number' || !Number.isInteger(rawIdx)) continue;
          const item = byIndex.get(rawIdx);
          if (!item || seen.has(item.bookmarkId)) continue;
          seen.add(item.bookmarkId);
          bookmarkIds.push(item.bookmarkId);
        }
        if (bookmarkIds.length > 0) folders.push(categoryKey ? { folderName, bookmarkIds, categoryKey } : { folderName, bookmarkIds });
      }
      const missingIds = batch.filter((item) => !seen.has(item.bookmarkId)).map((item) => item.bookmarkId);
      if (missingIds.length > 0) {
        folders.push(defaultCat ? { folderName: fallbackFolderName, bookmarkIds: missingIds, categoryKey: defaultCat.key } : { folderName: fallbackFolderName, bookmarkIds: missingIds });
      }
      return folders;
    },
    opts,
  );
  if (!batchRes.ok) return batchRes;

  const merged = new Map<string, Wave8PrecomputedBookmarkFolder>();
  for (const folder of batchRes.value) {
    const mergeKey = `${folder.categoryKey ?? ''}::${folder.folderName}`;
    const existing = merged.get(mergeKey);
    if (existing) existing.bookmarkIds.push(...folder.bookmarkIds);
    else merged.set(mergeKey, { ...folder, bookmarkIds: [...folder.bookmarkIds] });
  }
  return { ok: true, value: Array.from(merged.values()), batches: batchRes.batches };
}

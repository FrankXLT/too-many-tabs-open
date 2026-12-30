import { GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN } from '../config/constants';
import { clampMaxDepth, isJunkSubgroupLabel, normalizeSubgroupBounds } from '../grouping/hierarchyPolicy';
import type { CategoryEntry, EligibleTabInfo, GeminiThinkingLevel, TaxonomyEnvelope } from '../models/types';
import type { CombinedCategoryProposal, CombinedGroupingPlan, CombinedIntentProposal } from '../models/wave3Types';
import type { Wave6ProvenanceHint } from '../models/wave6Types';
import { resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { scrubSecretsFromText } from '../utils/urlUtils';
import {
  type CategoryLookups,
  INTENT_SPLIT_MIN_TABS,
  MAX_INTENTS_PER_CATEGORY,
  buildLocalBucketProposal,
  buildLocalCombinedPlan,
  resolveCategoryLookups,
  resolveTabScopedCategories,
  resolveTargetKey,
} from './combinedIntentLocalPlanner';
import { GeminiError, requestGeminiRawJson } from './geminiAdapter';
import { applyWave6HintToSignal } from './intentHintBuilder';
import {
  buildFourSignalTabs,
  truncateAtWordBoundary,
  type RawTabForSignals,
  type StripNeighborTab,
} from './promptBuilder';

export { buildLocalBucketProposal, buildLocalCombinedPlan };

const MAX_COMBINED_GROUPS = 20;

/** Draft-07 subset JSON schema for single-pass category grouping + multi-tab intent splitting. */
export const COMBINED_GROUP_AND_SPLIT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    groups: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_COMBINED_GROUPS,
      items: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          tabs: { type: 'array', items: { type: 'integer', minimum: 1 } },
          intents: {
            type: 'array',
            maxItems: MAX_INTENTS_PER_CATEGORY,
            items: {
              type: 'object',
              properties: { label: { type: 'string' }, tabs: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 1 } } },
              required: ['label', 'tabs'],
              additionalProperties: false,
            },
          },
        },
        required: ['target', 'tabs', 'intents'],
        additionalProperties: false,
      },
    },
  },
  required: ['groups'],
  additionalProperties: false,
};

/** Optional Wave 7 hierarchy bounds for combined AI/local tab grouping plans. */
export interface CombinedHierarchyOptions {
  minSubgroupItems?: number;
  softMaxSubgroupItems?: number;
  maxDepth?: 1 | 2;
}

interface ValidationContext {
  eligibleTabs: EligibleTabInfo[];
  seenTabIds: Set<number>;
  pinnedByTabId?: ReadonlyMap<number, string>;
  lookups: CategoryLookups;
  getBucket: (key: string) => { tabs: number[]; intents: CombinedIntentProposal[] };
  droppedNotes: string[];
  minSubgroupItems: number;
  maxDepth: 1 | 2;
}

/** Builds concise Gemini 4 Helium instructions for one-pass category filing and intent splitting. */
export function buildCombinedSystemInstruction(
  categories: CategoryEntry[],
  options?: CombinedHierarchyOptions,
): string {
  const { minSubgroupItems: minItems, softMaxSubgroupItems: softMaxItems } = normalizeSubgroupBounds(
    options?.minSubgroupItems,
    options?.softMaxSubgroupItems,
  );
  const maxDepth = clampMaxDepth(options?.maxDepth, 'tabs');
  const splitMin = Math.max(INTENT_SPLIT_MIN_TABS, minItems);
  const keys = Array.from(
    new Set(resolveTabScopedCategories(categories).map((c) => resolveCategoryKeyAlias(c.categoryKey))),
  ).join(', ');
  const lines = [
    'You are a calm browser tab organizer. Return ONLY valid JSON matching the schema — no markdown or prose.',
    `File every 1-based tab index (1..N) into exactly one standing target categoryKey from: [${keys}].`,
    'If a tab has pinnedTo (pinnedCategoryKey), you MUST place it in that exact categoryKey.',
    'Use title, subdomainHost, pathStem, currentGroup, parentOpenerGroup, strip neighbors, and category descriptions/excludeHints.',
    'Tabs on multi-topic sites marked with isChameleonHub: true (Google Drive, Docs, GitHub, YouTube, Reddit, Notion, Amazon, LAN:port, etc.) MUST NOT be grouped solely by shared hostname; group them by topic/intent, tetherGroupId, parentSearchQuery, or coDwellPeerIndex.',
    'Tabs sharing the same tetherGroupId or coDwellPeerIndex belong together in the same task unless clearly unrelated.',
    'Tabs with isLaunchpad: true (email/chat/auth) stay separate from links opened from them.',
  ];
  if (maxDepth === 1) {
    lines.push('Depth limit is 1 (flat categories only): put all assigned tabs in tabs and set intents to [].');
  } else {
    lines.push(
      `For any category with >= ${splitMin} tabs spanning distinct tasks, group cohesive multi-tab clusters (>= ${minItems} tabs) into intents (max ${MAX_INTENTS_PER_CATEGORY} per category) using the best child lens (Subcategory, Purpose, or Intent) with specific ${GROUP_TITLE_MIN_LEN}..${GROUP_TITLE_MAX_LEN} char noun labels, and put remaining tabs in tabs.`,
      `Loose-remainder pressure: keep ungrouped tabs per category <= ${softMaxItems} when possible by folding matching stragglers into sibling intents or carving additional coherent >= ${minItems}-tab intents.`,
      `Oversized-subgroup pressure: if an intent exceeds ${softMaxItems} tabs (and >= ${2 * minItems} tabs) across distinct sub-themes, split it into >= 2 sharper >= ${minItems}-tab intents unless all tabs form one uniform single-topic cluster (e.g., LAN servers or single-site docs).`,
      `Never create generic junk or numbered catch-all subgroups such as "Misc", "Other", "General", "Various", or "Group 2" — leave unclustered or < ${minItems}-tab items directly in tabs.`,
      `For categories with < ${splitMin} tabs or one unified topic, put all tabs in tabs and set intents to [].`,
    );
  }
  return lines.join('\n');
}

function buildNeighborMap(tabs: RawTabForSignals[], stripNeighbors?: StripNeighborTab[]): Map<number, StripNeighborTab[]> {
  const byWindow = new Map<number, StripNeighborTab[]>();
  const windowByTabId = new Map<number, number>();
  const seenTabIds = new Set<number>();

  for (const tab of tabs) {
    windowByTabId.set(tab.tabId, tab.windowId);
    seenTabIds.add(tab.tabId);
    const list = byWindow.get(tab.windowId) ?? [];
    list.push({ tabId: tab.tabId, index: tab.index, url: tab.url, groupId: tab.groupId });
    byWindow.set(tab.windowId, list);
  }
  const defaultWinId = tabs[0]?.windowId ?? 0;
  for (const neighbor of stripNeighbors ?? []) {
    if (seenTabIds.has(neighbor.tabId)) continue;
    seenTabIds.add(neighbor.tabId);
    const winId = windowByTabId.get(neighbor.tabId) ?? defaultWinId;
    const list = byWindow.get(winId) ?? [];
    list.push(neighbor);
    byWindow.set(winId, list);
  }
  return byWindow;
}

/** Builds a compact four-signal JSON prompt with 1-based tab indices and optional pinnedTo/Wave 6 hints. */
export function buildCombinedPromptText(
  input: {
    tabs: RawTabForSignals[];
    stripNeighbors?: StripNeighborTab[];
    categories: CategoryEntry[];
    pinnedByTabId?: Record<number, string>;
    minSubgroupItems?: number;
    softMaxSubgroupItems?: number;
    maxDepth?: 1 | 2;
  },
  wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
): string {
  const signals = buildFourSignalTabs(input.tabs, buildNeighborMap(input.tabs, input.stripNeighbors), new Map());
  const seenKeys = new Set<string>();
  const categories = resolveTabScopedCategories(input.categories).flatMap((cat) => {
    const categoryKey = resolveCategoryKeyAlias(cat.categoryKey);
    if (seenKeys.has(categoryKey)) return [];
    seenKeys.add(categoryKey);
    return [{ categoryKey, label: cat.label, description: cat.description, ...(cat.excludeHints.length > 0 ? { excludeHints: cat.excludeHints } : {}) }];
  });

  const optionalFields = ['subdomainHost', 'pathStem', 'currentGroup', 'parentOpenerGroup', 'leftNeighborDomain', 'rightNeighborDomain'] as const;
  const tabs = signals.map((sig, idx) => {
    const raw = input.tabs[idx];
    const entry: Record<string, unknown> = { i: idx + 1, stripIndex: sig.stripIndex };
    const title = scrubSecretsFromText(sig.title).trim();
    if (title && !(sig.subdomainHost && title.toLowerCase() === sig.subdomainHost.toLowerCase())) entry.title = title;
    for (const key of optionalFields) if (sig[key]) entry[key] = sig[key];
    const rawPinned = raw ? input.pinnedByTabId?.[raw.tabId]?.trim() : undefined;
    if (rawPinned) entry.pinnedTo = resolveCategoryKeyAlias(rawPinned);
    return raw ? applyWave6HintToSignal(entry, wave6Hints?.get(raw.tabId)) : entry;
  });

  const bounds = normalizeSubgroupBounds(input.minSubgroupItems, input.softMaxSubgroupItems);
  const depthNote = clampMaxDepth(input.maxDepth, 'tabs') === 1
    ? ' (set intents to [])'
    : ` (min ${bounds.minSubgroupItems}, soft-max ${bounds.softMaxSubgroupItems} tabs)`;
  return `Organize and optionally split these tabs (1-based index i) into standing categories${depthNote} and return strict JSON.\n${JSON.stringify({ categories, tabs })}`;
}

function parseRawCombinedGroups(parsed: unknown): Record<string, unknown>[] {
  let value = parsed;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      throw new Error('Combined grouping plan is not valid JSON.');
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Combined grouping plan must be an object with a groups array.');
  }
  const groups = (value as { groups?: unknown }).groups;
  if (!Array.isArray(groups)) throw new Error('Combined grouping plan must contain a groups array.');
  return groups.filter(
    (entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry),
  );
}

function extractValidTabIds(rawIndices: unknown, ctx: ValidationContext, label: string): number[] {
  if (!Array.isArray(rawIndices)) return [];
  const mapped: number[] = [];
  for (const rawIdx of rawIndices) {
    if (typeof rawIdx !== 'number' || !Number.isInteger(rawIdx) || rawIdx < 1 || rawIdx > ctx.eligibleTabs.length) {
      ctx.droppedNotes.push(`Ignored invalid tab index ${String(rawIdx)} in ${label}.`);
      continue;
    }
    const tab = ctx.eligibleTabs[rawIdx - 1];
    if (!tab || ctx.seenTabIds.has(tab.tabId)) {
      ctx.droppedNotes.push(`Ignored duplicate tab index ${rawIdx} in ${label}.`);
      continue;
    }
    ctx.seenTabIds.add(tab.tabId);
    mapped.push(tab.tabId);
  }
  return mapped;
}

function splitPinnedOverrides(tabIds: number[], targetKey: string, ctx: ValidationContext): number[] {
  if (!ctx.pinnedByTabId || ctx.pinnedByTabId.size === 0) return tabIds;
  const kept: number[] = [];
  for (const tabId of tabIds) {
    const rawPinned = ctx.pinnedByTabId.get(tabId);
    if (!rawPinned) {
      kept.push(tabId);
      continue;
    }
    const pinnedTarget = resolveTargetKey(rawPinned, ctx.lookups) ?? ctx.lookups.fallbackKey;
    if (pinnedTarget !== targetKey) {
      ctx.getBucket(pinnedTarget).tabs.push(tabId);
      ctx.droppedNotes.push(`Enforced pinned category "${pinnedTarget}" for tab ${tabId}.`);
    } else {
      kept.push(tabId);
    }
  }
  return kept;
}

function mergeBucketIntents(rawIntents: unknown, targetKey: string, ctx: ValidationContext): void {
  if (!Array.isArray(rawIntents)) return;
  const bucket = ctx.getBucket(targetKey);
  for (const rawIntent of rawIntents) {
    if (!rawIntent || typeof rawIntent !== 'object' || Array.isArray(rawIntent)) continue;
    const rec = rawIntent as { label?: unknown; tabs?: unknown };
    const kept = splitPinnedOverrides(extractValidTabIds(rec.tabs, ctx, `intent in ${targetKey}`), targetKey, ctx);
    if (ctx.maxDepth === 1) {
      if (kept.length > 0) bucket.tabs.push(...kept);
      continue;
    }
    const label = typeof rec.label === 'string'
      ? truncateAtWordBoundary(scrubSecretsFromText(rec.label), GROUP_TITLE_MAX_LEN)
      : '';

    if (label.length < GROUP_TITLE_MIN_LEN || isJunkSubgroupLabel(label) || kept.length < ctx.minSubgroupItems) {
      if (kept.length > 0) {
        bucket.tabs.push(...kept);
        ctx.droppedNotes.push(`Merged invalid, junk, or undersized intent into ${targetKey}.`);
      }
      continue;
    }
    const existing = bucket.intents.find((item) => item.label.toLowerCase() === label.toLowerCase());
    if (existing) {
      existing.tabs.push(...kept);
    } else if (bucket.intents.length >= MAX_INTENTS_PER_CATEGORY) {
      bucket.tabs.push(...kept);
      ctx.droppedNotes.push(`Intent cap (${MAX_INTENTS_PER_CATEGORY}) reached for ${targetKey}; merged "${label}" into tabs.`);
    } else {
      bucket.intents.push({ label, tabs: kept });
    }
  }
}

/** Validates, sanitizes, enforces pin locks, and ensures exact 1-to-1 coverage for all eligible tabs. */
export function validateCombinedPlan(
  parsed: unknown,
  eligibleTabs: EligibleTabInfo[],
  taxonomy: TaxonomyEnvelope,
  pinnedByTabId?: ReadonlyMap<number, string>,
  options?: CombinedHierarchyOptions,
): CombinedGroupingPlan {
  if (eligibleTabs.length === 0) return { groups: [], droppedNotes: [] };
  const rawGroups = parseRawCombinedGroups(parsed);
  const lookups = resolveCategoryLookups(taxonomy);
  const { minSubgroupItems } = normalizeSubgroupBounds(options?.minSubgroupItems, options?.softMaxSubgroupItems);
  const maxDepth: 1 | 2 = clampMaxDepth(options?.maxDepth, 'tabs') === 1 ? 1 : 2;
  const buckets = new Map<string, { tabs: number[]; intents: CombinedIntentProposal[] }>();
  const getBucket = (key: string) => {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { tabs: [], intents: [] };
      buckets.set(key, bucket);
    }
    return bucket;
  };
  const ctx: ValidationContext = {
    eligibleTabs, seenTabIds: new Set<number>(), pinnedByTabId, lookups, getBucket, droppedNotes: [], minSubgroupItems, maxDepth,
  };

  for (const rawGroup of rawGroups) {
    const rawTarget = typeof rawGroup.target === 'string' ? rawGroup.target : '';
    const targetKey = resolveTargetKey(rawTarget, lookups);
    if (!targetKey) {
      ctx.droppedNotes.push(`Dropped unknown or disabled target "${rawTarget || 'empty'}".`);
      continue;
    }
    mergeBucketIntents(rawGroup.intents, targetKey, ctx);
    const directIds = extractValidTabIds(rawGroup.tabs, ctx, `group ${targetKey}`);
    getBucket(targetKey).tabs.push(...splitPinnedOverrides(directIds, targetKey, ctx));
  }

  for (const tab of eligibleTabs) {
    if (ctx.seenTabIds.has(tab.tabId)) continue;
    ctx.seenTabIds.add(tab.tabId);
    const pinnedTarget = resolveTargetKey(pinnedByTabId?.get(tab.tabId), lookups);
    getBucket(pinnedTarget ?? lookups.fallbackKey).tabs.push(tab.tabId);
  }

  const groups: CombinedCategoryProposal[] = [];
  for (const cat of lookups.enabledCategories) {
    const key = resolveCategoryKeyAlias(cat.categoryKey);
    const bucket = buckets.get(key);
    if (bucket && (bucket.tabs.length > 0 || bucket.intents.length > 0)) {
      groups.push({ target: key, tabs: bucket.tabs, intents: maxDepth === 1 ? [] : bucket.intents });
      buckets.delete(key);
    }
  }
  return { groups, droppedNotes: ctx.droppedNotes };
}

/** Options for single-pass Gemini combined grouping + intent splitting. */
export interface RequestCombinedGroupingOptions {
  apiKey: string;
  modelId: string;
  eligibleTabs: EligibleTabInfo[];
  stripNeighbors?: StripNeighborTab[];
  taxonomy: TaxonomyEnvelope;
  pinnedByTabId?: ReadonlyMap<number, string>;
  wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>;
  customHubs?: readonly string[];
  minSubgroupItems?: number;
  softMaxSubgroupItems?: number;
  maxDepth?: 1 | 2;
  timeoutMs?: number;
  onPhase?: (phase: 'sending' | 'waiting') => void;
  fetchImpl?: typeof fetch;
}

/** Requests and validates a one-pass CombinedGroupingPlan from Gemini 4. */
export async function requestCombinedGroupingPlan(
  options: RequestCombinedGroupingOptions,
): Promise<{ plan: CombinedGroupingPlan; modelId: string; thinkingLevel: GeminiThinkingLevel }> {
  const rawTabs: RawTabForSignals[] = options.eligibleTabs.map(({ tabId, windowId, index, url, title, groupId, openerTabId }) => ({
    tabId, windowId, index, url, title, groupId, ...(openerTabId !== undefined ? { openerTabId } : {}),
  }));
  const pinnedRecord = options.pinnedByTabId ? Object.fromEntries(options.pinnedByTabId) : undefined;
  const promptCategories = resolveTabScopedCategories(options.taxonomy.categories, options.taxonomy);
  const { minSubgroupItems, softMaxSubgroupItems } = normalizeSubgroupBounds(
    options.minSubgroupItems,
    options.softMaxSubgroupItems,
  );
  const hierarchyOptions: CombinedHierarchyOptions = {
    minSubgroupItems,
    softMaxSubgroupItems,
    maxDepth: clampMaxDepth(options.maxDepth, 'tabs') === 1 ? 1 : 2,
  };
  const { parsed, modelId, thinkingLevel } = await requestGeminiRawJson({
    apiKey: options.apiKey,
    modelId: options.modelId,
    systemInstruction: buildCombinedSystemInstruction(promptCategories, hierarchyOptions),
    promptText: buildCombinedPromptText(
      { tabs: rawTabs, stripNeighbors: options.stripNeighbors, categories: promptCategories, pinnedByTabId: pinnedRecord, ...hierarchyOptions },
      options.wave6Hints,
    ),
    responseJsonSchema: COMBINED_GROUP_AND_SPLIT_SCHEMA,
    timeoutMs: options.timeoutMs,
    onPhase: options.onPhase,
    fetchImpl: options.fetchImpl,
  });

  try {
    const plan = validateCombinedPlan(parsed, options.eligibleTabs, options.taxonomy, options.pinnedByTabId, hierarchyOptions);
    return { plan, modelId, thinkingLevel };
  } catch (error) {
    throw new GeminiError('invalid_response', error instanceof Error ? error.message : 'Invalid CombinedGroupingPlan structure.');
  }
}

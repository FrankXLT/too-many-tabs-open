import { GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN } from '../config/constants';
import { matchTabToCategory } from '../grouping/domainMatcher';
import { clampMaxDepth, clampMinSubgroupItems, isJunkSubgroupLabel } from '../grouping/hierarchyPolicy';
import type { CategoryEntry, EligibleTabInfo, GeminiThinkingLevel, TaxonomyEnvelope } from '../models/types';
import type { CombinedCategoryProposal, CombinedGroupingPlan, CombinedIntentProposal } from '../models/wave3Types';
import type { Wave6ProvenanceHint } from '../models/wave6Types';
import { getScopedCategoryKeys, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { scrubSecretsFromText } from '../utils/urlUtils';
import { GeminiError, requestGeminiRawJson } from './geminiAdapter';
import {
  applyWave6HintToSignal,
  buildTetheredLocalIntentClusters,
  isQuarantinedFromDomainCluster,
} from './intentHintBuilder';
import {
  buildFourSignalTabs,
  truncateAtWordBoundary,
  type RawTabForSignals,
  type StripNeighborTab,
} from './promptBuilder';

const MAX_INTENTS_PER_CATEGORY = 8;
const INTENT_SPLIT_MIN_TABS = 4;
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
  maxDepth?: 1 | 2;
}

interface CategoryLookups {
  enabledCategories: CategoryEntry[];
  fallbackKey: string;
  byKeyOrLabel: Map<string, string>;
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

function resolveTabScopedCategories(categories: CategoryEntry[], taxonomy?: TaxonomyEnvelope): CategoryEntry[] {
  const scopedKeys = getScopedCategoryKeys(taxonomy ?? ({ categories } as TaxonomyEnvelope), 'tabs');
  const scoped = categories.filter(
    (cat) => cat.enabled && cat.appliesToTabs !== false && scopedKeys.has(resolveCategoryKeyAlias(cat.categoryKey)),
  );
  if (scoped.length > 0) return scoped;
  const enabled = categories.filter((cat) => cat.enabled);
  return enabled.length > 0 ? enabled : categories;
}

function resolveCategoryLookups(taxonomy: TaxonomyEnvelope): CategoryLookups {
  const enabledCategories = resolveTabScopedCategories(taxonomy.categories, taxonomy);
  const byKeyOrLabel = new Map<string, string>();
  for (const cat of enabledCategories) {
    const canonicalKey = resolveCategoryKeyAlias(cat.categoryKey);
    byKeyOrLabel.set(canonicalKey.trim().toLowerCase(), canonicalKey);
    const rawLower = cat.categoryKey.trim().toLowerCase();
    if (!byKeyOrLabel.has(rawLower)) byKeyOrLabel.set(rawLower, canonicalKey);
    const labelKey = cat.label.trim().toLowerCase();
    if (!byKeyOrLabel.has(labelKey)) byKeyOrLabel.set(labelKey, canonicalKey);
  }
  const prodCat = enabledCategories.find((cat) => resolveCategoryKeyAlias(cat.categoryKey) === 'productivity');
  const firstCat = prodCat ?? enabledCategories[0];
  const fallbackKey = firstCat ? resolveCategoryKeyAlias(firstCat.categoryKey) : 'productivity';
  return { enabledCategories, fallbackKey, byKeyOrLabel };
}

function resolveTargetKey(rawTarget: string | undefined, lookups: CategoryLookups): string | null {
  const trimmed = rawTarget?.trim();
  if (!trimmed) return null;
  const aliased = resolveCategoryKeyAlias(trimmed);
  return lookups.byKeyOrLabel.get(aliased.toLowerCase()) ?? lookups.byKeyOrLabel.get(trimmed.toLowerCase()) ?? null;
}

/** Builds concise Gemini 4 Helium instructions for one-pass category filing and intent splitting. */
export function buildCombinedSystemInstruction(
  categories: CategoryEntry[],
  options?: CombinedHierarchyOptions,
): string {
  const minItems = clampMinSubgroupItems(options?.minSubgroupItems);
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
      `Never create generic junk subgroups such as "Misc", "Other", "General", or "Various" — leave unclustered or < ${minItems}-tab items directly in tabs.`,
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

  const flatNote = clampMaxDepth(input.maxDepth, 'tabs') === 1 ? ' (set intents to [])' : '';
  return `Organize and optionally split these tabs (1-based index i) into standing categories${flatNote} and return strict JSON.\n${JSON.stringify({ categories, tabs })}`;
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
  const minSubgroupItems = clampMinSubgroupItems(options?.minSubgroupItems);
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

function formatDomainStemLabel(domain: string): string {
  const clean = domain.trim().toLowerCase();
  if (!clean) return '';
  const firstLabel = clean.split('.')[0] ?? clean;
  const stem = firstLabel.length >= GROUP_TITLE_MIN_LEN ? firstLabel : clean;
  return truncateAtWordBoundary(scrubSecretsFromText(stem.charAt(0).toUpperCase() + stem.slice(1)), GROUP_TITLE_MAX_LEN);
}

function buildLocalBucketProposal(
  target: string,
  bucketTabs: EligibleTabInfo[],
  wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
  customHubs?: readonly string[],
  options?: CombinedHierarchyOptions,
): CombinedCategoryProposal {
  const minItems = clampMinSubgroupItems(options?.minSubgroupItems);
  const maxDepth = clampMaxDepth(options?.maxDepth, 'tabs');
  if (maxDepth === 1 || bucketTabs.length < Math.max(INTENT_SPLIT_MIN_TABS, minItems)) {
    return { target, tabs: bucketTabs.map((t) => t.tabId), intents: [] };
  }
  const existingLabels = Array.from(new Set(bucketTabs.map((tab) => tab.currentGroupTitle?.trim() ?? '').filter(Boolean)));
  const { clusters: tetheredClusters, unclustered } = buildTetheredLocalIntentClusters(
    bucketTabs, wave6Hints, existingLabels, customHubs, minItems,
  );
  const byDomain = new Map<string, number[]>();
  const directTabs: number[] = [];
  for (const tab of unclustered) {
    const domain = !isQuarantinedFromDomainCluster(tab.url, customHubs) ? tab.registrableDomain.trim().toLowerCase() : '';
    if (!domain) { directTabs.push(tab.tabId); continue; }
    const list = byDomain.get(domain) ?? [];
    list.push(tab.tabId);
    byDomain.set(domain, list);
  }

  const domainClusters: Array<{ label: string; tabIds: number[] }> = [];
  for (const [domain, tabIds] of byDomain.entries()) {
    const label = formatDomainStemLabel(domain);
    if (tabIds.length >= minItems && label.length >= GROUP_TITLE_MIN_LEN && !isJunkSubgroupLabel(label)) domainClusters.push({ label, tabIds });
    else directTabs.push(...tabIds);
  }

  tetheredClusters.sort((a, b) => b.tabIds.length - a.tabIds.length);
  domainClusters.sort((a, b) => b.tabIds.length - a.tabIds.length);
  const intents: CombinedIntentProposal[] = [];
  for (const cluster of [...tetheredClusters, ...domainClusters]) {
    const label = truncateAtWordBoundary(scrubSecretsFromText(cluster.label), GROUP_TITLE_MAX_LEN);
    if (label.length < GROUP_TITLE_MIN_LEN || isJunkSubgroupLabel(label)) { directTabs.push(...cluster.tabIds); continue; }
    const existing = intents.find((item) => item.label.toLowerCase() === label.toLowerCase());
    if (existing) existing.tabs.push(...cluster.tabIds);
    else if (intents.length < MAX_INTENTS_PER_CATEGORY) intents.push({ label, tabs: [...cluster.tabIds] });
    else directTabs.push(...cluster.tabIds);
  }
  return { target, tabs: directTabs, intents };
}

/** Deterministic offline fallback combining domain rules, fallback matchers, and Wave 6 tethered + domain intent clustering. */
export function buildLocalCombinedPlan(
  eligibleTabs: EligibleTabInfo[],
  taxonomy: TaxonomyEnvelope,
  localCategoryByTabId: ReadonlyMap<number, string>,
  wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
  customHubs?: readonly string[],
  options?: CombinedHierarchyOptions,
): CombinedGroupingPlan {
  if (eligibleTabs.length === 0) return { groups: [], droppedNotes: [] };
  const lookups = resolveCategoryLookups(taxonomy);
  const seenTabIds = new Set<number>();
  const byCategory = new Map<string, EligibleTabInfo[]>();

  for (const tab of eligibleTabs) {
    if (seenTabIds.has(tab.tabId)) continue;
    seenTabIds.add(tab.tabId);
    const localKey = resolveTargetKey(localCategoryByTabId.get(tab.tabId), lookups);
    const matched = matchTabToCategory(tab, lookups.enabledCategories);
    const matchedKey = localKey ?? (matched ? resolveCategoryKeyAlias(matched.categoryKey) : lookups.fallbackKey);
    const list = byCategory.get(matchedKey) ?? [];
    list.push(tab);
    byCategory.set(matchedKey, list);
  }

  const groups: CombinedCategoryProposal[] = [];
  for (const cat of lookups.enabledCategories) {
    const key = resolveCategoryKeyAlias(cat.categoryKey);
    const bucketTabs = byCategory.get(key);
    if (bucketTabs && bucketTabs.length > 0) {
      groups.push(buildLocalBucketProposal(key, bucketTabs, wave6Hints, customHubs, options));
      byCategory.delete(key);
    }
  }
  return { groups, droppedNotes: [] };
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
  const hierarchyOptions: CombinedHierarchyOptions = { minSubgroupItems: options.minSubgroupItems, maxDepth: options.maxDepth };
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

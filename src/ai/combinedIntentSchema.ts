import { GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN } from '../config/constants';
import { matchTabToCategory } from '../grouping/domainMatcher';
import type { CategoryEntry, EligibleTabInfo, GeminiThinkingLevel, TaxonomyEnvelope } from '../models/types';
import type { CombinedCategoryProposal, CombinedGroupingPlan, CombinedIntentProposal } from '../models/wave3Types';
import type { Wave6ProvenanceHint } from '../models/wave6Types';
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
              properties: {
                label: { type: 'string' },
                tabs: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 1 } },
              },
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
}

function resolveEnabledCategories(categories: CategoryEntry[]): CategoryEntry[] {
  const enabled = categories.filter((cat) => cat.enabled);
  return enabled.length > 0 ? enabled : categories;
}

function resolveCategoryLookups(taxonomy: TaxonomyEnvelope): CategoryLookups {
  const enabledCategories = resolveEnabledCategories(taxonomy.categories);
  const byKeyOrLabel = new Map<string, string>();
  for (const cat of enabledCategories) {
    byKeyOrLabel.set(cat.categoryKey.trim().toLowerCase(), cat.categoryKey);
    const labelKey = cat.label.trim().toLowerCase();
    if (!byKeyOrLabel.has(labelKey)) byKeyOrLabel.set(labelKey, cat.categoryKey);
  }
  const fallbackKey =
    enabledCategories.find((cat) => cat.categoryKey === 'productivity')?.categoryKey ??
    enabledCategories[0]?.categoryKey ??
    'productivity';
  return { enabledCategories, fallbackKey, byKeyOrLabel };
}

function resolveTargetKey(rawTarget: string | undefined, lookups: CategoryLookups): string | null {
  return rawTarget ? (lookups.byKeyOrLabel.get(rawTarget.trim().toLowerCase()) ?? null) : null;
}

/** Builds concise Gemini 4 Helium instructions for one-pass category filing and intent splitting. */
export function buildCombinedSystemInstruction(categories: CategoryEntry[]): string {
  const keys = resolveEnabledCategories(categories).map((c) => c.categoryKey).join(', ');
  return [
    'You are a calm browser tab organizer. Return ONLY valid JSON matching the schema — no markdown or prose.',
    `File every 1-based tab index (1..N) into exactly one standing target categoryKey from: [${keys}].`,
    'If a tab has pinnedTo (pinnedCategoryKey), you MUST place it in that exact categoryKey.',
    'Use title, subdomainHost, pathStem, currentGroup, parentOpenerGroup, strip neighbors, and category descriptions/excludeHints.',
    'Tabs with isChameleonHub: true (Google Drive, Docs, GitHub, YouTube, Reddit, Notion, Amazon, LAN:port, etc.) MUST NOT be grouped solely by shared hostname; group them by topic/intent, tetherGroupId, parentSearchQuery, or coDwellPeerIndex.',
    'Tabs sharing the same tetherGroupId or coDwellPeerIndex belong together in the same named Intent Subgroup unless clearly unrelated.',
    'Tabs with isLaunchpad: true (email/chat/auth) stay separate from links opened from them.',
    `For any category with >= ${INTENT_SPLIT_MIN_TABS} tabs spanning distinct tasks, group cohesive multi-tab tasks (>= 2 tabs) into intents (max ${MAX_INTENTS_PER_CATEGORY} per category) with specific ${GROUP_TITLE_MIN_LEN}..${GROUP_TITLE_MAX_LEN} char noun labels, and put unclustered tabs in tabs.`,
    `For categories with < ${INTENT_SPLIT_MIN_TABS} tabs or one topic, put all tabs in tabs and set intents to [].`,
  ].join('\n');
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
  },
  wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
): string {
  const signals = buildFourSignalTabs(input.tabs, buildNeighborMap(input.tabs, input.stripNeighbors), new Map());
  const categories = resolveEnabledCategories(input.categories).map((cat) => ({
    categoryKey: cat.categoryKey,
    label: cat.label,
    description: cat.description,
    ...(cat.excludeHints.length > 0 ? { excludeHints: cat.excludeHints } : {}),
  }));

  const optionalFields = ['subdomainHost', 'pathStem', 'currentGroup', 'parentOpenerGroup', 'leftNeighborDomain', 'rightNeighborDomain'] as const;
  const tabs = signals.map((sig, idx) => {
    const raw = input.tabs[idx];
    const entry: Record<string, unknown> = { i: idx + 1, stripIndex: sig.stripIndex };
    const title = scrubSecretsFromText(sig.title).trim();
    if (title && !(sig.subdomainHost && title.toLowerCase() === sig.subdomainHost.toLowerCase())) entry.title = title;
    for (const key of optionalFields) {
      if (sig[key]) entry[key] = sig[key];
    }
    const pinnedTo = raw ? input.pinnedByTabId?.[raw.tabId]?.trim() : undefined;
    if (pinnedTo) entry.pinnedTo = pinnedTo;
    return raw ? applyWave6HintToSignal(entry, wave6Hints?.get(raw.tabId)) : entry;
  });

  return `Organize and optionally split these tabs (1-based index i) into standing categories and return strict JSON.\n${JSON.stringify({ categories, tabs })}`;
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
    const label = typeof rec.label === 'string'
      ? truncateAtWordBoundary(scrubSecretsFromText(rec.label), GROUP_TITLE_MAX_LEN)
      : '';

    if (label.length < GROUP_TITLE_MIN_LEN || kept.length < 2) {
      if (kept.length > 0) {
        bucket.tabs.push(...kept);
        ctx.droppedNotes.push(`Merged invalid or single-tab intent into ${targetKey}.`);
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
): CombinedGroupingPlan {
  if (eligibleTabs.length === 0) return { groups: [], droppedNotes: [] };
  const rawGroups = parseRawCombinedGroups(parsed);
  const lookups = resolveCategoryLookups(taxonomy);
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
    eligibleTabs, seenTabIds: new Set<number>(), pinnedByTabId, lookups, getBucket, droppedNotes: [],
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
    const bucket = buckets.get(cat.categoryKey);
    if (bucket && (bucket.tabs.length > 0 || bucket.intents.length > 0)) {
      groups.push({ target: cat.categoryKey, tabs: bucket.tabs, intents: bucket.intents });
      buckets.delete(cat.categoryKey);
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
): CombinedCategoryProposal {
  if (bucketTabs.length < INTENT_SPLIT_MIN_TABS) {
    return { target, tabs: bucketTabs.map((t) => t.tabId), intents: [] };
  }
  const existingLabels = Array.from(
    new Set(bucketTabs.map((tab) => tab.currentGroupTitle?.trim() ?? '').filter(Boolean)),
  );
  const { clusters: tetheredClusters, unclustered } = buildTetheredLocalIntentClusters(
    bucketTabs,
    wave6Hints,
    existingLabels,
    customHubs,
  );
  const byDomain = new Map<string, number[]>();
  const directTabs: number[] = [];
  for (const tab of unclustered) {
    const domain = !isQuarantinedFromDomainCluster(tab.url, customHubs)
      ? tab.registrableDomain.trim().toLowerCase()
      : '';
    if (!domain) { directTabs.push(tab.tabId); continue; }
    const list = byDomain.get(domain) ?? [];
    list.push(tab.tabId);
    byDomain.set(domain, list);
  }

  const domainClusters: Array<{ label: string; tabIds: number[] }> = [];
  for (const [domain, tabIds] of byDomain.entries()) {
    const label = formatDomainStemLabel(domain);
    if (tabIds.length >= 2 && label.length >= GROUP_TITLE_MIN_LEN) domainClusters.push({ label, tabIds });
    else directTabs.push(...tabIds);
  }

  tetheredClusters.sort((a, b) => b.tabIds.length - a.tabIds.length);
  domainClusters.sort((a, b) => b.tabIds.length - a.tabIds.length);
  const intents: CombinedIntentProposal[] = [];
  for (const cluster of [...tetheredClusters, ...domainClusters]) {
    const label = truncateAtWordBoundary(scrubSecretsFromText(cluster.label), GROUP_TITLE_MAX_LEN);
    if (label.length < GROUP_TITLE_MIN_LEN) {
      directTabs.push(...cluster.tabIds);
      continue;
    }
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
): CombinedGroupingPlan {
  if (eligibleTabs.length === 0) return { groups: [], droppedNotes: [] };
  const lookups = resolveCategoryLookups(taxonomy);
  const seenTabIds = new Set<number>();
  const byCategory = new Map<string, EligibleTabInfo[]>();

  for (const tab of eligibleTabs) {
    if (seenTabIds.has(tab.tabId)) continue;
    seenTabIds.add(tab.tabId);
    const localKey = resolveTargetKey(localCategoryByTabId.get(tab.tabId), lookups);
    const matchedKey = localKey ?? matchTabToCategory(tab, lookups.enabledCategories)?.categoryKey ?? lookups.fallbackKey;
    const list = byCategory.get(matchedKey) ?? [];
    list.push(tab);
    byCategory.set(matchedKey, list);
  }

  const groups: CombinedCategoryProposal[] = [];
  for (const cat of lookups.enabledCategories) {
    const bucketTabs = byCategory.get(cat.categoryKey);
    if (bucketTabs && bucketTabs.length > 0) {
      groups.push(buildLocalBucketProposal(cat.categoryKey, bucketTabs, wave6Hints, customHubs));
      byCategory.delete(cat.categoryKey);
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
  timeoutMs?: number;
  onPhase?: (phase: 'sending' | 'waiting') => void;
  fetchImpl?: typeof fetch;
}

/** Requests and validates a one-pass CombinedGroupingPlan from Gemini 4. */
export async function requestCombinedGroupingPlan(
  options: RequestCombinedGroupingOptions,
): Promise<{ plan: CombinedGroupingPlan; modelId: string; thinkingLevel: GeminiThinkingLevel }> {
  const rawTabs: RawTabForSignals[] = options.eligibleTabs.map(
    ({ tabId, windowId, index, url, title, groupId, openerTabId }) => ({
      tabId, windowId, index, url, title, groupId, ...(openerTabId !== undefined ? { openerTabId } : {}),
    }),
  );
  const pinnedRecord = options.pinnedByTabId ? Object.fromEntries(options.pinnedByTabId) : undefined;
  const { parsed, modelId, thinkingLevel } = await requestGeminiRawJson({
    apiKey: options.apiKey,
    modelId: options.modelId,
    systemInstruction: buildCombinedSystemInstruction(options.taxonomy.categories),
    promptText: buildCombinedPromptText(
      {
        tabs: rawTabs, stripNeighbors: options.stripNeighbors, categories: options.taxonomy.categories, pinnedByTabId: pinnedRecord,
      },
      options.wave6Hints,
    ),
    responseJsonSchema: COMBINED_GROUP_AND_SPLIT_SCHEMA,
    timeoutMs: options.timeoutMs,
    onPhase: options.onPhase,
    fetchImpl: options.fetchImpl,
  });

  try {
    const plan = validateCombinedPlan(parsed, options.eligibleTabs, options.taxonomy, options.pinnedByTabId);
    return { plan, modelId, thinkingLevel };
  } catch (error) {
    throw new GeminiError('invalid_response', error instanceof Error ? error.message : 'Invalid CombinedGroupingPlan structure.');
  }
}

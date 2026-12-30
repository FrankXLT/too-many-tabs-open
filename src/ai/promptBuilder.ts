import { GROUP_TITLE_MAX_LEN, GROUP_TITLE_MIN_LEN, PURPOSE_NOTE_MAX_LEN } from '../config/constants';
import type {
  GroupPlanInput, GroupProposal, GroupingPlan, PromptCategoryInput, TabGroupColor, TabSignalContext,
} from '../models/types';
import type { Wave6ProvenanceHint } from '../models/wave6Types';
import { extractUrlSignals, redactUrl, scrubSecretsFromText, slugifyCategoryKey, type UrlSignals } from '../utils/urlUtils';
import { applyWave6HintToSignal } from './intentHintBuilder';
import { isJunkSubgroupLabel, normalizeSubgroupBounds } from '../grouping/hierarchyPolicy';

const TAB_TITLE_MAX_LEN = 160;
const MAX_GROUPS_TOTAL = 20;
const MAX_SPLIT_GROUPS = 8;
const URL_LIKE_TITLE_RE = /^(?:https?|file):\/\//i;

/** Draft-07 subset JSON schema enforced on Gemini and Chrome Built-in AI responses. */
export const GROUPING_PLAN_SCHEMA = {
  type: 'object',
  properties: {
    groups: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: {
        type: 'object',
        properties: {
          categoryKey: { type: 'string' },
          title: { type: 'string' },
          isStandingBase: { type: 'boolean' },
          purposeNote: { type: 'string' },
          tabIndices: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 0 } },
        },
        required: ['categoryKey', 'title', 'isStandingBase', 'purposeNote', 'tabIndices'],
        additionalProperties: false,
      },
    },
  },
  required: ['groups'],
  additionalProperties: false,
} as const;

/** Lean group-mode JSON schema omitting prose purposeNote and isStandingBase flags. */
export const COMPACT_GROUP_PLAN_SCHEMA = {
  type: 'object',
  properties: {
    groups: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          tabs: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 0 } },
        },
        required: ['target', 'tabs'],
        additionalProperties: false,
      },
    },
  },
  required: ['groups'],
  additionalProperties: false,
} as const;

/** Selects the compact group-mode schema or full split-mode schema. */
export function getSchemaForMode(mode: GroupPlanInput['mode']) {
  return mode === 'split' ? GROUPING_PLAN_SCHEMA : COMPACT_GROUP_PLAN_SCHEMA;
}

/** Minimal raw tab shape required to construct four-signal contexts. */
export interface RawTabForSignals extends Wave6ProvenanceHint {
  tabId: number;
  windowId: number;
  index: number;
  url: string;
  title: string;
  groupId: number;
  openerTabId?: number;
  isBaseline?: boolean;
  wave6Hint?: Wave6ProvenanceHint;
}

/** Minimal strip neighbor shape used to resolve adjacent tabs in a window. */
export interface StripNeighborTab { tabId: number; index: number; url: string; groupId: number; }

interface CandidateGroup {
  originalOrder: number; categoryKey: string; title: string;
  isStandingBase: boolean; purposeNote: string; tabIndices: number[]; isInvented: boolean; isManualTarget: boolean;
}

interface TargetLookups {
  categoryByKey: Map<string, PromptCategoryInput>;
  categoryByLabel: Map<string, PromptCategoryInput>;
  manualByTitle: Map<string, { title: string; color: TabGroupColor }>;
}

const FREEDOM_RULES: Record<GroupPlanInput['freedomMode'], string> = {
  strict: 'strict: ONLY use checked categories or existingManualGroups. Do NOT invent new topic groups; leave unmatched tabs unassigned.',
  balanced: 'balanced: prefer checked categories and existingManualGroups, and create at most 2 new topic groups only when 3+ leftover tabs share a topic.',
  flexible: 'flexible: prefer checked categories and existingManualGroups, and allow new topic groups when 2+ leftover tabs clearly share a topic.',
};

/** Collapses whitespace and truncates cleanly at a word boundary when possible. */
export function truncateAtWordBoundary(value: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (normalized.length <= maxLen) return normalized;

  const sliced = normalized.slice(0, maxLen);
  if (normalized.charAt(maxLen) === ' ') return sliced.trimEnd();
  const lastSpace = sliced.lastIndexOf(' ');
  return lastSpace > 0 ? sliced.slice(0, lastSpace).trimEnd() : sliced;
}

function resolveGroupTitle(groupId: number, groupTitleById: Map<number, string>): string | null {
  if (groupId < 0) return null;
  const title = groupTitleById.get(groupId)?.trim();
  return title ? title : null;
}

const EMAIL_ADDRESS_RE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;

/** Redacts email addresses in text while leaving social handles intact. */
export function redactEmailAddresses(text: string): string {
  return text.replace(EMAIL_ADDRESS_RE, 'redacted');
}

function normalizeHostForCompare(value: string): string {
  return value.trim().toLowerCase().replace(/^www\./, '');
}

function resolveNeighborDomain(url: string): string | null {
  const signals = extractUrlSignals(url);
  return signals.isRestricted ? null : (signals.registrableDomain || signals.subdomainHost || null);
}

function sanitizeTabTitle(rawTitle: string, tabUrl: string, urlSignals: UrlSignals): string {
  const trimmed = rawTitle.trim();
  const isUrlLike = URL_LIKE_TITLE_RE.test(trimmed);
  if (trimmed && trimmed !== tabUrl.trim() && !isUrlLike) {
    return truncateAtWordBoundary(scrubSecretsFromText(trimmed), TAB_TITLE_MAX_LEN);
  }
  const sig = isUrlLike ? extractUrlSignals(trimmed) : urlSignals;
  const safeTitle = sig.subdomainHost
    ? `${sig.subdomainHost}${sig.pathStem === '/' ? '' : sig.pathStem}`
    : (!sig.isRestricted && sig.pathStem ? sig.pathStem : redactUrl(trimmed).sanitizedUrl);
  return truncateAtWordBoundary(scrubSecretsFromText(safeTitle), TAB_TITLE_MAX_LEN);
}

function findStripNeighbors(
  tab: RawTabForSignals,
  sortedWindowTabs: StripNeighborTab[],
): { left: StripNeighborTab | undefined; right: StripNeighborTab | undefined } {
  const pos = sortedWindowTabs.findIndex((item) => item.tabId === tab.tabId);
  if (pos >= 0) {
    return {
      left: pos > 0 ? sortedWindowTabs[pos - 1] : undefined,
      right: pos < sortedWindowTabs.length - 1 ? sortedWindowTabs[pos + 1] : undefined,
    };
  }
  return {
    left: sortedWindowTabs.find((item) => item.index === tab.index - 1),
    right: sortedWindowTabs.find((item) => item.index === tab.index + 1),
  };
}

/** Builds redacted four-signal tab payloads preserving window strip and opener ancestry. */
export function buildFourSignalTabs(
  eligibleTabs: RawTabForSignals[],
  allWindowTabsByWindow: Map<number, StripNeighborTab[]>,
  groupTitleById: Map<number, string>,
  wave6Hints?: ReadonlyMap<number, Wave6ProvenanceHint>,
): TabSignalContext[] {
  const sortedByWindow = new Map<number, StripNeighborTab[]>();
  const tabGroupByTabId = new Map<number, number>();
  for (const [windowId, tabs] of allWindowTabsByWindow.entries()) {
    const sorted = [...tabs].sort((a, b) => a.index - b.index);
    sortedByWindow.set(windowId, sorted);
    for (const tab of sorted) tabGroupByTabId.set(tab.tabId, tab.groupId);
  }
  for (const tab of eligibleTabs) {
    if (!tabGroupByTabId.has(tab.tabId)) tabGroupByTabId.set(tab.tabId, tab.groupId);
  }
  return eligibleTabs.map((tab, i) => {
    const urlSignals = extractUrlSignals(tab.url);
    const { left, right } = findStripNeighbors(tab, sortedByWindow.get(tab.windowId) ?? []);
    const openerGroupId = tab.openerTabId !== undefined ? tabGroupByTabId.get(tab.openerTabId) : undefined;
    const base: TabSignalContext = {
      i,
      title: sanitizeTabTitle(tab.title, tab.url, urlSignals),
      subdomainHost: urlSignals.subdomainHost,
      pathStem: urlSignals.pathStem,
      currentGroup: resolveGroupTitle(tab.groupId, groupTitleById),
      parentOpenerGroup: openerGroupId !== undefined ? resolveGroupTitle(openerGroupId, groupTitleById) : null,
      stripIndex: tab.index,
      leftNeighborGroup: left ? resolveGroupTitle(left.groupId, groupTitleById) : null,
      leftNeighborDomain: left ? resolveNeighborDomain(left.url) : null,
      rightNeighborGroup: right ? resolveGroupTitle(right.groupId, groupTitleById) : null,
      rightNeighborDomain: right ? resolveNeighborDomain(right.url) : null,
      isBaseline: Boolean(tab.isBaseline),
    };
    const hint = wave6Hints?.get(tab.tabId) ?? tab.wave6Hint ?? tab;
    return applyWave6HintToSignal(base as unknown as Record<string, unknown>, hint) as unknown as TabSignalContext;
  });
}

/** Builds concise system instructions encoding taxonomy, freedomMode, scopeMode, and schema rules. */
export function buildSystemInstruction(input: GroupPlanInput): string {
  const modeRule = input.mode === 'split'
    ? `Split mode for parent "${input.parentCategoryKey ?? ''}": emit <= ${MAX_SPLIT_GROUPS} groups sharing that categoryKey, with exactly one standing base group (isStandingBase: true).`
    : 'Group mode: use checked categories (honoring description and excludeHints) and existingManualGroups as first-class valid destination targets.';
  const scopeRule = input.scopeMode === 'organize_ungrouped'
    ? 'organize_ungrouped: group the listed ungrouped tabs into matching destinations.'
    : `${input.scopeMode}: apply Current-Group Gravity — keep already-grouped tabs in currentGroup unless clearly contradicting it (e.g. keep a tutorial video in Productivity; move a stray bank statement to Finance).`;
  const schemaRule = input.mode === 'split'
    ? 'Return strict JSON matching the schema: disjoint integer tabIndices in 0..tabs.length-1, title 2-36 chars, purposeNote <= 120 chars, no empty groups.'
    : 'Return strict JSON matching the schema: each group has target (category label, categoryKey, existing manual group title, or short 2-36 char topic name) and disjoint integer tabs in 0..tabs.length-1; no empty groups.';
  const lines = [
    'You are a calm browser tab organizer. Use only the four structural signals (title, subdomainHost/pathStem, currentGroup/parentOpenerGroup, strip neighbors) and recentCorrections.',
    modeRule, `Freedom rule — ${FREEDOM_RULES[input.freedomMode]}`, `Scope rule — ${scopeRule}`, schemaRule,
  ];
  if (input.mode === 'split') {
    const { minSubgroupItems, softMaxSubgroupItems } = normalizeSubgroupBounds(input.minSubgroupItems, input.softMaxSubgroupItems);
    lines.push(
      `Subgroup sizing: each subgroup holds >= ${minSubgroupItems} tabs and targets <= ${softMaxSubgroupItems} tabs (soft ceiling); keep unrelated 1-2 stragglers in the standing base group (no Misc/Other/General/numbered catch-all names).`,
      `Overflow balance: if the standing base exceeds ${softMaxSubgroupItems} tabs, fold matching stragglers into sibling subgroups and carve additional coherent >= ${minSubgroupItems} groups; if a subgroup exceeds ${softMaxSubgroupItems} tabs (with >= ${2 * minSubgroupItems}), split into sharper sibling groups unless it is one genuinely uniform single-topic cluster (e.g. LAN server links).`,
    );
  }
  return lines.join('\n');
}

interface StripNeighborRef { stripIndex: number; windowId: number; }

function compactTabSignal(
  tab: TabSignalContext, prev?: StripNeighborRef, next?: StripNeighborRef, currentWindowId = 0,
): Record<string, unknown> {
  const compact: Record<string, unknown> = { i: tab.i, stripIndex: tab.stripIndex };
  const cleanTitle = redactEmailAddresses(tab.title);
  const isDuplicateHost = tab.subdomainHost.length > 0
    && normalizeHostForCompare(cleanTitle) === normalizeHostForCompare(tab.subdomainHost);
  if (cleanTitle.trim() !== '' && !isDuplicateHost) compact.title = cleanTitle;
  const isContiguousLeft = prev !== undefined && prev.windowId === currentWindowId && prev.stripIndex === tab.stripIndex - 1;
  const isContiguousRight = next !== undefined && next.windowId === currentWindowId && next.stripIndex === tab.stripIndex + 1;
  const optionalStrings = [
    'subdomainHost', 'pathStem', 'currentGroup', 'parentOpenerGroup',
    'leftNeighborGroup', 'leftNeighborDomain', 'rightNeighborGroup', 'rightNeighborDomain',
  ] as const;
  for (const key of optionalStrings) {
    if ((key === 'leftNeighborDomain' && isContiguousLeft) || (key === 'rightNeighborDomain' && isContiguousRight)) continue;
    const value = tab[key];
    if (typeof value === 'string' && value !== '') compact[key] = value;
  }
  if (tab.isBaseline === true) compact.isBaseline = true;
  return applyWave6HintToSignal(compact, tab);
}

function serializeGroupModeInput(input: GroupPlanInput, tabWindowIds?: readonly number[]): Record<string, unknown> {
  const payload: Record<string, unknown> = { mode: input.mode, scopeMode: input.scopeMode, freedomMode: input.freedomMode };
  if (input.parentCategoryKey !== null) payload.parentCategoryKey = input.parentCategoryKey;
  payload.categories = input.categories.map((cat) => ({
    categoryKey: cat.categoryKey, label: cat.label, description: cat.description,
    ...(cat.excludeHints.length > 0 ? { excludeHints: cat.excludeHints } : {}),
  }));
  if (input.existingManualGroups.length > 0) payload.existingManualGroups = input.existingManualGroups;
  if (input.recentCorrections.length > 0) payload.recentCorrections = input.recentCorrections;
  const winOf = (idx: number): number => (tabWindowIds ? (tabWindowIds[idx] ?? -1 - idx) : 0);
  payload.tabs = input.tabs.map((tab, idx) => {
    const prevTab = idx > 0 ? input.tabs[idx - 1] : undefined;
    const nextTab = idx + 1 < input.tabs.length ? input.tabs[idx + 1] : undefined;
    return compactTabSignal(
      tab,
      prevTab ? { stripIndex: prevTab.stripIndex, windowId: winOf(idx - 1) } : undefined,
      nextTab ? { stripIndex: nextTab.stripIndex, windowId: winOf(idx + 1) } : undefined,
      winOf(idx),
    );
  });
  return payload;
}

/** Serializes the GroupPlanInput payload with concise framing for the user prompt. */
export function buildPromptText(input: GroupPlanInput, tabWindowIds?: readonly number[]): string {
  const payload = input.mode === 'group' ? serializeGroupModeInput(input, tabWindowIds) : input;
  return `Organize these tabs according to the system rules and return strict JSON.\n${JSON.stringify(payload)}`;
}

function parseRawPlanObject(raw: unknown): Record<string, unknown>[] {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Grouping plan is not valid JSON.');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Grouping plan must be an object with a groups array.');
  }
  const groups = (parsed as { groups?: unknown }).groups;
  if (!Array.isArray(groups)) throw new Error('Grouping plan must contain a groups array.');
  return groups.filter(
    (entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry),
  );
}

function buildTargetLookups(input: GroupPlanInput): TargetLookups {
  const categoryByKey = new Map<string, PromptCategoryInput>();
  const categoryByLabel = new Map<string, PromptCategoryInput>();
  const manualByTitle = new Map<string, { title: string; color: TabGroupColor }>();

  for (const cat of input.categories) {
    categoryByKey.set(cat.categoryKey.trim().toLowerCase(), cat);
    categoryByLabel.set(cat.label.trim().toLowerCase(), cat);
  }
  for (const manual of input.existingManualGroups) {
    manualByTitle.set(manual.title.trim().toLowerCase(), manual);
  }
  return { categoryByKey, categoryByLabel, manualByTitle };
}

function resolveGroupTarget(
  rawKey: string,
  rawTitle: string,
  lookups: TargetLookups,
  mode: GroupPlanInput['mode'],
): { categoryKey: string; title: string; isInvented: boolean; isManualTarget: boolean } {
  const keyLower = rawKey.trim().toLowerCase();
  const titleLower = rawTitle.trim().toLowerCase();
  const matchedCat = lookups.categoryByKey.get(keyLower) ?? lookups.categoryByLabel.get(keyLower)
    ?? lookups.categoryByKey.get(titleLower) ?? lookups.categoryByLabel.get(titleLower);
  const cleanTitle = truncateAtWordBoundary(rawTitle, GROUP_TITLE_MAX_LEN);

  if (matchedCat) {
    return {
      categoryKey: matchedCat.categoryKey,
      title: mode === 'group' ? matchedCat.label : cleanTitle,
      isInvented: false,
      isManualTarget: false,
    };
  }

  const matchedManual = lookups.manualByTitle.get(titleLower) ?? lookups.manualByTitle.get(keyLower);
  if (matchedManual) {
    return {
      categoryKey: rawKey.trim() || slugifyCategoryKey(matchedManual.title),
      title: matchedManual.title,
      isInvented: false,
      isManualTarget: true,
    };
  }
  return {
    categoryKey: rawKey.trim() || slugifyCategoryKey(cleanTitle),
    title: cleanTitle,
    isInvented: true,
    isManualTarget: false,
  };
}

function extractCandidates(
  rawGroups: Record<string, unknown>[],
  input: GroupPlanInput,
  lookups: TargetLookups,
): { candidates: CandidateGroup[]; seenIndices: Set<number> } {
  const seenIndices = new Set<number>();
  const candidates: CandidateGroup[] = [];
  const maxIndex = input.tabs.length;

  rawGroups.forEach((item, originalOrder) => {
    const isCompact = input.mode === 'group' && typeof item.target === 'string';
    const rawKey = isCompact ? '' : (typeof item.categoryKey === 'string' ? item.categoryKey : '');
    const rawTitle = isCompact ? (item.target as string) : (typeof item.title === 'string' ? item.title : '');
    const target = resolveGroupTarget(rawKey, rawTitle, lookups, input.mode);
    if (target.title.length === 0 || (!target.isManualTarget && target.title.length < GROUP_TITLE_MIN_LEN)) return;

    const rawIndices = input.mode === 'group'
      ? (Array.isArray(item.tabs) ? item.tabs : (Array.isArray(item.tabIndices) ? item.tabIndices : []))
      : (Array.isArray(item.tabIndices) ? item.tabIndices : []);
    const validIndices: number[] = [];
    for (const idx of rawIndices) {
      if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < maxIndex && !seenIndices.has(idx)) {
        seenIndices.add(idx);
        validIndices.push(idx);
      }
    }
    if (validIndices.length === 0) return;

    candidates.push({
      originalOrder,
      categoryKey: target.categoryKey,
      title: target.title,
      isStandingBase: isCompact ? false : Boolean(item.isStandingBase),
      purposeNote: isCompact
        ? ''
        : truncateAtWordBoundary(typeof item.purposeNote === 'string' ? item.purposeNote : '', PURPOSE_NOTE_MAX_LEN),
      tabIndices: validIndices,
      isInvented: target.isInvented,
      isManualTarget: target.isManualTarget,
    });
  });

  return { candidates, seenIndices };
}

function applyFreedomFilter(candidates: CandidateGroup[], freedomMode: GroupPlanInput['freedomMode']): GroupProposal[] {
  const invented = candidates.filter((group) => group.isInvented && !isJunkSubgroupLabel(group.title));
  const allowedOrders = new Set<number>();

  if (freedomMode === 'balanced') {
    invented
      .filter((group) => group.tabIndices.length >= 3)
      .sort((a, b) => b.tabIndices.length - a.tabIndices.length || a.originalOrder - b.originalOrder)
      .slice(0, 2)
      .forEach((group) => allowedOrders.add(group.originalOrder));
  } else if (freedomMode === 'flexible') {
    for (const group of invented) {
      if (group.tabIndices.length >= 3) allowedOrders.add(group.originalOrder);
    }
  }

  return candidates
    .filter((group) => !group.isInvented || allowedOrders.has(group.originalOrder))
    .slice(0, MAX_GROUPS_TOTAL)
    .map(({ categoryKey, title, isStandingBase, purposeNote, tabIndices }) => ({
      categoryKey, title, isStandingBase, purposeNote, tabIndices,
    }));
}

function validateSplitMode(candidates: CandidateGroup[], seenIndices: Set<number>, input: GroupPlanInput): GroupProposal[] {
  const parentKey = input.parentCategoryKey ?? input.categories[0]?.categoryKey ?? 'split-base';
  const parentLabel = input.categories.find((c) => c.categoryKey === parentKey)?.label
    ?? input.existingManualGroups.find((g) => g.title === parentKey || slugifyCategoryKey(g.title) === parentKey)?.title
    ?? parentKey;

  const limited = candidates.slice(0, MAX_SPLIT_GROUPS);
  const unassigned: number[] = [];
  for (let i = 0; i < input.tabs.length; i += 1) {
    if (!seenIndices.has(i)) unassigned.push(i);
  }
  let baseIndex = limited.findIndex((group) => group.isStandingBase);
  const proposals: GroupProposal[] = limited.map((group, idx) => {
    const isBase = idx === baseIndex;
    const prefixed = isBase || group.title.toLowerCase().startsWith(`${parentLabel.toLowerCase()} - `)
      ? group.title
      : `${parentLabel} - ${group.title}`;
    return {
      categoryKey: parentKey,
      title: truncateAtWordBoundary(prefixed, GROUP_TITLE_MAX_LEN),
      isStandingBase: isBase,
      purposeNote: group.purposeNote,
      tabIndices: [...group.tabIndices],
    };
  }).filter((group) => group.title.length >= GROUP_TITLE_MIN_LEN && group.tabIndices.length > 0);
  baseIndex = proposals.findIndex((group) => group.isStandingBase);
  if (baseIndex === -1) {
    const fallbackTitle = truncateAtWordBoundary(parentLabel, GROUP_TITLE_MAX_LEN);
    if ((proposals.length === 0 || (unassigned.length > 0 && proposals.length < MAX_SPLIT_GROUPS))
      && fallbackTitle.length >= GROUP_TITLE_MIN_LEN && unassigned.length > 0) {
      proposals.unshift({
        categoryKey: parentKey, title: fallbackTitle, isStandingBase: true,
        purposeNote: 'Remaining tabs in standing group.', tabIndices: unassigned,
      });
      return proposals.slice(0, MAX_SPLIT_GROUPS);
    }
    if (proposals[0]) proposals[0].isStandingBase = true;
    baseIndex = 0;
  }
  const baseGroup = proposals[baseIndex];
  if (baseGroup && unassigned.length > 0) baseGroup.tabIndices.push(...unassigned);
  return proposals.slice(0, MAX_SPLIT_GROUPS);
}

/** Validates and normalizes a raw AI/local grouping plan against strict client bounds. */
export function validateGroupPlan(raw: unknown, input: GroupPlanInput): GroupingPlan {
  const rawGroups = parseRawPlanObject(raw);
  const lookups = buildTargetLookups(input);
  const { candidates, seenIndices } = extractCandidates(rawGroups, input, lookups);
  const groups = input.mode === 'split'
    ? validateSplitMode(candidates, seenIndices, input)
    : applyFreedomFilter(candidates, input.freedomMode);
  return { groups };
}

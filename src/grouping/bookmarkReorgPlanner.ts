/**
 * Non-destructive dry-run bookmark reorganization planner and tweak loop.
 * Strictly read-only: never mutates Chrome bookmarks anywhere in this module.
 */
import { DEFAULT_GEMINI_MODEL } from '../config/constants';
import type {
  BookmarkReorgMode, BookmarkReorgScopeOptions, CategoryEntry, CategorySplitSuggestion,
  ChromeBookmarkRoot, ChromeBookmarkTreeItem, DepthLevel, DomainRule, ReorgProgressPhase,
  ReorgProposal, ReorgProposalBookmark, ReorgProposalFolder, ReorgProposalStats,
  SubcategoryPersistenceEntry, TaxonomyEnvelope,
} from '../models/types';
import type { RetainedToolbarItem } from '../models/wave5Types';
import { filterCachedModels, isUsableGeminiTextModel, redactSecret, requestGeminiRawJson } from '../ai/geminiAdapter';
import { type ReorgCandidateBookmark, buildReorgJsonSchema, buildReorgPromptText, buildReorgSystemInstruction, buildTweakPromptText, detectDuplicateBookmarks, matchLocalBookmarkCategory, redactBookmarkForPrompt, validateAndMaterializeFolders } from '../ai/bookmarkReorgSchema';
import { isExcludedTmtoFolderTitle, listChromeBookmarkRootsExcludingSaved } from '../bookmarks/bookmarkTree';
import { buildFolderColorKey } from '../bookmarks/unifiedBookmarkTree';
import { listDomainRules, normalizeRuleDomain } from '../storage/domainRuleStore';
import { generateUuid, getModelCache, getSecrets, getTaxonomy } from '../storage/localStore';
import { updateActiveRunPhase } from '../storage/activityLog';
import { filterCategoriesByScope, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import * as wave7Store from '../storage/wave7Store';
import { evaluateCategorySplits, type SplitCategoryCandidate, type SplitSliceCandidate } from './categorySplitAdvisor';
import { clampMaxDepth, inferSubgroupLens, normalizeSubgroupBounds } from './hierarchyPolicy';
import { buildToolbarLeafMeta, computeToolbarBarMeta, partitionToolbarRootItems } from './toolbarRootRetention';
import {
  LOOSE_FOLDER_RE, applySoftMaxReorgPressure, buildLocalReorgFolders, clusterItemsByLabel,
  collectProposalLeaves, computeToolbarState, extractDepth3Label, extractPurposeCue,
  extractSubcategoryLabel, normLabel, pathsEqual,
} from './bookmarkReorgClustering';

export {
  applySoftMaxReorgPressure, buildLocalReorgFolders, clusterItemsByLabel,
  extractDepth3Label, extractPurposeCue, extractSubcategoryLabel,
};

const RENAME_RE = /^\s*rename\s+(?:folder\s+)?["']?([^"']+?)["']?\s+to\s+["']?([^"']+?)["']?\s*$/i;
const ROOT_SPECS: ReadonlyArray<readonly ['bookmarks-bar' | 'mobile' | 'other', string, string]> = [['bookmarks-bar', 'bookmarks bar', '1'], ['mobile', 'mobile bookmarks', '3'], ['other', 'other bookmarks', '2']];

/** Options controlling a non-destructive bookmark reorganization dry-run preview. */
export interface PreviewReorgOptions { mode: BookmarkReorgMode; scope: BookmarkReorgScopeOptions; guidance?: string; onPhase?: (phase: ReorgProgressPhase) => void; fetchImpl?: typeof fetch; protectedFolderKeys?: string[] | ReadonlySet<string>; }

type ProtectedKeysStore = { getProtectedFolderKeys?: () => Promise<readonly string[]>; getWave7State: () => Promise<{ protectedFolderKeys?: readonly string[] }> };
const toProtectedKeySet = (raw?: Iterable<string>): ReadonlySet<string> => new Set(Array.from(raw ?? [], (k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean));
async function loadProtectedFolderKeys(explicit?: Iterable<string>): Promise<ReadonlySet<string>> {
  if (explicit) return toProtectedKeySet(explicit);
  try {
    const store = wave7Store as ProtectedKeysStore;
    return toProtectedKeySet(typeof store.getProtectedFolderKeys === 'function' ? await store.getProtectedFolderKeys() : (await store.getWave7State()).protectedFolderKeys);
  } catch { return new Set(); }
}

const scopeForMode = (mode: BookmarkReorgMode, scope: BookmarkReorgScopeOptions): BookmarkReorgScopeOptions => (mode === 'category_purpose' ? { ...scope } : { ...scope, purposeSubfolders: false });
const isValidHttpUrl = (rawUrl: unknown): rawUrl is string => {
  if (typeof rawUrl !== 'string' || !rawUrl || /\s/.test(rawUrl)) return false;
  try { const p = new URL(rawUrl).protocol; return p === 'http:' || p === 'https:'; } catch { return false; }
};
const resolveRootKind = (node: chrome.bookmarks.BookmarkTreeNode): 'bookmarks-bar' | 'mobile' | 'other' | null => {
  const title = normLabel(node.title);
  return ROOT_SPECS.find(([k, t, id]) => node.folderType === k || title === t || node.id === id)?.[0] ?? null;
};

async function countExcludedNonHttpBookmarks(protectedKeys: ReadonlySet<string> = new Set()): Promise<number> {
  if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.getTree !== 'function') return 0;
  let tree: chrome.bookmarks.BookmarkTreeNode[];
  try { tree = await chrome.bookmarks.getTree(); } catch { return 0; }
  let count = 0;
  const walk = (nodes: readonly chrome.bookmarks.BookmarkTreeNode[], rootKind: 'bookmarks-bar' | 'mobile' | 'other' | null, path: string[]) => {
    for (const n of nodes) {
      if (n.url === undefined) {
        if (rootKind === 'other' && path.length === 0 && isExcludedTmtoFolderTitle(n.title)) continue;
        const nextPath = [...path, n.title];
        const key = rootKind ? buildFolderColorKey(nextPath, rootKind === 'mobile' ? 'mobile' : undefined) : '';
        if (!key || !protectedKeys.has(key)) walk(n.children ?? [], rootKind, nextPath);
      } else if (!isValidHttpUrl(n.url)) count += 1;
    }
  };
  for (const top of tree[0]?.children ?? []) if (top.url === undefined) walk(top.children ?? [], resolveRootKind(top), []);
  return count;
}

/** Collects reorganizable bookmark candidates and existing folder titles while skipping protected subtrees. */
export function collectCandidatesFromRoots(
  roots: readonly ChromeBookmarkRoot[], scope: BookmarkReorgScopeOptions, protectedFolderKeys?: string[] | ReadonlySet<string>,
) {
  const protectedKeys = toProtectedKeySet(protectedFolderKeys);
  const candidates: ReorgCandidateBookmark[] = []; const titles = new Map<string, string>();
  const walk = (items: readonly ChromeBookmarkTreeItem[], sourceRoot: 'bookmarks-bar' | 'other' | 'mobile', path: string[]) => {
    const barMeta = sourceRoot === 'bookmarks-bar' && path.length === 0 ? computeToolbarBarMeta(items) : null;
    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx]!;
      if (item.kind === 'folder') {
        const nextPath = [...path, item.title];
        const folderKey = buildFolderColorKey(nextPath, sourceRoot === 'mobile' ? 'mobile' : undefined);
        if (folderKey && protectedKeys.has(folderKey)) continue;
        const clean = item.title.trim();
        if (clean && !titles.has(normLabel(clean))) titles.set(normLabel(clean), clean);
        walk(item.children, sourceRoot, nextPath);
      } else {
        candidates.push({
          bookmarkId: item.id, title: item.title, url: item.url, sourceRoot, folderPath: path,
          inNamedFolder: path.length > 0 && path.some((s) => !LOOSE_FOLDER_RE.test(s.trim())),
          ...(item.dateAdded !== undefined ? { dateAdded: item.dateAdded } : {}),
          ...(barMeta ? buildToolbarLeafMeta(idx, barMeta) : {}),
        });
      }
    }
  };
  for (const root of roots) {
    if ((root.kind === 'bookmarks-bar' && !scope.includeBookmarksBar) || (root.kind === 'mobile' && !scope.includeMobile)) continue;
    walk(root.children, root.kind, []);
  }
  return { candidates, existingFolderTitles: Array.from(titles.values()) };
}

/** Computes aggregate move, creation, dedupe, promotion, and rename counts for a proposal tree. */
export function computeReorgStats(
  folders: readonly ReorgProposalFolder[], origById: ReadonlyMap<string, ReorgCandidateBookmark>, duplicateCount: number, retainedCount?: number,
): ReorgProposalStats {
  let movedCount = 0; let createdFolders = 0; let promotedCount = 0; let renamedFolders = 0;
  const walk = (nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>, path: string[]) => {
    for (const n of nodes) {
      if (n.kind === 'folder') { if (n.action === 'create') createdFolders += 1; else if (n.action === 'rename') renamedFolders += 1; walk(n.children, [...path, n.title]); continue; }
      const orig = origById.get(n.bookmarkId);
      if (n.action === 'move' || (orig && !pathsEqual(orig.folderPath, path))) movedCount += 1;
      if (n.toolbarPromoted && (orig ? orig.sourceRoot !== 'bookmarks-bar' : n.sourceRoot !== 'bookmarks-bar')) promotedCount += 1;
    }
  };
  walk(folders, []);
  return {
    movedCount, createdFolders, dedupedCount: Math.max(0, duplicateCount), promotedCount, renamedFolders,
    ...(retainedCount !== undefined ? { retainedCount: Math.max(0, retainedCount) } : {}),
  };
}

async function readGeminiCreds(): Promise<{ apiKey: string; modelId: string }> {
  const [secrets, modelCache] = await Promise.all([getSecrets(), getModelCache()]);
  const cached = filterCachedModels(modelCache?.models ?? []);
  const saved = secrets.geminiModel?.trim() ?? '';
  const modelId = saved && isUsableGeminiTextModel(saved) && (cached.length === 0 || cached.some((m) => m.id === saved)) ? saved : (cached[0]?.id ?? DEFAULT_GEMINI_MODEL);
  return { apiKey: secrets.geminiApiKey?.trim() ?? '', modelId };
}

async function emitPhase(phase: ReorgProgressPhase, onPhase?: (phase: ReorgProgressPhase) => void, phaseMessage?: string, isActive?: () => boolean): Promise<void> {
  if (isActive && !isActive()) return;
  onPhase?.(phase);
  const running = phase === 'local_rules' || phase === 'sending' || phase === 'waiting';
  try {
    if (isActive && !isActive()) return;
    await updateActiveRunPhase({ running, kind: 'bookmark_reorg', phase: running || phase === 'error' ? phase : 'complete', ...(phaseMessage ? { phaseMessage } : {}) });
  } catch { /* best-effort */ }
}

function applyLocalTweak(folders: readonly ReorgProposalFolder[], instruction: string): { folders: ReorgProposalFolder[]; changed: boolean } {
  let changed = false;
  if (/\bflatten\b/i.test(instruction)) {
    return {
      folders: folders.map((f) => {
        if (!f.children.some((c) => c.kind === 'folder')) return f;
        changed = true;
        const children = [...f.children.filter((c): c is ReorgProposalBookmark => c.kind === 'bookmark'), ...collectProposalLeaves(f.children.filter((c) => c.kind === 'folder')).map((b) => ({ ...b, action: 'move' as const }))];
        return { ...f, toolbarState: computeToolbarState(children), children };
      }),
      changed,
    };
  }
  const match = RENAME_RE.exec(instruction); const fromRaw = match?.[1]; const toRaw = match?.[2]?.trim();
  if (!fromRaw || !toRaw) return { folders: [...folders], changed: false };
  const fromLower = normLabel(fromRaw);
  const renameWalk = (node: ReorgProposalFolder): ReorgProposalFolder => {
    const children = node.children.map((c) => (c.kind === 'folder' ? renameWalk(c) : c));
    if (normLabel(node.title) === fromLower && node.title !== toRaw) { changed = true; return { ...node, title: toRaw, originalTitle: node.originalTitle ?? node.title, action: 'rename', children }; }
    return { ...node, children };
  };
  return { folders: folders.map(renameWalk), changed };
}

function collectProposalCandidates(proposal: ReorgProposal, allRoots: readonly ChromeBookmarkRoot[], protectedKeys: ReadonlySet<string> = new Set()) {
  const { candidates: allLive } = collectCandidatesFromRoots(allRoots, { ...proposal.scope, includeBookmarksBar: true, includeMobile: true }, protectedKeys);
  const liveById = new Map(allLive.map((item) => [item.bookmarkId, item]));
  const { existingFolderTitles } = collectCandidatesFromRoots(allRoots, proposal.scope, protectedKeys);
  const keepersById = new Map<string, ReorgCandidateBookmark>();
  const walk = (nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>, path: string[]) => {
    for (const n of nodes) {
      if (n.kind === 'folder') { walk(n.children, [...path, n.title]); continue; }
      keepersById.set(n.bookmarkId, liveById.get(n.bookmarkId) ?? {
        bookmarkId: n.bookmarkId, title: n.title, url: n.url, sourceRoot: n.sourceRoot, folderPath: path, inNamedFolder: path.length > 0,
        ...(n.originToolbarRoot === true ? {
          originToolbarRoot: true, ...(n.rootIndex !== undefined ? { rootIndex: n.rootIndex } : {}),
          ...(n.lastFolderIndex !== undefined ? { lastFolderIndex: n.lastFolderIndex } : {}),
          ...(n.hasFollowingFolder !== undefined ? { hasFollowingFolder: n.hasFollowingFolder } : {}),
          ...(n.isAfterLastFolder !== undefined ? { isAfterLastFolder: n.isAfterLastFolder } : {}),
        } : {}),
      });
    }
  };
  walk(proposal.rootFolders, []);
  return { keepersById, existingTitles: existingFolderTitles };
}

function collectCategorySplitsInput(rootFolders: readonly ReorgProposalFolder[], taxonomy: TaxonomyEnvelope): { categories: SplitCategoryCandidate[]; totalEligibleItems: number } {
  const labelByKey = new Map(taxonomy.categories.map((c) => [resolveCategoryKeyAlias(c.categoryKey), c.label]));
  const byCat = new Map<string, { itemCount: number; slices: Map<string, SplitSliceCandidate> }>();
  let totalEligibleItems = 0;
  for (const folder of rootFolders) {
    const leaves = collectProposalLeaves(folder.children);
    totalEligibleItems += leaves.length;
    const rawKey = folder.categoryKey ? resolveCategoryKeyAlias(folder.categoryKey) : '';
    if (!rawKey || !labelByKey.has(rawKey)) continue;
    const bucket = byCat.get(rawKey) ?? { itemCount: 0, slices: new Map() };
    byCat.set(rawKey, bucket);
    bucket.itemCount += leaves.length;
    for (const child of folder.children) {
      if (child.kind !== 'folder') continue;
      const subLeaves = collectProposalLeaves(child.children);
      if (subLeaves.length === 0) continue;
      const slice = bucket.slices.get(normLabel(child.title)) ?? { label: child.title, lens: 'subcategory', itemCount: 0, domains: [], bookmarkIds: [] };
      bucket.slices.set(normLabel(child.title), slice);
      slice.itemCount += subLeaves.length;
      for (const leaf of subLeaves) {
        slice.bookmarkIds!.push(leaf.bookmarkId);
        const domain = normalizeRuleDomain(leaf.url);
        if (domain && !slice.domains.includes(domain)) slice.domains.push(domain);
      }
      slice.lens = inferSubgroupLens({ surface: 'bookmarks', label: slice.label, domains: slice.domains });
    }
  }
  const categories = Array.from(byCat.entries(), ([categoryKey, d]): SplitCategoryCandidate => ({
    categoryKey, categoryLabel: labelByKey.get(categoryKey) ?? categoryKey, itemCount: d.itemCount, slices: Array.from(d.slices.values()),
  }));
  return { categories, totalEligibleItems };
}

async function computeBookmarkSplitSuggestions(rootFolders: readonly ReorgProposalFolder[], taxonomy: TaxonomyEnvelope, existingFolderTitles: readonly string[]): Promise<CategorySplitSuggestion[]> {
  const { categories, totalEligibleItems } = collectCategorySplitsInput(rootFolders, taxonomy);
  if (totalEligibleItems === 0 || categories.length === 0) return [];
  let persistenceBySliceKey: Record<string, SubcategoryPersistenceEntry> = {}; let dismissedSplitIds = new Set<string>();
  try { const w7 = await wave7Store.getWave7State(); persistenceBySliceKey = w7.persistence; dismissedSplitIds = new Set(w7.dismissedSplitIds); } catch { /* best-effort */ }
  return evaluateCategorySplits({
    surface: 'bookmarks', totalEligibleItems, categories,
    activeTabsCategoryCount: filterCategoriesByScope(taxonomy.categories, 'tabs').length,
    totalTaxonomyCategoryCount: taxonomy.categories.length,
    existingColors: taxonomy.categories.map((c) => c.color),
    existingKeys: new Set(taxonomy.categories.map((c) => resolveCategoryKeyAlias(c.categoryKey).toLowerCase())),
    persistenceBySliceKey, bookmarkFolderNames: new Set(existingFolderTitles), dismissedSplitIds,
  });
}

const finishProposal = (
  proposal: ReorgProposal, scope: BookmarkReorgScopeOptions, rootFolders: ReorgProposalFolder[],
  keepersById: ReadonlyMap<string, ReorgCandidateBookmark>, startedAt: number, patch: Partial<ReorgProposal>,
): ReorgProposal => {
  const { fallbackReason: _prev, ...base } = proposal;
  const rawRetained = patch.retainedToolbarItems ?? base.retainedToolbarItems;
  const retainedToolbarItems = rawRetained?.map((item) => ({ ...item, predictedFolderPath: [...item.predictedFolderPath] }));
  return {
    ...base, scope, rootFolders,
    ...(retainedToolbarItems !== undefined ? { retainedToolbarItems } : {}),
    stats: computeReorgStats(rootFolders, keepersById, proposal.removedDuplicateIds.length, retainedToolbarItems?.length),
    elapsedMs: Math.max(0, Date.now() - startedAt), createdAt: new Date().toISOString(), ...patch,
  };
};

async function requestAiFolders(
  apiKey: string, modelId: string, mode: BookmarkReorgMode, scope: BookmarkReorgScopeOptions,
  cats: readonly CategoryEntry[], rules: readonly DomainRule[], keepersById: ReadonlyMap<string, ReorgCandidateBookmark>,
  existingTitles: readonly string[], fetchImpl: typeof fetch | undefined, onPhase: ((p: ReorgProgressPhase) => void) | undefined,
  buildPrompt: (items: ReturnType<typeof redactBookmarkForPrompt>[]) => string,
  bounds: { maxDepth: DepthLevel; minSubgroupItems: number; softMaxSubgroupItems: number }, isActive?: () => boolean,
): Promise<{ rootFolders: ReorgProposalFolder[]; modelId: string }> {
  let active = true;
  const canEmit = (): boolean => active && (isActive ? isActive() : true);
  const promptItems = Array.from(keepersById.values(), (it) => { const cat = matchLocalBookmarkCategory(it, cats, rules); const r = redactBookmarkForPrompt(it); return cat ? { ...r, cat } : r; });
  try {
    const response = await requestGeminiRawJson({
      apiKey, modelId, fetchImpl,
      onPhase: (p) => { if (canEmit()) void emitPhase(p, onPhase, undefined, canEmit); },
      systemInstruction: buildReorgSystemInstruction(mode, scope, cats, existingTitles, bounds),
      promptText: buildPrompt(promptItems),
      responseJsonSchema: buildReorgJsonSchema(mode, cats.map((c) => resolveCategoryKeyAlias(c.categoryKey)), bounds.maxDepth),
    });
    const titleSet = new Set(existingTitles);
    const materialized = validateAndMaterializeFolders(response.parsed, keepersById, cats, mode, scope, titleSet, bounds);
    if (materialized.length === 0) throw new Error('AI returned an empty bookmark reorganization plan.');
    const rootFolders = applySoftMaxReorgPressure(materialized, { mode, scope, ...bounds, keepersById, existingTitles: titleSet });
    return { rootFolders, modelId: response.modelId };
  } finally { active = false; }
}

/** Runs a non-destructive dry-run bookmark reorganization preview using Gemini when configured, else local rules. */
export async function previewBookmarkReorganization(options: PreviewReorgOptions): Promise<ReorgProposal> {
  const startedAt = Date.now(); const guidance = (options.guidance ?? '').trim(); const effectiveScope = scopeForMode(options.mode, options.scope);
  const maxDepth = clampMaxDepth(effectiveScope.maxDepth, 'bookmarks');
  const { minSubgroupItems, softMaxSubgroupItems } = normalizeSubgroupBounds(effectiveScope.minSubgroupItems, effectiveScope.softMaxSubgroupItems);
  const bounds = { maxDepth, minSubgroupItems, softMaxSubgroupItems };
  let active = true; let apiKey = '';
  await emitPhase('local_rules', options.onPhase, 'Scanning bookmarks and local rules...');
  try {
    const protectedKeys = await loadProtectedFolderKeys(options.protectedFolderKeys);
    const [roots, excludedCount, taxonomy, creds] = await Promise.all([listChromeBookmarkRootsExcludingSaved(), countExcludedNonHttpBookmarks(protectedKeys), getTaxonomy(), readGeminiCreds()]);
    apiKey = creds.apiKey;
    const rules = await listDomainRules(taxonomy); const enabledCats = filterCategoriesByScope(taxonomy.categories, 'bookmarks');
    const { candidates, existingFolderTitles } = collectCandidatesFromRoots(roots, effectiveScope, protectedKeys);
    const { keepers, duplicateIds } = effectiveScope.mergeDuplicates ? detectDuplicateBookmarks(candidates) : { keepers: candidates, duplicateIds: [] };
    const keepersById = new Map(keepers.map((k) => [k.bookmarkId, k]));
    let engine: 'ai' | 'local' = 'local'; let modelId = 'local-rules'; let fallbackReason: string | undefined; let rootFolders: ReorgProposalFolder[];
    if (creds.apiKey && keepers.length > 0) {
      try {
        const ai = await requestAiFolders(creds.apiKey, creds.modelId, options.mode, effectiveScope, enabledCats, rules, keepersById, existingFolderTitles, options.fetchImpl, options.onPhase, (items) => buildReorgPromptText(items, options.mode, effectiveScope, guidance, existingFolderTitles), bounds, () => active);
        rootFolders = ai.rootFolders; engine = 'ai'; modelId = ai.modelId;
      } catch (error) {
        fallbackReason = redactSecret(error instanceof Error ? error.message : 'Gemini request failed.', creds.apiKey) || 'Gemini request failed.';
        rootFolders = buildLocalReorgFolders(keepers, options.mode, effectiveScope, enabledCats, rules, bounds);
      }
    } else rootFolders = buildLocalReorgFolders(keepers, options.mode, effectiveScope, enabledCats, rules, bounds);
    active = false;
    const retainEnabled = Boolean(effectiveScope.includeBookmarksBar) && effectiveScope.retainToolbarQuickLaunch !== false;
    let retainedToolbarItems: RetainedToolbarItem[] | undefined;
    if (retainEnabled) {
      const partitioned = partitionToolbarRootItems(rootFolders, keepersById);
      rootFolders = partitioned.rootFolders;
      retainedToolbarItems = partitioned.retainedToolbarItems;
    }
    const splitSuggestions = await computeBookmarkSplitSuggestions(rootFolders, taxonomy, existingFolderTitles);
    await emitPhase('proposed', options.onPhase, 'Dry-run proposal ready.');
    return {
      proposalId: generateUuid(), mode: options.mode, scope: effectiveScope, guidance, engine, modelId, tweaked: false,
      stats: computeReorgStats(rootFolders, keepersById, duplicateIds.length, retainedToolbarItems?.length),
      rootFolders, ...(retainedToolbarItems !== undefined ? { retainedToolbarItems } : {}), removedDuplicateIds: duplicateIds,
      excludedCount, elapsedMs: Math.max(0, Date.now() - startedAt), ...(fallbackReason ? { fallbackReason } : {}),
      createdAt: new Date().toISOString(), splitSuggestions, maxDepth, minSubgroupItems, softMaxSubgroupItems,
    };
  } catch (error) {
    active = false;
    await emitPhase('error', options.onPhase, redactSecret(error instanceof Error ? error.message : 'Preview failed.', apiKey) || 'Preview failed.');
    throw error;
  }
}

/** Refines an existing dry-run proposal via Gemini or deterministic local rename/flatten commands. */
export async function tweakBookmarkReorganization(
  proposal: ReorgProposal, instruction: string, options?: { onPhase?: (phase: ReorgProgressPhase) => void; fetchImpl?: typeof fetch; protectedFolderKeys?: string[] | ReadonlySet<string> },
): Promise<ReorgProposal> {
  const startedAt = Date.now(); const clean = instruction.trim(); const effectiveScope = scopeForMode(proposal.mode, proposal.scope);
  const maxDepth = clampMaxDepth(effectiveScope.maxDepth ?? proposal.maxDepth, 'bookmarks');
  const { minSubgroupItems, softMaxSubgroupItems } = normalizeSubgroupBounds(
    effectiveScope.minSubgroupItems ?? proposal.minSubgroupItems,
    effectiveScope.softMaxSubgroupItems ?? proposal.softMaxSubgroupItems,
  );
  const bounds = { maxDepth, minSubgroupItems, softMaxSubgroupItems };
  let active = true; let apiKey = '';
  await emitPhase('local_rules', options?.onPhase, 'Preparing proposal tweak...');
  try {
    const [roots, protectedKeys, taxonomy, creds] = await Promise.all([listChromeBookmarkRootsExcludingSaved(), loadProtectedFolderKeys(options?.protectedFolderKeys), getTaxonomy(), readGeminiCreds()]);
    apiKey = creds.apiKey;
    const rules = await listDomainRules(taxonomy); const enabledCats = filterCategoriesByScope(taxonomy.categories, 'bookmarks');
    const { keepersById, existingTitles } = collectProposalCandidates(proposal, roots, protectedKeys);
    const nextGuidance = clean ? (proposal.guidance ? `${proposal.guidance}\n${clean}` : clean) : proposal.guidance;
    let finalFolders = proposal.rootFolders; let phase: ReorgProgressPhase = 'error'; let phaseMsg = ''; let patch: Partial<ReorgProposal>;

    if (creds.apiKey && keepersById.size > 0 && clean.length > 0) {
      try {
        const ai = await requestAiFolders(creds.apiKey, creds.modelId, proposal.mode, effectiveScope, enabledCats, rules, keepersById, existingTitles, options?.fetchImpl, options?.onPhase, (items) => buildTweakPromptText(proposal.rootFolders, items, proposal.mode, effectiveScope, clean), bounds, () => active);
        finalFolders = ai.rootFolders; phase = 'tweaked'; phaseMsg = 'Proposal updated.';
        patch = { guidance: nextGuidance, engine: 'ai', modelId: ai.modelId, tweaked: true };
      } catch (error) {
        const fallbackReason = redactSecret(error instanceof Error ? error.message : 'Gemini tweak failed.', creds.apiKey) || 'Gemini tweak failed.';
        const local = applyLocalTweak(proposal.rootFolders, clean);
        finalFolders = local.folders; phase = local.changed ? 'tweaked' : 'error';
        phaseMsg = local.changed ? 'Applied local tweak fallback.' : fallbackReason;
        patch = { guidance: local.changed ? nextGuidance : proposal.guidance, tweaked: local.changed || proposal.tweaked, fallbackReason };
      }
    } else {
      const local = applyLocalTweak(proposal.rootFolders, clean);
      if (local.changed) {
        finalFolders = local.folders; phase = 'tweaked'; phaseMsg = 'Proposal tweaked locally.';
        patch = { guidance: nextGuidance, engine: 'local', modelId: 'local-rules', tweaked: true };
      } else {
        const fallbackReason = !clean ? 'Enter a tweak instruction first.' : 'Add a Gemini API key in Settings to tweak proposals.';
        phase = 'error'; phaseMsg = fallbackReason; patch = { fallbackReason };
      }
    }
    active = false;
    const splitSuggestions = await computeBookmarkSplitSuggestions(finalFolders, taxonomy, existingTitles);
    await emitPhase(phase, options?.onPhase, phaseMsg);
    return finishProposal(proposal, effectiveScope, finalFolders, keepersById, startedAt, { ...patch, splitSuggestions, maxDepth, minSubgroupItems, softMaxSubgroupItems });
  } catch (error) {
    active = false;
    await emitPhase('error', options?.onPhase, redactSecret(error instanceof Error ? error.message : 'Proposal tweak failed.', apiKey) || 'Proposal tweak failed.');
    throw error;
  }
}

/**
 * Non-destructive dry-run bookmark reorganization planner and tweak loop.
 * Strictly read-only: never mutates Chrome bookmarks anywhere in this module.
 */
import { BOOKMARK_REORG_PURPOSE_MIN, DEFAULT_GEMINI_MODEL } from '../config/constants';
import type { BookmarkReorgMode, BookmarkReorgScopeOptions, CategoryEntry, ChromeBookmarkRoot, ChromeBookmarkTreeItem, DomainRule, ReorgProgressPhase, ReorgProposal, ReorgProposalBookmark, ReorgProposalFolder, ReorgProposalStats, ToolbarPresence } from '../models/types';
import { filterCachedModels, isUsableGeminiTextModel, redactSecret, requestGeminiRawJson } from '../ai/geminiAdapter';
import { type ReorgCandidateBookmark, buildReorgJsonSchema, buildReorgPromptText, buildReorgSystemInstruction, buildTweakPromptText, detectDuplicateBookmarks, matchLocalBookmarkCategory, redactBookmarkForPrompt, validateAndMaterializeFolders } from '../ai/bookmarkReorgSchema';
import { isExcludedTmtoFolderTitle, listChromeBookmarkRootsExcludingSaved } from '../bookmarks/bookmarkTree';
import { listDomainRules } from '../storage/domainRuleStore';
import { generateUuid, getModelCache, getSecrets, getTaxonomy } from '../storage/localStore';
import { updateActiveRunPhase } from '../storage/activityLog';

const LOOSE_FOLDER_RE = /^(?:read\s*later|reading\s*list|to\s*read|unsorted|loose|new\s*folder|saved\s*for\s*later)$/i;
const RENAME_RE = /^\s*rename\s+(?:folder\s+)?["']?([^"']+?)["']?\s+to\s+["']?([^"']+?)["']?\s*$/i;
const ROOT_SPECS: ReadonlyArray<readonly ['bookmarks-bar' | 'mobile' | 'other', string, string]> = [['bookmarks-bar', 'bookmarks bar', '1'], ['mobile', 'mobile bookmarks', '3'], ['other', 'other bookmarks', '2']];

/** Options controlling a non-destructive bookmark reorganization dry-run preview. */
export interface PreviewReorgOptions { mode: BookmarkReorgMode; scope: BookmarkReorgScopeOptions; guidance?: string; onPhase?: (phase: ReorgProgressPhase) => void; fetchImpl?: typeof fetch; }

const norm = (value: string): string => value.trim().toLowerCase();
const pathsEqual = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((s, i) => norm(s) === norm(b[i] ?? ''));
const scopeForMode = (mode: BookmarkReorgMode, scope: BookmarkReorgScopeOptions): BookmarkReorgScopeOptions => (mode === 'category_purpose' ? { ...scope } : { ...scope, purposeSubfolders: false });
const isValidHttpUrl = (rawUrl: unknown): rawUrl is string => {
  if (typeof rawUrl !== 'string' || !rawUrl || /\s/.test(rawUrl)) return false;
  try { const p = new URL(rawUrl).protocol; return p === 'http:' || p === 'https:'; } catch { return false; }
};
const collectLeaves = (nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>, out: ReorgProposalBookmark[] = []): ReorgProposalBookmark[] => {
  for (const n of nodes) if (n.kind === 'bookmark') out.push(n); else collectLeaves(n.children, out);
  return out;
};
const toolbarStateFor = (children: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>): ToolbarPresence => {
  const leaves = collectLeaves(children);
  const promoted = leaves.filter((leaf) => leaf.toolbarPromoted).length;
  return leaves.length === 0 || promoted === 0 ? 'none' : promoted === leaves.length ? 'full' : 'partial';
};
const toBookmark = (item: ReorgCandidateBookmark, categoryKey: string | null, action: 'keep' | 'move'): ReorgProposalBookmark =>
  ({ kind: 'bookmark', bookmarkId: item.bookmarkId, title: item.title, url: item.url, categoryKey, toolbarPromoted: item.sourceRoot === 'bookmarks-bar', sourceRoot: item.sourceRoot, action });
const makeFolder = (title: string, categoryKey: string | null, action: 'keep' | 'create' | 'rename', children: Array<ReorgProposalFolder | ReorgProposalBookmark>, isPurposeSubfolder?: boolean): ReorgProposalFolder =>
  ({ kind: 'folder', title, categoryKey, toolbarState: toolbarStateFor(children), ...(isPurposeSubfolder ? { isPurposeSubfolder: true } : {}), action, children });
const resolveRootKind = (node: chrome.bookmarks.BookmarkTreeNode): 'bookmarks-bar' | 'mobile' | 'other' | null => {
  const title = norm(node.title);
  return ROOT_SPECS.find(([k, t, id]) => node.folderType === k || title === t || node.id === id)?.[0] ?? null;
};

async function countExcludedNonHttpBookmarks(): Promise<number> {
  if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.getTree !== 'function') return 0;
  let tree: chrome.bookmarks.BookmarkTreeNode[];
  try { tree = await chrome.bookmarks.getTree(); } catch { return 0; }
  let count = 0;
  const walk = (nodes: readonly chrome.bookmarks.BookmarkTreeNode[], isOtherRoot: boolean) => {
    for (const n of nodes) {
      if (n.url === undefined) { if (!(isOtherRoot && isExcludedTmtoFolderTitle(n.title))) walk(n.children ?? [], false); } else if (!isValidHttpUrl(n.url)) count += 1;
    }
  };
  for (const top of tree[0]?.children ?? []) if (top.url === undefined) walk(top.children ?? [], resolveRootKind(top) === 'other');
  return count;
}

function collectCandidatesFromRoots(roots: readonly ChromeBookmarkRoot[], scope: BookmarkReorgScopeOptions) {
  const candidates: ReorgCandidateBookmark[] = []; const titles = new Map<string, string>();
  const walk = (items: readonly ChromeBookmarkTreeItem[], sourceRoot: 'bookmarks-bar' | 'other' | 'mobile', path: string[]) => {
    for (const item of items) {
      if (item.kind === 'folder') {
        const clean = item.title.trim();
        if (clean && !titles.has(norm(clean))) titles.set(norm(clean), clean);
        walk(item.children, sourceRoot, [...path, item.title]);
      } else {
        candidates.push({ bookmarkId: item.id, title: item.title, url: item.url, sourceRoot, folderPath: path, inNamedFolder: path.length > 0 && path.some((s) => !LOOSE_FOLDER_RE.test(s.trim())), ...(item.dateAdded !== undefined ? { dateAdded: item.dateAdded } : {}) });
      }
    }
  };
  for (const root of roots) {
    if ((root.kind === 'bookmarks-bar' && !scope.includeBookmarksBar) || (root.kind === 'mobile' && !scope.includeMobile)) continue;
    walk(root.children, root.kind, []);
  }
  return { candidates, existingFolderTitles: Array.from(titles.values()) };
}

function extractPurposeStem(item: ReorgCandidateBookmark, categoryLabel: string): string | null {
  const catLower = norm(categoryLabel);
  for (let i = item.folderPath.length - 1; i >= 0; i -= 1) {
    const seg = item.folderPath[i]?.trim();
    if (seg && seg.length >= 2 && !LOOSE_FOLDER_RE.test(seg) && norm(seg) !== catLower) return seg;
  }
  try {
    const host = new URL(item.url).hostname.toLowerCase().replace(/^www\./, '');
    if (!host || host === 'localhost' || /^\d+(?:\.\d+){3}$/.test(host)) return null;
    const labels = host.split('.').filter(Boolean);
    const prev = labels[labels.length - 2];
    const stem = labels.length >= 3 && prev && prev.length <= 3 ? labels[labels.length - 3] : prev;
    return !stem || stem.length < 2 || norm(stem) === catLower ? null : stem.charAt(0).toUpperCase() + stem.slice(1);
  } catch { return null; }
}

interface FolderDraft { title: string; categoryKey: string | null; action: 'keep' | 'create'; sub: Map<string, FolderDraft>; items: ReorgProposalBookmark[]; }
function insertDraft(roots: Map<string, FolderDraft>, path: string[], bm: ReorgProposalBookmark, categoryKey: string | null, action: 'keep' | 'create') {
  let cursor = roots;
  for (let i = 0; i < path.length; i += 1) {
    const title = path[i]; if (!title) continue;
    let node = cursor.get(norm(title));
    if (!node) { node = { title, categoryKey: i === 0 ? categoryKey : null, action, sub: new Map(), items: [] }; cursor.set(norm(title), node); }
    if (i === path.length - 1) node.items.push(bm);
    cursor = node.sub;
  }
}
const finalizeDraft = (d: FolderDraft): ReorgProposalFolder =>
  makeFolder(d.title, d.categoryKey, d.action, [...Array.from(d.sub.values(), finalizeDraft), ...d.items]);

function buildExistingModeFolders(
  keepers: readonly ReorgCandidateBookmark[], scope: BookmarkReorgScopeOptions, enabledCats: readonly CategoryEntry[], rules: readonly DomainRule[],
): ReorgProposalFolder[] {
  const catLabel = new Map(enabledCats.map((c) => [c.categoryKey, c.label]));
  const drafts = new Map<string, FolderDraft>(); const existingTitles = new Map<string, string>(); const loose: ReorgCandidateBookmark[] = [];
  for (const item of keepers) {
    if (!item.inNamedFolder) { loose.push(item); continue; }
    const top = item.folderPath[0]?.trim();
    if (top && !LOOSE_FOLDER_RE.test(top)) existingTitles.set(norm(top), top);
    insertDraft(drafts, item.folderPath, toBookmark(item, null, 'keep'), null, 'keep');
  }
  for (const item of loose) {
    if (!scope.drainLoose) { insertDraft(drafts, item.folderPath.length > 0 ? item.folderPath : ['Unsorted'], toBookmark(item, null, 'keep'), null, 'keep'); continue; }
    const catKey = matchLocalBookmarkCategory(item, enabledCats, rules);
    const label = (catKey && catLabel.get(catKey)) || 'Other';
    const target = existingTitles.get(norm(label)) ?? existingTitles.get(norm(catKey ?? '')) ?? label;
    insertDraft(drafts, [target], toBookmark(item, catKey, pathsEqual(item.folderPath, [target]) ? 'keep' : 'move'), catKey, existingTitles.has(norm(target)) ? 'keep' : 'create');
  }
  return Array.from(drafts.values(), finalizeDraft);
}

/** Deterministic 0ms local fallback organizer for `'existing'`, `'category'`, and `'category_purpose'` modes. */
export function buildLocalReorgFolders(
  keepers: readonly ReorgCandidateBookmark[], mode: BookmarkReorgMode, scope: BookmarkReorgScopeOptions,
  categories: readonly CategoryEntry[], rules: readonly DomainRule[],
): ReorgProposalFolder[] {
  if (keepers.length === 0) return [];
  const enabledCats = categories.filter((c) => c.enabled);
  if (mode === 'existing') return buildExistingModeFolders(keepers, scope, enabledCats, rules);
  const catLabel = new Map(enabledCats.map((c) => [c.categoryKey, c.label]));
  const existingSet = new Set(keepers.flatMap((k) => k.folderPath.map(norm)));
  const buckets = new Map<string, { title: string; categoryKey: string | null; items: ReorgCandidateBookmark[] }>();
  const order = [...enabledCats.map((c) => c.label), 'Other'];
  const allowPurpose = mode === 'category_purpose' && scope.purposeSubfolders;
  for (const item of keepers) {
    const matched = matchLocalBookmarkCategory(item, enabledCats, rules);
    const validKey = matched && catLabel.has(matched) ? matched : null;
    const title = validKey ? (catLabel.get(validKey) ?? 'Other') : 'Other';
    let bucket = buckets.get(title);
    if (!bucket) { bucket = { title, categoryKey: validKey, items: [] }; buckets.set(title, bucket); }
    bucket.items.push(item);
  }
  return [...buckets.values()].sort((a, b) => order.indexOf(a.title) - order.indexOf(b.title)).map((bucket) => {
    const folderAction = existingSet.has(norm(bucket.title)) ? 'keep' : 'create';
    const leaf = (it: ReorgCandidateBookmark, path: string[]) => toBookmark(it, bucket.categoryKey, pathsEqual(it.folderPath, path) ? 'keep' : 'move');
    if (!allowPurpose) return makeFolder(bucket.title, bucket.categoryKey, folderAction, bucket.items.map((it) => leaf(it, [bucket.title])));
    const byStem = new Map<string, { label: string; items: ReorgCandidateBookmark[] }>(); const direct: ReorgProposalBookmark[] = [];
    for (const item of bucket.items) {
      const stem = extractPurposeStem(item, bucket.title);
      if (!stem) { direct.push(leaf(item, [bucket.title])); continue; }
      const entry = byStem.get(norm(stem)) ?? { label: stem, items: [] }; entry.items.push(item); byStem.set(norm(stem), entry);
    }
    const subfolders: ReorgProposalFolder[] = [];
    for (const entry of [...byStem.values()].sort((a, b) => a.label.localeCompare(b.label))) {
      if (entry.items.length < BOOKMARK_REORG_PURPOSE_MIN) { entry.items.forEach((it) => direct.push(leaf(it, [bucket.title]))); continue; }
      const subPath = [bucket.title, entry.label];
      subfolders.push(makeFolder(entry.label, bucket.categoryKey, existingSet.has(norm(entry.label)) ? 'keep' : 'create', entry.items.map((it) => leaf(it, subPath)), true));
    }
    return makeFolder(bucket.title, bucket.categoryKey, folderAction, [...subfolders, ...direct]);
  });
}

/** Computes aggregate move, creation, dedupe, promotion, and rename counts for a proposal tree. */
export function computeReorgStats(
  folders: readonly ReorgProposalFolder[], origById: ReadonlyMap<string, ReorgCandidateBookmark>, duplicateCount: number,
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
  return { movedCount, createdFolders, dedupedCount: Math.max(0, duplicateCount), promotedCount, renamedFolders };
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
        const children = [...f.children.filter((c): c is ReorgProposalBookmark => c.kind === 'bookmark'), ...collectLeaves(f.children.filter((c) => c.kind === 'folder')).map((b) => ({ ...b, action: 'move' as const }))];
        return { ...f, toolbarState: toolbarStateFor(children), children };
      }),
      changed,
    };
  }
  const match = RENAME_RE.exec(instruction); const fromRaw = match?.[1]; const toRaw = match?.[2]?.trim();
  if (!fromRaw || !toRaw) return { folders: [...folders], changed: false };
  const fromLower = norm(fromRaw);
  const renameWalk = (node: ReorgProposalFolder): ReorgProposalFolder => {
    const children = node.children.map((c) => (c.kind === 'folder' ? renameWalk(c) : c));
    if (norm(node.title) === fromLower && node.title !== toRaw) { changed = true; return { ...node, title: toRaw, originalTitle: node.originalTitle ?? node.title, action: 'rename', children }; }
    return { ...node, children };
  };
  return { folders: folders.map(renameWalk), changed };
}

function collectProposalCandidates(proposal: ReorgProposal, allRoots: readonly ChromeBookmarkRoot[]) {
  const { candidates: allLive } = collectCandidatesFromRoots(allRoots, { ...proposal.scope, includeBookmarksBar: true, includeMobile: true });
  const liveById = new Map(allLive.map((item) => [item.bookmarkId, item]));
  const { existingFolderTitles } = collectCandidatesFromRoots(allRoots, proposal.scope);
  const keepersById = new Map<string, ReorgCandidateBookmark>();
  const walk = (nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>, path: string[]) => {
    for (const n of nodes) {
      if (n.kind === 'folder') { walk(n.children, [...path, n.title]); continue; }
      keepersById.set(n.bookmarkId, liveById.get(n.bookmarkId) ?? { bookmarkId: n.bookmarkId, title: n.title, url: n.url, sourceRoot: n.sourceRoot, folderPath: path, inNamedFolder: path.length > 0 });
    }
  };
  walk(proposal.rootFolders, []);
  return { keepersById, existingTitles: existingFolderTitles };
}

const finishProposal = (
  proposal: ReorgProposal, scope: BookmarkReorgScopeOptions, rootFolders: ReorgProposalFolder[],
  keepersById: ReadonlyMap<string, ReorgCandidateBookmark>, startedAt: number, patch: Partial<ReorgProposal>,
): ReorgProposal => {
  const { fallbackReason: _prev, ...base } = proposal;
  return { ...base, scope, rootFolders, stats: computeReorgStats(rootFolders, keepersById, proposal.removedDuplicateIds.length), elapsedMs: Math.max(0, Date.now() - startedAt), createdAt: new Date().toISOString(), ...patch };
};

async function requestAiFolders(
  apiKey: string, modelId: string, mode: BookmarkReorgMode, scope: BookmarkReorgScopeOptions,
  cats: readonly CategoryEntry[], rules: readonly DomainRule[], keepersById: ReadonlyMap<string, ReorgCandidateBookmark>,
  existingTitles: readonly string[], fetchImpl: typeof fetch | undefined, onPhase: ((p: ReorgProgressPhase) => void) | undefined,
  buildPrompt: (items: ReturnType<typeof redactBookmarkForPrompt>[]) => string, isActive?: () => boolean,
): Promise<{ rootFolders: ReorgProposalFolder[]; modelId: string }> {
  let active = true;
  const canEmit = (): boolean => active && (isActive ? isActive() : true);
  const promptItems = Array.from(keepersById.values(), (it) => { const cat = matchLocalBookmarkCategory(it, cats, rules); const r = redactBookmarkForPrompt(it); return cat ? { ...r, cat } : r; });
  try {
    const response = await requestGeminiRawJson({
      apiKey, modelId, fetchImpl,
      onPhase: (p) => { if (canEmit()) void emitPhase(p, onPhase, undefined, canEmit); },
      systemInstruction: buildReorgSystemInstruction(mode, scope, cats, existingTitles),
      promptText: buildPrompt(promptItems),
      responseJsonSchema: buildReorgJsonSchema(mode, cats.map((c) => c.categoryKey)),
    });
    const rootFolders = validateAndMaterializeFolders(response.parsed, keepersById, cats, mode, scope, new Set(existingTitles));
    if (rootFolders.length === 0) throw new Error('AI returned an empty bookmark reorganization plan.');
    return { rootFolders, modelId: response.modelId };
  } finally { active = false; }
}

/** Runs a non-destructive dry-run bookmark reorganization preview using Gemini when configured, else local rules. */
export async function previewBookmarkReorganization(options: PreviewReorgOptions): Promise<ReorgProposal> {
  const startedAt = Date.now(); const guidance = (options.guidance ?? '').trim(); const effectiveScope = scopeForMode(options.mode, options.scope);
  let active = true; let apiKey = '';
  await emitPhase('local_rules', options.onPhase, 'Scanning bookmarks and local rules...');
  try {
    const [roots, excludedCount, taxonomy, creds] = await Promise.all([listChromeBookmarkRootsExcludingSaved(), countExcludedNonHttpBookmarks(), getTaxonomy(), readGeminiCreds()]);
    apiKey = creds.apiKey;
    const rules = await listDomainRules(taxonomy); const enabledCats = taxonomy.categories.filter((c) => c.enabled);
    const { candidates, existingFolderTitles } = collectCandidatesFromRoots(roots, effectiveScope);
    const { keepers, duplicateIds } = effectiveScope.mergeDuplicates ? detectDuplicateBookmarks(candidates) : { keepers: candidates, duplicateIds: [] };
    const keepersById = new Map(keepers.map((k) => [k.bookmarkId, k]));
    let engine: 'ai' | 'local' = 'local'; let modelId = 'local-rules'; let fallbackReason: string | undefined; let rootFolders: ReorgProposalFolder[];
    if (creds.apiKey && keepers.length > 0) {
      try {
        const ai = await requestAiFolders(creds.apiKey, creds.modelId, options.mode, effectiveScope, enabledCats, rules, keepersById, existingFolderTitles, options.fetchImpl, options.onPhase, (items) => buildReorgPromptText(items, options.mode, effectiveScope, guidance, existingFolderTitles), () => active);
        rootFolders = ai.rootFolders; engine = 'ai'; modelId = ai.modelId;
      } catch (error) {
        fallbackReason = redactSecret(error instanceof Error ? error.message : 'Gemini request failed.', creds.apiKey) || 'Gemini request failed.';
        rootFolders = buildLocalReorgFolders(keepers, options.mode, effectiveScope, enabledCats, rules);
      }
    } else rootFolders = buildLocalReorgFolders(keepers, options.mode, effectiveScope, enabledCats, rules);
    active = false;
    await emitPhase('proposed', options.onPhase, 'Dry-run proposal ready.');
    return {
      proposalId: generateUuid(), mode: options.mode, scope: effectiveScope, guidance, engine, modelId, tweaked: false,
      stats: computeReorgStats(rootFolders, keepersById, duplicateIds.length), rootFolders, removedDuplicateIds: duplicateIds,
      excludedCount, elapsedMs: Math.max(0, Date.now() - startedAt), ...(fallbackReason ? { fallbackReason } : {}), createdAt: new Date().toISOString(),
    };
  } catch (error) {
    active = false;
    await emitPhase('error', options.onPhase, redactSecret(error instanceof Error ? error.message : 'Preview failed.', apiKey) || 'Preview failed.');
    throw error;
  }
}

/** Refines an existing dry-run proposal via Gemini or deterministic local rename/flatten commands. */
export async function tweakBookmarkReorganization(
  proposal: ReorgProposal, instruction: string, options?: { onPhase?: (phase: ReorgProgressPhase) => void; fetchImpl?: typeof fetch },
): Promise<ReorgProposal> {
  const startedAt = Date.now(); const clean = instruction.trim(); const effectiveScope = scopeForMode(proposal.mode, proposal.scope);
  let active = true; let apiKey = '';
  await emitPhase('local_rules', options?.onPhase, 'Preparing proposal tweak...');
  try {
    const [roots, taxonomy, creds] = await Promise.all([listChromeBookmarkRootsExcludingSaved(), getTaxonomy(), readGeminiCreds()]);
    apiKey = creds.apiKey;
    const rules = await listDomainRules(taxonomy); const enabledCats = taxonomy.categories.filter((c) => c.enabled);
    const { keepersById, existingTitles } = collectProposalCandidates(proposal, roots);
    const nextGuidance = clean ? (proposal.guidance ? `${proposal.guidance}\n${clean}` : clean) : proposal.guidance;
    if (creds.apiKey && keepersById.size > 0 && clean.length > 0) {
      try {
        const ai = await requestAiFolders(creds.apiKey, creds.modelId, proposal.mode, effectiveScope, enabledCats, rules, keepersById, existingTitles, options?.fetchImpl, options?.onPhase, (items) => buildTweakPromptText(proposal.rootFolders, items, proposal.mode, effectiveScope, clean), () => active);
        active = false;
        await emitPhase('tweaked', options?.onPhase, 'Proposal updated.');
        return finishProposal(proposal, effectiveScope, ai.rootFolders, keepersById, startedAt, { guidance: nextGuidance, engine: 'ai', modelId: ai.modelId, tweaked: true });
      } catch (error) {
        const fallbackReason = redactSecret(error instanceof Error ? error.message : 'Gemini tweak failed.', creds.apiKey) || 'Gemini tweak failed.';
        const local = applyLocalTweak(proposal.rootFolders, clean);
        active = false;
        await emitPhase(local.changed ? 'tweaked' : 'error', options?.onPhase, local.changed ? 'Applied local tweak fallback.' : fallbackReason);
        return finishProposal(proposal, effectiveScope, local.folders, keepersById, startedAt, { guidance: local.changed ? nextGuidance : proposal.guidance, tweaked: local.changed || proposal.tweaked, fallbackReason });
      }
    }
    const local = applyLocalTweak(proposal.rootFolders, clean);
    if (local.changed) { active = false; await emitPhase('tweaked', options?.onPhase, 'Proposal tweaked locally.'); return finishProposal(proposal, effectiveScope, local.folders, keepersById, startedAt, { guidance: nextGuidance, engine: 'local', modelId: 'local-rules', tweaked: true }); }
    const fallbackReason = !clean ? 'Enter a tweak instruction first.' : 'Add a Gemini API key in Settings to tweak proposals.';
    active = false;
    await emitPhase('error', options?.onPhase, fallbackReason);
    return finishProposal(proposal, effectiveScope, proposal.rootFolders, keepersById, startedAt, { fallbackReason });
  } catch (error) {
    active = false;
    await emitPhase('error', options?.onPhase, redactSecret(error instanceof Error ? error.message : 'Proposal tweak failed.', apiKey) || 'Proposal tweak failed.');
    throw error;
  }
}

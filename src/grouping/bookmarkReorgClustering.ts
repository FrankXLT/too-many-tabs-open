/**
 * Pure label extraction, hierarchical clustering, and paired min/soft-max
 * reorganization pressure helpers for bookmark reorganization.
 * Zero `chrome.*` runtime dependencies.
 */
import { type ReorgCandidateBookmark, matchLocalBookmarkCategory } from '../ai/bookmarkReorgSchema';
import type { BookmarkReorgMode, BookmarkReorgScopeOptions, CategoryEntry, DepthLevel, DomainRule, ReorgProposalBookmark, ReorgProposalFolder, ToolbarPresence } from '../models/types';
import { filterCategoriesByScope, resolveCategoryKeyAlias } from '../storage/taxonomyMigration';
import { clampMaxDepth, inferSubgroupLens, isDurableSubcategoryLens, isJunkSubgroupLabel, isUniformSingleTopicCluster, normalizeSubgroupBounds } from './hierarchyPolicy';

export const LOOSE_FOLDER_RE = /^(?:read\s*later|reading\s*list|to\s*read|unsorted|loose|new\s*folder|saved\s*for\s*later)$/i;
const BROAD_HUB_HOST_RE = /(?:^|\.)(?:amazon|reddit|youtube|github|gitlab|google|notion|medium|substack|twitter|wikipedia|facebook|instagram|linkedin|pinterest|tiktok|ebay|etsy)\.[a-z.]+$|^x\.com$|\.x\.com$/i;
const PURPOSE_CUES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:docs|documentation)\b/i, 'Docs'], [/\b(?:guide|guides|tutorial|tutorials|manual|manuals)\b/i, 'Guides'],
  [/\b(?:dashboard|dashboards)\b/i, 'Dashboard'], [/\b(?:console|consoles|admin|admins)\b/i, 'Console'],
  [/\b(?:reference|references|api|sdk)\b/i, 'Reference'], [/\b(?:billing|invoice|invoices)\b/i, 'Billing'],
  [/\b(?:settings|config|preferences)\b/i, 'Settings'], [/\b(?:tools|tool|utilities)\b/i, 'Tools'], [/\b(?:wiki|wikis)\b/i, 'Wiki'],
];
const TOKEN_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'have', 'he', 'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'to', 'was', 'were',
  'will', 'with', 'this', 'these', 'those', 'your', 'you', 'we', 'our', 'not', 'but', 'can', 'all', 'if', 'into', 'about', 'more', 'new', 'my', 'me', 'up', 'out', 'so',
  'no', 'yes', 'do', 'did', 'does', 'how', 'what', 'when', 'where', 'who', 'why', 'via', 'vs', 'http', 'https', 'www', 'com', 'org', 'net', 'io', 'co', 'html', 'htm',
  'php', 'aspx', 'index', 'en', 'us', 'utm', 'ref', 'login', 'signin', 'signup', 'auth', 'watch', 'view', 'default', 'welcome', 'best', 'top', 'free', 'online',
  'official', 'ultimate', 'complete', 'using', 'getting', 'started', 'overview', 'intro', 'introduction', 'page', 'post', 'article', 'main', 'app',
]);

/** Options controlling paired min/soft-max post-processing pressure on bookmark proposal folders. */
export interface SoftMaxReorgPressureOptions {
  mode: BookmarkReorgMode; scope?: BookmarkReorgScopeOptions; maxDepth?: DepthLevel; minSubgroupItems?: number;
  softMaxSubgroupItems?: number; keepersById?: ReadonlyMap<string, ReorgCandidateBookmark>; existingTitles?: ReadonlySet<string>;
}
interface ItemSignals { host: string; domainStem: string; folderCues: string[]; purposeCue: string | null; titleTokens: string[]; pathTokens: string[]; allStems: Set<string>; }
interface SubfolderProfile { titleNorm: string; titleStems: Set<string>; nonGenericHosts: Set<string>; folderCues: Set<string>; dominantStems: Set<string>; }
interface FolderDraft { title: string; categoryKey: string | null; action: 'keep' | 'create'; sub: Map<string, FolderDraft>; items: ReorgProposalBookmark[]; }

export const normLabel = (value: string): string => value.trim().toLowerCase();
export const pathsEqual = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((seg, i) => normLabel(seg) === normLabel(b[i] ?? ''));

/** Collects all leaf bookmark proposals nested inside a folder/bookmark tree. */
export function collectProposalLeaves(nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>, out: ReorgProposalBookmark[] = []): ReorgProposalBookmark[] {
  for (const n of nodes) if (n.kind === 'bookmark') out.push(n); else collectProposalLeaves(n.children, out);
  return out;
}

/** Computes aggregate toolbar presence across all descendant bookmarks of a folder. */
export function computeToolbarState(children: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>): ToolbarPresence {
  const leaves = collectProposalLeaves(children);
  const promoted = leaves.filter((leaf) => leaf.toolbarPromoted).length;
  return leaves.length === 0 || promoted === 0 ? 'none' : promoted === leaves.length ? 'full' : 'partial';
}

/** Builds a `ReorgProposalFolder` with computed `toolbarState`. */
export function makeProposalFolder(
  title: string, categoryKey: string | null, action: 'keep' | 'create' | 'rename',
  children: Array<ReorgProposalFolder | ReorgProposalBookmark>, isPurposeSubfolder?: boolean, originalTitle?: string,
): ReorgProposalFolder {
  return {
    kind: 'folder', title, ...(originalTitle ? { originalTitle } : {}), categoryKey,
    toolbarState: computeToolbarState(children), ...(isPurposeSubfolder ? { isPurposeSubfolder: true } : {}), action, children,
  };
}

const toProposalBookmark = (item: ReorgCandidateBookmark, categoryKey: string | null, action: 'keep' | 'move'): ReorgProposalBookmark => ({
  kind: 'bookmark', bookmarkId: item.bookmarkId, title: item.title, url: item.url, categoryKey,
  toolbarPromoted: item.sourceRoot === 'bookmarks-bar', sourceRoot: item.sourceRoot, action,
  ...(item.originToolbarRoot === true ? {
    originToolbarRoot: true, ...(item.rootIndex !== undefined ? { rootIndex: item.rootIndex } : {}),
    ...(item.lastFolderIndex !== undefined ? { lastFolderIndex: item.lastFolderIndex } : {}),
    ...(item.hasFollowingFolder !== undefined ? { hasFollowingFolder: item.hasFollowingFolder } : {}),
    ...(item.isAfterLastFolder !== undefined ? { isAfterLastFolder: item.isAfterLastFolder } : {}),
  } : {}),
});
const isDurableBookmarkLabel = (label: string, domains: string[] = []): boolean =>
  !isJunkSubgroupLabel(label) && (inferSubgroupLens({ surface: 'bookmarks', label, domains }) === 'purpose' || isDurableSubcategoryLens('subcategory', label));

/** Extracts a role/purpose cue (`Docs`, `Guides`, `Billing`, etc.) from a bookmark's title or path. */
export function extractPurposeCue(item: ReorgCandidateBookmark): string | null {
  let pathText = '';
  try { pathText = new URL(item.url).pathname; } catch { pathText = ''; }
  const hay = `${item.title} ${pathText}`.replace(/[_/-]+/g, ' ');
  for (const [re, label] of PURPOSE_CUES) if (re.test(hay)) return label;
  return null;
}

function extractDomainLabels(rawUrl: string): { stem: string | null; subdomain: string | null } {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (!host || host === 'localhost' || /^\d+(?:\.\d+){3}$/.test(host)) return { stem: null, subdomain: null };
    const labels = host.split('.').filter(Boolean);
    const prev = labels[labels.length - 2];
    const stemIdx = labels.length >= 3 && prev && prev.length <= 3 ? labels.length - 3 : labels.length - 2;
    const rawStem = labels[stemIdx];
    const stem = rawStem && rawStem.length >= 2 ? rawStem.charAt(0).toUpperCase() + rawStem.slice(1) : null;
    const rawSub = stemIdx > 0 ? labels[0] : undefined;
    const subdomain = rawSub && rawSub.length >= 2 && rawSub !== 'www' ? rawSub.charAt(0).toUpperCase() + rawSub.slice(1) : null;
    return { stem, subdomain };
  } catch { return { stem: null, subdomain: null }; }
}

/** Extracts a durable Depth-2 subcategory or purpose label for a bookmark inside a Category. */
export function extractSubcategoryLabel(item: ReorgCandidateBookmark, categoryLabel: string): string | null {
  const catLower = normLabel(categoryLabel);
  for (let i = item.folderPath.length - 1; i >= 0; i -= 1) {
    const seg = item.folderPath[i]?.trim();
    if (seg && seg.length >= 2 && !LOOSE_FOLDER_RE.test(seg) && normLabel(seg) !== catLower && isDurableBookmarkLabel(seg)) return seg;
  }
  const { stem } = extractDomainLabels(item.url);
  if (stem && normLabel(stem) !== catLower && isDurableBookmarkLabel(stem)) return stem;
  const cue = extractPurposeCue(item);
  return cue && normLabel(cue) !== catLower && isDurableBookmarkLabel(cue) ? cue : null;
}

/** Extracts a durable Depth-3 label distinct from both the Category and Depth-2 parent labels. */
export function extractDepth3Label(item: ReorgCandidateBookmark, categoryLabel: string, depth2Label: string): string | null {
  const skip = new Set([normLabel(categoryLabel), normLabel(depth2Label)]);
  const ok = (lbl: string | null): lbl is string => Boolean(lbl && !skip.has(normLabel(lbl)) && isDurableBookmarkLabel(lbl));
  for (let i = item.folderPath.length - 1; i >= 0; i -= 1) {
    const seg = item.folderPath[i]?.trim() ?? '';
    if (seg.length >= 2 && !LOOSE_FOLDER_RE.test(seg) && ok(seg)) return seg;
  }
  const cue = extractPurposeCue(item);
  if (ok(cue)) return cue;
  const { stem, subdomain } = extractDomainLabels(item.url);
  return ok(subdomain) ? subdomain : ok(stem) ? stem : null;
}

/** Clusters bookmarks by extracted label, enforcing `minItems` and routing smaller/junk clusters to stragglers. */
export function clusterItemsByLabel(
  items: readonly ReorgCandidateBookmark[], extract: (item: ReorgCandidateBookmark) => string | null, minItems: number,
): { clusters: Array<{ label: string; items: ReorgCandidateBookmark[] }>; stragglers: ReorgCandidateBookmark[] } {
  const byKey = new Map<string, { label: string; items: ReorgCandidateBookmark[] }>();
  const stragglers: ReorgCandidateBookmark[] = [];
  for (const item of items) {
    const label = extract(item);
    if (!label || !isDurableBookmarkLabel(label)) { stragglers.push(item); continue; }
    const entry = byKey.get(normLabel(label)) ?? { label, items: [] };
    entry.items.push(item); byKey.set(normLabel(label), entry);
  }
  const clusters: Array<{ label: string; items: ReorgCandidateBookmark[] }> = [];
  for (const entry of [...byKey.values()].sort((a, b) => a.label.localeCompare(b.label))) {
    if (entry.items.length >= minItems) clusters.push(entry); else stragglers.push(...entry.items);
  }
  return { clusters, stragglers };
}

function stemToken(raw: string): string {
  const w = raw.toLowerCase();
  if (!/^[a-z]+$/.test(w) || w.length <= 3 || w.endsWith('ss') || w.endsWith('us') || w.endsWith('is') || w.endsWith('ics')) return w;
  if (w.length >= 5 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length >= 5 && /(?:ches|shes|xes|zes)$/.test(w)) return w.slice(0, -2);
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

const formatTitleCase = (raw: string): string => raw.trim().split(/\s+/).filter(Boolean).map((w) =>
  w.length <= 4 && /^[A-Z0-9]+$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');

const tokenizeText = (raw: string): string[] => raw.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter((tok) => {
  const low = tok.toLowerCase();
  return tok.length >= 2 && !/^\d+$/.test(low) && !/^[0-9a-f]{8,}$/i.test(low) && !TOKEN_STOPWORDS.has(low);
});

function extractItemSignals(item: ReorgCandidateBookmark): ItemSignals {
  let host = ''; let pathText = '';
  try { const p = new URL(item.url); host = p.hostname.toLowerCase().replace(/^www\./, ''); pathText = decodeURIComponent(p.pathname); } catch { /* ignore */ }
  const isGeneric = !host || host === 'localhost' || /^\d+(?:\.\d+){3}$/.test(host) || BROAD_HUB_HOST_RE.test(host);
  const domainStem = isGeneric ? '' : (extractDomainLabels(item.url).stem ?? '');
  const folderCues = item.folderPath.map((s) => s.trim()).filter((s) => s.length >= 2 && !LOOSE_FOLDER_RE.test(s));
  const purposeCue = extractPurposeCue(item);
  const titleTokens = tokenizeText(item.title); const pathTokens = tokenizeText(pathText);
  const allStems = new Set<string>();
  for (const tok of [...titleTokens, ...pathTokens]) allStems.add(stemToken(tok));
  for (const cue of folderCues) for (const tok of tokenizeText(cue)) allStems.add(stemToken(tok));
  if (domainStem) allStems.add(stemToken(domainStem));
  if (purposeCue) allStems.add(stemToken(purposeCue));
  return { host: isGeneric ? '' : host, domainStem, folderCues, purposeCue, titleTokens, pathTokens, allStems };
}

const candidateFromLeaf = (leaf: ReorgProposalBookmark, path: string[], keepersById?: ReadonlyMap<string, ReorgCandidateBookmark>): ReorgCandidateBookmark =>
  keepersById?.get(leaf.bookmarkId) ?? { bookmarkId: leaf.bookmarkId, title: leaf.title, url: leaf.url, sourceRoot: leaf.sourceRoot, folderPath: path, inNamedFolder: path.length > 0 };

function buildSubfolderProfile(
  folder: ReorgProposalFolder, signalsById: ReadonlyMap<string, ItemSignals>, parentPath: string[], keepersById?: ReadonlyMap<string, ReorgCandidateBookmark>,
): SubfolderProfile {
  const titleStems = new Set(tokenizeText(folder.title).map(stemToken));
  const nonGenericHosts = new Set<string>(); const folderCues = new Set<string>(); const stemCounts = new Map<string, number>();
  const leaves = collectProposalLeaves(folder.children);
  for (const leaf of leaves) {
    const sig = signalsById.get(leaf.bookmarkId) ?? extractItemSignals(candidateFromLeaf(leaf, [...parentPath, folder.title], keepersById));
    if (sig.host) nonGenericHosts.add(sig.host);
    for (const cue of sig.folderCues) folderCues.add(normLabel(cue));
    for (const stem of sig.allStems) stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1);
  }
  const minDom = Math.max(2, Math.ceil(leaves.length * 0.35));
  return { titleNorm: normLabel(folder.title), titleStems, nonGenericHosts, folderCues, dominantStems: new Set(Array.from(stemCounts.entries()).filter(([, c]) => c >= minDom).map(([s]) => s)) };
}

function scoreAffinity(sig: ItemSignals, profile: SubfolderProfile): number {
  let score = sig.host && profile.nonGenericHosts.has(sig.host) ? 4 : 0;
  for (const cue of sig.folderCues) { const low = normLabel(cue); if (low === profile.titleNorm || profile.folderCues.has(low)) { score += 3.5; break; } }
  if (sig.purposeCue && normLabel(sig.purposeCue) === profile.titleNorm) score += 3;
  for (const stem of sig.allStems) score += profile.titleStems.has(stem) ? 3 : profile.dominantStems.has(stem) ? 1.5 : 0;
  return score;
}

function foldLooseIntoSiblings(
  loose: ReorgProposalBookmark[], subfolders: ReorgProposalFolder[], signalsById: ReadonlyMap<string, ItemSignals>,
  parentPath: string[], keepersById?: ReadonlyMap<string, ReorgCandidateBookmark>, maxTargetSize?: number,
): ReorgProposalBookmark[] {
  if (subfolders.length === 0 || loose.length === 0) return loose;
  const profiles = subfolders.map((f) => buildSubfolderProfile(f, signalsById, parentPath, keepersById));
  const remaining: ReorgProposalBookmark[] = [];
  for (const bm of loose) {
    const sig = signalsById.get(bm.bookmarkId) ?? extractItemSignals(candidateFromLeaf(bm, parentPath, keepersById));
    let bestIdx = -1; let bestScore = 0;
    for (let i = 0; i < subfolders.length; i += 1) {
      if (maxTargetSize !== undefined && collectProposalLeaves(subfolders[i]!.children).length >= maxTargetSize) continue;
      const sc = scoreAffinity(sig, profiles[i]!);
      if (sc > bestScore) { bestScore = sc; bestIdx = i; }
    }
    if (bestIdx >= 0 && bestScore >= 3) subfolders[bestIdx]!.children.push(bm); else remaining.push(bm);
  }
  return remaining;
}

function collectKeywordCandidates(remaining: readonly ReorgProposalBookmark[], signalsById: ReadonlyMap<string, ItemSignals>) {
  const buckets = new Map<string, { key: string; weight: number; indices: number[]; surfaces: Map<string, number> }>();
  const add = (key: string, surface: string, weight: number, idx: number, seen: Set<string>) => {
    if (seen.has(key)) return;
    seen.add(key);
    let b = buckets.get(key);
    if (!b) { b = { key, weight, indices: [], surfaces: new Map() }; buckets.set(key, b); }
    b.weight = Math.max(b.weight, weight); b.indices.push(idx); b.surfaces.set(surface, (b.surfaces.get(surface) ?? 0) + 1);
  };
  remaining.forEach((bm, idx) => {
    const sig = signalsById.get(bm.bookmarkId); if (!sig) return;
    const seen = new Set<string>();
    for (let k = 0; k + 1 < sig.titleTokens.length; k += 1) {
      const a = sig.titleTokens[k]!; const b = sig.titleTokens[k + 1]!;
      const sa = stemToken(a); const sb = stemToken(b);
      if (sa !== sb) add(`bi:${sa} ${sb}`, `${a} ${b}`, 1.35, idx, seen);
    }
    for (const cue of sig.folderCues) add(`u:${stemToken(cue)}`, cue, 1.25, idx, seen);
    for (const tok of sig.titleTokens) add(`u:${stemToken(tok)}`, tok, 1.2, idx, seen);
    if (sig.purposeCue) add(`u:${stemToken(sig.purposeCue)}`, sig.purposeCue, 1.15, idx, seen);
    if (sig.domainStem) add(`u:${stemToken(sig.domainStem)}`, sig.domainStem, 1.15, idx, seen);
    for (const tok of sig.pathTokens) add(`u:${stemToken(tok)}`, tok, 1.0, idx, seen);
  });
  return Array.from(buckets.values());
}

function carveCoherentClusters(
  items: readonly ReorgProposalBookmark[], signalsById: ReadonlyMap<string, ItemSignals>,
  minItems: number, softMax: number, stopAtThreshold: number, forbiddenLabels: Set<string>,
): { clusters: Array<{ label: string; items: ReorgCandidateBookmark[] | ReorgProposalBookmark[] }>; stragglers: ReorgProposalBookmark[] } {
  let remaining = [...items];
  const clusters: Array<{ label: string; items: ReorgProposalBookmark[] }> = [];
  while (remaining.length > stopAtThreshold && remaining.length >= minItems) {
    let best: { label: string; indices: Set<number>; score: number } | null = null;
    for (const cand of collectKeywordCandidates(remaining, signalsById)) {
      if (cand.indices.length < minItems) continue;
      const topSurface = [...cand.surfaces.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
      const label = formatTitleCase(topSurface);
      if (!label || forbiddenLabels.has(normLabel(label)) || !isDurableBookmarkLabel(label)) continue;
      const count = cand.indices.length;
      const score = (count <= softMax ? count : Math.max(minItems, softMax - (count - softMax) * 0.25)) * cand.weight;
      if (!best || score > best.score || (score === best.score && label.localeCompare(best.label) < 0)) best = { label, indices: new Set(cand.indices), score };
    }
    if (!best) break;
    const picked: ReorgProposalBookmark[] = []; const nextRemaining: ReorgProposalBookmark[] = [];
    remaining.forEach((item, idx) => (best!.indices.has(idx) ? picked.push(item) : nextRemaining.push(item)));
    clusters.push({ label: best.label, items: picked }); forbiddenLabels.add(normLabel(best.label)); remaining = nextRemaining;
  }
  return { clusters, stragglers: remaining };
}

function qualifySplitTitle(parentTitle: string, subLabel: string, usedTitles: Set<string>): string {
  const isPureCue = PURPOSE_CUES.some(([, cue]) => normLabel(cue) === normLabel(subLabel));
  if ((isPureCue || usedTitles.has(normLabel(subLabel))) && !normLabel(subLabel).includes(normLabel(parentTitle))) {
    const combined = `${parentTitle} ${subLabel}`;
    if (!usedTitles.has(normLabel(combined)) && isDurableBookmarkLabel(combined)) return combined;
  }
  return subLabel;
}

function splitOversizedSubfolder(
  folder: ReorgProposalFolder, categoryTitle: string, categoryKey: string | null, maxDepth: DepthLevel,
  minItems: number, softMax: number, signalsById: ReadonlyMap<string, ItemSignals>, existingTitles: ReadonlySet<string>,
  keepersById?: ReadonlyMap<string, ReorgCandidateBookmark>, usedSiblingTitles: Set<string> = new Set(),
): { folders: ReorgProposalFolder[]; rootStragglers: ReorgProposalBookmark[] } {
  const direct = folder.children.filter((c): c is ReorgProposalBookmark => c.kind === 'bookmark');
  const existingD3 = folder.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder');
  const allItems = collectProposalLeaves(folder.children);
  if (allItems.length <= softMax || allItems.length < minItems * 2) return { folders: [folder], rootStragglers: [] };
  if (existingD3.length === 0 && isUniformSingleTopicCluster(allItems)) return { folders: [folder], rootStragglers: [] };

  if (maxDepth === 3) {
    const d3Subs = existingD3.map((c) => ({ ...c, children: [...c.children] }));
    const afterFold = foldLooseIntoSiblings(direct, d3Subs, signalsById, [categoryTitle, folder.title], keepersById);
    const forbidden = new Set([normLabel(categoryTitle), normLabel(folder.title), ...d3Subs.map((s) => normLabel(s.title))]);
    const carved = carveCoherentClusters(afterFold, signalsById, minItems, softMax, d3Subs.length > 0 ? softMax : 0, forbidden);
    if (d3Subs.length === 0 && carved.clusters.length === 0) return { folders: [folder], rootStragglers: [] };
    for (const c of carved.clusters) d3Subs.push(makeProposalFolder(c.label, categoryKey, existingTitles.has(normLabel(c.label)) ? 'keep' : 'create', c.items as ReorgProposalBookmark[], true));
    const refinedD3: ReorgProposalFolder[] = []; const extraDirect = [...carved.stragglers]; const usedD3 = new Set(d3Subs.map((x) => normLabel(x.title)));
    for (const sub of d3Subs) {
      const res = splitOversizedSubfolder(sub, folder.title, categoryKey, 2, minItems, softMax, signalsById, existingTitles, keepersById, usedD3);
      refinedD3.push(...res.folders); extraDirect.push(...res.rootStragglers);
    }
    return { folders: [makeProposalFolder(folder.title, categoryKey, folder.action, [...mergeSiblingFolders(refinedD3), ...extraDirect], folder.isPurposeSubfolder, folder.originalTitle)], rootStragglers: [] };
  }

  const carved = carveCoherentClusters(allItems, signalsById, minItems, softMax, 0, new Set([normLabel(categoryTitle), normLabel(folder.title)]));
  if (carved.clusters.length < 2) return { folders: [folder], rootStragglers: [] };
  const siblings = carved.clusters.map((c) => {
    const title = qualifySplitTitle(folder.title, c.label, usedSiblingTitles);
    usedSiblingTitles.add(normLabel(title));
    return makeProposalFolder(title, categoryKey, existingTitles.has(normLabel(title)) ? 'keep' : 'create', c.items as ReorgProposalBookmark[], true);
  });
  return { folders: siblings, rootStragglers: foldLooseIntoSiblings(carved.stragglers, siblings, signalsById, [categoryTitle], keepersById, softMax) };
}

function mergeSiblingFolders(folders: ReorgProposalFolder[]): ReorgProposalFolder[] {
  const byTitle = new Map<string, ReorgProposalFolder>();
  for (const f of folders) {
    const key = normLabel(f.title); const prev = byTitle.get(key);
    if (!prev) { byTitle.set(key, f); continue; }
    const mergedChildren = [
      ...mergeSiblingFolders([...prev.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder'), ...f.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder')]),
      ...prev.children.filter((c): c is ReorgProposalBookmark => c.kind === 'bookmark'), ...f.children.filter((c): c is ReorgProposalBookmark => c.kind === 'bookmark'),
    ];
    byTitle.set(key, makeProposalFolder(prev.title, prev.categoryKey ?? f.categoryKey, prev.action === 'keep' ? 'keep' : f.action, mergedChildren, prev.isPurposeSubfolder || f.isPurposeSubfolder, prev.originalTitle ?? f.originalTitle));
  }
  return Array.from(byTitle.values());
}

function refreshFolderActions(folder: ReorgProposalFolder, path: string[], categoryKey: string | null, keepersById?: ReadonlyMap<string, ReorgCandidateBookmark>): ReorgProposalFolder {
  const nextPath = [...path, folder.title];
  const children = folder.children.map((child) => {
    if (child.kind === 'folder') return refreshFolderActions(child, nextPath, categoryKey, keepersById);
    const orig = keepersById?.get(child.bookmarkId);
    return { ...child, categoryKey, action: orig ? (pathsEqual(orig.folderPath, nextPath) ? 'keep' : 'move') : child.action };
  });
  return makeProposalFolder(folder.title, categoryKey, folder.action, children, folder.isPurposeSubfolder, folder.originalTitle);
}

function applyCategoryPressure(
  catFolder: ReorgProposalFolder, maxDepth: DepthLevel, minItems: number, softMax: number,
  existingTitles: ReadonlySet<string>, keepersById?: ReadonlyMap<string, ReorgCandidateBookmark>,
): ReorgProposalFolder {
  const signalsById = new Map<string, ItemSignals>();
  const indexSignals = (nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>, path: string[]) => {
    for (const n of nodes) if (n.kind === 'folder') indexSignals(n.children, [...path, n.title]);
    else signalsById.set(n.bookmarkId, extractItemSignals(candidateFromLeaf(n, path, keepersById)));
  };
  indexSignals(catFolder.children, [catFolder.title]);

  let subs = catFolder.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder').map((f) => ({ ...f, children: [...f.children] }));
  let loose = catFolder.children.filter((c): c is ReorgProposalBookmark => c.kind === 'bookmark');
  const carveLoose = (cap?: number) => {
    loose = foldLooseIntoSiblings(loose, subs, signalsById, [catFolder.title], keepersById, cap);
    if (loose.length <= softMax) return;
    const carved = carveCoherentClusters(loose, signalsById, minItems, softMax, softMax, new Set([normLabel(catFolder.title), ...subs.map((s) => normLabel(s.title))]));
    for (const c of carved.clusters) subs.push(makeProposalFolder(c.label, catFolder.categoryKey, existingTitles.has(normLabel(c.label)) ? 'keep' : 'create', c.items as ReorgProposalBookmark[], true));
    loose = carved.stragglers;
  };
  if (loose.length > softMax) carveLoose();

  const usedTitles = new Set(subs.map((s) => normLabel(s.title)));
  const splitSubs: ReorgProposalFolder[] = [];
  for (const sub of subs) {
    const res = splitOversizedSubfolder(sub, catFolder.title, catFolder.categoryKey, maxDepth, minItems, softMax, signalsById, existingTitles, keepersById, usedTitles);
    splitSubs.push(...res.folders); loose.push(...res.rootStragglers);
  }
  subs = mergeSiblingFolders(splitSubs);
  if (loose.length > softMax) carveLoose(softMax);

  return refreshFolderActions(makeProposalFolder(catFolder.title, catFolder.categoryKey, catFolder.action, [...subs, ...loose], catFolder.isPurposeSubfolder, catFolder.originalTitle), [], catFolder.categoryKey, keepersById);
}

/** Applies paired `minSubgroupItems` + `softMaxSubgroupItems` pressure to an existing proposal tree. */
export function applySoftMaxReorgPressure(folders: readonly ReorgProposalFolder[], options: SoftMaxReorgPressureOptions): ReorgProposalFolder[] {
  const maxDepth = clampMaxDepth(options.maxDepth ?? options.scope?.maxDepth, 'bookmarks');
  if (options.mode === 'category' || maxDepth < 2) return [...folders];
  if (options.mode === 'category_purpose' && options.scope && !options.scope.purposeSubfolders) return [...folders];
  if (options.mode === 'existing' && options.scope && !options.scope.renameExisting) return [...folders];
  const { minSubgroupItems, softMaxSubgroupItems } = normalizeSubgroupBounds(options.minSubgroupItems ?? options.scope?.minSubgroupItems, options.softMaxSubgroupItems ?? options.scope?.softMaxSubgroupItems);
  const existingTitles = new Set(Array.from(options.existingTitles ?? [], normLabel));
  return folders.map((folder) => applyCategoryPressure(folder, maxDepth, minSubgroupItems, softMaxSubgroupItems, existingTitles, options.keepersById));
}

function insertDraft(roots: Map<string, FolderDraft>, path: string[], bm: ReorgProposalBookmark, categoryKey: string | null, action: 'keep' | 'create') {
  let cursor = roots;
  for (let i = 0; i < path.length; i += 1) {
    const title = path[i]; if (!title) continue;
    let node = cursor.get(normLabel(title));
    if (!node) { node = { title, categoryKey: i === 0 ? categoryKey : null, action, sub: new Map(), items: [] }; cursor.set(normLabel(title), node); }
    if (i === path.length - 1) node.items.push(bm);
    cursor = node.sub;
  }
}

const finalizeDraft = (d: FolderDraft): ReorgProposalFolder => makeProposalFolder(d.title, d.categoryKey, d.action, [...Array.from(d.sub.values(), finalizeDraft), ...d.items]);

function buildExistingModeFolders(
  keepers: readonly ReorgCandidateBookmark[], scope: BookmarkReorgScopeOptions, enabledCats: readonly CategoryEntry[], rules: readonly DomainRule[], maxDepth: DepthLevel,
): ReorgProposalFolder[] {
  const catLabel = new Map(enabledCats.map((c) => [resolveCategoryKeyAlias(c.categoryKey), c.label]));
  const drafts = new Map<string, FolderDraft>(); const existingTitles = new Map<string, string>(); const loose: ReorgCandidateBookmark[] = [];
  for (const item of keepers) {
    if (!item.inNamedFolder || !item.folderPath[0]?.trim()) { loose.push(item); continue; }
    const top = item.folderPath[0]?.trim();
    if (top && !LOOSE_FOLDER_RE.test(top)) existingTitles.set(normLabel(top), top);
    const boundedPath = item.folderPath.slice(0, maxDepth).filter((seg, idx) => idx === 0 || !isJunkSubgroupLabel(seg));
    const finalPath = boundedPath.length > 0 ? boundedPath : [item.folderPath[0]!];
    insertDraft(drafts, finalPath, toProposalBookmark(item, null, pathsEqual(item.folderPath, finalPath) ? 'keep' : 'move'), null, 'keep');
  }
  for (const item of loose) {
    if (!scope.drainLoose) { insertDraft(drafts, item.folderPath.length > 0 ? item.folderPath.slice(0, maxDepth) : ['Unsorted'], toProposalBookmark(item, null, 'keep'), null, 'keep'); continue; }
    const catKey = matchLocalBookmarkCategory(item, enabledCats, rules);
    const label = (catKey && catLabel.get(catKey)) || 'Other';
    const target = existingTitles.get(normLabel(label)) ?? existingTitles.get(normLabel(catKey ?? '')) ?? label;
    insertDraft(drafts, [target], toProposalBookmark(item, catKey, pathsEqual(item.folderPath, [target]) ? 'keep' : 'move'), catKey, existingTitles.has(normLabel(target)) ? 'keep' : 'create');
  }
  return Array.from(drafts.values(), finalizeDraft);
}

/** Deterministic 0ms local fallback organizer for `'existing'`, `'category'`, and `'category_purpose'` modes. */
export function buildLocalReorgFolders(
  keepers: readonly ReorgCandidateBookmark[], mode: BookmarkReorgMode, scope: BookmarkReorgScopeOptions,
  categories: readonly CategoryEntry[], rules: readonly DomainRule[],
  options?: { maxDepth?: DepthLevel; minSubgroupItems?: number; softMaxSubgroupItems?: number },
): ReorgProposalFolder[] {
  if (keepers.length === 0) return [];
  const maxDepth = clampMaxDepth(options?.maxDepth ?? scope.maxDepth, 'bookmarks');
  const { minSubgroupItems, softMaxSubgroupItems } = normalizeSubgroupBounds(options?.minSubgroupItems ?? scope.minSubgroupItems, options?.softMaxSubgroupItems ?? scope.softMaxSubgroupItems);
  const enabledCats = filterCategoriesByScope([...categories], 'bookmarks');
  if (mode === 'existing') return buildExistingModeFolders(keepers, scope, enabledCats, rules, maxDepth);

  const catLabel = new Map(enabledCats.map((c) => [resolveCategoryKeyAlias(c.categoryKey), c.label]));
  const existingSet = new Set(keepers.flatMap((k) => k.folderPath.map(normLabel)));
  const buckets = new Map<string, { title: string; categoryKey: string | null; items: ReorgCandidateBookmark[] }>();
  const order = [...enabledCats.map((c) => c.label), 'Other'];
  const allowPurpose = mode === 'category_purpose' && scope.purposeSubfolders && maxDepth >= 2;
  for (const item of keepers) {
    const matched = matchLocalBookmarkCategory(item, enabledCats, rules);
    const validKey = matched && catLabel.has(matched) ? matched : null;
    const title = validKey ? (catLabel.get(validKey) ?? 'Other') : 'Other';
    const bucket = buckets.get(title) ?? { title, categoryKey: validKey, items: [] };
    bucket.items.push(item); buckets.set(title, bucket);
  }

  const rawFolders = [...buckets.values()].sort((a, b) => order.indexOf(a.title) - order.indexOf(b.title)).map((bucket) => {
    const folderAction = existingSet.has(normLabel(bucket.title)) ? 'keep' : 'create';
    const leaf = (it: ReorgCandidateBookmark, path: string[]) => toProposalBookmark(it, bucket.categoryKey, pathsEqual(it.folderPath, path) ? 'keep' : 'move');
    if (!allowPurpose) return makeProposalFolder(bucket.title, bucket.categoryKey, folderAction, bucket.items.map((it) => leaf(it, [bucket.title])));
    const primary = clusterItemsByLabel(bucket.items, (it) => extractSubcategoryLabel(it, bucket.title), minSubgroupItems);
    const cueFallback = clusterItemsByLabel(primary.stragglers, (it) => extractPurposeCue(it), minSubgroupItems);
    const depth2Clusters = [...primary.clusters, ...cueFallback.clusters].sort((a, b) => a.label.localeCompare(b.label));
    const direct = cueFallback.stragglers.map((it) => leaf(it, [bucket.title]));
    const subfolders: ReorgProposalFolder[] = depth2Clusters.map((d2) => {
      const d2Path = [bucket.title, d2.label];
      const d2Action = existingSet.has(normLabel(d2.label)) ? 'keep' : 'create';
      if (maxDepth === 3 && d2.items.length >= minSubgroupItems * 2) {
        const d3 = clusterItemsByLabel(d2.items, (it) => extractDepth3Label(it, bucket.title, d2.label), minSubgroupItems);
        if (d3.clusters.length > 0) {
          const d3Folders = d3.clusters.map((sub) => makeProposalFolder(sub.label, bucket.categoryKey, existingSet.has(normLabel(sub.label)) ? 'keep' : 'create', sub.items.map((it) => leaf(it, [...d2Path, sub.label])), true));
          return makeProposalFolder(d2.label, bucket.categoryKey, d2Action, [...d3Folders, ...d3.stragglers.map((it) => leaf(it, d2Path))], true);
        }
      }
      return makeProposalFolder(d2.label, bucket.categoryKey, d2Action, d2.items.map((it) => leaf(it, d2Path)), true);
    });
    return makeProposalFolder(bucket.title, bucket.categoryKey, folderAction, [...subfolders, ...direct]);
  });
  return applySoftMaxReorgPressure(rawFolders, { mode, scope, maxDepth, minSubgroupItems, softMaxSubgroupItems, keepersById: new Map(keepers.map((k) => [k.bookmarkId, k])), existingTitles: existingSet });
}

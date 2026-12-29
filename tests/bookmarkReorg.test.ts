import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ReorgCandidateBookmark,
  buildReorgPromptText,
  buildReorgSystemInstruction,
  buildTweakPromptText,
  detectDuplicateBookmarks,
  normalizeUrlForDedupe,
  redactBookmarkForPrompt,
  validateAndMaterializeFolders,
} from '../src/ai/bookmarkReorgSchema';
import { listChromeBookmarkRootsExcludingSaved } from '../src/bookmarks/bookmarkTree';
import {
  BOOKMARK_BACKUPS_MAX,
  BOOKMARK_BACKUPS_ROOT_NAME,
  BOOKMARK_REORG_PURPOSE_MIN,
  BOOKMARK_SAVED_ROOT_NAME,
  DEFAULT_CATEGORIES,
  STORAGE_KEYS,
} from '../src/config/constants';
import { acceptBookmarkReorganization, createRollingBookmarkBackup } from '../src/grouping/bookmarkReorgExecutor';
import { previewBookmarkReorganization, tweakBookmarkReorganization } from '../src/grouping/bookmarkReorgPlanner';
import { undoLastAction } from '../src/grouping/undoReopen';
import {
  type BookmarkReorgScopeOptions,
  DEFAULT_REORG_SCOPE,
  type ReorgProposalFolder,
} from '../src/models/types';
import { peekUndoStack } from '../src/storage/localStore';

type BNode = chrome.bookmarks.BookmarkTreeNode;

function createMemoryArea() {
  const store = new Map<string, unknown>();
  return {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (keys == null) return Object.fromEntries([...store.entries()].map(([k, v]) => [k, structuredClone(v)]));
      const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys);
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
        else if (keys && typeof keys === 'object' && !Array.isArray(keys) && k in keys) out[k] = keys[k];
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    }),
    getBytesInUse: vi.fn(async () => JSON.stringify(Object.fromEntries(store)).length),
  };
}

function createBookmarksApi(initialRoots?: BNode[]) {
  const nodes = new Map<string, BNode>();
  let nextId = 500;
  let clock = 1_700_000_000_000;
  const reindexChildren = (parent: BNode) => {
    parent.children?.forEach((c, idx) => { c.parentId = parent.id; c.index = idx; });
  };
  const indexTree = (node: BNode) => {
    nodes.set(node.id, node);
    if (node.children) { reindexChildren(node); node.children.forEach(indexTree); }
  };
  const clone = (node: BNode): BNode => ({ ...node, children: node.children ? node.children.map(clone) : undefined });
  const detach = (node: BNode) => {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent?.children) { parent.children = parent.children.filter((c) => c.id !== node.id); reindexChildren(parent); }
  };
  const deleteSubtree = (node: BNode) => {
    for (const child of [...(node.children ?? [])]) deleteSubtree(child);
    nodes.delete(node.id);
  };
  indexTree({
    id: '0', title: '', syncing: false,
    children: initialRoots ?? [
      { id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', children: [], syncing: false },
      { id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other', children: [], syncing: false },
      { id: '3', parentId: '0', title: 'Mobile Bookmarks', folderType: 'mobile', children: [], syncing: false },
    ],
  });
  return {
    getTree: vi.fn(async () => [clone(nodes.get('0')!)]),
    getChildren: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      return (node.children ?? []).map(clone);
    }),
    get: vi.fn(async (idOrIds: string | string[]) => (Array.isArray(idOrIds) ? idOrIds : [idOrIds]).map((id) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      return clone(node);
    })),
    create: vi.fn(async (d: chrome.bookmarks.CreateDetails) => {
      const parentId = d.parentId ?? '2';
      const parent = nodes.get(parentId);
      if (!parent || parent.url !== undefined) throw new Error(`Invalid parent ${parentId}`);
      const kids = (parent.children ??= []);
      const idx = typeof d.index === 'number' ? Math.min(Math.max(0, d.index), kids.length) : kids.length;
      const created: BNode = {
        id: String(++nextId), parentId, index: idx, title: d.title ?? '', url: d.url,
        dateAdded: ++clock, syncing: false, ...(d.url === undefined ? { children: [] } : {}),
      };
      kids.splice(idx, 0, created); reindexChildren(parent); nodes.set(created.id, created);
      return clone(created);
    }),
    move: vi.fn(async (id: string, dest: { parentId?: string; index?: number }) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      const targetParentId = dest.parentId ?? node.parentId ?? '2';
      const targetParent = nodes.get(targetParentId);
      if (!targetParent || targetParent.url !== undefined) throw new Error(`Invalid target parent ${targetParentId}`);
      detach(node);
      const kids = (targetParent.children ??= []);
      const idx = typeof dest.index === 'number' ? Math.min(Math.max(0, dest.index), kids.length) : kids.length;
      kids.splice(idx, 0, node); reindexChildren(targetParent);
      return clone(node);
    }),
    update: vi.fn(async (id: string, changes: { title?: string; url?: string }) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      if (changes.title !== undefined) node.title = changes.title;
      if (changes.url !== undefined) node.url = changes.url;
      return clone(node);
    }),
    remove: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      detach(node); nodes.delete(id);
    }),
    removeTree: vi.fn(async (id: string) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      detach(node); deleteSubtree(node);
    }),
  };
}

function setupChrome(initialRoots?: BNode[]) {
  const bookmarks = createBookmarksApi(initialRoots);
  const [local, session, sync] = [createMemoryArea(), createMemoryArea(), createMemoryArea()];
  vi.stubGlobal('chrome', {
    bookmarks,
    storage: { local, session, sync },
    alarms: { create: vi.fn() },
  });
  return { bookmarks, local, session };
}

const makeCandidate = (id: string, url: string, over: Partial<ReorgCandidateBookmark> = {}): ReorgCandidateBookmark => ({
  bookmarkId: id, title: `Title ${id}`, url, sourceRoot: 'other', folderPath: [], inNamedFolder: false, ...over,
});

const geminiOkFetch = (folders: unknown[]): typeof fetch =>
  vi.fn(async () => new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ folders }) }] } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;

const collectProposalIds = (nodes: ReadonlyArray<ReorgProposalFolder | { kind: 'bookmark'; bookmarkId: string }>): string[] => {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.kind === 'bookmark') out.push(n.bookmarkId);
    else out.push(...collectProposalIds(n.children));
  }
  return out;
};

const collectUrlsUnder = (node: BNode, out: string[] = []): string[] => {
  if (node.url) out.push(node.url);
  for (const c of node.children ?? []) collectUrlsUnder(c, out);
  return out;
};

const bm = (id: string, parentId: string, title: string, url: string): BNode => ({ id, parentId, title, url, syncing: false });

function buildSampleChromeRoots(): BNode[] {
  return [
    { id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', syncing: false,
      children: [bm('b-bar', '1', 'Bar Only', 'https://linear.app/bar')] },
    { id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other', syncing: false,
      children: [
        { id: 'f-saved', parentId: '2', title: BOOKMARK_SAVED_ROOT_NAME, syncing: false,
          children: [bm('b-saved', 'f-saved', 'Saved Tab', 'https://saved.example/1')] },
        { id: 'f-backups', parentId: '2', title: BOOKMARK_BACKUPS_ROOT_NAME, syncing: false,
          children: [bm('b-bak', 'f-backups', 'Old Backup', 'https://bak.example/1')] },
        { id: 'f-dev', parentId: '2', title: 'Dev', syncing: false,
          children: [
            bm('b-gh1', 'f-dev', 'Repo Secret alice@example.com', 'https://github.com/org/repo?id=1'),
            bm('b-gh2', 'f-dev', 'Repo Duplicate', 'https://www.github.com/org/repo/?id=1&utm_source=x#top'),
          ] },
        bm('b-loose-news', '2', 'MDN Guide', 'https://developer.mozilla.org/en-US/docs/Web?token=supersecret99'),
        bm('b-js', '2', 'Runlet', 'javascript:void(0)'),
      ] },
    { id: '3', parentId: '0', title: 'Mobile Bookmarks', folderType: 'mobile', syncing: false,
      children: [bm('b-mob', '3', 'Mobile Only', 'https://mobile.example/1')] },
  ];
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Bookmark Reorg Schema & Guardrails', () => {
  it('normalizes URLs for dedupe while preserving distinct paths and meaningful params', () => {
    const a = normalizeUrlForDedupe('https://www.Example.com/docs/?utm_source=nl&utm_campaign=fall&fbclid=1&gclid=2&mc_cid=3#sec');
    expect(a).toBe('https://example.com/docs');
    expect(normalizeUrlForDedupe('https://example.com/docs#other')).toBe('https://example.com/docs');
    expect(normalizeUrlForDedupe('https://example.com/items?id=1&utm_medium=email'))
      .not.toBe(normalizeUrlForDedupe('https://example.com/items?id=2'));
    expect(normalizeUrlForDedupe('https://example.com/a')).not.toBe(normalizeUrlForDedupe('https://example.com/b'));
  });

  it('prioritizes bookmarks-bar, then inNamedFolder, then earlier dateAdded during dedupe', () => {
    const res1 = detectDuplicateBookmarks([
      makeCandidate('other-named', 'https://example.com/a', { sourceRoot: 'other', inNamedFolder: true, dateAdded: 10 }),
      makeCandidate('bar-loose', 'https://www.example.com/a/?utm_source=mail', { sourceRoot: 'bookmarks-bar', inNamedFolder: false, dateAdded: 999 }),
      makeCandidate('other-loose', 'https://example.com/a#frag', { sourceRoot: 'other', inNamedFolder: false, dateAdded: 1 }),
    ]);
    expect(res1.keepers.map((k) => k.bookmarkId)).toEqual(['bar-loose']);
    expect(res1.duplicateIds).toEqual(['other-named', 'other-loose']);

    const res2 = detectDuplicateBookmarks([
      makeCandidate('loose-early', 'https://docs.test/p', { inNamedFolder: false, dateAdded: 5 }),
      makeCandidate('named-late', 'https://docs.test/p?fbclid=abc', { inNamedFolder: true, dateAdded: 50 }),
    ]);
    expect(res2.keepers.map((k) => k.bookmarkId)).toEqual(['named-late']);

    const res3 = detectDuplicateBookmarks([
      makeCandidate('later', 'https://docs.test/q', { inNamedFolder: true, dateAdded: 200 }),
      makeCandidate('earlier', 'https://docs.test/q/', { inNamedFolder: true, dateAdded: 100 }),
    ]);
    expect(res3.keepers.map((k) => k.bookmarkId)).toEqual(['earlier']);
  });

  it('redacts tokens, secrets, emails, and passwords before Gemini prompt dispatch', () => {
    const redacted = redactBookmarkForPrompt(makeCandidate('r1',
      'https://alice:hunter2@app.example.com/reset?token=tok_live_123&api_key=AIzaSyDummyKeyValue1234567890&page=2#access_token=abc',
      { title: 'Reset for alice@example.com with AIzaSyDummyKeyValue1234567890', folderPath: ['Mail alice@example.com'] },
    ));
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toMatch(/hunter2|tok_live_123|AIzaSyDummy|alice@example\.com|access_token=abc/);
    expect(redacted.host).toBe('app.example.com');
    expect(redacted.folder).not.toContain('alice@example.com');
  });

  it('drops hallucinated IDs, deduplicates repeated IDs, rescues omitted IDs, and enforces mode depth/casing', () => {
    const keepers = [
      makeCandidate('k1', 'https://github.com/1', { folderPath: ['Old'] }),
      makeCandidate('k2', 'https://github.com/2'),
      makeCandidate('k3', 'https://github.com/3'),
      makeCandidate('k4', 'https://docs.python.org/4'),
      makeCandidate('k5', 'https://news.ycombinator.com/5', { folderPath: ['DevOps'] }),
    ];
    const keepersById = new Map(keepers.map((k) => [k.bookmarkId, k]));

    const catFolders = validateAndMaterializeFolders({
      folders: [{ title: 'Productivity', categoryKey: 'productivity', bookmarkIds: ['k1', 'ghost-id', 'k1'],
        subfolders: [{ title: 'Nested', bookmarkIds: ['k2', 'k3'] }] }],
    }, keepersById, DEFAULT_CATEGORIES, 'category', DEFAULT_REORG_SCOPE, new Set());
    expect(catFolders.every((f) => f.children.every((c) => c.kind === 'bookmark'))).toBe(true);
    const catIds = collectProposalIds(catFolders);
    expect(new Set(catIds)).toEqual(new Set(['k1', 'k2', 'k3', 'k4', 'k5']));
    expect(catIds).toHaveLength(5);

    const cpParsed = {
      folders: [{ title: 'Productivity', categoryKey: 'productivity', bookmarkIds: [],
        subfolders: [
          { title: 'GitHub', isPurposeSubfolder: true, bookmarkIds: ['k1', 'k2', 'k3'] },
          { title: 'Tiny', isPurposeSubfolder: true, bookmarkIds: ['k4', 'k5'] },
        ] }],
    };
    expect(BOOKMARK_REORG_PURPOSE_MIN).toBe(3);
    const cpWithSub = validateAndMaterializeFolders(
      cpParsed, keepersById, DEFAULT_CATEGORIES, 'category_purpose', { ...DEFAULT_REORG_SCOPE, purposeSubfolders: true }, new Set(),
    );
    const cpSubs = cpWithSub[0]!.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder');
    expect(cpSubs.map((s) => s.title)).toEqual(['GitHub']);
    expect(collectProposalIds(cpWithSub)).toHaveLength(5);

    const cpFlat = validateAndMaterializeFolders(
      cpParsed, keepersById, DEFAULT_CATEGORIES, 'category_purpose', { ...DEFAULT_REORG_SCOPE, purposeSubfolders: false }, new Set(),
    );
    expect(cpFlat[0]!.children.every((c) => c.kind === 'bookmark')).toBe(true);

    const existingPreserved = validateAndMaterializeFolders(
      { folders: [{ title: 'devops', originalTitle: 'DevOps', bookmarkIds: ['k1', 'k2', 'k3', 'k4', 'k5'] }] },
      keepersById, DEFAULT_CATEGORIES, 'existing', { ...DEFAULT_REORG_SCOPE, renameExisting: false }, new Set(['DevOps']),
    );
    expect(existingPreserved[0]!.title).toBe('DevOps');
    expect(existingPreserved[0]!.action).toBe('keep');
  });

  it('scrubs emails, AIza keys, and JWTs from folder titles and originalTitle in prompt builders', () => {
    const email = 'alice@example.com';
    const key = 'AIzaSyDummyKeyValue1234567890';
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig12345';
    const titles = [`Ops ${email}`, `Keys ${key}`, `Auth ${jwt}`];
    const sys = buildReorgSystemInstruction('existing', DEFAULT_REORG_SCOPE, DEFAULT_CATEGORIES, titles);
    const prompt = buildReorgPromptText([], 'existing', DEFAULT_REORG_SCOPE, '', titles);
    const folders: ReorgProposalFolder[] = [{
      kind: 'folder', title: `Sub ${email} ${key}`, originalTitle: `Orig ${jwt} ${email}`,
      categoryKey: null, toolbarState: 'none', action: 'rename', children: [],
    }];
    const tweak = buildTweakPromptText(folders, [], 'existing', DEFAULT_REORG_SCOPE, 'Keep');
    for (const out of [sys, prompt, tweak]) {
      expect(out).not.toMatch(/alice@example\.com|AIzaSyDummy|eyJhbGciOiJIUzI1NiJ9/);
    }
  });
});

describe('Preview Planner & Tweak Loop', () => {
  it('previews without mutating Chrome bookmarks, excludes protected/non-http items, and redacts AI payloads', async () => {
    const { bookmarks, local } = setupChrome(buildSampleChromeRoots());
    const apiKey = 'AIzaSyTestSecretKeyForMock1234567890';
    await local.set({ [STORAGE_KEYS.local.secrets]: { geminiApiKey: apiKey } });
    const beforeTree = await bookmarks.getTree();

    const fetchMock = geminiOkFetch([
      { title: 'Productivity', categoryKey: 'productivity', bookmarkIds: ['b-gh1'] },
      { title: 'Research', categoryKey: 'research', bookmarkIds: ['b-loose-news'] },
    ]);
    const proposal = await previewBookmarkReorganization({ mode: 'category', scope: DEFAULT_REORG_SCOPE, fetchImpl: fetchMock });

    expect(proposal.engine).toBe('ai');
    expect(proposal.tweaked).toBe(false);
    expect(proposal.excludedCount).toBe(1);
    expect(proposal.removedDuplicateIds).toEqual(['b-gh2']);
    expect(collectProposalIds(proposal.rootFolders).sort()).toEqual(['b-gh1', 'b-loose-news']);
    expect(await bookmarks.getTree()).toEqual(beforeTree);
    expect(bookmarks.create).not.toHaveBeenCalled();
    expect(bookmarks.move).not.toHaveBeenCalled();
    expect(bookmarks.remove).not.toHaveBeenCalled();

    const sentBody = String((fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body ?? '');
    expect(sentBody).not.toContain(apiKey);
    expect(sentBody).not.toContain('supersecret99');
    expect(sentBody).not.toContain('alice@example.com');
  });

  it('falls back to deterministic local-rules on Gemini failure and scrubs API key', async () => {
    const { local } = setupChrome(buildSampleChromeRoots());
    const apiKey = 'AIzaSySecretLeakTestKey9876543210';
    await local.set({ [STORAGE_KEYS.local.secrets]: { geminiApiKey: apiKey } });

    const failingFetch = vi.fn(async () => new Response(
      JSON.stringify({ error: { message: `Denied key ${apiKey}` } }),
      { status: 403, headers: { 'Content-Type': 'application/json' } },
    )) as unknown as typeof fetch;

    const proposal = await previewBookmarkReorganization({ mode: 'category', scope: DEFAULT_REORG_SCOPE, fetchImpl: failingFetch });
    expect(proposal.engine).toBe('local');
    expect(proposal.modelId).toBe('local-rules');
    expect(proposal.fallbackReason).toBeTruthy();
    expect(proposal.fallbackReason).not.toContain(apiKey);
  });

  it('tweaks proposals via Gemini with guardrails and offline local flatten/rename commands', async () => {
    const { local } = setupChrome(buildSampleChromeRoots());
    const apiKey = 'AIzaSyTweakSecretKey1234567890123';
    await local.set({ [STORAGE_KEYS.local.secrets]: { geminiApiKey: apiKey } });
    const base = await previewBookmarkReorganization({
      mode: 'category_purpose', scope: DEFAULT_REORG_SCOPE,
      fetchImpl: geminiOkFetch([{ title: 'Productivity', categoryKey: 'productivity', bookmarkIds: [],
        subfolders: [{ title: 'GitHub', isPurposeSubfolder: true, bookmarkIds: ['b-gh1', 'b-loose-news'] }] }]),
    });

    const tweakFetch = geminiOkFetch([
      { title: 'Engineering', categoryKey: 'productivity', bookmarkIds: ['b-gh1', 'hallucinated-99'] },
      { title: 'Research', categoryKey: 'research', bookmarkIds: ['b-loose-news'] },
    ]);
    const aiTweaked = await tweakBookmarkReorganization(base, 'Rename Productivity to Engineering', { fetchImpl: tweakFetch });
    expect(aiTweaked.tweaked).toBe(true);
    expect(aiTweaked.engine).toBe('ai');
    expect(collectProposalIds(aiTweaked.rootFolders).sort()).toEqual(['b-gh1', 'b-loose-news']);
    const tweakBody = String((tweakFetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body ?? '');
    expect(tweakBody).toContain('Rename Productivity to Engineering');

    await local.set({ [STORAGE_KEYS.local.secrets]: {} });
    const nestedProposal = {
      ...base,
      rootFolders: [{
        kind: 'folder' as const, title: 'Productivity', categoryKey: 'productivity', toolbarState: 'none' as const, action: 'create' as const,
        children: [{
          kind: 'folder' as const, title: 'GitHub', categoryKey: 'productivity', toolbarState: 'none' as const,
          isPurposeSubfolder: true, action: 'create' as const,
          children: [{ kind: 'bookmark' as const, bookmarkId: 'b-gh1', title: 'Repo', url: 'https://github.com/org/repo?id=1',
            categoryKey: 'productivity', toolbarPromoted: false, sourceRoot: 'other' as const, action: 'move' as const }],
        }],
      }],
    };
    const flattened = await tweakBookmarkReorganization(nestedProposal, 'flatten subfolders');
    expect(flattened.tweaked).toBe(true);
    expect(flattened.rootFolders[0]!.children.every((c) => c.kind === 'bookmark')).toBe(true);

    const renamed = await tweakBookmarkReorganization(flattened, 'rename Productivity to Work');
    expect(renamed.tweaked).toBe(true);
    expect(renamed.rootFolders[0]!.title).toBe('Work');
    expect(renamed.rootFolders[0]!.action).toBe('rename');
  });
});

describe('Executor, Rolling 2-Backup Retention & Undo', () => {
  it('retains at most BOOKMARK_BACKUPS_MAX backups under Other Bookmarks / TMTO Backups and skips backup for existing mode', async () => {
    const { bookmarks } = setupChrome(buildSampleChromeRoots());
    const api = bookmarks as unknown as typeof chrome.bookmarks;
    await createRollingBookmarkBackup(api, '2', ['2'], 'run1');
    await createRollingBookmarkBackup(api, '2', ['2'], 'run2');
    await createRollingBookmarkBackup(api, '2', ['2'], 'run3');

    const backupsRoot = (await api.getChildren('2')).find((n) => n.title === BOOKMARK_BACKUPS_ROOT_NAME)!;
    const backupDirs = (await api.getChildren(backupsRoot.id)).filter((n) => n.url === undefined);
    expect(backupDirs).toHaveLength(BOOKMARK_BACKUPS_MAX);
    expect(backupDirs.some((d) => d.title.includes('(run3)'))).toBe(true);
    expect(backupDirs.some((d) => d.title.includes('(run1)'))).toBe(false);

    const existingProposal = await previewBookmarkReorganization({ mode: 'existing', scope: DEFAULT_REORG_SCOPE });
    const existingRes = await acceptBookmarkReorganization(existingProposal);
    expect(existingRes.backupFolderId).toBeUndefined();
  });

  it('moves bookmarks, dedupes only when mergeDuplicates=true, protects special nodes, and restores cleanly on undoLastAction', async () => {
    const { bookmarks } = setupChrome(buildSampleChromeRoots());
    const noDedupeScope: BookmarkReorgScopeOptions = { ...DEFAULT_REORG_SCOPE, mergeDuplicates: false };
    const noDedupeRes = await acceptBookmarkReorganization(await previewBookmarkReorganization({ mode: 'category', scope: noDedupeScope }));
    expect(noDedupeRes.removedDuplicates).toBe(0);
    expect(await bookmarks.get('b-gh2')).toHaveLength(1);
    await undoLastAction();

    const dedupeProposal = await previewBookmarkReorganization({ mode: 'category', scope: DEFAULT_REORG_SCOPE });
    const res = await acceptBookmarkReorganization(dedupeProposal);
    expect(res.backupFolderId).toBeTruthy();
    expect(res.removedDuplicates).toBe(1);
    await expect(bookmarks.get('b-gh2')).rejects.toThrow();

    const otherKids = await bookmarks.getChildren('2');
    const saved = otherKids.find((n) => n.title === BOOKMARK_SAVED_ROOT_NAME)!;
    const backups = otherKids.find((n) => n.title === BOOKMARK_BACKUPS_ROOT_NAME)!;
    expect(collectUrlsUnder(saved)).toEqual(['https://saved.example/1']);
    expect((await bookmarks.getChildren(backups.id)).filter((n) => n.url === undefined).length).toBeLessThanOrEqual(BOOKMARK_BACKUPS_MAX);
    expect((await bookmarks.get('b-js'))[0]!.url).toBe('javascript:void(0)');
    expect((await bookmarks.get('b-bar'))[0]!.parentId).toBe('1');
    expect((await bookmarks.get('b-mob'))[0]!.parentId).toBe('3');
    expect((await peekUndoStack()).at(-1)?.kind).toBe('wave5-bookmark-edit');

    const undoRes = await undoLastAction();
    expect(undoRes.skippedClosedTabs).toBe(0);
    const restoredOther = await bookmarks.getChildren('2');
    expect(restoredOther.some((n) => n.id === 'b-loose-news')).toBe(true);
    expect(restoredOther.find((n) => n.title === 'Dev')?.children?.map((c) => c.url).sort()).toEqual([
      'https://github.com/org/repo?id=1',
      'https://www.github.com/org/repo/?id=1&utm_source=x#top',
    ]);
  });

  it('skips deleting removedDuplicateIds when the keeper was deleted or changed URL before accept', async () => {
    const { bookmarks: bm1 } = setupChrome(buildSampleChromeRoots());
    const p1 = await previewBookmarkReorganization({ mode: 'category', scope: DEFAULT_REORG_SCOPE });
    expect(p1.removedDuplicateIds).toEqual(['b-gh2']);
    await bm1.remove('b-gh1');
    expect((await acceptBookmarkReorganization(p1)).removedDuplicates).toBe(0);
    expect(await bm1.get('b-gh2')).toHaveLength(1);

    const { bookmarks: bm2 } = setupChrome(buildSampleChromeRoots());
    const p2 = await previewBookmarkReorganization({ mode: 'category', scope: DEFAULT_REORG_SCOPE });
    await bm2.update('b-gh1', { url: 'https://other.example/changed' });
    expect((await acceptBookmarkReorganization(p2)).removedDuplicates).toBe(0);
    expect(await bm2.get('b-gh2')).toHaveLength(1);
  });

  it('excludes lowercase tmto backups from root listing and preserves exact TMTO Backups precedence', async () => {
    const { bookmarks } = setupChrome([
      { id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', syncing: false, children: [] },
      { id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other', syncing: false, children: [
        { id: 'f-lower', parentId: '2', title: 'tmto backups', syncing: false, children: [bm('b-lo', 'f-lower', 'Lo', 'https://lo.test')] },
        { id: 'f-exact', parentId: '2', title: BOOKMARK_BACKUPS_ROOT_NAME, syncing: false, children: [] },
        bm('b-keep', '2', 'Keep', 'https://keep.test'),
      ] },
    ]);
    const otherRoot = (await listChromeBookmarkRootsExcludingSaved()).find((r) => r.kind === 'other')!;
    expect(otherRoot.children.map((c) => c.id)).toEqual(['b-keep']);

    const { backupFolderId } = await createRollingBookmarkBackup(bookmarks as unknown as typeof chrome.bookmarks, '2', ['2'], 'prec');
    expect((await bookmarks.getChildren('f-exact')).some((n) => n.id === backupFolderId)).toBe(true);
    expect(await bookmarks.getChildren('f-lower')).toHaveLength(1);
  });
});


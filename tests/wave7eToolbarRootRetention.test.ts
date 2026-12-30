import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  renderProposalPreviewTree,
  renderReorgSheet,
  type ReorgSheetCallbacks,
  type ReorgSheetState,
} from '../entrypoints/sidepanel/reorgSheetView';
import { createDefaultTaxonomy } from '../src/config/constants';
import { acceptBookmarkReorganization } from '../src/grouping/bookmarkReorgExecutor';
import { previewBookmarkReorganization } from '../src/grouping/bookmarkReorgPlanner';
import { flipToolbarRootRetention } from '../src/grouping/toolbarRootRetention';
import { handleWave5Message } from '../src/grouping/wave5MessageHandler';
import {
  DEFAULT_REORG_SCOPE,
  type ReorgProposal,
  type ReorgProposalBookmark,
  type ReorgProposalFolder,
} from '../src/models/types';
import { pinDomainRule } from '../src/storage/domainRuleStore';

type BNode = chrome.bookmarks.BookmarkTreeNode;

const URLS = {
  gmail: 'https://mail.google.com/mail/u/0/#inbox',
  messages: 'https://messages.google.com/web/conversations',
  mdot: 'https://chart.maryland.gov/TrafficCameras/index.php',
  pavo: 'https://betafpv.com/products/pavo20-pro-ii-brushless-whoop-quadcopter?variant=12345',
  generac: 'https://www.amazon.com/dp/B00EXAMPLE?tag=x&ref=y',
  brain: 'https://example.com/blog/how-i-built-my-second-brain-with-obsidian',
  netChild: 'https://router.lan/admin/status',
};

const TITLES = {
  pavo: 'Pavo20 Pro II Brushless Whoop Quadcopter FPV Drone - BetaFPV Store',
  generac: 'Generac 0065650 - Generac 4,200 PSI Pressure Washer with 420cc Engine',
  brain: 'How I Built My Second Brain with Obsidian in 30 Days - Complete Guide',
};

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

function createBookmarksApi(initialRoots: BNode[]) {
  const nodes = new Map<string, BNode>();
  let nextId = 800;
  let clock = 1_700_000_000_000;
  const reindex = (parent: BNode) => {
    parent.children?.forEach((c, idx) => { c.parentId = parent.id; c.index = idx; });
  };
  const indexTree = (node: BNode) => {
    nodes.set(node.id, node);
    if (node.children) { reindex(node); node.children.forEach(indexTree); }
  };
  const clone = (node: BNode): BNode => ({ ...node, children: node.children ? node.children.map(clone) : undefined });
  const detach = (node: BNode) => {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent?.children) { parent.children = parent.children.filter((c) => c.id !== node.id); reindex(parent); }
  };
  const deleteSubtree = (node: BNode) => {
    for (const child of [...(node.children ?? [])]) deleteSubtree(child);
    nodes.delete(node.id);
  };
  indexTree({ id: '0', title: '', syncing: false, children: initialRoots });

  return {
    getTree: vi.fn(async () => [clone(nodes.get('0')!)]),
    getChildren: vi.fn(async (id: string) => (nodes.get(id)?.children ?? []).map(clone)),
    get: vi.fn(async (idOrIds: string | string[]) =>
      (Array.isArray(idOrIds) ? idOrIds : [idOrIds]).map((id) => {
        const node = nodes.get(id);
        if (!node) throw new Error(`Missing node ${id}`);
        return clone(node);
      }),
    ),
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
      kids.splice(idx, 0, created); reindex(parent); nodes.set(created.id, created);
      return clone(created);
    }),
    move: vi.fn(async (id: string, dest: { parentId?: string; index?: number }) => {
      const node = nodes.get(id);
      if (!node) throw new Error(`Missing node ${id}`);
      const targetParent = nodes.get(dest.parentId ?? node.parentId ?? '2');
      if (!targetParent || targetParent.url !== undefined) throw new Error(`Invalid target ${dest.parentId}`);
      detach(node);
      const kids = (targetParent.children ??= []);
      const idx = typeof dest.index === 'number' ? Math.min(Math.max(0, dest.index), kids.length) : kids.length;
      kids.splice(idx, 0, node); reindex(targetParent);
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

function buildRealWorldFixtureRoots(otherChildren: BNode[] = []): BNode[] {
  const folder = (id: string, title: string, children: BNode[] = []): BNode => ({
    id, parentId: '1', title, children, syncing: false,
  });
  const bm = (id: string, title: string, url: string, parentId = '1'): BNode => ({
    id, parentId, title, url, dateAdded: 1_700_000_000_000, syncing: false,
  });
  const barChildren: BNode[] = [
    bm('bm-gmail', 'Gmail', URLS.gmail), // 0
    folder('fld-network', 'Network', [bm('bm-net-child', 'Router Admin', URLS.netChild, 'fld-network')]), // 1
    bm('bm-messages', 'Messages', URLS.messages), // 2
    folder('fld-infra', 'Infra'), // 3
    folder('fld-home', 'Home'), // 4
    folder('fld-finance', 'Finance'), // 5
    folder('fld-dev', 'Dev'), // 6
    folder('fld-shopping', 'Shopping'), // 7
    folder('fld-media', 'Media'), // 8
    folder('fld-travel', 'Travel'), // 9
    folder('fld-ref', 'Reference'), // 10
    folder('fld-fitness', 'Fitness & Health'), // 11
    bm('bm-mdot', 'MDOT SHA', URLS.mdot), // 12
    folder('fld-ancestry', 'Ancestry'), // 13
    folder('fld-elite', 'Elite Dangerous'), // 14
    bm('bm-pavo', TITLES.pavo, URLS.pavo), // 15
    bm('bm-generac', TITLES.generac, URLS.generac), // 16
    bm('bm-brain', TITLES.brain, URLS.brain), // 17
  ];
  return [
    { id: '1', parentId: '0', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', children: barChildren, syncing: false },
    { id: '2', parentId: '0', title: 'Other Bookmarks', folderType: 'other', children: otherChildren, syncing: false },
    { id: '3', parentId: '0', title: 'Mobile Bookmarks', folderType: 'mobile', children: [], syncing: false },
  ];
}

function setupEnv(otherChildren: BNode[] = []) {
  const bookmarks = createBookmarksApi(buildRealWorldFixtureRoots(otherChildren));
  const [local, session, sync] = [createMemoryArea(), createMemoryArea(), createMemoryArea()];
  vi.stubGlobal('chrome', {
    bookmarks,
    storage: { local, session, sync, onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
    alarms: { create: vi.fn() },
    runtime: { sendMessage: vi.fn(), getURL: () => null },
  });
  return { bookmarks, local, session };
}

function collectLeaves(nodes: ReadonlyArray<ReorgProposalFolder | ReorgProposalBookmark>): ReorgProposalBookmark[] {
  const out: ReorgProposalBookmark[] = [];
  for (const n of nodes) {
    if (n.kind === 'bookmark') out.push(n);
    else out.push(...collectLeaves(n.children));
  }
  return out;
}

class DomNode {
  readonly children: DomNode[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  private classes = new Set<string>();
  private ownText = '';
  parent: DomNode | null = null;
  type = '';
  title = '';
  hidden = false;
  disabled = false;
  checked = false;
  value = '';
  placeholder = '';
  tabIndex = 0;
  alt = '';
  decoding = '';
  loading = '';
  src = '';
  readonly classList = {
    add: (...names: string[]) => { for (const n of names) for (const t of n.split(/\s+/)) if (t) this.classes.add(t); },
    remove: (...names: string[]) => { for (const n of names) this.classes.delete(n); },
    contains: (name: string) => this.classes.has(name),
  };
  constructor(readonly tagName: string) {}
  get className(): string { return Array.from(this.classes).join(' '); }
  set className(val: string) { this.classes = new Set(val.split(/\s+/).filter(Boolean)); }
  get textContent(): string { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  set textContent(val: string) { this.ownText = val; this.children.length = 0; }
  append(...nodes: DomNode[]): void { for (const n of nodes) { n.parent = this; this.children.push(n); } }
  appendChild(node: DomNode): DomNode { node.parent = this; this.children.push(node); return node; }
  replaceChildren(...nodes: DomNode[]): void { this.children.length = 0; this.ownText = ''; this.append(...nodes); }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); if (name === 'class') this.className = value; }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  click(): void {
    if (this.disabled) return;
    const ev = { target: this, preventDefault() {}, stopPropagation() {} };
    for (const fn of this.listeners.get('click') ?? []) fn(ev);
  }
  dispatch(type: string): void {
    const ev = { target: this, preventDefault() {}, stopPropagation() {} };
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
  contains(node: DomNode | null): boolean {
    for (let cur = node; cur; cur = cur.parent) if (cur === this) return true;
    return false;
  }
  matches(selector: string): boolean {
    const attrMatch = /^\[([^=\]]+)="([^"]+)"\]$/.exec(selector.trim());
    if (attrMatch) {
      const [, attr, expected] = attrMatch;
      const key = attr!.startsWith('data-') ? attr!.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) : '';
      return (key ? this.dataset[key] : this.attrs.get(attr!)) === expected;
    }
    return selector.startsWith('.') ? this.classes.has(selector.slice(1)) : this.tagName === selector.toUpperCase();
  }
  querySelectorAll(selector: string): DomNode[] {
    const out: DomNode[] = [];
    const walk = (node: DomNode) => {
      for (const child of node.children) { if (child.matches(selector)) out.push(child); walk(child); }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): DomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('Wave 7E Smart Bookmarks Toolbar Root Retention', () => {
  it('retains interleaved quick-launch links and files trailing overflow items with originToolbarRoot', async () => {
    setupEnv();
    await pinDomainRule('betafpv.com', 'shopping', createDefaultTaxonomy('dev-test'));

    const proposal = await previewBookmarkReorganization({
      mode: 'category',
      scope: { ...DEFAULT_REORG_SCOPE, includeBookmarksBar: true, retainToolbarQuickLaunch: true },
    });

    expect(proposal.retainedToolbarItems?.map((i) => i.bookmarkId)).toEqual(['bm-gmail', 'bm-messages', 'bm-mdot']);
    expect(proposal.retainedToolbarItems?.map((i) => i.rootIndex)).toEqual([0, 2, 12]);
    expect(proposal.stats.retainedCount).toBe(3);

    const filedLeaves = collectLeaves(proposal.rootFolders);
    expect(filedLeaves.some((l) => ['bm-gmail', 'bm-messages', 'bm-mdot'].includes(l.bookmarkId))).toBe(false);

    const shopping = proposal.rootFolders.find((f) => f.title === 'Shopping');
    const research = proposal.rootFolders.find((f) => f.title === 'Research');
    expect(shopping && collectLeaves([shopping]).map((l) => l.bookmarkId).sort()).toEqual(['bm-generac', 'bm-pavo']);
    expect(research && collectLeaves([research]).map((l) => l.bookmarkId)).toEqual(['bm-brain']);

    for (const id of ['bm-pavo', 'bm-generac', 'bm-brain']) {
      expect(filedLeaves.find((l) => l.bookmarkId === id)?.originToolbarRoot).toBe(true);
    }

    const netChild = filedLeaves.find((l) => l.bookmarkId === 'bm-net-child');
    expect(netChild).toBeDefined();
    expect(netChild?.originToolbarRoot).toBeUndefined();
    expect(proposal.stats.movedCount).toBe(filedLeaves.length);
  });

  it('files all 6 root bookmarks into rootFolders when retainToolbarQuickLaunch is false', async () => {
    setupEnv();
    await pinDomainRule('betafpv.com', 'shopping', createDefaultTaxonomy('dev-test'));

    const proposal = await previewBookmarkReorganization({
      mode: 'category',
      scope: { ...DEFAULT_REORG_SCOPE, includeBookmarksBar: true, retainToolbarQuickLaunch: false },
    });

    expect(proposal.retainedToolbarItems ?? []).toHaveLength(0);
    const filedIds = new Set(collectLeaves(proposal.rootFolders).map((l) => l.bookmarkId));
    for (const id of ['bm-gmail', 'bm-messages', 'bm-mdot', 'bm-pavo', 'bm-generac', 'bm-brain']) {
      expect(filedIds.has(id)).toBe(true);
    }
  });

  it('toggles individual items in 0ms via flipToolbarRootRetention and updates stats cleanly', async () => {
    setupEnv();
    await pinDomainRule('betafpv.com', 'shopping', createDefaultTaxonomy('dev-test'));
    const base = await previewBookmarkReorganization({
      mode: 'category',
      scope: { ...DEFAULT_REORG_SCOPE, includeBookmarksBar: true, retainToolbarQuickLaunch: true },
    });

    const afterFileMdot = flipToolbarRootRetention(base, 'bm-mdot', false);
    expect(afterFileMdot.retainedToolbarItems?.map((i) => i.bookmarkId)).toEqual(['bm-gmail', 'bm-messages']);
    expect(afterFileMdot.stats.retainedCount).toBe(2);
    expect(afterFileMdot.stats.movedCount).toBe(base.stats.movedCount + 1);
    const newsFolder = afterFileMdot.rootFolders.find((f) => f.title === 'News');
    expect(newsFolder && collectLeaves([newsFolder]).map((l) => l.bookmarkId)).toEqual(['bm-mdot']);

    const afterKeepBrain = flipToolbarRootRetention(afterFileMdot, 'bm-brain', true);
    expect(afterKeepBrain.retainedToolbarItems?.map((i) => i.bookmarkId)).toEqual([
      'bm-gmail', 'bm-messages', 'bm-brain',
    ]);
    expect(afterKeepBrain.stats.retainedCount).toBe(3);
    expect(afterKeepBrain.stats.movedCount).toBe(afterFileMdot.stats.movedCount - 1);
    expect(afterKeepBrain.rootFolders.some((f) => f.title === 'Research')).toBe(false);
  });

  it('executes moves ONLY for filed items and never moves or dedupe-deletes retained toolbar items', async () => {
    const { bookmarks } = setupEnv([{
      id: 'bm-gmail-dup', parentId: '2', title: 'Gmail Duplicate', url: URLS.gmail, dateAdded: 1_700_000_001_000, syncing: false,
    }]);
    await pinDomainRule('betafpv.com', 'shopping', createDefaultTaxonomy('dev-test'));

    const preview = await previewBookmarkReorganization({
      mode: 'category',
      scope: { ...DEFAULT_REORG_SCOPE, includeBookmarksBar: true, retainToolbarQuickLaunch: true, mergeDuplicates: true },
    });
    expect(preview.removedDuplicateIds).toContain('bm-gmail-dup');
    expect(preview.removedDuplicateIds).not.toContain('bm-gmail');

    const proposal: ReorgProposal = {
      ...preview,
      rootFolders: preview.rootFolders.filter((f) => f.title === 'Shopping' || f.title === 'Research'),
    };
    const result = await acceptBookmarkReorganization(proposal);

    expect(result.appliedMoves).toBe(3);
    expect(result.removedDuplicates).toBe(1);
    const movedIds = bookmarks.move.mock.calls.map(([id]) => id).sort();
    expect(movedIds).toEqual(['bm-brain', 'bm-generac', 'bm-pavo']);
    expect(bookmarks.remove).toHaveBeenCalledWith('bm-gmail-dup');
    await expect(bookmarks.get('bm-gmail')).resolves.toMatchObject([{ id: 'bm-gmail', parentId: '1' }]);

    const { bookmarks: barBookmarks } = setupEnv();
    const allRetainedResult = await acceptBookmarkReorganization({
      ...preview,
      rootFolders: [],
      removedDuplicateIds: [],
      stats: { movedCount: 0, createdFolders: 0, dedupedCount: 0, promotedCount: 0, renamedFolders: 0, retainedCount: 3 },
    });
    expect(allRetainedResult.appliedMoves).toBe(0);
    expect(barBookmarks.move).not.toHaveBeenCalled();
  });

  it('validates retainToolbarQuickLaunch and retainedToolbarItems in wave5MessageHandler', async () => {
    setupEnv();
    const validPreview = await handleWave5Message({
      type: 'tmto:previewBookmarkReorg',
      mode: 'category',
      scope: { ...DEFAULT_REORG_SCOPE, includeBookmarksBar: true, retainToolbarQuickLaunch: true },
      guidance: '',
    });
    expect(validPreview?.ok).toBe(true);

    const badScope = await handleWave5Message({
      type: 'tmto:previewBookmarkReorg',
      mode: 'category',
      scope: { ...DEFAULT_REORG_SCOPE, retainToolbarQuickLaunch: 'yes' },
      guidance: '',
    });
    expect(badScope).toEqual({ ok: false, error: 'Invalid previewBookmarkReorg parameters.' });

    const previewData = (validPreview as { ok: true; data: ReorgProposal }).data;
    const validAccept = await handleWave5Message({ type: 'tmto:acceptBookmarkReorg', proposal: previewData });
    expect(validAccept?.ok).toBe(true);

    for (const badProposal of [
      { ...previewData, retainedToolbarItems: 'bad' },
      { ...previewData, retainedToolbarItems: [{ ...previewData.retainedToolbarItems![0], sourceRoot: 'other' }] },
      { ...previewData, retainedToolbarItems: [{ ...previewData.retainedToolbarItems![0], rootIndex: -1 }] },
      { ...previewData, stats: { ...previewData.stats, retainedCount: -2 } },
    ]) {
      const res = await handleWave5Message({ type: 'tmto:acceptBookmarkReorg', proposal: badProposal });
      expect(res).toEqual({ ok: false, error: 'Invalid acceptBookmarkReorg parameters.' });
    }
  });

  it('renders toolbar-retention checkbox conditionally, Kept on Toolbar Root section, and Toolbar root row controls', () => {
    vi.stubGlobal('Element', DomNode);
    vi.stubGlobal('HTMLInputElement', DomNode);
    vi.stubGlobal('document', {
      activeElement: null,
      createElement: (tag: string) => new DomNode(tag.toUpperCase()),
      createElementNS: (_ns: string, tag: string) => new DomNode(tag.toUpperCase()),
    });
    vi.stubGlobal('chrome', { runtime: { getURL: () => null } });

    const sheet = new DomNode('DIV');
    const cb: ReorgSheetCallbacks = {
      onModeChange: vi.fn(), onScopeToggle: vi.fn(), onGuidanceInput: vi.fn(), onPreview: vi.fn(),
      onAccept: vi.fn(), onToggleTweak: vi.fn(), onTweakInput: vi.fn(), onSubmitTweak: vi.fn(), onReject: vi.fn(),
    };
    const baseState: ReorgSheetState = {
      open: true, mode: 'category', scope: { ...DEFAULT_REORG_SCOPE, includeBookmarksBar: false },
      guidance: '', busy: false, tweakOpen: false, tweakText: '', phase: 'idle', elapsedMs: 0, error: null,
    };

    renderReorgSheet(sheet as unknown as HTMLElement, baseState, cb);
    expect(sheet.querySelectorAll('.reorg-checkbox').some((c) => c.dataset.scopeKey === 'retainToolbarQuickLaunch')).toBe(false);

    renderReorgSheet(
      sheet as unknown as HTMLElement,
      { ...baseState, scope: { ...baseState.scope, includeBookmarksBar: true, retainToolbarQuickLaunch: true } },
      cb,
    );
    const retainCheck = sheet.querySelectorAll('.reorg-checkbox').find((c) => c.dataset.scopeKey === 'retainToolbarQuickLaunch');
    expect(retainCheck?.checked).toBe(true);
    expect(retainCheck?.parent?.textContent).toContain('Keep quick-launch links on Toolbar root');
    retainCheck!.checked = false;
    retainCheck!.dispatch('change');
    expect(cb.onScopeToggle).toHaveBeenCalledWith('retainToolbarQuickLaunch', false);

    const tree = new DomNode('DIV');
    const onToggleRetainItem = vi.fn();
    const proposal: ReorgProposal = {
      proposalId: 'p-dom', mode: 'category', scope: { ...DEFAULT_REORG_SCOPE, includeBookmarksBar: true },
      guidance: '', engine: 'local', modelId: 'local-rules', tweaked: false,
      stats: { movedCount: 2, createdFolders: 1, dedupedCount: 0, promotedCount: 0, renamedFolders: 0, retainedCount: 1 },
      retainedToolbarItems: [{
        bookmarkId: 'bm-gmail', title: 'Gmail', url: URLS.gmail, sourceRoot: 'bookmarks-bar', rootIndex: 0,
        predictedCategoryKey: null, predictedFolderPath: ['Other'], reason: 'Interleaved portal link',
      }],
      rootFolders: [{
        kind: 'folder', title: 'Shopping', categoryKey: 'shopping', toolbarState: 'partial', action: 'create',
        children: [
          { kind: 'bookmark', bookmarkId: 'bm-pavo', title: TITLES.pavo, url: URLS.pavo, categoryKey: 'shopping', toolbarPromoted: true, sourceRoot: 'bookmarks-bar', action: 'move', originToolbarRoot: true, rootIndex: 15 },
          { kind: 'bookmark', bookmarkId: 'bm-other', title: 'Other Item', url: 'https://ebay.com/itm/1', categoryKey: 'shopping', toolbarPromoted: false, sourceRoot: 'other', action: 'move' },
        ],
      }],
      removedDuplicateIds: [], excludedCount: 0, elapsedMs: 12, createdAt: '2026-12-30T00:00:00.000Z',
    };

    renderProposalPreviewTree(tree as unknown as HTMLElement, proposal, [...createDefaultTaxonomy('dev-dom').categories], { onToggleRetainItem });
    const retainedSection = tree.querySelector('[data-testid="kept-toolbar-root"]');
    expect(retainedSection?.textContent).toContain('Kept on Toolbar Root');
    const fileBtn = retainedSection?.querySelector('[data-action="file-root-item"]');
    expect(fileBtn?.textContent).toBe('File');
    fileBtn?.click();
    expect(onToggleRetainItem).toHaveBeenCalledWith('bm-gmail', false);

    const pavoRow = tree.querySelector('[data-bookmark-id="bm-pavo"]');
    const otherRow = tree.querySelector('[data-bookmark-id="bm-other"]');
    expect(pavoRow?.querySelector('.bm-reorg-root-badge')?.textContent).toBe('Toolbar root');
    expect(otherRow?.querySelector('.bm-reorg-root-badge')).toBeNull();
    const keepBtn = pavoRow?.querySelector('[data-action="keep-on-bar"]');
    expect(keepBtn?.textContent).toBe('Keep on bar');
    keepBtn?.click();
    expect(onToggleRetainItem).toHaveBeenCalledWith('bm-pavo', true);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listChromeBookmarkRootsExcludingSaved } from '../src/bookmarks/bookmarkTree';
import { setBookmarkToolbarState } from '../src/bookmarks/toolbarSliceOps';
import {
  buildFolderColorKey,
  buildSplitBookmarkSections,
  buildUnifiedBookmarkTree,
  filterSplitBookmarkSections,
  filterUnifiedBookmarkTree,
} from '../src/bookmarks/unifiedBookmarkTree';
import { BOOKMARK_BACKUPS_ROOT_NAME, BOOKMARK_SAVED_ROOT_NAME, STORAGE_KEYS } from '../src/config/constants';
import { undoLastAction } from '../src/grouping/undoReopen';
import type { ChromeBookmarkRoot, ChromeBookmarkTreeItem, UnifiedBookmarkFolderNode } from '../src/models/types';

type BNode = chrome.bookmarks.BookmarkTreeNode;

const folder = (id: string, title: string, children: BNode[] = [], folderType?: BNode['folderType']): BNode =>
  ({ id, parentId: '0', title, folderType, children, syncing: false });
const leaf = (id: string, title: string, url: string): BNode => ({ id, parentId: '0', title, url, syncing: false });
const cLeaf = (id: string, parentId: string, title: string, url: string): ChromeBookmarkTreeItem =>
  ({ kind: 'bookmark', id, parentId, title, url });
const cFolder = (id: string, parentId: string, title: string, children: ChromeBookmarkTreeItem[]): ChromeBookmarkTreeItem => {
  const directBookmarkCount = children.filter((c) => c.kind === 'bookmark').length;
  const totalBookmarkCount = directBookmarkCount + children.reduce((s, c) => s + (c.kind === 'folder' ? c.totalBookmarkCount : 0), 0);
  return { kind: 'folder', id, parentId, title, directBookmarkCount, totalBookmarkCount, children };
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
    clear: vi.fn(async () => store.clear()),
    getBytesInUse: vi.fn(async () => JSON.stringify(Object.fromEntries(store)).length),
  };
}

function createBookmarksMock(topLevel: BNode[] = []) {
  const nodes = new Map<string, BNode>();
  let nextId = 500;
  const reindex = (p: BNode) => (p.children ?? []).forEach((c, i) => { c.parentId = p.id; c.index = i; });
  const indexTree = (n: BNode) => { nodes.set(n.id, n); reindex(n); (n.children ?? []).forEach(indexTree); };
  const clone = (n: BNode): BNode => ({ ...n, children: n.children ? n.children.map(clone) : undefined });
  const detach = (n: BNode) => {
    const p = n.parentId ? nodes.get(n.parentId) : undefined;
    if (p?.children) { p.children = p.children.filter((c) => c.id !== n.id); reindex(p); }
  };
  const delSub = (n: BNode) => { [...(n.children ?? [])].forEach(delSub); nodes.delete(n.id); };
  const getNode = (id: string) => { const n = nodes.get(id); if (!n) throw new Error(`Missing node ${id}`); return n; };
  indexTree({ id: '0', title: '', children: topLevel, syncing: false });

  const api = {
    getTree: vi.fn(async () => [clone(getNode('0'))]),
    getChildren: vi.fn(async (id: string) => (getNode(id).children ?? []).map(clone)),
    get: vi.fn(async (ids: string | string[]) => (Array.isArray(ids) ? ids : [ids]).map((id) => clone(getNode(id)))),
    create: vi.fn(async (d: chrome.bookmarks.CreateDetails) => {
      const pid = d.parentId ?? '2';
      const p = getNode(pid);
      if (p.url !== undefined) throw new Error(`Invalid parent ${pid}`);
      const node: BNode = { id: String(++nextId), parentId: pid, title: d.title ?? '', url: d.url, syncing: false, ...(d.url === undefined ? { children: [] } : {}) };
      const kids = (p.children ??= []);
      kids.splice(d.index !== undefined ? Math.max(0, Math.min(d.index, kids.length)) : kids.length, 0, node);
      reindex(p);
      nodes.set(node.id, node);
      return clone(node);
    }),
    move: vi.fn(async (id: string, dest: { parentId?: string; index?: number }) => {
      const node = getNode(id);
      const target = getNode(dest.parentId ?? node.parentId ?? '0');
      if (target.url !== undefined) throw new Error(`Invalid target ${dest.parentId}`);
      detach(node);
      const kids = (target.children ??= []);
      kids.splice(dest.index !== undefined ? Math.max(0, Math.min(dest.index, kids.length)) : kids.length, 0, node);
      reindex(target);
      return clone(node);
    }),
    update: vi.fn(async (id: string, c: { title?: string; url?: string }) => {
      const n = getNode(id);
      if (c.title !== undefined) n.title = c.title;
      if (c.url !== undefined) n.url = c.url;
      return clone(n);
    }),
    remove: vi.fn(async (id: string) => {
      const n = getNode(id);
      if (n.children && n.children.length > 0) throw new Error(`Folder ${id} is not empty`);
      detach(n);
      nodes.delete(id);
    }),
    removeTree: vi.fn(async (id: string) => { const n = getNode(id); detach(n); delSub(n); }),
  } as unknown as typeof chrome.bookmarks;

  const collectUrls = () => [...nodes.values()].filter((n) => typeof n.url === 'string').map((n) => n.url!).sort();
  const findFolder = (pid: string, title: string) =>
    (nodes.get(pid)?.children ?? []).find((c) => c.url === undefined && c.title.trim().toLowerCase() === title.trim().toLowerCase());
  return { api, nodes, collectUrls, findFolder };
}

function setupChromeEnv(topLevel: BNode[] = []) {
  const bookmarksMock = createBookmarksMock(topLevel);
  const [local, session, sync] = [createMemoryArea(), createMemoryArea(), createMemoryArea()];
  vi.stubGlobal('chrome', { bookmarks: bookmarksMock.api, storage: { local, session, sync } });
  return { bookmarksMock, local, session, sync };
}

const findUnifiedFolder = (items: readonly { kind: string; title: string }[], title: string) =>
  items.find((i): i is UnifiedBookmarkFolderNode => i.kind === 'folder' && i.title.toLowerCase() === title.toLowerCase());

function buildSampleRoots(): ChromeBookmarkRoot[] {
  const barNet = cFolder('bf-net', '1', 'Network & Homelab', [
    cLeaf('b1', 'bf-net', 'Proxmox VE', 'https://pve.lan/ui'),
    cLeaf('b2', 'bf-net', 'Pi-hole Admin', 'https://dns.lan/admin'),
    cFolder('bf-sub', 'bf-net', 'Routers', [cLeaf('b3', 'bf-sub', 'OPNsense', 'https://fw.lan/')]),
  ]);
  const barOnly = cFolder('bf-bar-only', '1', 'Daily Tools', [cLeaf('b4', 'bf-bar-only', 'Mail', 'https://mail.example.com')]);
  const otherNet = cFolder('of-net', '2', '  network & homelab ', [
    cLeaf('o1', 'of-net', 'TrueNAS Scale', 'https://nas.lan/'),
    cLeaf('o2', 'of-net', 'Grafana', 'https://metrics.lan/'),
    cFolder('of-sub', 'of-net', 'routers', [cLeaf('o3', 'of-sub', 'Tailscale', 'https://login.tailscale.com/')]),
  ]);
  const otherOnly = cFolder('of-other-only', '2', 'Archive', [cLeaf('o4', 'of-other-only', 'Old Docs', 'https://docs.legacy.org/ref')]);
  return [
    { kind: 'bookmarks-bar', id: '1', title: 'Bookmarks Bar', totalBookmarkCount: 5, children: [barNet, barOnly, cLeaf('b-loose-bar', '1', 'Loose Bar', 'https://bar.example.com')] },
    { kind: 'other', id: '2', title: 'Other Bookmarks', totalBookmarkCount: 5, children: [otherNet, otherOnly, cLeaf('o-loose-other', '2', 'Loose Other', 'https://other.example.com')] },
    { kind: 'mobile', id: '3', title: 'Mobile Bookmarks', totalBookmarkCount: 1, children: [cLeaf('m1', '3', 'Transit', 'https://transit.mobi/map')] },
  ];
}

describe('unifiedBookmarkTree & Option A toolbar slices', () => {
  beforeEach(() => setupChromeEnv());
  afterEach(() => vi.unstubAllGlobals());

  describe('buildUnifiedBookmarkTree & filterUnifiedBookmarkTree', () => {
    it('merges matching folder paths case-insensitively and preserves full/partial/none & mobileRoot', () => {
      const tree = buildUnifiedBookmarkTree(buildSampleRoots());
      const net = findUnifiedFolder(tree.items, 'Network & Homelab')!;
      expect(net).toMatchObject({ directBookmarkCount: 4, totalBookmarkCount: 6, toolbarState: 'partial' });
      expect(net.barBookmarkIds).toEqual(['b1', 'b2', 'b3']);
      expect(net.otherBookmarkIds).toEqual(['o1', 'o2', 'o3']);
      expect(net.barFolderIds).toEqual(['bf-net']);
      expect(net.otherFolderIds).toEqual(['of-net']);

      const routers = findUnifiedFolder(net.children, 'Routers')!;
      expect(routers).toMatchObject({ toolbarState: 'partial', barBookmarkIds: ['b3'], otherBookmarkIds: ['o3'] });
      expect(findUnifiedFolder(tree.items, 'Daily Tools')?.toolbarState).toBe('full');
      expect(findUnifiedFolder(tree.items, 'Archive')?.toolbarState).toBe('none');

      expect(tree.items.find((i) => i.kind === 'bookmark' && i.id === 'b-loose-bar')).toMatchObject({ sourceRoot: 'bookmarks-bar', toolbarState: 'full' });
      expect(tree.items.find((i) => i.kind === 'bookmark' && i.id === 'o-loose-other')).toMatchObject({ sourceRoot: 'other', toolbarState: 'none' });
      expect(tree.mobileRoot).toMatchObject({ totalBookmarkCount: 1, toolbarState: 'none' });
      expect(tree.totalBookmarkCount).toBe(11);
      expect(buildUnifiedBookmarkTree(buildSampleRoots().slice(0, 2)).mobileRoot).toBeNull();
    });

    it('filters by folder title, leaf title, URL, and host while keeping TRUE folder toolbarState and IDs', () => {
      const tree = buildUnifiedBookmarkTree(buildSampleRoots());
      const byHost = filterUnifiedBookmarkTree(tree, 'nas.lan');
      const net = findUnifiedFolder(byHost.items, 'Network & Homelab')!;
      expect(net.directBookmarkCount).toBe(1);
      expect(net.totalBookmarkCount).toBe(1);
      expect(net.toolbarState).toBe('partial');
      expect(net.barBookmarkIds).toEqual(['b1', 'b2', 'b3']);
      expect(net.otherBookmarkIds).toEqual(['o1', 'o2', 'o3']);
      expect(net.barFolderIds).toEqual(['bf-net']);
      expect(net.otherFolderIds).toEqual(['of-net']);

      expect(filterUnifiedBookmarkTree(tree, 'daily tools').totalBookmarkCount).toBe(1);
      expect(filterUnifiedBookmarkTree(tree, 'pi-hole').totalBookmarkCount).toBe(1);
      const byMobileUrl = filterUnifiedBookmarkTree(tree, 'transit.mobi/map');
      expect(byMobileUrl.items).toHaveLength(0);
      expect(byMobileUrl.mobileRoot?.totalBookmarkCount).toBe(1);
    });
  });

  describe('listChromeBookmarkRootsExcludingSaved', () => {
    it('excludes Other Bookmarks/TMTO Saved and TMTO Backups while keeping nested or Bar homonyms', async () => {
      setupChromeEnv([
        folder('1', 'Bookmarks Bar', [
          folder('bar-saved', BOOKMARK_SAVED_ROOT_NAME, [leaf('bs1', 'Keep Bar Saved', 'https://bar-saved.test')]),
          folder('bar-bak', BOOKMARK_BACKUPS_ROOT_NAME, [leaf('bb1', 'Keep Bar Bak', 'https://bar-bak.test')]),
        ], 'bookmarks-bar'),
        folder('2', 'Other Bookmarks', [
          folder('tmto-saved', BOOKMARK_SAVED_ROOT_NAME, [leaf('s1', 'Hidden Saved', 'https://hidden-saved.test')]),
          folder('tmto-bak', BOOKMARK_BACKUPS_ROOT_NAME, [leaf('bk1', 'Hidden Bak', 'https://hidden-bak.test')]),
          folder('work', 'Work', [
            folder('ns', BOOKMARK_SAVED_ROOT_NAME, [leaf('ns1', 'Nested Saved', 'https://nested-saved.test')]),
            folder('nb', BOOKMARK_BACKUPS_ROOT_NAME, [leaf('nb1', 'Nested Bak', 'https://nested-bak.test')]),
          ]),
        ], 'other'),
      ]);

      const roots = await listChromeBookmarkRootsExcludingSaved();
      const bar = roots.find((r) => r.kind === 'bookmarks-bar')!;
      const other = roots.find((r) => r.kind === 'other')!;
      expect(bar.totalBookmarkCount).toBe(2);
      expect(bar.children.map((c) => c.title)).toEqual([BOOKMARK_SAVED_ROOT_NAME, BOOKMARK_BACKUPS_ROOT_NAME]);
      expect(other.totalBookmarkCount).toBe(2);
      expect(other.children.map((c) => c.title)).toEqual(['Work']);
    });
  });

  describe('setBookmarkToolbarState (Option A storage model)', () => {
    it('promotes a single bookmark into Bar slice with zero URL duplicates, then demotes and prunes empty Bar slice', async () => {
      const { bookmarksMock } = setupChromeEnv([
        folder('1', 'Bookmarks Bar', [], 'bookmarks-bar'),
        folder('2', 'Other Bookmarks', [
          folder('of-net', 'Network & Homelab', [leaf('o1', 'Proxmox', 'https://pve.lan/'), leaf('o2', 'Grafana', 'https://grafana.lan/')]),
        ], 'other'),
      ]);
      const beforeUrls = bookmarksMock.collectUrls();

      const promoteRes = await setBookmarkToolbarState({ targetKind: 'bookmark', bookmarkId: 'o1', promote: true });
      expect(promoteRes).toMatchObject({ promoted: true, affectedCount: 1, toolbarState: 'full' });
      expect(bookmarksMock.collectUrls()).toEqual(beforeUrls);
      const barNet = bookmarksMock.findFolder('1', 'Network & Homelab');
      expect(barNet).toBeDefined();
      expect(bookmarksMock.nodes.get('o1')?.parentId).toBe(barNet!.id);

      const demoteRes = await setBookmarkToolbarState({ targetKind: 'bookmark', bookmarkId: 'o1', promote: false });
      expect(demoteRes).toMatchObject({ promoted: false, affectedCount: 1, toolbarState: 'none' });
      expect(bookmarksMock.collectUrls()).toEqual(beforeUrls);
      expect(bookmarksMock.findFolder('1', 'Network & Homelab')).toBeUndefined();
      expect(bookmarksMock.nodes.get('o1')?.parentId).toBe('of-net');
    });

    it('promotes a whole Other folder cleanly to Bar and demotes a whole Bar folder back to Other', async () => {
      const { bookmarksMock } = setupChromeEnv([
        folder('1', 'Bookmarks Bar', [], 'bookmarks-bar'),
        folder('2', 'Other Bookmarks', [
          folder('of-dev', 'Dev Docs', [leaf('d1', 'MDN', 'https://developer.mozilla.org/'), leaf('d2', 'TS', 'https://www.typescriptlang.org/')]),
        ], 'other'),
      ]);
      const beforeUrls = bookmarksMock.collectUrls();

      const up = await setBookmarkToolbarState({
        targetKind: 'folder', path: ['Dev Docs'], title: 'Dev Docs', otherFolderIds: ['of-dev'], otherBookmarkIds: ['d1', 'd2'], promote: true,
      });
      expect(up).toMatchObject({ promoted: true, affectedCount: 2, toolbarState: 'full' });
      expect(bookmarksMock.nodes.get('of-dev')?.parentId).toBe('1');
      expect(bookmarksMock.collectUrls()).toEqual(beforeUrls);

      const down = await setBookmarkToolbarState({
        targetKind: 'folder', path: ['Dev Docs'], title: 'Dev Docs', barFolderIds: ['of-dev'], barBookmarkIds: ['d1', 'd2'], promote: false,
      });
      expect(down).toMatchObject({ promoted: false, affectedCount: 2, toolbarState: 'none' });
      expect(bookmarksMock.nodes.get('of-dev')?.parentId).toBe('2');
      expect(bookmarksMock.collectUrls()).toEqual(beforeUrls);
    });

    it('merges remaining Other slice items into Bar slice on partial-folder promote and deletes empty Other slice', async () => {
      const { bookmarksMock } = setupChromeEnv([
        folder('1', 'Bookmarks Bar', [folder('bf-net', 'Network & Homelab', [leaf('b1', 'Pi-hole', 'https://dns.lan/')])], 'bookmarks-bar'),
        folder('2', 'Other Bookmarks', [
          folder('of-net', 'network & homelab', [
            leaf('o1', 'TrueNAS', 'https://nas.lan/'),
            folder('of-sub', 'Switches', [leaf('o2', 'UniFi', 'https://unifi.lan/')]),
          ]),
        ], 'other'),
      ]);
      const beforeUrls = bookmarksMock.collectUrls();

      const res = await setBookmarkToolbarState({
        targetKind: 'folder', path: ['Network & Homelab'], title: 'Network & Homelab',
        barFolderIds: ['bf-net'], otherFolderIds: ['of-net'], barBookmarkIds: ['b1'], otherBookmarkIds: ['o1', 'o2'], promote: true,
      });
      expect(res).toMatchObject({ promoted: true, affectedCount: 2, toolbarState: 'full' });
      expect(bookmarksMock.collectUrls()).toEqual(beforeUrls);
      expect(bookmarksMock.nodes.get('o1')?.parentId).toBe('bf-net');
      expect(bookmarksMock.nodes.get('o2')?.parentId).toBe(bookmarksMock.findFolder('bf-net', 'Switches')?.id);
      expect(bookmarksMock.nodes.has('of-net')).toBe(false);
    });

    it('refuses to mutate TMTO Saved, TMTO Backups, top-level roots, or when tmto:mutationLock is held', async () => {
      const { session } = setupChromeEnv([
        folder('1', 'Bookmarks Bar', [], 'bookmarks-bar'),
        folder('2', 'Other Bookmarks', [
          folder('ts', BOOKMARK_SAVED_ROOT_NAME, [leaf('s1', 'Saved', 'https://saved.test/')]),
          folder('tb', BOOKMARK_BACKUPS_ROOT_NAME, [leaf('bk1', 'Backup', 'https://bak.test/')]),
          folder('ok', 'Reading', [leaf('r1', 'Article', 'https://read.test/')]),
        ], 'other'),
      ]);

      await expect(setBookmarkToolbarState({ targetKind: 'bookmark', bookmarkId: 's1', promote: true })).rejects.toThrow(/TMTO Saved|TMTO Backups/i);
      await expect(setBookmarkToolbarState({ targetKind: 'bookmark', bookmarkId: 'bk1', promote: true })).rejects.toThrow(/TMTO Saved|TMTO Backups/i);
      await expect(setBookmarkToolbarState({ targetKind: 'folder', path: ['Other Bookmarks'], otherFolderIds: ['2'], promote: true })).rejects.toThrow(/top-level bookmark root/i);

      await session.set({ [STORAGE_KEYS.session.mutationLock]: { token: 'held', expiresAt: Date.now() + 60_000 } });
      await expect(setBookmarkToolbarState({ targetKind: 'bookmark', bookmarkId: 'r1', promote: true })).rejects.toThrow(/already in progress/i);
    });
  });

  describe('restoreBookmarkEditUndo via undoLastAction', () => {
    it('reverses bookmark promote, demote, and partial folder merge to exact pre-change parents & indices', async () => {
      const { bookmarksMock } = setupChromeEnv([
        folder('1', 'Bookmarks Bar', [
          folder('bf-solo', 'Solo Bar', [leaf('b-solo', 'Solo Item', 'https://solo.lan/')]),
          folder('bf-net', 'Network & Homelab', [leaf('b1', 'Pi-hole', 'https://dns.lan/')]),
        ], 'bookmarks-bar'),
        folder('2', 'Other Bookmarks', [
          folder('of-misc', 'Misc', [leaf('m0', 'First', 'https://first.lan/'), leaf('m1', 'Second', 'https://second.lan/'), leaf('m2', 'Third', 'https://third.lan/')]),
          folder('of-net', 'network & homelab', [leaf('o1', 'TrueNAS', 'https://nas.lan/'), leaf('o2', 'Grafana', 'https://grafana.lan/')]),
        ], 'other'),
      ]);

      await setBookmarkToolbarState({ targetKind: 'bookmark', bookmarkId: 'm1', promote: true });
      expect(bookmarksMock.findFolder('1', 'Misc')).toBeDefined();
      const undoPromote = await undoLastAction();
      expect(undoPromote.removedBookmarkFolders).toBe(1);
      expect(bookmarksMock.findFolder('1', 'Misc')).toBeUndefined();
      expect(bookmarksMock.nodes.get('m1')).toMatchObject({ parentId: 'of-misc', index: 1 });

      await setBookmarkToolbarState({ targetKind: 'bookmark', bookmarkId: 'b-solo', promote: false });
      expect(bookmarksMock.nodes.has('bf-solo')).toBe(false);
      await undoLastAction();
      const recreatedBarSolo = bookmarksMock.findFolder('1', 'Solo Bar')!;
      expect(recreatedBarSolo).toBeDefined();
      expect(bookmarksMock.nodes.get('b-solo')).toMatchObject({ parentId: recreatedBarSolo.id, index: 0 });

      await setBookmarkToolbarState({
        targetKind: 'folder', path: ['Network & Homelab'], title: 'Network & Homelab',
        barFolderIds: ['bf-net'], otherFolderIds: ['of-net'], barBookmarkIds: ['b1'], otherBookmarkIds: ['o1', 'o2'], promote: true,
      });
      expect(bookmarksMock.nodes.has('of-net')).toBe(false);
      await undoLastAction();
      const recreatedOtherNet = bookmarksMock.findFolder('2', 'network & homelab')!;
      expect(recreatedOtherNet).toBeDefined();
      expect(bookmarksMock.nodes.get('o1')).toMatchObject({ parentId: recreatedOtherNet.id, index: 0 });
      expect(bookmarksMock.nodes.get('o2')).toMatchObject({ parentId: recreatedOtherNet.id, index: 1 });
      expect(bookmarksMock.nodes.get('b1')).toMatchObject({ parentId: 'bf-net', index: 0 });
    });
  });

  describe('buildFolderColorKey & split bookmark sections (Wave 6B)', () => {
    it('buildFolderColorKey normalizes, encodes slashes/colons safely, handles empty paths, and namespaces mobile', () => {
      expect(buildFolderColorKey(['a/b'])).toBe('a%2Fb');
      expect(buildFolderColorKey(['a', 'b'])).toBe('a/b');
      expect(buildFolderColorKey(['a/b'])).not.toBe(buildFolderColorKey(['a', 'b']));
      expect(buildFolderColorKey(['mobile:work'])).toBe('mobile%3Awork');
      expect(buildFolderColorKey(['work'], 'mobile')).toBe('mobile:work');
      expect(buildFolderColorKey(['mobile:work'])).not.toBe(buildFolderColorKey(['work'], 'mobile'));
      expect(buildFolderColorKey(['  Work  &   Docs ', ' Sub  Folder '])).toBe('work%20%26%20docs/sub%20folder');
      expect(buildFolderColorKey([])).toBe('');
      expect(buildFolderColorKey(['   ', ''])).toBe('');
      expect(buildFolderColorKey([], 'mobile')).toBe('');
      expect(buildFolderColorKey(['Travel', 'Maps'], 'mobile')).toBe('mobile:travel/maps');
    });

    it('buildSplitBookmarkSections projects bar/other/mobile with sec IDs, cross-root slice metadata, root-relative mobile paths, and counts', () => {
      const roots = buildSampleRoots();
      const mobileRoot = roots.find((r) => r.kind === 'mobile')!;
      mobileRoot.children.push(cFolder('mf-travel', '3', 'Travel', [cLeaf('m2', 'mf-travel', 'Rail', 'https://rail.mobi/')]));
      mobileRoot.totalBookmarkCount = 2;

      const sections = buildSplitBookmarkSections(roots);
      expect(sections).toMatchObject({ barTotalCount: 5, otherTotalCount: 5, mobileTotalCount: 2 });

      const barNet = findUnifiedFolder(sections.barItems, 'Network & Homelab')!;
      expect(barNet).toMatchObject({ id: 'sec:bar:bf-net', parentId: 'sec:bar:root', toolbarState: 'full' });
      expect(findUnifiedFolder(barNet.children, 'Routers')).toMatchObject({ id: 'sec:bar:bf-sub', parentId: 'sec:bar:bf-net', toolbarState: 'full' });
      expect(findUnifiedFolder(sections.barItems, 'Daily Tools')).toMatchObject({ id: 'sec:bar:bf-bar-only', toolbarState: 'full' });
      expect(sections.barItems.find((i) => i.kind === 'bookmark' && i.id === 'b-loose-bar')).toMatchObject({
        sourceRoot: 'bookmarks-bar', toolbarState: 'full', folderPath: [],
      });

      const otherNet = findUnifiedFolder(sections.otherItems, '  network & homelab ')!;
      expect(otherNet).toMatchObject({
        id: 'sec:other:of-net',
        parentId: 'sec:other:root',
        toolbarState: 'partial',
        barBookmarkIds: ['b1', 'b2', 'b3'],
        barFolderIds: ['bf-net'],
        otherBookmarkIds: ['o1', 'o2', 'o3'],
        otherFolderIds: ['of-net'],
      });
      expect(findUnifiedFolder(otherNet.children, 'routers')).toMatchObject({
        id: 'sec:other:of-sub',
        parentId: 'sec:other:of-net',
        toolbarState: 'partial',
        barBookmarkIds: ['b3'],
        barFolderIds: ['bf-sub'],
        otherBookmarkIds: ['o3'],
        otherFolderIds: ['of-sub'],
      });
      expect(findUnifiedFolder(sections.otherItems, 'Archive')).toMatchObject({
        id: 'sec:other:of-other-only',
        toolbarState: 'none',
        barBookmarkIds: [],
        barFolderIds: [],
        otherBookmarkIds: ['o4'],
        otherFolderIds: ['of-other-only'],
      });
      expect(sections.otherItems.find((i) => i.kind === 'bookmark' && i.id === 'o-loose-other')).toMatchObject({
        sourceRoot: 'other', toolbarState: 'none', folderPath: [],
      });

      const mobileLeaf = sections.mobileItems.find((i) => i.kind === 'bookmark' && i.id === 'm1');
      const mobileFolder = findUnifiedFolder(sections.mobileItems, 'Travel')!;
      expect(mobileLeaf).toMatchObject({ sourceRoot: 'mobile', toolbarState: 'none', folderPath: [] });
      expect(mobileFolder).toMatchObject({ id: 'sec:mobile:mf-travel', parentId: 'sec:mobile:root', path: ['Travel'], toolbarState: 'none' });
      expect(mobileFolder.children[0]).toMatchObject({ id: 'm2', folderPath: ['Travel'], toolbarState: 'none' });
    });

    it('filterSplitBookmarkSections filters sections independently, preserves IDs & slice metadata, and recomputes counts', () => {
      const roots = buildSampleRoots();
      const mobileRoot = roots.find((r) => r.kind === 'mobile')!;
      mobileRoot.children.push(cFolder('mf-travel', '3', 'Travel', [cLeaf('m2', 'mf-travel', 'Rail', 'https://rail.mobi/')]));
      mobileRoot.totalBookmarkCount = 2;
      const sections = buildSplitBookmarkSections(roots);

      expect(filterSplitBookmarkSections(sections, '   ')).toBe(sections);

      const nasFiltered = filterSplitBookmarkSections(sections, 'nas.lan');
      expect(nasFiltered.barItems).toHaveLength(0);
      expect(nasFiltered.mobileItems).toHaveLength(0);
      expect(nasFiltered).toMatchObject({ barTotalCount: 0, otherTotalCount: 1, mobileTotalCount: 0 });
      const filteredOtherNet = findUnifiedFolder(nasFiltered.otherItems, '  network & homelab ')!;
      expect(filteredOtherNet).toMatchObject({
        id: 'sec:other:of-net',
        directBookmarkCount: 1,
        totalBookmarkCount: 1,
        toolbarState: 'partial',
        barBookmarkIds: ['b1', 'b2', 'b3'],
        barFolderIds: ['bf-net'],
        otherBookmarkIds: ['o1', 'o2', 'o3'],
        otherFolderIds: ['of-net'],
      });
      expect(filteredOtherNet.children.map((c) => c.id)).toEqual(['o1']);

      const lanFiltered = filterSplitBookmarkSections(sections, '.lan');
      expect(lanFiltered).toMatchObject({ barTotalCount: 3, otherTotalCount: 2, mobileTotalCount: 0 });

      const mobiFiltered = filterSplitBookmarkSections(sections, '.mobi');
      expect(mobiFiltered).toMatchObject({ barTotalCount: 0, otherTotalCount: 0, mobileTotalCount: 2 });
      expect(mobiFiltered.mobileItems.map((i) => i.id)).toEqual(['m1', 'sec:mobile:mf-travel']);
    });
  });
});

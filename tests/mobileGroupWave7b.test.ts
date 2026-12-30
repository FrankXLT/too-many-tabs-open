import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_VERSION, STORAGE_KEYS, createDefaultTaxonomy } from '../src/config/constants';
import {
  dissolveMobileGroup, pushToMobileGroup, rebindMobileGroupsInWindow, reconcileMobileGroups,
} from '../src/grouping/mobileGroupBridge';
import { undoLastAction } from '../src/grouping/undoReopen';
import { splitCategoryIntoIntents } from '../src/grouping/virtualTreeOps';
import type { PanelTabItem, VirtualTreeState } from '../src/models/types';
import { peekUndoStack } from '../src/storage/localStore';
import { getVirtualTree } from '../src/storage/virtualTreeStore';
import type { CrossSourceCallbacks, PanelData, TreeCallbacks } from '../entrypoints/sidepanel/panelState';
import { renderMainTree, type RenderTreeOptions } from '../entrypoints/sidepanel/treeView';
import { buildWave3Callbacks, type BgActionRunner } from '../entrypoints/sidepanel/wave3Menu';

function createMemoryArea() {
  const store = new Map<string, unknown>();
  return {
    store,
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      const out: Record<string, unknown> = {};
      if (keys == null) { for (const [k, v] of store.entries()) out[k] = structuredClone(v); return out; }
      const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      for (const k of list) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
        else if (!Array.isArray(keys) && typeof keys === 'object') out[k] = structuredClone(keys[k]);
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of typeof keys === 'string' ? [keys] : keys) store.delete(k);
    }),
  };
}

function makeChromeTab(id: number, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id, windowId: 1, index: id - 1, url: `https://example.com/${id}`, title: `Tab ${id}`,
    pinned: false, audible: false, highlighted: false, active: false, incognito: false,
    selected: false, discarded: false, autoDiscardable: true, frozen: false, groupId: -1,
    lastAccessed: Date.now(), ...overrides,
  };
}

function createChromeEnv(initialGroupId = 77) {
  const tabsMap = new Map<number, chrome.tabs.Tab>();
  const groupsMap = new Map<number, chrome.tabGroups.TabGroup>();
  const local = createMemoryArea();
  const session = createMemoryArea();
  let nextGroupId = initialGroupId;
  const pruneEmpty = () => {
    const active = new Set(Array.from(tabsMap.values()).map((t) => t.groupId).filter((g) => g >= 0));
    for (const id of groupsMap.keys()) if (!active.has(id)) groupsMap.delete(id);
  };
  const chromeStub = {
    runtime: { getURL: vi.fn((p: string) => `chrome-extension://test-id/${p}`) },
    storage: { local, session },
    tabs: {
      query: vi.fn(async (info: chrome.tabs.QueryInfo) =>
        Array.from(tabsMap.values())
          .filter((t) => (typeof info.windowId === 'number' ? t.windowId === info.windowId : true))
          .sort((a, b) => a.index - b.index).map((t) => structuredClone(t))),
      group: vi.fn(async (opts: { tabIds: number | [number, ...number[]]; createProperties?: { windowId?: number } }) => {
        const ids = Array.isArray(opts.tabIds) ? opts.tabIds : [opts.tabIds];
        const groupId = nextGroupId++;
        groupsMap.set(groupId, { id: groupId, windowId: opts.createProperties?.windowId ?? 1, title: '', color: 'grey', collapsed: false, shared: false });
        for (const id of ids) { const t = tabsMap.get(id); if (t) t.groupId = groupId; }
        pruneEmpty();
        return groupId;
      }),
      ungroup: vi.fn(async (tabIds: number | [number, ...number[]]) => {
        for (const id of (Array.isArray(tabIds) ? tabIds : [tabIds])) { const t = tabsMap.get(id); if (t) t.groupId = -1; }
        pruneEmpty();
      }),
      move: vi.fn(async (tabIds: number | number[], props: { index: number }) => {
        (Array.isArray(tabIds) ? tabIds : [tabIds]).forEach((id, i) => { const t = tabsMap.get(id); if (t) t.index = props.index + i; });
      }),
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      query: vi.fn(async (info: chrome.tabGroups.QueryInfo) =>
        Array.from(groupsMap.values())
          .filter((g) => (typeof info.windowId === 'number' ? g.windowId === info.windowId : true))
          .map((g) => structuredClone(g))),
      update: vi.fn(async (groupId: number, props: chrome.tabGroups.UpdateProperties) => {
        const g = groupsMap.get(groupId);
        if (!g) throw new Error(`Missing group ${groupId}`);
        Object.assign(g, props);
        return structuredClone(g);
      }),
    },
  };
  return { chromeStub, tabsMap, groupsMap, local, session };
}

class FakeDomNode {
  readonly tagName: string;
  readonly children: FakeDomNode[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attrs: Record<string, string> = {};
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  private classes = new Set<string>();
  private textVal = '';
  parent: FakeDomNode | null = null;
  type = ''; title = ''; hidden = false; draggable = false; disabled = false; checked = false; value = '';
  src = ''; alt = ''; decoding = ''; loading = ''; width = 0; height = 0; referrerPolicy = ''; isConnected = true;

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get className(): string { return Array.from(this.classes).join(' '); }
  set className(val: string) { this.classes = new Set(val.split(/\s+/).filter(Boolean)); }
  readonly classList = {
    add: (...t: string[]) => t.forEach((x) => this.classes.add(x)),
    remove: (...t: string[]) => t.forEach((x) => this.classes.delete(x)),
    contains: (t: string) => this.classes.has(t),
    toggle: (t: string, f?: boolean) => { const n = f ?? !this.classes.has(t); if (n) this.classes.add(t); else this.classes.delete(t); return n; },
  };
  get textContent(): string { return this.textVal + this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.textVal = v; this.children.length = 0; }
  get lastElementChild(): FakeDomNode | null { return this.children[this.children.length - 1] ?? null; }
  get nextSibling(): FakeDomNode | null {
    if (!this.parent) return null;
    const idx = this.parent.children.indexOf(this);
    return idx >= 0 ? (this.parent.children[idx + 1] ?? null) : null;
  }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  appendChild(node: FakeDomNode): FakeDomNode { node.parent = this; this.children.push(node); return node; }
  append(...nodes: Array<FakeDomNode | string>): void {
    for (const n of nodes) this.appendChild(typeof n === 'string' ? Object.assign(new FakeDomNode('#TEXT'), { textVal: n }) : n);
  }
  insertBefore(node: FakeDomNode, ref: FakeDomNode | null): FakeDomNode {
    node.parent = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx < 0) this.children.push(node); else this.children.splice(idx, 0, node);
    return node;
  }
  prepend(...nodes: Array<FakeDomNode | string>): void {
    const built = nodes.map((n) => (typeof n === 'string' ? Object.assign(new FakeDomNode('#TEXT'), { textVal: n }) : n));
    for (let i = built.length - 1; i >= 0; i -= 1) this.insertBefore(built[i]!, this.children[0] ?? null);
  }
  replaceChildren(...nodes: FakeDomNode[]): void { this.children.length = 0; this.append(...nodes); }
  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
  replaceWith(node: FakeDomNode): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) { node.parent = this.parent; this.parent.children[idx] = node; this.parent = null; }
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  matches(selector: string): boolean {
    const tagMatch = selector.match(/^[a-zA-Z0-9_-]+/);
    if (tagMatch && this.tagName !== tagMatch[0].toUpperCase()) return false;
    for (const m of selector.matchAll(/\.([a-zA-Z0-9_-]+)/g)) if (!this.classes.has(m[1]!)) return false;
    return true;
  }
  querySelectorAll(selector: string): FakeDomNode[] {
    const out: FakeDomNode[] = [];
    const walk = (node: FakeDomNode) => { for (const c of node.children) { if (c.matches(selector)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(selector: string): FakeDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

const TS = '2026-12-28T00:00:00.000Z';

function baseTree(): VirtualTreeState {
  return {
    schemaVersion: SCHEMA_VERSION,
    detachedTabIds: [],
    windows: {
      '1': {
        windowId: 1, collapsedCategories: [], updatedAt: TS,
        subgroups: { 'old-id': { subgroupId: 'old-id', parentCategoryKey: 'research', title: 'Deep Docs', collapsed: false, createdAt: TS, origin: 'local' } },
        assignments: {
          '10': { tabId: 10, windowId: 1, categoryKey: 'research', subgroupId: null, assignedBy: 'rule', updatedAt: TS },
          '11': { tabId: 11, windowId: 1, categoryKey: 'research', subgroupId: 'old-id', assignedBy: 'ai', updatedAt: TS },
          '12': { tabId: 12, windowId: 1, categoryKey: 'research', subgroupId: 'old-id', assignedBy: 'ai', updatedAt: TS },
        },
      },
    },
  };
}

let env: ReturnType<typeof createChromeEnv>;
const saveTree = (tree: VirtualTreeState) => env.session.set({ [STORAGE_KEYS.session.virtualTree]: tree });

beforeEach(async () => {
  env = createChromeEnv(77);
  vi.stubGlobal('chrome', env.chromeStub);
  await env.local.set({ [STORAGE_KEYS.local.taxonomy]: createDefaultTaxonomy('dev-test') });
  await saveTree(baseTree());
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('Wave 7B rotation persistence & rebindMobileGroupsInWindow', () => {
  it('rebinds rotated subgroup IDs, avoids promoting child groups to parent category, and prunes dead groups', async () => {
    env.tabsMap.set(10, makeChromeTab(10, { index: 0, url: 'https://news.ycombinator.com' }));
    env.tabsMap.set(11, makeChromeTab(11, { index: 1, url: 'https://docs.example.com/a' }));
    env.tabsMap.set(12, makeChromeTab(12, { index: 2, url: 'https://docs.example.com/b' }));

    const pushed = await pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: 'old-id' });
    expect(pushed.groupId).toBe(77);

    const tree = await getVirtualTree();
    const win = tree.windows['1']!;
    win.subgroups['new-id'] = { ...win.subgroups['old-id']!, subgroupId: 'new-id' };
    delete win.subgroups['old-id'];
    win.assignments['11']!.subgroupId = 'new-id';
    win.assignments['12']!.subgroupId = 'new-id';
    win.mobileGroups!['sub:dead-sub'] = 999;
    await saveTree(tree);

    const liveTabs = await chrome.tabs.query({ windowId: 1 });
    await reconcileMobileGroups(1, [{ id: 77 }], liveTabs);
    const afterReconcile = await getVirtualTree();
    expect(afterReconcile.windows['1']?.mobileGroups).toEqual({ 'sub:new-id': 77 });

    env.tabsMap.get(10)!.groupId = 77;
    const mutated = rebindMobileGroupsInWindow(
      afterReconcile.windows['1']!, [env.tabsMap.get(10)!, env.tabsMap.get(11)!, env.tabsMap.get(12)!], new Set([77]),
    );
    expect(mutated).toBe(false);
    expect(afterReconcile.windows['1']?.mobileGroups?.['cat:research']).toBeUndefined();
    expect(rebindMobileGroupsInWindow(afterReconcile.windows['1']!, [], new Set())).toBe(true);
    expect(afterReconcile.windows['1']?.mobileGroups).toEqual({});
  });

  it('preserves live subgroup mobile binding end-to-end across splitCategoryIntoIntents rotation', async () => {
    await env.local.set({ [STORAGE_KEYS.local.preferences]: { liveTabsMaxDepth: 2, minSubgroupItems: 3 } });
    env.tabsMap.set(11, makeChromeTab(11, { index: 0, url: 'https://arxiv.org/abs/2401.0001' }));
    env.tabsMap.set(12, makeChromeTab(12, { index: 1, url: 'https://arxiv.org/abs/2401.0002' }));
    env.tabsMap.set(13, makeChromeTab(13, { index: 2, url: 'https://arxiv.org/abs/2401.0003' }));
    env.tabsMap.set(14, makeChromeTab(14, { index: 3, url: 'https://wikipedia.org/wiki/Rust' }));

    const tree = await getVirtualTree();
    tree.windows['1']!.assignments = {
      '11': { tabId: 11, windowId: 1, categoryKey: 'research', subgroupId: 'old-id', assignedBy: 'ai', updatedAt: TS },
      '12': { tabId: 12, windowId: 1, categoryKey: 'research', subgroupId: 'old-id', assignedBy: 'ai', updatedAt: TS },
      '13': { tabId: 13, windowId: 1, categoryKey: 'research', subgroupId: 'old-id', assignedBy: 'ai', updatedAt: TS },
      '14': { tabId: 14, windowId: 1, categoryKey: 'research', subgroupId: null, assignedBy: 'rule', updatedAt: TS },
    };
    await saveTree(tree);

    const pushed = await pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: 'old-id' });
    expect(pushed.groupId).toBe(77);

    const splitRes = await splitCategoryIntoIntents({ windowId: 1, categoryKey: 'research' });
    expect(splitRes.subgroupsCreated).toBeGreaterThanOrEqual(1);

    const after = await getVirtualTree();
    const newSubIds = Object.keys(after.windows['1']?.subgroups ?? {});
    expect(newSubIds.length).toBeGreaterThanOrEqual(1);
    expect(newSubIds).not.toContain('old-id');
    expect(after.windows['1']?.mobileGroups?.['sub:old-id']).toBeUndefined();
    expect(after.windows['1']?.mobileGroups?.[`sub:${newSubIds[0]}`]).toBe(77);
  });

  it('prunes stale sub:<oldId> without majority and clears stale parent cat:<key> when subgroup holds the group', () => {
    const win = baseTree().windows['1']!;
    win.subgroups = { 'sg-split': { subgroupId: 'sg-split', parentCategoryKey: 'research', title: 'Split', collapsed: false, createdAt: TS, origin: 'ai' } };
    win.mobileGroups = { 'sub:old-id': 88, 'cat:research': 77 };
    const mkAssign = (tabId: number, subgroupId: string | null) => ({ tabId, windowId: 1, categoryKey: 'research', subgroupId, assignedBy: 'ai' as const, updatedAt: TS });
    win.assignments = { '10': mkAssign(10, null), '13': mkAssign(13, null), '11': mkAssign(11, 'sg-split'), '12': mkAssign(12, 'sg-split') };
    const tabs = [makeChromeTab(10, { groupId: 88 }), makeChromeTab(13, { groupId: -1 }), makeChromeTab(11, { groupId: 77 }), makeChromeTab(12, { groupId: 77 })];
    expect(rebindMobileGroupsInWindow(win, tabs, new Set([77, 88]))).toBe(true);
    expect(win.mobileGroups).toEqual({ 'sub:sg-split': 77 });
  });
});

describe('Wave 7B complete union dissolve (dissolveMobileGroup)', () => {
  it('ungroups both recorded groupId tabs and any live scoped native-grouped tabs while preserving virtual tree', async () => {
    env.tabsMap.set(10, makeChromeTab(10, { index: 0, groupId: 88 }));
    env.tabsMap.set(11, makeChromeTab(11, { index: 1, groupId: 77 }));
    env.tabsMap.set(12, makeChromeTab(12, { index: 2, groupId: 99 }));
    env.groupsMap.set(77, { id: 77, windowId: 1, title: 'Old Sub', color: 'purple', collapsed: true, shared: false });
    env.groupsMap.set(88, { id: 88, windowId: 1, title: 'Research', color: 'purple', collapsed: false, shared: false });
    env.groupsMap.set(99, { id: 99, windowId: 1, title: 'Extra', color: 'blue', collapsed: true, shared: false });

    const tree = await getVirtualTree();
    tree.windows['1']!.mobileGroups = { 'sub:stale-id': 77, 'sub:other-stale': 99 };
    await saveTree(tree);

    const res = await dissolveMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });
    expect(res.dissolvedCount).toBe(3);
    expect(res.undoLabel).toBe('Ungrouped "Research" from Mobile');
    expect(env.chromeStub.tabs.ungroup).toHaveBeenCalledWith([10, 11, 12]);
    expect([10, 11, 12].map((id) => env.tabsMap.get(id)?.groupId)).toEqual([-1, -1, -1]);

    const after = await getVirtualTree();
    expect(after.windows['1']?.mobileGroups).toBeUndefined();
    expect(Object.keys(after.windows['1']?.assignments ?? {})).toHaveLength(3);
    expect(after.windows['1']?.subgroups['old-id']).toBeDefined();
  });

  it('preserves sibling active mobileGroups with live grouped tabs and skips protected tabs on unrecorded matchesScope', async () => {
    [[10, 88], [11, 77], [12, 88]].forEach(([id, groupId], index) => env.tabsMap.set(id!, makeChromeTab(id!, { index, groupId })));
    env.tabsMap.set(13, makeChromeTab(13, { index: 3, groupId: 99, pinned: true }));
    const tree = await getVirtualTree();
    const win = tree.windows['1']!;
    win.subgroups['sg-b'] = { subgroupId: 'sg-b', parentCategoryKey: 'research', title: 'Keep', collapsed: false, createdAt: TS, origin: 'ai' };
    win.assignments['12']!.subgroupId = 'sg-b';
    win.assignments['13'] = { tabId: 13, windowId: 1, categoryKey: 'research', subgroupId: 'old-id', assignedBy: 'rule', updatedAt: TS };
    win.mobileGroups = { 'sub:old-id': 77, 'sub:sg-b': 88, 'cat:research': 88 };
    await saveTree(tree);

    const res = await dissolveMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: 'old-id' });
    expect(res.dissolvedCount).toBe(1);
    expect([11, 12, 13].map((id) => env.tabsMap.get(id)?.groupId)).toEqual([-1, 88, 99]);
    expect((await getVirtualTree()).windows['1']?.mobileGroups).toEqual({ 'sub:sg-b': 88, 'cat:research': 88 });
  });

  it('falls back to per-tab ungroup when batch ungroup throws "No tab with id" so surviving tabs still ungroup', async () => {
    env.tabsMap.set(10, makeChromeTab(10, { index: 0, groupId: 77 }));
    env.tabsMap.set(11, makeChromeTab(11, { index: 1, groupId: 77 }));
    const tree = await getVirtualTree();
    tree.windows['1']!.mobileGroups = { 'cat:research': 77 };
    await saveTree(tree);

    const origUngroup = env.chromeStub.tabs.ungroup.getMockImplementation()!;
    env.chromeStub.tabs.ungroup.mockImplementation(async (ids: number | [number, ...number[]]) => {
      if ((Array.isArray(ids) ? ids : [ids]).includes(10)) throw new Error('No tab with id: 10.');
      return origUngroup(ids);
    });

    const res = await dissolveMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });
    expect(res.dissolvedCount).toBe(1);
    expect(env.tabsMap.get(11)?.groupId).toBe(-1);
    expect((await getVirtualTree()).windows['1']?.mobileGroups).toBeUndefined();
  });
});

describe('Wave 7B 5-step Undo & snapshot validation', () => {
  it('undoes pushToMobileGroup and dissolveMobileGroup (re-grouping survivors, skipping closed tabs)', async () => {
    env.tabsMap.set(10, makeChromeTab(10, { index: 0, url: 'https://a.example.com' }));
    env.tabsMap.set(11, makeChromeTab(11, { index: 1, url: 'https://b.example.com' }));
    env.tabsMap.set(12, makeChromeTab(12, { index: 2, url: 'https://c.example.com' }));

    const pushed = await pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });
    expect(pushed.undoLabel).toBe('Synced "Research" to Mobile');
    const undoPush = await undoLastAction();
    expect(undoPush.remainingSteps).toBe(0);
    expect(undoPush.restoredTabs).toBe(3);
    expect(env.tabsMap.get(10)?.groupId).toBe(-1);
    expect((await getVirtualTree()).windows['1']?.mobileGroups).toBeUndefined();

    await pushToMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });
    await dissolveMobileGroup({ windowId: 1, categoryKey: 'research', subgroupId: null });
    env.tabsMap.delete(12);

    const undoDissolve = await undoLastAction();
    expect(undoDissolve.restoredTabs).toBe(2);
    expect(undoDissolve.skippedClosedTabs).toBe(1);
    expect(undoDissolve.remainingSteps).toBe(1);

    const restoredGroupId = (await getVirtualTree()).windows['1']?.mobileGroups?.['cat:research'];
    expect(typeof restoredGroupId).toBe('number');
    expect(env.tabsMap.get(10)?.groupId).toBe(restoredGroupId);
    expect(env.tabsMap.get(11)?.groupId).toBe(restoredGroupId);
    expect(env.groupsMap.get(restoredGroupId!)).toMatchObject({ collapsed: true, title: 'Research', color: 'purple' });
  });

  it('rejects malformed wave7-mobile-push and wave7-mobile-dissolve snapshots via peekUndoStack', async () => {
    const base = { createdAt: TS, tabs: [], previousProvenance: {} };
    const valid = {
      ...base, kind: 'wave7-mobile-push',
      mobileUndo: { action: 'push', windowId: 1, categoryKey: 'research', subgroupId: null, scopeKey: 'cat:research', groupId: 77, title: 'Research', color: 'purple', tabIds: [10] },
    };
    await env.session.set({
      [STORAGE_KEYS.session.undoStack]: [
        { ...base, kind: 'wave7-mobile-push' },
        { ...base, kind: 'wave7-mobile-push', mobileUndo: { ...valid.mobileUndo, action: 'dissolve' } },
        ...[{ windowId: 0 }, { color: 'neon' }, { scopeKey: 'cat:other' }, { subgroupId: '' }].map((bad) => ({ ...base, kind: 'wave7-mobile-push', mobileUndo: { ...valid.mobileUndo, ...bad } })),
        ...[{ groupId: -1 }, { tabIds: [-1] }].map((bad) => ({ ...base, kind: 'wave7-mobile-dissolve', mobileUndo: { ...valid.mobileUndo, action: 'dissolve', ...bad } })),
        valid,
      ],
    });
    const filtered = await peekUndoStack();
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.kind).toBe('wave7-mobile-push');
  });
});

describe('Wave 7B treeView accessible wording, live nativeGroupId badge, and wave3Menu undo flags', () => {
  const makePanelTab = (tabId: number, nativeGroupId?: number): PanelTabItem => ({
    tabId, windowId: 1, index: tabId - 1, title: `Tab ${tabId}`, url: `https://example.com/${tabId}`,
    active: false, audible: false, muted: false, pinned: false, protected: false,
    ...(nativeGroupId !== undefined ? { nativeGroupId } : {}),
  });

  const makePanelData = (tabs: PanelTabItem[], mobileGroups: Record<string, number> = {}): PanelData => ({
    currentWindowId: 1,
    device: { deviceId: 'dev-1', deviceLabel: 'Desk', windowProfile: null },
    taxonomy: createDefaultTaxonomy('dev-1'), secrets: {}, modelCache: null,
    preferences: {} as PanelData['preferences'],
    tree: {
      schemaVersion: SCHEMA_VERSION, detachedTabIds: [],
      windows: {
        '1': {
          windowId: 1, collapsedCategories: [], updatedAt: TS, mobileGroups,
          subgroups: { 'sg-1': { subgroupId: 'sg-1', parentCategoryKey: 'research', title: 'Subgroup 1', collapsed: false, createdAt: TS, origin: 'ai' } },
          assignments: {
            '10': { tabId: 10, windowId: 1, categoryKey: 'research', subgroupId: null, assignedBy: 'rule', updatedAt: TS },
            '11': { tabId: 11, windowId: 1, categoryKey: 'research', subgroupId: 'sg-1', assignedBy: 'ai', updatedAt: TS },
          },
        },
      },
    },
    currentTabs: tabs, allTabsCount: tabs.length, nativeGroupCount: 0, hasNativeGroups: false,
    crossSourceByCategory: {}, savedBundlesByCategory: {}, bookmarkRoots: [], unopenedRollup: [],
    undoCount: 0, undoTopLabel: null, activeRun: { running: false, kind: null, startedAt: null },
    activityLog: [], remoteDeviceCount: 0, domainRules: null, closedWindows: [],
    pinnedDomains: new Map(), activeWindowMobileGroups: mobileGroups, bookmarkFolderColors: {}, wave6: null, wave7: null,
  });

  const renderTreeDom = (data: PanelData, mobileGroups?: Record<string, number>) => {
    vi.stubGlobal('document', {
      createElement: (tag: string) => new FakeDomNode(tag),
      createElementNS: (_ns: string, tag: string) => new FakeDomNode(tag),
      createTextNode: (text: string) => Object.assign(new FakeDomNode('#TEXT'), { textContent: text }),
      addEventListener: vi.fn(),
      querySelector: vi.fn(() => null),
    });
    const container = new FakeDomNode('div');
    const emptyEl = new FakeDomNode('div');
    const options: RenderTreeOptions = {
      searchQuery: '', expandedCrossSource: new Set(), selectedCheckboxes: new Map(),
      busyCategoryKey: null, ...(mobileGroups ? { mobileGroups } : {}),
    };
    const treeCb: TreeCallbacks = {
      onFocusTab: vi.fn(), onCloseTab: vi.fn(), onToggleMute: vi.fn(), onToggleCategory: vi.fn(),
      onToggleSubgroup: vi.fn(), onSplitCategory: vi.fn(), onSaveCloseCategory: vi.fn(), onCloseCategory: vi.fn(),
      onDissolveSubgroup: vi.fn(), onSaveCloseSubgroup: vi.fn(), onCloseSubgroup: vi.fn(), onRenameSubgroup: vi.fn(),
      onMoveTab: vi.fn(), onReorderCategories: vi.fn(), onReorderSubgroup: vi.fn(),
      onTogglePinDomain: vi.fn(), onToggleMobileGroup: vi.fn(),
    };
    const csCb: CrossSourceCallbacks = {
      onPullTabs: vi.fn(), onFocusWindowTab: vi.fn(), onOpenDeviceTabs: vi.fn(), onRestoreItem: vi.fn(), onRestoreAndClear: vi.fn(),
    };
    renderMainTree(container as unknown as HTMLElement, emptyEl as unknown as HTMLElement, data, options, treeCb, csCb);
    return container;
  };

  it('renders off-state Sync to Mobile button and active Mobile pill without double-badging parent Category', () => {
    const container = renderTreeDom(makePanelData([makePanelTab(10, -1), makePanelTab(11, 77)], {}));
    const catHeader = container.querySelector('.group-header')!;
    const subHeader = container.querySelector('.subgroup-header')!;

    const catOffBtn = catHeader.querySelector('.header-actions')?.children.find((b) => b.title === 'Sync to Mobile (Chrome Group)');
    expect(catOffBtn?.getAttribute('aria-label')).toBe('Sync to Mobile (Chrome Group)');
    expect(catHeader.querySelector('.mobile-pill-btn.is-mobile-active')).toBeNull();

    const pill = subHeader.querySelector('.header-actions')!.querySelector('.mobile-pill-btn.is-mobile-active')!;
    expect(pill).not.toBeNull();
    expect(pill.title).toBe('Ungroup from Chrome & Mobile');
    expect(pill.getAttribute('aria-label')).toBe('Ungroup from Chrome & Mobile');
    expect(pill.querySelector('svg')).not.toBeNull();
    expect(pill.textContent).toContain('Mobile');
    const xSpan = pill.querySelector('.mobile-pill-x')!;
    expect(xSpan.textContent).toBe('×');
    expect(xSpan.getAttribute('aria-hidden')).toBe('true');

    const withMap = renderTreeDom(makePanelData([makePanelTab(10, -1), makePanelTab(11, -1)]), { 'cat:research': 700 });
    expect(withMap.querySelector('.group-header')?.querySelector('.mobile-pill-btn.is-mobile-active')).not.toBeNull();
  });

  it('sets undo: true/false toast flags in wave3Menu onToggleMobileGroup', () => {
    const formatted: Array<{ message: string; undo?: boolean } | null> = [];
    const invokeToggle = (isActive: boolean, payload: unknown) => {
      const cbs = buildWave3Callbacks({
        withWindow: (fn) => { void fn(1); },
        runBgAction: (async (_req, formatSuccess) => { formatted.push(formatSuccess(payload as never)); return true; }) as BgActionRunner,
      });
      cbs.treeWave3.onToggleMobileGroup('research', null, isActive);
    };
    invokeToggle(false, { groupId: 77, tabCount: 2, scopeKey: 'cat:research', title: 'Research', undoLabel: 'Synced "Research" to Mobile' });
    invokeToggle(false, { groupId: 77, tabCount: 2, scopeKey: 'cat:research', title: 'Research' });
    invokeToggle(true, { dissolvedCount: 2, scopeKey: 'cat:research', undoLabel: 'Ungrouped "Research" from Mobile' });
    invokeToggle(true, { dissolvedCount: 0, scopeKey: 'cat:research' });

    expect(formatted).toEqual([
      { message: 'Synced "Research" to Mobile', undo: true },
      { message: 'Synced to Mobile (Chrome Group)', undo: false },
      { message: 'Ungrouped "Research" from Mobile', undo: true },
      { message: 'Ungrouped from Chrome & Mobile', undo: false },
    ]);
  });
});

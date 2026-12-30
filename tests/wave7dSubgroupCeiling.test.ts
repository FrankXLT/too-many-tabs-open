import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWave7Controller } from '../entrypoints/sidepanel/wave7Wiring';
import { renderReorgSheet, type ReorgSheetCallbacks, type ReorgSheetState } from '../entrypoints/sidepanel/reorgSheetView';
import { type ReorgCandidateBookmark } from '../src/ai/bookmarkReorgSchema';
import { buildReorgSystemInstruction } from '../src/ai/bookmarkReorgSchema';
import { buildCombinedSystemInstruction, buildLocalCombinedPlan } from '../src/ai/combinedIntentSchema';
import { buildSystemInstruction } from '../src/ai/promptBuilder';
import { createDefaultTaxonomy, DEFAULT_CATEGORIES, STORAGE_KEYS, WAVE7_HIERARCHY } from '../src/config/constants';
import { applySoftMaxReorgPressure, buildLocalReorgFolders, collectProposalLeaves } from '../src/grouping/bookmarkReorgClustering';
import { clampSoftMaxSubgroupItems, isJunkSubgroupLabel, isUniformSingleTopicCluster, normalizeSubgroupBounds } from '../src/grouping/hierarchyPolicy';
import { buildLocalSplitPlan } from '../src/grouping/virtualTreeOps';
import { handleWave5Message } from '../src/grouping/wave5MessageHandler';
import { handleWave7Message } from '../src/grouping/wave7MessageHandler';
import { DEFAULT_REORG_SCOPE, type EligibleTabInfo, type ReorgProposalFolder, type Wave7PanelSnapshot } from '../src/models/types';
import { getPreferences, savePreferences } from '../src/storage/localStore';
import { normalizeWave7Prefs } from '../src/storage/taxonomyMigration';
import { updateHierarchyPrefs } from '../src/storage/wave7Store';
import { extractUrlSignals } from '../src/utils/urlUtils';

const ROOT_DIR = resolve(__dirname, '..');
let activeEl: DomNode | null = null;

class DomNode {
  readonly children: DomNode[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  private classes = new Set<string>();
  private ownText = '';
  parent: DomNode | null = null;
  type = ''; title = ''; hidden = false; disabled = false; checked = false; selected = false; value = ''; placeholder = '';
  tabIndex = 0; selectionStart: number | null = null; selectionEnd: number | null = null;
  readonly classList = {
    add: (...names: string[]): void => { for (const n of names) for (const t of n.split(/\s+/)) if (t) this.classes.add(t); },
    remove: (...names: string[]): void => { for (const n of names) this.classes.delete(n); },
    contains: (name: string): boolean => this.classes.has(name),
  };
  constructor(readonly tagName: string) {}
  get className(): string { return Array.from(this.classes).join(' '); }
  set className(val: string) { this.classes = new Set(val.split(/\s+/).filter(Boolean)); }
  get options(): DomNode[] { return this.children.filter((c) => c.tagName === 'OPTION'); }
  get textContent(): string { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  set textContent(val: string) { this.ownText = val; this.children.length = 0; }
  append(...nodes: DomNode[]): void { for (const n of nodes) { n.parent = this; this.children.push(n); } }
  appendChild(node: DomNode): DomNode { node.parent = this; this.children.push(node); return node; }
  replaceChildren(...nodes: DomNode[]): void { this.children.length = 0; this.ownText = ''; this.append(...nodes); }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); if (name === 'class') this.className = value; }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  addEventListener(type: string, fn: (e: unknown) => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    const ev = { target: this, preventDefault() {}, stopPropagation() {}, ...extra };
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
  focus(): void { activeEl = this; }
  setSelectionRange(start: number, end: number): void { this.selectionStart = start; this.selectionEnd = end; }
  contains(node: DomNode | null): boolean { for (let cur = node; cur; cur = cur.parent) if (cur === this) return true; return false; }
  closest(selector: string): DomNode | null { for (let cur: DomNode | null = this; cur; cur = cur.parent) if (cur.matches(selector)) return cur; return null; }
  matches(selector: string): boolean {
    return selector.split(',').some((part) => {
      const sel = part.trim();
      if (!sel) return false;
      if (sel.startsWith('.')) return this.classes.has(sel.slice(1));
      if (sel.startsWith('#')) return this.attrs.get('id') === sel.slice(1);
      if (sel.startsWith('[') && sel.endsWith(']')) return sel.slice(1, -1) === 'data-focus-key' && 'focusKey' in this.dataset;
      return this.tagName === sel.toUpperCase();
    });
  }
  querySelectorAll(selector: string): DomNode[] {
    const out: DomNode[] = [];
    const walk = (n: DomNode): void => { for (const c of n.children) { if (c.matches(selector)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(selector: string): DomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

function createChromeStorageMock(initialLocal: Record<string, unknown> = {}) {
  const localData: Record<string, unknown> = { ...initialLocal };
  const sessionData: Record<string, unknown> = {};
  const makeArea = (area: Record<string, unknown>) => ({
    get: vi.fn(async (keys?: string | string[] | null) =>
      typeof keys === 'string' ? (keys in area ? { [keys]: area[keys] } : {})
        : Array.isArray(keys) ? Object.fromEntries(keys.filter((k) => k in area).map((k) => [k, area[k]])) : { ...area }),
    set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(area, items); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const k of Array.isArray(keys) ? keys : [keys]) delete area[k]; }),
  });
  return { localData, local: makeArea(localData), session: makeArea(sessionData) };
}

function installDomStubs(sendMessage = vi.fn()) {
  activeEl = null;
  for (const name of ['HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLOptionElement', 'Element']) vi.stubGlobal(name, DomNode);
  vi.stubGlobal('document', {
    get activeElement() { return activeEl; },
    body: new DomNode('BODY'),
    createElement: (tag: string) => new DomNode(tag.toUpperCase()),
    createTextNode: (text: string) => { const n = new DomNode('#TEXT'); n.textContent = text; return n; },
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  return { sendMessage };
}

function makeEligibleTab(tabId: number, url: string, title: string): EligibleTabInfo {
  const sig = extractUrlSignals(url);
  return {
    tabId, windowId: 1, index: tabId - 1, url, title, groupId: -1,
    currentGroupTitle: null, currentGroupColor: null, currentGroupKey: null, isManualGroup: false,
    subdomainHost: sig.subdomainHost, pathStem: sig.pathStem, registrableDomain: sig.registrableDomain,
    signal: {
      i: tabId - 1, title, subdomainHost: sig.subdomainHost, pathStem: sig.pathStem, currentGroup: null,
      parentOpenerGroup: null, stripIndex: tabId - 1, leftNeighborGroup: null, leftNeighborDomain: null,
      rightNeighborGroup: null, rightNeighborDomain: null, isBaseline: false,
    },
  };
}

const makeBm = (id: string, title: string, url: string, folderPath: string[] = []): ReorgCandidateBookmark => ({
  bookmarkId: id, title, url, sourceRoot: 'other', folderPath, inNamedFolder: folderPath.length > 0,
});
const collectFolderTitles = (folders: readonly ReorgProposalFolder[]): string[] =>
  folders.flatMap((f) => [f.title, ...collectFolderTitles(f.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder'))]);

function build37ShoppingBookmarks(): ReorgCandidateBookmark[] {
  const specs: Array<[string, string]> = [
    // 8 firearms & gear
    ['Vortex Tactical Rifle Scope', 'https://www.amazon.com/dp/optics-scope-1'],
    ['Safariland Tactical Holster', 'https://www.amazon.com/dp/holster-kydex-2'],
    ['5.11 Tactical Range Bag', 'https://www.amazon.com/dp/range-bag-3'],
    ['Holosun Red Dot Optics', 'https://www.ebay.com/itm/optics-red-dot-4'],
    ['Federal 9mm Ammo Case Deals', 'https://www.walmart.com/ip/ammo-case-5'],
    ['Magpul Padded Rifle Sling', 'https://www.amazon.com/dp/rifle-sling-6'],
    ['Steel Biometric Gun Safe', 'https://www.homedepot.com/p/gun-safe-7'],
    ['Tactical Range Ear Protection', 'https://www.amazon.com/dp/tactical-ear-8'],
    // 12 home, patio & workshop
    ['Adirondack Patio Chairs Set', 'https://www.homedepot.com/p/patio-chairs-9'],
    ['Cedar Backyard Patio Pergola', 'https://www.lowes.com/pd/patio-pergola-10'],
    ['Solar Patio Deck Lights', 'https://www.amazon.com/dp/patio-lights-11'],
    ['Gas Patio Grill Cover', 'https://www.homedepot.com/p/patio-grill-12'],
    ['Outdoor Patio Planter Box', 'https://www.lowes.com/pd/patio-planter-13'],
    ['Aluminum Patio Gazebo Canopy', 'https://www.homedepot.com/p/patio-gazebo-14'],
    ['Heavy Steel Garage Workbench', 'https://www.homedepot.com/p/workbench-15'],
    ['Bessey Parallel Workshop Clamps', 'https://www.amazon.com/dp/workshop-clamps-16'],
    ['DeWalt Cordless Drill Kit', 'https://www.lowes.com/pd/workshop-drill-17'],
    ['Bosch Plunge Router Table', 'https://www.homedepot.com/p/workshop-router-18'],
    ['Honda Mulching Lawn Mower', 'https://www.homedepot.com/p/lawn-mower-19'],
    ['Resin Backyard Storage Shed', 'https://www.lowes.com/pd/backyard-shed-20'],
    // 5 tech & drones
    ['DJI FPV Drone Goggles', 'https://www.bestbuy.com/site/fpv-drone-21'],
    ['Carbon FPV Drone Frame', 'https://www.amazon.com/dp/fpv-drone-22'],
    ['Brushless Camera Drone Gimbal', 'https://www.bestbuy.com/site/drone-gimbal-23'],
    ['Quadcopter Drone Flight Battery', 'https://www.amazon.com/dp/drone-battery-24'],
    ['Keychron Mechanical Keyboard', 'https://www.newegg.com/p/mechanical-keyboard-25'],
    // 12 general shopping (4 coffee/kitchen, 4 camping/hiking, 4 varied one-offs)
    ['Breville Espresso Coffee Grinder', 'https://www.amazon.com/dp/coffee-grinder-26'],
    ['Fellow Stagg Coffee Kettle', 'https://www.target.com/p/coffee-kettle-27'],
    ['Single Origin Coffee Beans', 'https://www.etsy.com/listing/coffee-beans-28'],
    ['Calibrated Coffee Espresso Tamper', 'https://www.amazon.com/dp/coffee-tamper-29'],
    ['Ultralight Backpacking Camping Tent', 'https://www.walmart.com/ip/camping-tent-30'],
    ['Insulated Camping Sleeping Pad', 'https://www.amazon.com/dp/camping-pad-31'],
    ['Waterproof Hiking Camping Boots', 'https://www.target.com/p/camping-boots-32'],
    ['Portable Campfire Camping Stove', 'https://www.walmart.com/ip/camping-stove-33'],
    ['Minimalist Leather Card Wallet', 'https://www.etsy.com/listing/leather-wallet-34'],
    ['Merino Wool Running Socks', 'https://www.target.com/p/running-socks-35'],
    ['Handmade Ceramic Tea Mug', 'https://www.etsy.com/listing/ceramic-mug-36'],
    ['Architect Swing Arm Desk Lamp', 'https://www.walmart.com/ip/desk-lamp-37'],
  ];
  return specs.map(([title, url], idx) => makeBm(`shop-${idx + 1}`, title, url));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Wave 7D softMaxSubgroupItems defaults, clamping & handlers', () => {
  it('exposes default 12 and options [8, 10, 12, 15, 20] and enforces softMax >= 2 * min', () => {
    expect(WAVE7_HIERARCHY.DEFAULT_SOFT_MAX_SUBGROUP_ITEMS).toBe(12);
    expect([...WAVE7_HIERARCHY.SOFT_MAX_SUBGROUP_OPTIONS]).toEqual([8, 10, 12, 15, 20]);

    expect(normalizeSubgroupBounds(3, undefined)).toEqual({ minSubgroupItems: 3, softMaxSubgroupItems: 12 });
    expect(normalizeSubgroupBounds(3, 8)).toEqual({ minSubgroupItems: 3, softMaxSubgroupItems: 8 });
    expect(normalizeSubgroupBounds(5, 8)).toEqual({ minSubgroupItems: 5, softMaxSubgroupItems: 10 });
    expect(normalizeSubgroupBounds(6, 10)).toEqual({ minSubgroupItems: 6, softMaxSubgroupItems: 12 });
    expect(normalizeSubgroupBounds(7, 12)).toEqual({ minSubgroupItems: 7, softMaxSubgroupItems: 15 });
    expect(normalizeSubgroupBounds(8, 15)).toEqual({ minSubgroupItems: 8, softMaxSubgroupItems: 20 });

    expect(clampSoftMaxSubgroupItems('bad', 3)).toBe(12);
    expect(clampSoftMaxSubgroupItems(9, 3)).toBe(10);
  });

  it('normalizes softMaxSubgroupItems across localStore, taxonomyMigration, and wave7Store', async () => {
    const mock = createChromeStorageMock({
      [STORAGE_KEYS.local.preferences]: { freedomMode: 'balanced', scopeMode: 'organize_ungrouped', minSubgroupItems: 6, softMaxSubgroupItems: 8 },
    });
    vi.stubGlobal('chrome', { storage: { local: mock.local, session: mock.session } });

    const loaded = await getPreferences();
    expect(loaded.minSubgroupItems).toBe(6);
    expect(loaded.softMaxSubgroupItems).toBe(12);

    const saved = await savePreferences({ minSubgroupItems: 3, softMaxSubgroupItems: 8 });
    expect(saved.softMaxSubgroupItems).toBe(8);

    const migrated = normalizeWave7Prefs({ freedomMode: 'balanced', scopeMode: 'organize_ungrouped', minSubgroupItems: 7, softMaxSubgroupItems: 10 });
    expect(migrated.softMaxSubgroupItems).toBe(15);

    const bump5 = await updateHierarchyPrefs({ minSubgroupItems: 5 });
    expect(bump5).toMatchObject({ minSubgroupItems: 5, softMaxSubgroupItems: 10 });
    const bump8 = await updateHierarchyPrefs({ minSubgroupItems: 8 });
    expect(bump8).toMatchObject({ minSubgroupItems: 8, softMaxSubgroupItems: 20 });
  });

  it('validates softMaxSubgroupItems in wave5MessageHandler and wave7MessageHandler and rejects removed onboarding messages', async () => {
    const mock = createChromeStorageMock({
      [STORAGE_KEYS.local.taxonomy]: createDefaultTaxonomy('dev-test'),
      [STORAGE_KEYS.local.preferences]: { freedomMode: 'balanced', scopeMode: 'organize_ungrouped', minSubgroupItems: 3, softMaxSubgroupItems: 8 },
    });
    vi.stubGlobal('chrome', {
      storage: { local: mock.local, session: mock.session },
      bookmarks: { getTree: vi.fn(async () => [{ id: '0', title: '', children: [] }]) },
      tabs: { query: vi.fn(async () => []) },
    });

    for (const bad of [-1, Number.NaN, '12']) {
      const res = await handleWave5Message({
        type: 'tmto:previewBookmarkReorg', mode: 'category_purpose', guidance: '',
        scope: { ...DEFAULT_REORG_SCOPE, minSubgroupItems: 3, softMaxSubgroupItems: bad },
      });
      expect(res).toEqual({ ok: false, error: 'Invalid previewBookmarkReorg parameters.' });
    }

    const validW5 = await handleWave5Message({
      type: 'tmto:previewBookmarkReorg', mode: 'category_purpose', guidance: '',
      scope: { ...DEFAULT_REORG_SCOPE, minSubgroupItems: 5, softMaxSubgroupItems: 8 },
    });
    expect(validW5?.ok).toBe(true);
    if (validW5?.ok) {
      const data = validW5.data as { scope: { minSubgroupItems?: number; softMaxSubgroupItems?: number } };
      expect(data.scope.minSubgroupItems).toBe(5);
      expect(data.scope.softMaxSubgroupItems).toBe(10);
    }

    const w7Res = await handleWave7Message({ type: 'tmto:setHierarchyPrefs', minSubgroupItems: 6, softMaxSubgroupItems: 10 });
    expect(w7Res?.ok).toBe(true);
    if (w7Res?.ok) expect(w7Res.snapshot?.hierarchyPrefs).toMatchObject({ minSubgroupItems: 6, softMaxSubgroupItems: 12 });

    for (const removedType of ['tmto:runOnboardingScan', 'tmto:applyOnboarding', 'tmto:dismissOnboardingBanner']) {
      expect(await handleWave7Message({ type: removedType })).toBeNull();
    }
  });
});

describe('Wave 7D Gemini prompt instructions', () => {
  it('embeds min + softMax, loose-remainder, oversized-split, uniform exception, and no-junk rules across all 3 prompt builders', () => {
    const combinedPrompt = buildCombinedSystemInstruction([...DEFAULT_CATEGORIES], { minSubgroupItems: 3, softMaxSubgroupItems: 12, maxDepth: 2 });
    expect(combinedPrompt).toContain('<= 12');
    expect(combinedPrompt).toMatch(/Loose-remainder pressure/i);
    expect(combinedPrompt).toMatch(/Oversized-subgroup pressure/i);
    expect(combinedPrompt).toMatch(/uniform single-topic cluster/i);
    expect(combinedPrompt).toMatch(/Misc.*Other.*General/);

    const splitPrompt = buildSystemInstruction({
      mode: 'split', scopeMode: 'organize_ungrouped', freedomMode: 'balanced', parentCategoryKey: 'shopping',
      categories: [], existingManualGroups: [], recentCorrections: [], tabs: [], minSubgroupItems: 4, softMaxSubgroupItems: 10,
    });
    expect(splitPrompt).toContain('>= 4 tabs');
    expect(splitPrompt).toContain('<= 10 tabs');
    expect(splitPrompt).toMatch(/exceeds 10 tabs/);
    expect(splitPrompt).toMatch(/uniform single-topic cluster/i);
    expect(splitPrompt).toMatch(/Misc\/Other\/General/);

    const reorgPrompt = buildReorgSystemInstruction(
      'category_purpose', { ...DEFAULT_REORG_SCOPE, maxDepth: 3, minSubgroupItems: 3, softMaxSubgroupItems: 12 },
      [...DEFAULT_CATEGORIES], [], { maxDepth: 3, minSubgroupItems: 3, softMaxSubgroupItems: 12 },
    );
    expect(reorgPrompt).toContain('>= 3 bookmarks');
    expect(reorgPrompt).toContain('<= 12 items');
    expect(reorgPrompt).toMatch(/Loose-remainder pressure/i);
    expect(reorgPrompt).toMatch(/Oversized-subgroup split pressure/i);
    expect(reorgPrompt).toMatch(/uniform single-topic cluster/i);
    expect(reorgPrompt).toContain('Depth 3');
  });
});

describe('Wave 7D clustering pressure & uniform LAN protection', () => {
  it('clusters 37-item Shopping fixture with < 12 loose root items, multiple >= 3 subgroups, zero drops, zero junk labels', () => {
    const items = build37ShoppingBookmarks();
    expect(items).toHaveLength(37);
    const folders = buildLocalReorgFolders(
      items, 'category_purpose', { ...DEFAULT_REORG_SCOPE, maxDepth: 2, minSubgroupItems: 3, softMaxSubgroupItems: 12 },
      [...DEFAULT_CATEGORIES], [], { maxDepth: 2, minSubgroupItems: 3, softMaxSubgroupItems: 12 },
    );
    const allLeaves = collectProposalLeaves(folders);
    expect(allLeaves).toHaveLength(37);
    expect(new Set(allLeaves.map((b) => b.bookmarkId)).size).toBe(37);

    const shopping = folders.find((f) => f.categoryKey === 'shopping');
    expect(shopping).toBeDefined();
    const subfolders = shopping!.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder');
    const looseRoot = shopping!.children.filter((c) => c.kind === 'bookmark');
    expect(subfolders.length).toBeGreaterThan(1);
    for (const sub of subfolders) {
      expect(collectProposalLeaves(sub.children).length).toBeGreaterThanOrEqual(3);
      expect(isJunkSubgroupLabel(sub.title)).toBe(false);
    }
    expect(looseRoot.length).toBeLessThan(12);
    for (const title of collectFolderTitles(subfolders)) {
      expect(isJunkSubgroupLabel(title)).toBe(false);
    }
  });

  it('carves >= 3 intents without junk labels in buildLocalCombinedPlan and buildLocalSplitPlan when loose tabs exceed softMax', () => {
    const taxonomy = createDefaultTaxonomy('dev-test');
    const shoppingCat = taxonomy.categories.find((c) => c.categoryKey === 'shopping')!;
    const tabs: EligibleTabInfo[] = [
      ...Array.from({ length: 4 }, (_, i) => makeEligibleTab(i + 1, `https://www.amazon.com/dp/scope-${i}`, `Tactical Rifle Scope ${i}`)),
      ...Array.from({ length: 4 }, (_, i) => makeEligibleTab(i + 5, `https://www.homedepot.com/p/patio-${i}`, `Cedar Patio Chair ${i}`)),
      ...Array.from({ length: 4 }, (_, i) => makeEligibleTab(i + 9, `https://www.bestbuy.com/site/drone-${i}`, `FPV Drone Goggles ${i}`)),
      ...Array.from({ length: 3 }, (_, i) => makeEligibleTab(i + 13, `https://www.target.com/p/mug-${i}`, `Ceramic Travel Mug ${i}`)),
    ];
    const localMap = new Map(tabs.map((t) => [t.tabId, 'shopping']));

    const combined = buildLocalCombinedPlan(tabs, taxonomy, localMap, undefined, undefined, { minSubgroupItems: 3, softMaxSubgroupItems: 10, maxDepth: 2 });
    const shopGroup = combined.groups.find((g) => g.target === 'shopping');
    expect(shopGroup).toBeDefined();
    expect(shopGroup!.intents.length).toBeGreaterThanOrEqual(2);
    expect(shopGroup!.tabs.length).toBeLessThanOrEqual(10);
    for (const intent of shopGroup!.intents) {
      expect(intent.tabs.length).toBeGreaterThanOrEqual(3);
      expect(isJunkSubgroupLabel(intent.label)).toBe(false);
    }

    const split = buildLocalSplitPlan(shoppingCat, tabs, undefined, undefined, 3, 10);
    const nonBase = split.groups.filter((g) => !g.isStandingBase);
    const base = split.groups.find((g) => g.isStandingBase);
    expect(nonBase.length).toBeGreaterThanOrEqual(2);
    expect((base?.tabIndices.length ?? 0)).toBeLessThanOrEqual(10);
    for (const g of nonBase) {
      expect(g.tabIndices.length).toBeGreaterThanOrEqual(3);
      expect(isJunkSubgroupLabel(g.title)).toBe(false);
    }
  });

  it('preserves a uniform 14-item (and 12-item) LAN cluster in a single folder without forced splitting', () => {
    const lanUrls = [
      'http://192.168.3.10:8080/status', 'http://ha-dev.lan:8123/lovelace', 'http://nas.lan:5000/storage',
      'http://router.lan/admin', 'http://192.168.1.1/dhcp', 'http://proxmox.lan:8006/nodes',
      'http://pihole.lan/admin', 'http://10.0.0.5:9090/metrics', 'http://grafana.lan:3000/dash',
      'http://octopi.lan/print', 'http://192.168.3.42:8443/unifi', 'http://plex.lan:32400/web',
      'http://jellyfin.lan:8096/home', 'http://uptime.lan:3001/status',
    ];
    const items14 = lanUrls.map((url, idx) => makeBm(`lan-${idx + 1}`, `Homelab Node ${idx + 1}`, url, ['Productivity', 'LAN Dashboards']));
    const items12 = items14.slice(0, 12);

    expect(isUniformSingleTopicCluster(items14)).toBe(true);
    expect(isUniformSingleTopicCluster(items12)).toBe(true);

    const lanSubfolder: ReorgProposalFolder = {
      kind: 'folder', title: 'LAN Dashboards', categoryKey: 'productivity', toolbarState: 'none', isPurposeSubfolder: true, action: 'keep',
      children: items14.map((b) => ({
        kind: 'bookmark', bookmarkId: b.bookmarkId, title: b.title, url: b.url,
        categoryKey: 'productivity', toolbarPromoted: false, sourceRoot: 'other', action: 'keep',
      })),
    };
    const root: ReorgProposalFolder = {
      kind: 'folder', title: 'Productivity', categoryKey: 'productivity', toolbarState: 'none', action: 'keep',
      children: [lanSubfolder],
    };
    const pressured = applySoftMaxReorgPressure([root], {
      mode: 'category_purpose', scope: { ...DEFAULT_REORG_SCOPE, maxDepth: 2, minSubgroupItems: 3, softMaxSubgroupItems: 12 },
      maxDepth: 2, minSubgroupItems: 3, softMaxSubgroupItems: 12,
    });
    const subFolders = pressured[0]!.children.filter((c): c is ReorgProposalFolder => c.kind === 'folder');
    expect(subFolders).toHaveLength(1);
    expect(collectProposalLeaves(subFolders[0]!.children)).toHaveLength(14);
  });
});

describe('Wave 7D manifest & onboarding removal checks', () => {
  it('omits history permission from wxt.config.ts and removes all Tune from My Browser onboarding surfaces', () => {
    const wxtConfig = readFileSync(resolve(ROOT_DIR, 'wxt.config.ts'), 'utf8');
    expect(wxtConfig).not.toMatch(/['"]history['"]/);

    const surfaceFiles = [
      'entrypoints/sidepanel/index.html',
      'entrypoints/sidepanel/wave7Wiring.ts',
      'entrypoints/sidepanel/settingsView.ts',
      'src/grouping/wave7MessageHandler.ts',
    ];
    const forbiddenTokens = [
      'Tune from My Browser',
      'onboarding-first-run-banner',
      'btn-tune-categories',
      'tmto:runOnboardingScan',
      'tmto:applyOnboarding',
    ];
    for (const rel of surfaceFiles) {
      const content = readFileSync(resolve(ROOT_DIR, rel), 'utf8');
      for (const token of forbiddenTokens) expect(content).not.toContain(token);
    }
  });
});

describe('Wave 7D Side Panel DOM controls (wave7Wiring & reorgSheetView)', () => {
  it('renders paired Min & Soft max in wave7Wiring and auto-bumps Soft max when Min rises', async () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    installDomStubs(sendMessage);
    const splitBannerEl = new DomNode('DIV');
    const hierarchySlotEl = new DomNode('DIV');
    const controller = createWave7Controller(
      { splitBannerEl: splitBannerEl as unknown as HTMLElement, hierarchySlotEl: hierarchySlotEl as unknown as HTMLElement },
      { onChanged: vi.fn(async () => {}), showStatus: vi.fn() },
    );
    const snap: Wave7PanelSnapshot = {
      hierarchyPrefs: { liveTabsMaxDepth: 2, minSubgroupItems: 3, softMaxSubgroupItems: 8, bookmarksMaxDepth: 2 },
      splitSuggestions: [], liveTabsCategoryCount: 7, liveTabsCategoryCap: 12, activeTabCount: 10,
    };
    controller.renderFromSnapshot(snap);

    const getSelects = () => hierarchySlotEl.querySelector('.subgroup-size-row')!.querySelectorAll('select');
    expect(getSelects()[0]!.options.map((o) => Number(o.value))).toEqual([3, 4, 5, 6, 7, 8]);
    expect(getSelects()[1]!.options.map((o) => Number(o.value))).toEqual([8, 10, 12, 15, 20]);

    for (const [minVal, expectedSoftMax] of [[5, 10], [7, 15], [8, 20]] as const) {
      sendMessage.mockClear();
      const [minSel] = getSelects();
      minSel!.value = String(minVal);
      minSel!.dispatch('change');
      await new Promise((r) => setTimeout(r, 0));
      const [, nextSoftMaxSel] = getSelects();
      expect(nextSoftMaxSel!.value).toBe(String(expectedSoftMax));
      expect(nextSoftMaxSel!.options.filter((o) => o.disabled).map((o) => Number(o.value))).toEqual(
        [8, 10, 12, 15, 20].filter((n) => n < 2 * minVal),
      );
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'tmto:setHierarchyPrefs', minSubgroupItems: minVal, softMaxSubgroupItems: expectedSoftMax,
      });
    }
  });

  it('renders Max depth, Min, and Soft max in reorgSheetView (.reorg-sheet has 5 children) and enforces softMax >= 2 * min live', () => {
    installDomStubs();
    const container = new DomNode('DIV');
    const state: ReorgSheetState = {
      open: true, mode: 'category_purpose', scope: { ...DEFAULT_REORG_SCOPE, minSubgroupItems: 3, softMaxSubgroupItems: 8 },
      guidance: '', busy: false, tweakOpen: false, tweakText: '', phase: 'idle', elapsedMs: 0, error: null,
    };
    const onMinSubgroupItemsChange = vi.fn();
    const onSoftMaxSubgroupItemsChange = vi.fn();
    const cb: ReorgSheetCallbacks = {
      onModeChange: vi.fn(), onScopeToggle: vi.fn(), onGuidanceInput: vi.fn(), onPreview: vi.fn(),
      onAccept: vi.fn(), onToggleTweak: vi.fn(), onTweakInput: vi.fn(), onSubmitTweak: vi.fn(), onReject: vi.fn(),
      onMinSubgroupItemsChange, onSoftMaxSubgroupItemsChange,
    };
    renderReorgSheet(container as unknown as HTMLElement, state, cb);

    expect(container.children).toHaveLength(5);
    const hierarchyRow = container.querySelector('.reorg-hierarchy-row');
    expect(hierarchyRow).not.toBeNull();
    expect(hierarchyRow!.querySelector('.reorg-depth-group')).not.toBeNull();
    const [minSel, softMaxSel] = hierarchyRow!.querySelectorAll('.reorg-hierarchy-select');
    expect(minSel).toBeDefined();
    expect(softMaxSel).toBeDefined();

    for (const [minVal, expectedSoftMax] of [[5, 10], [7, 15], [8, 20]] as const) {
      minSel!.value = String(minVal);
      minSel!.dispatch('change');
      expect(softMaxSel!.value).toBe(String(expectedSoftMax));
      expect(state.scope.softMaxSubgroupItems).toBe(expectedSoftMax);
      expect(softMaxSel!.options.filter((o) => o.disabled).map((o) => Number(o.value))).toEqual(
        [8, 10, 12, 15, 20].filter((n) => n < 2 * minVal),
      );
      expect(onMinSubgroupItemsChange).toHaveBeenCalledWith(minVal);
      expect(onSoftMaxSubgroupItemsChange).toHaveBeenCalledWith(expectedSoftMax);
    }
  });
});

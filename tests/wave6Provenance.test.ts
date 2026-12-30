import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultTaxonomy, STORAGE_KEYS } from '../src/config/constants';
import { buildLocalCombinedPlan } from '../src/ai/combinedIntentSchema';
import {
  applyWave6HintToSignal,
  buildTetheredLocalIntentClusters,
  buildWave6HintsForTabs,
  extractContiguousTetherPairs,
} from '../src/ai/intentHintBuilder';
import { extractSearchEpochQuery } from '../src/grouping/chameleonHubs';
import { buildLocalGroupPlan } from '../src/grouping/domainMatcher';
import { orderDirectTabsWithTetherPairs } from '../src/grouping/hierarchyPolicy';
import {
  classifyTabsWithPrecedence,
  resolveAutoRouteDecision,
} from '../src/grouping/precedenceResolver';
import { buildLocalSplitPlan } from '../src/grouping/virtualTreeOps';
import type {
  CategoryEntry,
  EligibleTabInfo,
  GroupPlanInput,
  TaxonomyEnvelope,
} from '../src/models/types';
import type { ScopedRule } from '../src/models/wave6Types';
import { listDomainRules, pinDomainRule } from '../src/storage/domainRuleStore';
import {
  computeActiveTetherGroups,
  flushQualifiedDwell,
  getDwellProvenance,
  onTabActivatedProvenance,
  onTabCreatedProvenance,
  onTabRemovedProvenance,
  onTabUpdatedProvenance,
  onWindowFocusChangedProvenance,
  setSessionDragLock,
} from '../src/storage/provenanceTracker';
import { extractUrlSignals } from '../src/utils/urlUtils';

let localStore: Record<string, unknown>;
let sessionStore: Record<string, unknown>;
let syncStore: Record<string, unknown>;

function makeStorageArea(backing: () => Record<string, unknown>) {
  const get = vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
    const store = backing();
    if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {};
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) if (k in store) out[k] = store[k];
      return out;
    }
    if (keys && typeof keys === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, fallback] of Object.entries(keys)) out[k] = k in store ? store[k] : fallback;
      return out;
    }
    return { ...store };
  });
  const set = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(backing(), items);
  });
  const remove = vi.fn(async (keys: string | string[]) => {
    const store = backing();
    for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
  });
  return { get, set, remove };
}

function installChromeMock(preserveSession = false): void {
  localStore = preserveSession ? localStore : {};
  sessionStore = preserveSession ? sessionStore : {};
  syncStore = preserveSession ? syncStore : {};
  vi.stubGlobal('chrome', {
    storage: {
      local: makeStorageArea(() => localStore),
      session: makeStorageArea(() => sessionStore),
      sync: { ...makeStorageArea(() => syncStore), getBytesInUse: vi.fn(async () => 0) },
    },
    alarms: { create: vi.fn(async () => undefined) },
  });
}

function makeChromeTab(
  id: number, url: string, title: string, overrides: Partial<chrome.tabs.Tab> = {},
): chrome.tabs.Tab {
  return {
    id, windowId: 1, index: id, url, title, active: false, highlighted: false, frozen: false,
    incognito: false, pinned: false, selected: false, discarded: false, autoDiscardable: true, groupId: -1, lastAccessed: 0,
    ...overrides,
  };
}

function makeEligible(index: number, tab: chrome.tabs.Tab, overrides: Partial<EligibleTabInfo> = {}): EligibleTabInfo {
  const url = tab.url ?? 'https://example.com/';
  const title = tab.title ?? `Tab ${index}`;
  const sig = extractUrlSignals(url);
  return {
    tabId: tab.id ?? index + 1, windowId: tab.windowId, index, url, title, groupId: -1,
    openerTabId: tab.openerTabId, currentGroupTitle: null, currentGroupColor: null, currentGroupKey: null,
    isManualGroup: false, subdomainHost: sig.subdomainHost, pathStem: sig.pathStem, registrableDomain: sig.registrableDomain,
    signal: {
      i: index, title, subdomainHost: sig.subdomainHost, pathStem: sig.pathStem,
      currentGroup: null, parentOpenerGroup: null, stripIndex: index,
      leftNeighborGroup: null, leftNeighborDomain: null, rightNeighborGroup: null, rightNeighborDomain: null,
      isBaseline: false,
    },
    ...overrides,
  };
}

function makePlanInput(tabs: EligibleTabInfo[], categories: CategoryEntry[]): GroupPlanInput {
  return {
    mode: 'group',
    scopeMode: 'organize_ungrouped',
    freedomMode: 'flexible',
    parentCategoryKey: null,
    categories: categories.map(({ categoryKey, label, description, excludeHints }) => ({
      categoryKey,
      label,
      description,
      excludeHints,
    })),
    existingManualGroups: [],
    recentCorrections: [],
    tabs: tabs.map((t) => t.signal),
  };
}

describe('Wave 6 Provenance, Dwell, Tethers & Chameleon Quarantine', () => {
  let taxonomy: TaxonomyEnvelope;

  beforeEach(() => {
    installChromeMock();
    taxonomy = createDefaultTaxonomy('dev-wave6');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('pairs Paperless + Google Drive via A -> B -> A co-dwell ping-pong and keeps cold Drive siblings separate', async () => {
    const paperless = makeChromeTab(101, 'http://paperless.lan:8000/documents', 'Paperless Dashboard');
    const drivePaperless = makeChromeTab(102, 'https://drive.google.com/drive/folders/abc1234567', 'Paperless - Google Drive');
    const driveTaxes = makeChromeTab(103, 'https://drive.google.com/drive/folders/tax1234567', 'Taxes 2026 - Google Drive');
    const drivePhotos = makeChromeTab(104, 'https://drive.google.com/drive/folders/pho1234567', 'Family Photos - Google Drive');

    await onTabActivatedProvenance({ tabId: 101, windowId: 1 }, paperless, 1000);
    await onTabActivatedProvenance({ tabId: 102, windowId: 1 }, drivePaperless, 3000);
    await onTabActivatedProvenance({ tabId: 101, windowId: 1 }, paperless, 5000);
    const state = await flushQualifiedDwell(7000);

    expect(Object.keys(state.bonds)).toEqual(['1:101:102']);
    expect(state.bonds['1:101:102']?.sharedTokens).toContain('paperless');

    const liveTabs = [paperless, drivePaperless, driveTaxes, drivePhotos];
    const summary = computeActiveTetherGroups(liveTabs, state, 7000);
    expect(summary.tetherGroupByTabId.get(101)).toBe('tether_101');
    expect(summary.tetherGroupByTabId.get(102)).toBe('tether_101');
    expect(summary.tetherGroupByTabId.has(103)).toBe(false);
    expect(summary.tetherGroupByTabId.has(104)).toBe(false);

    const eligible = liveTabs.map((t, i) => makeEligible(i, t));
    const hints = buildWave6HintsForTabs(eligible, summary);
    const combined = buildLocalCombinedPlan(
      eligible,
      taxonomy,
      new Map([[101, 'productivity']]),
      hints,
    );
    const prodGroup = combined.groups.find((g) => g.target === 'productivity');
    expect(prodGroup).toBeDefined();
    expect(prodGroup?.intents.some((i) => i.label === 'Paperless' && i.tabs.includes(101) && i.tabs.includes(102))).toBe(true);
    expect(prodGroup?.intents.some((i) => i.label.toLowerCase() === 'google')).toBe(false);
    expect(prodGroup?.tabs).toEqual(expect.arrayContaining([103, 104]));

    const prodCat = taxonomy.categories.find((c) => c.categoryKey === 'productivity')!;
    const split = buildLocalSplitPlan(prodCat, eligible, hints);
    expect(split.groups.filter((g) => !g.isStandingBase)).toHaveLength(0);
    expect(split.groups.find((g) => g.title === 'Paperless')).toBeUndefined();
    expect(split.groups.find((g) => g.isStandingBase)?.tabIndices).toEqual([0, 1, 2, 3]);
    expect(split.groups.some((g) => g.title.toLowerCase() === 'google')).toBe(false);

    const { tetherPairs } = buildTetheredLocalIntentClusters(eligible, hints);
    expect(tetherPairs).toEqual([[101, 102]]);
    expect(extractContiguousTetherPairs(hints, eligible.map((t) => t.tabId))).toEqual([[101, 102]]);
    expect(tetherPairs.map((pair) => pair.map((id) => eligible.findIndex((t) => t.tabId === id)))).toEqual([[0, 1]]);
    expect(orderDirectTabsWithTetherPairs([{ id: 101 }, { id: 103 }, { id: 102 }, { id: 104 }], tetherPairs).map((t) => t.id)).toEqual([101, 102, 103, 104]);

    const paperlessTags = makeChromeTab(105, 'http://paperless.lan:8000/tags', 'Paperless Tags');
    const eligibleThree = [...eligible, makeEligible(4, paperlessTags)];
    const hintsThree = new Map(hints);
    hintsThree.set(105, { tetherGroupId: 'tether_101', entityTokens: ['paperless'] });
    const splitThree = buildLocalSplitPlan(prodCat, eligibleThree, hintsThree);
    expect(splitThree.groups.find((g) => !g.isStandingBase && g.title === 'Paperless')?.tabIndices).toEqual([0, 1, 4]);
    expect(extractContiguousTetherPairs(hintsThree, eligibleThree.map((t) => t.tabId))).toEqual([]);
  });

  it('pairs Paperless + Google Drive via opener tether and emits redacted Wave 6 hints without cold-tab noise', async () => {
    const paperless = makeChromeTab(201, 'http://paperless.lan:8000/documents', 'Paperless Archive');
    const driveChild = makeChromeTab(202, 'https://drive.google.com/drive/folders/doc9876543', 'Paperless - Google Drive', {
      openerTabId: 201,
    });
    const coldTab = makeChromeTab(203, 'https://example.org/', 'Home');

    await onTabActivatedProvenance({ tabId: 201, windowId: 1 }, paperless, 1000);
    const created = await onTabCreatedProvenance(driveChild, paperless, 1500);
    expect(created.blockOpenerInheritance).toBe(false);
    await onTabActivatedProvenance({ tabId: 202, windowId: 1 }, driveChild, 3200);
    await onTabActivatedProvenance({ tabId: 201, windowId: 1 }, paperless, 5000);
    const state = await flushQualifiedDwell(7000);

    const liveTabs = [paperless, driveChild, coldTab];
    const summary = computeActiveTetherGroups(liveTabs, state, 7000);
    const eligible = liveTabs.map((t, i) => makeEligible(i, t));
    const hints = buildWave6HintsForTabs(eligible, summary);

    const pHint = hints.get(201);
    const dHint = hints.get(202);
    expect(pHint?.tetherGroupId).toBe('tether_201');
    expect(pHint?.coDwellPeerIndex).toBe(1);
    expect(pHint?.entityTokens).toContain('paperless');
    expect(dHint?.tetherGroupId).toBe('tether_201');
    expect(dHint?.coDwellPeerIndex).toBe(0);
    expect(dHint?.isChameleonHub).toBe(true);
    expect(dHint?.entityTokens).toContain('paperless');

    expect(hints.get(203)).toBeUndefined();
    const coldSignal = applyWave6HintToSignal({ i: 2, title: 'Home' }, hints.get(203));
    expect(Object.keys(coldSignal)).toEqual(['i', 'title']);
  });

  it('ignores rapid scrubbing (<1500ms) and does not record CoDwellBond or qualified dwell', async () => {
    const tabA = makeChromeTab(301, 'http://paperless.lan:8000/', 'Paperless');
    const tabB = makeChromeTab(302, 'https://drive.google.com/drive/folders/xyz1234567', 'Paperless - Google Drive');

    await onTabActivatedProvenance({ tabId: 301, windowId: 1 }, tabA, 1000);
    await onTabActivatedProvenance({ tabId: 302, windowId: 1 }, tabB, 1600);
    await onTabActivatedProvenance({ tabId: 301, windowId: 1 }, tabA, 2400);
    const state = await flushQualifiedDwell(3200);

    expect(Object.keys(state.bonds)).toHaveLength(0);
    expect(state.recentSwitchesByWindow['1']).toBeUndefined();
    expect(state.tabs['301']?.lastQualifiedAtMs).toBeNull();
    expect(state.tabs['302']?.lastQualifiedAtMs).toBeNull();
  });

  it('survives service worker suspension via chrome.storage.session timestamps and ignores unfocused window time', async () => {
    const tabA = makeChromeTab(401, 'http://paperless.lan:8000/', 'Paperless');
    const tabB = makeChromeTab(402, 'https://drive.google.com/drive/folders/sw12345678', 'Paperless - Google Drive');

    await onTabActivatedProvenance({ tabId: 401, windowId: 1 }, tabA, 10_000);
    await onTabActivatedProvenance({ tabId: 402, windowId: 1 }, tabB, 12_000);
    await onTabActivatedProvenance({ tabId: 401, windowId: 1 }, tabA, 14_000);

    // Simulate SW restart: re-stub chrome preserving only serialized sessionStorage
    const persisted = JSON.stringify(sessionStore[STORAGE_KEYS.session.dwellProvenance]);
    installChromeMock(false);
    sessionStore[STORAGE_KEYS.session.dwellProvenance] = JSON.parse(persisted);

    const afterRestart = await flushQualifiedDwell(16_000);
    expect(afterRestart.bonds['1:401:402']).toBeDefined();

    // Window blur (-1) finalizes up to 17_000, then unfocused time is not credited across blur/refocus
    await onWindowFocusChangedProvenance(-1, 17_000);
    const blurred = await flushQualifiedDwell(25_000);
    expect(blurred.focusedWindowId).toBeNull();
    expect(blurred.tabs['401']?.lastQualifiedAtMs).toBe(17_000);
    await onWindowFocusChangedProvenance(1, 26_000);
    const refocusedTooSoon = await flushQualifiedDwell(26_500);
    expect(refocusedTooSoon.tabs['401']?.lastQualifiedAtMs).toBe(17_000);
  });

  it('snapshots search-epoch queries and rotates activeSearchEpochId across Google, DDG, Perplexity, and GitHub', async () => {
    expect(extractSearchEpochQuery('https://www.google.com/search?q=paperless+ngx+ocr')).toBe('paperless ngx ocr');
    expect(extractSearchEpochQuery('https://duckduckgo.com/?q=docker+compose+nas')).toBe('docker compose nas');
    expect(extractSearchEpochQuery('https://www.perplexity.ai/search/home-lab-backup-a1b2c3d4')).toBe('home lab backup');
    expect(extractSearchEpochQuery('https://github.com/search?q=paperless-ngx')).toBe('paperless-ngx');

    const searchTab = makeChromeTab(501, 'https://www.google.com/search?q=paperless+ngx+ocr', 'paperless ngx ocr - Google Search');
    const child1 = makeChromeTab(502, 'https://docs.paperless-ngx.com/', 'Paperless Docs', { openerTabId: 501 });
    const child1b = makeChromeTab(503, 'https://github.com/paperless-ngx/paperless-ngx', 'GitHub - paperless-ngx', { openerTabId: 501 });

    await onTabActivatedProvenance({ tabId: 501, windowId: 1 }, searchTab, 1000);
    await onTabCreatedProvenance(child1, searchTab, 1500);
    await onTabCreatedProvenance(child1b, searchTab, 2000);

    // Reuse same search tab for a new query -> rotates activeSearchEpochId
    const newSearchUrl = 'https://duckduckgo.com/?q=sourdough+starter+hydration';
    const updatedSearch = makeChromeTab(501, newSearchUrl, 'sourdough starter hydration at DuckDuckGo');
    await onTabUpdatedProvenance(501, { url: newSearchUrl, title: updatedSearch.title }, updatedSearch, 3000);

    const child2 = makeChromeTab(504, 'https://kingarthurbaking.com/recipes/sourdough', 'Sourdough Guide', { openerTabId: 501 });
    const child2b = makeChromeTab(505, 'https://www.reddit.com/r/Sourdough/comments/abc/hydration', 'Hydration Tips', { openerTabId: 501 });
    await onTabCreatedProvenance(child2, updatedSearch, 3500);
    await onTabCreatedProvenance(child2b, updatedSearch, 4000);

    // Closing search tab removes parent but preserves surviving children's snapshotted search epochs
    const state = await onTabRemovedProvenance(501, 1, 4500);
    expect(state.tabs['502']?.searchQuery).toBe('paperless ngx ocr');
    expect(state.tabs['503']?.searchQuery).toBe('paperless ngx ocr');
    expect(state.tabs['504']?.searchQuery).toBe('sourdough starter hydration');
    expect(state.tabs['505']?.searchQuery).toBe('sourdough starter hydration');
    expect(state.tabs['502']?.searchEpochId).toBe(state.tabs['503']?.searchEpochId);
    expect(state.tabs['504']?.searchEpochId).toBe(state.tabs['505']?.searchEpochId);
    expect(state.tabs['502']?.searchEpochId).not.toBe(state.tabs['504']?.searchEpochId);

    const summary = computeActiveTetherGroups([child1, child1b, child2, child2b], state, 4500);
    expect(summary.tetherGroupByTabId.get(502)).toBe(summary.tetherGroupByTabId.get(503));
    expect(summary.tetherGroupByTabId.get(504)).toBe(summary.tetherGroupByTabId.get(505));
    expect(summary.tetherGroupByTabId.get(502)).not.toBe(summary.tetherGroupByTabId.get(504));
  });

  it('exempts launchpads and auth sinks from inheritance/bonding while keeping Gmail pinned to Inbox', async () => {
    await pinDomainRule('mail.google.com', 'inbox', taxonomy);
    const hostRules = await listDomainRules(taxonomy);

    const gmail = makeChromeTab(601, 'https://mail.google.com/mail/u/0/#inbox', 'Inbox (4) - Gmail');
    const fromGmail = makeChromeTab(602, 'https://arxiv.org/abs/2501.00001', 'New Paper', { openerTabId: 601 });
    const slack = makeChromeTab(603, 'https://app.slack.com/client/T1/C1', 'Slack');
    const fromSlack = makeChromeTab(604, 'https://example.org/spec', 'Spec', { openerTabId: 603 });
    const discord = makeChromeTab(605, 'https://discord.com/channels/1/2', 'Discord');
    const fromDiscord = makeChromeTab(606, 'https://example.org/chat-link', 'Chat Link', { openerTabId: 605 });
    const outlook = makeChromeTab(607, 'https://outlook.office.com/mail/', 'Outlook');
    const fromOutlook = makeChromeTab(608, 'https://example.org/doc', 'Outlook Link', { openerTabId: 607 });
    const oauthOpener = makeChromeTab(609, 'https://sso.corp.example/oauth2/authorize?client_id=1', 'Sign In');
    const fromOauth = makeChromeTab(610, 'https://app.corp.example/home', 'App Home', { openerTabId: 609 });

    expect((await onTabCreatedProvenance(fromGmail, gmail, 1000)).blockOpenerInheritance).toBe(true);
    expect((await onTabCreatedProvenance(fromSlack, slack, 1100)).blockOpenerInheritance).toBe(true);
    expect((await onTabCreatedProvenance(fromDiscord, discord, 1200)).blockOpenerInheritance).toBe(true);
    expect((await onTabCreatedProvenance(fromOutlook, outlook, 1300)).blockOpenerInheritance).toBe(true);
    expect((await onTabCreatedProvenance(fromOauth, oauthOpener, 1400)).blockOpenerInheritance).toBe(true);

    // A (Gmail) -> B (fromGmail) -> A (Gmail) >= 1500ms must NOT bond
    await onTabActivatedProvenance({ tabId: 601, windowId: 1 }, gmail, 2000);
    await onTabActivatedProvenance({ tabId: 602, windowId: 1 }, fromGmail, 4000);
    await onTabActivatedProvenance({ tabId: 601, windowId: 1 }, gmail, 6000);
    let state = await flushQualifiedDwell(8000);
    expect(Object.keys(state.bonds)).toHaveLength(0);

    // OAuth redirect bounce on a tethered & drag-locked tab must NOT sever tether or drag lock
    const paperless = makeChromeTab(611, 'http://paperless.lan:8000/', 'Paperless');
    const drive = makeChromeTab(612, 'https://drive.google.com/drive/folders/auth12345', 'Paperless - Google Drive', {
      openerTabId: 611,
    });
    await onTabCreatedProvenance(drive, paperless, 9000);
    await setSessionDragLock(612, 'productivity', null, drive, 9100);
    await onTabActivatedProvenance({ tabId: 612, windowId: 1 }, drive, 9200);
    await onTabUpdatedProvenance(
      612,
      { url: 'https://accounts.google.com/o/oauth2/v2/auth', title: 'Sign in - Google Accounts' },
      makeChromeTab(612, 'https://accounts.google.com/o/oauth2/v2/auth', 'Sign in'),
      9500,
    );
    state = await flushQualifiedDwell(12_000);
    expect(state.tabs['612']?.openerTabId).toBe(611);
    expect(state.tabs['612']?.sessionDragLock?.categoryKey).toBe('productivity');

    const liveTabs = [gmail, fromGmail, fromSlack, fromDiscord, fromOutlook, fromOauth];
    const summary = computeActiveTetherGroups(liveTabs, state, 12_000);
    const eligible = liveTabs.map((t, i) => makeEligible(i, t));
    const classified = classifyTabsWithPrecedence(eligible, hostRules, [], taxonomy, summary);
    expect(classified.pinnedByTabId.get(601)).toMatchObject({ tier: 4, categoryKey: 'inbox', pinned: true });
    for (const id of [602, 604, 606, 608, 610]) {
      expect(classified.pinnedByTabId.get(id)?.categoryKey).not.toBe('inbox');
    }
  });

  it('severs tether, co-dwell bonds, and drag lock on unrelated pivot only after >=1500ms qualified dwell', async () => {
    const drive = makeChromeTab(701, 'https://drive.google.com/drive/folders/piv123456', 'Paperless - Google Drive');
    const paperless = makeChromeTab(702, 'http://paperless.lan:8000/docs', 'Paperless Archive', { openerTabId: 701 });

    await onTabActivatedProvenance({ tabId: 701, windowId: 1 }, drive, 1000);
    await onTabCreatedProvenance(paperless, drive, 1500);
    await onTabActivatedProvenance({ tabId: 702, windowId: 1 }, paperless, 3000);
    await onTabActivatedProvenance({ tabId: 701, windowId: 1 }, drive, 5000);
    await onTabActivatedProvenance({ tabId: 702, windowId: 1 }, paperless, 7000);
    await setSessionDragLock(702, 'productivity', null, paperless, 7100);

    // Related domain pivot preserves bond, opener tether, and drag lock
    const related = makeChromeTab(702, 'https://docs.paperless-ngx.com/setup', 'Paperless Setup Guide');
    await onTabUpdatedProvenance(702, { url: related.url, title: related.title }, related, 8000);
    let state = await flushQualifiedDwell(10_000);
    expect(state.tabs['702']?.openerTabId).toBe(701);
    expect(state.bonds['1:701:702']).toBeDefined();
    expect(state.tabs['702']?.sessionDragLock?.categoryKey).toBe('productivity');

    // Unrelated domain pivot (espn.com, zero entity overlap) waits for >=1500ms qualified dwell
    const espn = makeChromeTab(702, 'https://www.espn.com/nfl/scoreboard', 'NFL Scoreboard');
    await onTabUpdatedProvenance(702, { url: espn.url, title: espn.title }, espn, 11_000);
    state = await flushQualifiedDwell(11_800); // 800ms < 1500ms: still intact
    expect(state.tabs['702']?.openerTabId).toBe(701);
    expect(state.bonds['1:701:702']).toBeDefined();
    expect(state.tabs['702']?.sessionDragLock?.categoryKey).toBe('productivity');

    state = await flushQualifiedDwell(13_000); // 2000ms >= 1500ms: severed
    expect(state.tabs['702']?.openerTabId).toBeNull();
    expect(state.bonds['1:701:702']).toBeUndefined();
    expect(state.tabs['702']?.sessionDragLock).toBeNull();
  });

  it('enforces strict 4-tier precedence: Tier 1 drag lock > Tier 2 scoped rule > Tier 3 tether > Tier 4 host rule', async () => {
    await pinDomainRule('drive.google.com', 'research', taxonomy);
    await pinDomainRule('paperless.lan', 'research', taxonomy);
    await pinDomainRule('mail.google.com', 'inbox', taxonomy);
    const hostRules = await listDomainRules(taxonomy);
    const scopedRules: ScopedRule[] = [{
      hubHost: 'drive.google.com',
      categoryKey: 'productivity',
      scopeKind: 't',
      scopeValue: 'paperless',
      hitCount: 1,
      lastUsedEpochMin: 100,
      pinned: true,
      displayLabel: 'Drive · "paperless"',
    }];

    const t1 = makeChromeTab(801, 'https://drive.google.com/drive/folders/t1123456', 'Paperless - Google Drive');
    const t2 = makeChromeTab(802, 'https://drive.google.com/drive/folders/t2123456', 'Paperless - Google Drive');
    const t3 = makeChromeTab(803, 'http://paperless.lan:8000/docs', 'Paperless Docs', { openerTabId: 802 });
    const t4 = makeChromeTab(804, 'https://mail.google.com/mail/u/0/#inbox', 'Inbox - Gmail');

    await onTabCreatedProvenance(t3, t2, 1000);
    const state = await setSessionDragLock(801, 'finance', null, t1, 1100);
    const live = [t1, t2, t3, t4];
    const summary = computeActiveTetherGroups(live, state, 1200);
    const res = classifyTabsWithPrecedence(
      live.map((t, i) => makeEligible(i, t)),
      hostRules,
      scopedRules,
      taxonomy,
      summary,
    );

    expect(res.pinnedByTabId.get(801)).toMatchObject({ tier: 1, categoryKey: 'finance', pinned: true });
    expect(res.pinnedByTabId.get(802)).toMatchObject({ tier: 2, categoryKey: 'productivity', pinned: true });
    expect(res.pinnedByTabId.get(803)).toMatchObject({ tier: 3, categoryKey: 'productivity', pinned: false });
    expect(res.pinnedByTabId.get(804)).toMatchObject({ tier: 4, categoryKey: 'inbox', pinned: true });

    // 0ms auto-route blocks Tier 1 drag-locked tabs and prefers Tier 2 scoped over Tier 4 host pin
    expect(resolveAutoRouteDecision(t1, hostRules, scopedRules, taxonomy, summary)).toBeNull();
    expect(resolveAutoRouteDecision(t2, hostRules, scopedRules, taxonomy, summary)).toMatchObject({
      tier: 2, categoryKey: 'productivity',
    });
    expect(resolveAutoRouteDecision(t4, hostRules, scopedRules, taxonomy, summary)).toMatchObject({
      tier: 4, categoryKey: 'inbox',
    });
    expect((await getDwellProvenance(1200)).tabs['801']?.sessionDragLock?.categoryKey).toBe('finance');
  });

  it('quarantines Chameleon Hubs across domainMatcher, combinedIntentSchema, and virtualTreeOps', () => {
    const enabled = taxonomy.categories.filter((c) => c.enabled);
    const tabs = [
      makeEligible(0, makeChromeTab(901, 'https://drive.google.com/drive/folders/a1111111', 'Taxes - Google Drive')),
      makeEligible(1, makeChromeTab(902, 'https://drive.google.com/drive/folders/b2222222', 'Family Recipes - Google Drive')),
      makeEligible(2, makeChromeTab(903, 'https://docs.google.com/document/d/c3333333', 'Workout Plan - Google Docs')),
      makeEligible(3, makeChromeTab(904, 'https://docs.google.com/document/d/d4444444', 'Lease Renewal - Google Docs')),
      makeEligible(4, makeChromeTab(905, 'https://mail.google.com/mail/u/0/#inbox', 'Inbox - Gmail')),
    ];

    const matcherPlan = buildLocalGroupPlan(makePlanInput(tabs, enabled), tabs, enabled);
    expect(matcherPlan.groups.some((g) => g.title.toLowerCase() === 'google')).toBe(false);

    const combined = buildLocalCombinedPlan(tabs, taxonomy, new Map());
    const prodBucket = combined.groups.find((g) => g.target === 'productivity');
    expect(prodBucket?.intents).toEqual([]);
    expect(prodBucket?.tabs).toEqual([901, 902, 903, 904]);

    const prodCat = enabled.find((c) => c.categoryKey === 'productivity')!;
    const splitPlan = buildLocalSplitPlan(prodCat, tabs.slice(0, 4));
    expect(splitPlan.groups.some((g) => g.title.toLowerCase() === 'google')).toBe(false);
    expect(splitPlan.groups).toHaveLength(1);
    expect(splitPlan.groups[0]?.isStandingBase).toBe(true);
  });
});

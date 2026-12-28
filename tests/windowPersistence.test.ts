import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOSED_WINDOWS_MAX, SCHEMA_VERSION, STORAGE_KEYS, WINDOW_FINGERPRINTS_ACTIVE_MAX } from '../src/config/constants';
import type { VirtualSubgroup, VirtualTabAssignment, VirtualTreeState, WindowFingerprintsEnvelope } from '../src/models/types';
import { createEmptyVirtualTree, getVirtualTree, replaceVirtualTree } from '../src/storage/virtualTreeStore';
import {
  buildUrlSignature, captureWindowFingerprint, getWindowFingerprints, listRecentlyClosedWindows,
  matchFingerprintForTabs, recordWindowClosed, sanitizeReopenUrl, saveWindowFingerprint,
  scheduleWindowFingerprintSave, tryRehydrateWindow,
} from '../src/storage/windowPersistence';

let localStore: Record<string, unknown>;
let sessionStore: Record<string, unknown>;
let openWindows: Array<{ id: number }>;
let tabsByWindow: Map<number, chrome.tabs.Tab[]>;

const cloneVal = <T>(v: T): T => structuredClone(v);

function makeStorageArea(backing: () => Record<string, unknown>) {
  return {
    get: vi.fn(async (keys?: string | string[] | null) => {
      const store = backing();
      if (typeof keys === 'string') return keys in store ? { [keys]: cloneVal(store[keys]) } : {};
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (k in store) out[k] = cloneVal(store[k]);
        return out;
      }
      return cloneVal(store);
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const store = backing();
      for (const [k, v] of Object.entries(items)) store[k] = cloneVal(v);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const store = backing();
      for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
    }),
  };
}

function makeTab(id: number, windowId: number, index: number, url: string, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id, windowId, index, url, title: `Tab ${id}`, active: false, highlighted: false,
    pinned: false, incognito: false, selected: false, discarded: false,
    autoDiscardable: true, groupId: -1, frozen: false, lastAccessed: 0, ...overrides,
  } as chrome.tabs.Tab;
}

function makeSubgroup(overrides: Partial<VirtualSubgroup> = {}): VirtualSubgroup {
  return {
    subgroupId: 'sg-orig-1',
    parentCategoryKey: 'productivity',
    title: 'Docs Sprint',
    collapsed: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    origin: 'ai',
    sortOrder: 2,
    ...overrides,
  };
}

function makeAssignment(tabId: number, windowId: number, categoryKey: string, subgroupId: string | null = null): VirtualTabAssignment {
  return { tabId, windowId, categoryKey, subgroupId, assignedBy: 'ai', updatedAt: '2026-12-01T00:00:00.000Z' };
}

function makeTree(windowId: number, subgroups: VirtualSubgroup[], assignments: VirtualTabAssignment[], collapsedCategories: string[] = []): VirtualTreeState {
  const tree = createEmptyVirtualTree();
  tree.windows[String(windowId)] = {
    windowId,
    subgroups: Object.fromEntries(subgroups.map((s) => [s.subgroupId, s])),
    collapsedCategories,
    assignments: Object.fromEntries(assignments.map((a) => [String(a.tabId), a])),
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  return tree;
}

function installChromeMock() {
  localStore = {};
  sessionStore = {};
  openWindows = [];
  tabsByWindow = new Map();
  vi.stubGlobal('chrome', {
    storage: { local: makeStorageArea(() => localStore), session: makeStorageArea(() => sessionStore) },
    windows: { getAll: vi.fn(async () => openWindows.map((w) => ({ id: w.id }))) },
    tabs: { query: vi.fn(async (q: chrome.tabs.QueryInfo) => (q.windowId !== undefined ? cloneVal(tabsByWindow.get(q.windowId) ?? []) : [])) },
  });
}

describe('windowPersistence', () => {
  beforeEach(() => {
    installChromeMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('buildUrlSignature and sanitizeReopenUrl', () => {
    it('strips query secrets, hash, credentials, and trailing slashes while lowercasing origin', () => {
      expect(buildUrlSignature('https://user:pass@DOCS.Example.COM:8443/guide/api///?token=secret#section'))
        .toBe('https://docs.example.com:8443/guide/api');
      expect(buildUrlSignature('https://example.com/')).toBe('https://example.com');
      expect(buildUrlSignature('https://example.com')).toBe('https://example.com');
      expect(buildUrlSignature('http://example.com/a/b/')).toBe('http://example.com/a/b');
    });

    it('returns null for non-http(s) and malformed URLs', () => {
      for (const bad of ['chrome://settings', 'chrome-extension://abc/page.html', 'about:blank', 'file:///tmp/a.html', 'data:text/html,hi', '', 'not a url']) {
        expect(buildUrlSignature(bad)).toBeNull();
        expect(sanitizeReopenUrl(bad)).toBeNull();
      }
    });

    it('redacts sensitive query/hash/path tokens and preserves usable short and long (>300 char) URLs', () => {
      expect(sanitizeReopenUrl('https://user:pw@example.com/doc?access_token=abc&email=a@b.com&state=xyz&page=2#token=h'))
        .toBe('https://example.com/doc?page=2');

      const longPath = `docs/${'segment-'.repeat(42)}final/my%20file`;
      const longUrl = `https://example.com/${longPath}?access_token=topsecret&view=grid&redirect=${encodeURIComponent('https://redir.example/cb?token=leak')}`;
      expect(longUrl.length).toBeGreaterThan(300);
      const cleaned = sanitizeReopenUrl(longUrl);
      expect(cleaned).not.toBeNull();
      expect(cleaned).toContain(longPath);
      expect(cleaned).toContain('view=grid');
      expect(cleaned).not.toContain('topsecret');
      expect(cleaned).not.toContain('token=leak');

      const longWithEmail = `https://example.com/${'a'.repeat(305)}/alice%40example.com?api_key=123&k=v`;
      const cleanedEmail = sanitizeReopenUrl(longWithEmail);
      expect(cleanedEmail).not.toBeNull();
      expect(cleanedEmail).not.toContain('alice@example.com');
      expect(cleanedEmail).not.toContain('alice%40example.com');
      expect(cleanedEmail).not.toContain('api_key=123');
      expect(cleanedEmail).toContain('k=v');
    });
  });

  describe('captureWindowFingerprint, saveWindowFingerprint, and unknown fields', () => {
    it('captures redacted tabs, subgroup metadata, collapsedCategories, and ignores non-http(s) tabs', () => {
      const sub = makeSubgroup({ subgroupId: 'raw-sub-9', parentCategoryKey: 'productivity', sortOrder: 3, collapsed: true });
      const unusedSub = makeSubgroup({ subgroupId: 'orphan', parentCategoryKey: 'research', title: 'Unused' });
      const tabs = [
        makeTab(1, 5, 0, 'chrome://settings'),
        makeTab(2, 5, 1, '', { pendingUrl: 'https://docs.example.com/a/?token=secret', title: 'Doc alice@example.com', pinned: true }),
        makeTab(3, 5, 2, 'https://github.com/org/repo', { title: 'Repo' }),
      ];
      const tree = makeTree(5, [sub, unusedSub], [makeAssignment(2, 5, 'productivity', 'raw-sub-9')], ['research']);

      const fp = captureWindowFingerprint(5, tabs, tree.windows['5']);
      expect(fp).not.toBeNull();
      expect(fp!.tabs).toHaveLength(2);
      expect(fp!.tabs[0]).toMatchObject({
        urlSig: 'https://docs.example.com/a',
        reopenUrl: 'https://docs.example.com/a/',
        position: 0,
        categoryKey: 'productivity',
        subgroupKey: 'sg-0',
        pinned: true,
      });
      expect(fp!.tabs[0]!.title).not.toContain('alice@example.com');
      expect(fp!.tabs[1]).toMatchObject({ urlSig: 'https://github.com/org/repo', position: 1, categoryKey: null, subgroupKey: null });
      expect(fp!.subgroups).toEqual([
        { key: 'sg-0', categoryKey: 'productivity', title: 'Docs Sprint', sortOrder: 3, collapsed: true, origin: 'ai' },
      ]);
      expect(fp!.collapsedCategories).toEqual(['research']);
      expect(captureWindowFingerprint(5, [makeTab(9, 5, 0, 'about:blank')], undefined)).toBeNull();
    });

    it('preserves unknown top-level envelope fields and caps active fingerprints at 12', async () => {
      localStore[STORAGE_KEYS.local.windowFingerprints] = {
        schemaVersion: SCHEMA_VERSION,
        updatedAt: '2026-01-01T00:00:00.000Z',
        futureMeta: { version: 9, note: 'keep-me' },
        active: {},
        closed: [],
      };

      const total = WINDOW_FINGERPRINTS_ACTIVE_MAX + 3;
      vi.useFakeTimers();
      for (let w = 1; w <= total; w += 1) {
        vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 0, 0, w)));
        const tabs = [makeTab(w * 10 + 1, w, 0, `https://site${w}.example.com/a`)];
        await saveWindowFingerprint(w, tabs, createEmptyVirtualTree());
      }

      const env = await getWindowFingerprints();
      expect(env.futureMeta).toEqual({ version: 9, note: 'keep-me' });
      expect(Object.keys(env.active)).toHaveLength(WINDOW_FINGERPRINTS_ACTIVE_MAX);
      expect(env.active['1']).toBeUndefined();
      expect(env.active['2']).toBeUndefined();
      expect(env.active['3']).toBeUndefined();
      expect(env.active[String(total)]).toBeDefined();
    });

    it('debounces rapid scheduleWindowFingerprintSave calls and cancels them on recordWindowClosed', async () => {
      vi.useFakeTimers();
      const tabs = [makeTab(1, 7, 0, 'https://a.example.com'), makeTab(2, 7, 1, 'https://b.example.com')];
      tabsByWindow.set(7, tabs);
      await replaceVirtualTree(makeTree(7, [], [makeAssignment(1, 7, 'work'), makeAssignment(2, 7, 'work')]));

      scheduleWindowFingerprintSave(7);
      scheduleWindowFingerprintSave(7);
      scheduleWindowFingerprintSave(7);
      expect((await getWindowFingerprints()).active['7']).toBeUndefined();

      await vi.advanceTimersByTimeAsync(250);
      expect((await getWindowFingerprints()).active['7']?.tabs).toHaveLength(2);

      scheduleWindowFingerprintSave(7);
      const snap = await recordWindowClosed(7);
      expect(snap).not.toBeNull();
      await vi.advanceTimersByTimeAsync(500);
      expect((await getWindowFingerprints()).active['7']).toBeUndefined();
    });
  });

  describe('recordWindowClosed and cap', () => {
    it('ignores windows with fewer than 2 grouped tabs and caps closed snapshots at 3 (newest first)', async () => {
      await saveWindowFingerprint(
        1,
        [makeTab(1, 1, 0, 'https://one.example.com'), makeTab(2, 1, 1, 'https://two.example.com')],
        makeTree(1, [], [makeAssignment(1, 1, 'research')]),
      );
      expect(await recordWindowClosed(1)).toBeNull();
      expect(await listRecentlyClosedWindows()).toHaveLength(0);
      expect((await getWindowFingerprints()).active['1']).toBeUndefined();

      for (let w = 10; w <= 13; w += 1) {
        await saveWindowFingerprint(
          w,
          [makeTab(w * 10, w, 0, `https://w${w}.example.com/1`), makeTab(w * 10 + 1, w, 1, `https://w${w}.example.com/2`)],
          makeTree(w, [], [makeAssignment(w * 10, w, 'productivity'), makeAssignment(w * 10 + 1, w, 'research')]),
        );
        const snap = await recordWindowClosed(w);
        expect(snap).not.toBeNull();
        expect(snap!.tabCount).toBe(2);
        expect(snap!.categoryKeys).toEqual(['productivity', 'research']);
      }

      const closed = await listRecentlyClosedWindows();
      expect(closed).toHaveLength(CLOSED_WINDOWS_MAX);
      expect(closed.map((s) => s.tabs[0]!.urlSig)).toEqual([
        'https://w13.example.com/1',
        'https://w12.example.com/1',
        'https://w11.example.com/1',
      ]);
    });
  });

  describe('matchFingerprintForTabs and tryRehydrateWindow', () => {
    it('prefers closed snapshots over active entries and breaks duplicate URL ties by closest position', () => {
      const env: WindowFingerprintsEnvelope = {
        schemaVersion: 1,
        updatedAt: '2026-12-01T00:00:00.000Z',
        active: {
          '5': {
            windowId: 5,
            updatedAt: '2026-12-01T00:00:00.000Z',
            collapsedCategories: [],
            subgroups: [],
            tabs: [
              { urlSig: 'https://dup.example.com', reopenUrl: 'https://dup.example.com', title: 'A', position: 0, categoryKey: 'media', subgroupKey: null, pinned: false },
              { urlSig: 'https://dup.example.com', reopenUrl: 'https://dup.example.com', title: 'B', position: 1, categoryKey: 'social', subgroupKey: null, pinned: false },
            ],
          },
        },
        closed: [
          {
            snapshotId: 'cw-dup',
            closedAt: '2026-12-01T00:01:00.000Z',
            collapsedCategories: ['finance'],
            subgroups: [],
            categoryKeys: ['productivity', 'research'],
            tabCount: 2,
            tabs: [
              { urlSig: 'https://dup.example.com', reopenUrl: 'https://dup.example.com', title: 'A', position: 0, categoryKey: 'productivity', subgroupKey: null, pinned: false },
              { urlSig: 'https://dup.example.com', reopenUrl: 'https://dup.example.com', title: 'B', position: 1, categoryKey: 'research', subgroupKey: null, pinned: false },
            ],
          },
        ],
      };

      const match = matchFingerprintForTabs(
        [makeTab(50, 99, 0, 'https://dup.example.com'), makeTab(51, 99, 1, 'https://dup.example.com/')],
        env,
        new Set([99]),
      );
      expect(match).not.toBeNull();
      expect(match!.source).toBe('closed');
      expect(match!.key).toBe('cw-dup');
      expect(match!.matchedPairs.find((p) => p.tab.id === 50)?.fpTab.categoryKey).toBe('productivity');
      expect(match!.matchedPairs.find((p) => p.tab.id === 51)?.fpTab.categoryKey).toBe('research');
    });

    it('rehydrates on Chrome restart from stale active entry (>= 60% overlap) onto new windowId and tabIds', async () => {
      const sub = makeSubgroup({ subgroupId: 'old-sub', parentCategoryKey: 'productivity', title: 'API Spec', sortOrder: 1, collapsed: false });
      const oldTabs = [
        makeTab(1, 10, 0, 'https://a.example.com'),
        makeTab(2, 10, 1, 'https://b.example.com'),
        makeTab(3, 10, 2, 'https://c.example.com'),
        makeTab(4, 10, 3, 'https://d.example.com'),
        makeTab(5, 10, 4, 'https://e.example.com'),
      ];
      await saveWindowFingerprint(
        10,
        oldTabs,
        makeTree(
          10,
          [sub],
          [makeAssignment(1, 10, 'productivity', 'old-sub'), makeAssignment(2, 10, 'productivity', 'old-sub'), makeAssignment(3, 10, 'research')],
          ['research'],
        ),
      );

      // Restart: windowId 10 is gone; brand-new windowId 42 opens with 3/5 (60%) matching URLs
      openWindows = [{ id: 42 }];
      const newTabs = [
        makeTab(201, 42, 0, 'https://a.example.com/'),
        makeTab(202, 42, 1, 'https://b.example.com?ref=restore'),
        makeTab(203, 42, 2, 'https://c.example.com'),
        makeTab(204, 42, 3, 'chrome://newtab'),
      ];
      tabsByWindow.set(42, newTabs);

      const res = await tryRehydrateWindow(42, newTabs);
      expect(res).toEqual({ rehydrated: true, matchedCount: 3, source: 'active' });

      const tree = await getVirtualTree();
      const win = tree.windows['42'];
      expect(win).toBeDefined();
      expect(win!.collapsedCategories).toEqual(['research']);
      expect(win!.assignments['201']?.assignedBy).toBe('rehydrated');
      expect(win!.assignments['201']?.categoryKey).toBe('productivity');
      expect(win!.assignments['203']?.categoryKey).toBe('research');
      const newSubId = win!.assignments['201']!.subgroupId!;
      expect(newSubId).not.toBe('old-sub');
      expect(win!.subgroups[newSubId]).toMatchObject({ title: 'API Spec', parentCategoryKey: 'productivity', sortOrder: 1, collapsed: false, origin: 'ai' });

      const env = await getWindowFingerprints();
      expect(env.active['10']).toBeUndefined();
      expect(env.active['42']).toBeDefined();
    });

    it('rehydrates from closed snapshot on Ctrl+Shift+T and consumes the snapshot cleanly', async () => {
      await saveWindowFingerprint(
        20,
        [makeTab(1, 20, 0, 'https://x.example.com'), makeTab(2, 20, 1, 'https://y.example.com')],
        makeTree(20, [], [makeAssignment(1, 20, 'finance'), makeAssignment(2, 20, 'finance')]),
      );
      await recordWindowClosed(20);
      expect(await listRecentlyClosedWindows()).toHaveLength(1);

      openWindows = [{ id: 55 }];
      const restoredTabs = [makeTab(301, 55, 0, 'https://x.example.com'), makeTab(302, 55, 1, 'https://y.example.com')];
      tabsByWindow.set(55, restoredTabs);

      const res = await tryRehydrateWindow(55, restoredTabs);
      expect(res).toEqual({ rehydrated: true, matchedCount: 2, source: 'closed' });
      expect(await listRecentlyClosedWindows()).toHaveLength(0);
      expect((await getVirtualTree()).windows['55']?.assignments['301']?.assignedBy).toBe('rehydrated');
    });

    it('accepts exact single-tab grouped match and rejects ungrouped, <60%, open active, or already-assigned windows', async () => {
      await saveWindowFingerprint(30, [makeTab(1, 30, 0, 'https://solo.example.com/doc')], makeTree(30, [], [makeAssignment(1, 30, 'inbox')]));
      openWindows = [{ id: 60 }];
      expect(await tryRehydrateWindow(60, [makeTab(401, 60, 0, 'https://solo.example.com/doc?v=2')])).toEqual({
        rehydrated: true, matchedCount: 1, source: 'active',
      });

      await saveWindowFingerprint(31, [makeTab(1, 31, 0, 'https://plain.example.com')], createEmptyVirtualTree());
      expect(await tryRehydrateWindow(61, [makeTab(402, 61, 0, 'https://plain.example.com')])).toEqual({
        rehydrated: false, matchedCount: 0, source: null,
      });

      await saveWindowFingerprint(
        32,
        [makeTab(1, 32, 0, 'https://1.example.com'), makeTab(2, 32, 1, 'https://2.example.com'), makeTab(3, 32, 2, 'https://3.example.com'), makeTab(4, 32, 3, 'https://4.example.com')],
        makeTree(32, [], [makeAssignment(1, 32, 'work'), makeAssignment(2, 32, 'work')]),
      );
      expect(await tryRehydrateWindow(62, [makeTab(403, 62, 0, 'https://1.example.com'), makeTab(404, 62, 1, 'https://2.example.com')])).toEqual({
        rehydrated: false, matchedCount: 0, source: null,
      });

      openWindows = [{ id: 32 }, { id: 63 }];
      expect(await tryRehydrateWindow(63, [makeTab(405, 63, 0, 'https://1.example.com'), makeTab(406, 63, 1, 'https://2.example.com'), makeTab(407, 63, 2, 'https://3.example.com')])).toEqual({
        rehydrated: false, matchedCount: 0, source: null,
      });

      await saveWindowFingerprint(
        33,
        [makeTab(1, 33, 0, 'https://keep.example.com/1'), makeTab(2, 33, 1, 'https://keep.example.com/2')],
        makeTree(33, [], [makeAssignment(1, 33, 'shopping'), makeAssignment(2, 33, 'shopping')]),
      );
      await recordWindowClosed(33);
      await replaceVirtualTree(makeTree(64, [], [makeAssignment(500, 64, 'media')]));
      expect(await tryRehydrateWindow(64, [makeTab(500, 64, 0, 'https://keep.example.com/1'), makeTab(501, 64, 1, 'https://keep.example.com/2')])).toEqual({
        rehydrated: false, matchedCount: 0, source: null,
      });
    });

    it('scrubs secrets from buildUrlSignature path, nested long redirect params, and subgroup titles', () => {
      const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig12345678';
      const gkey = 'AIzaSyD1234567890123456789012345';
      const sig = buildUrlSignature(`https://example.com/u/alice%40example.com/${jwt}/${gkey}/`);
      expect(sig).toBe('https://example.com/u/redacted/redacted/redacted');

      const inner = 'https://inner.example/done?email=bob@example.com&state=s1&ok=1';
      const mid = `https://redir.example/cb?nonce=n1&token=t1&next=${encodeURIComponent(inner)}`;
      const cleaned = sanitizeReopenUrl(`https://example.com/${'p'.repeat(290)}?redirect=${encodeURIComponent(mid)}&view=list`);
      expect(cleaned).toContain('view=list');
      expect(cleaned).toContain('ok%253D1');
      for (const secret of ['bob@example.com', 'bob%40example.com', 's1', 'n1', 't1']) expect(cleaned).not.toContain(secret);

      const sub = makeSubgroup({ subgroupId: 'sg-sec', title: `Plan alice@example.com ${gkey}` });
      const fp = captureWindowFingerprint(70, [makeTab(1, 70, 0, 'https://docs.example.com')], makeTree(70, [sub], [makeAssignment(1, 70, 'productivity', 'sg-sec')]).windows['70']);
      expect(fp!.subgroups[0]!.title).toBe('Plan redacted redacted');
    });

    it('rehydrates reused windowId across restart, protects prior-boot grouped snapshots, and skips ungrouped shadowing', async () => {
      const tabs71 = [makeTab(1, 71, 0, 'https://a.example.com'), makeTab(2, 71, 1, 'https://b.example.com')];
      await saveWindowFingerprint(71, tabs71, makeTree(71, [], [makeAssignment(1, 71, 'work'), makeAssignment(2, 71, 'work')]));
      const boot1 = ((await getWindowFingerprints()).active['71'] as { sessionBootId?: string }).sessionBootId;
      expect(typeof boot1).toBe('string');

      sessionStore = {}; // simulate Chrome restart clearing storage.session
      await saveWindowFingerprint(71, tabs71, createEmptyVirtualTree());
      expect((await getWindowFingerprints()).active['71']!.tabs.some((t) => t.categoryKey !== null)).toBe(true);

      openWindows = [{ id: 71 }];
      const res = await tryRehydrateWindow(71, [makeTab(701, 71, 0, 'https://a.example.com'), makeTab(702, 71, 1, 'https://b.example.com')]);
      expect(res).toEqual({ rehydrated: true, matchedCount: 2, source: 'active' });
      expect(((await getWindowFingerprints()).active['71'] as { sessionBootId?: string }).sessionBootId).not.toBe(boot1);

      const env: WindowFingerprintsEnvelope = {
        schemaVersion: 1, updatedAt: '2026-12-02T00:00:00.000Z', closed: [],
        active: {
          '72': { windowId: 72, updatedAt: '2026-12-02T00:00:00.000Z', collapsedCategories: [], subgroups: [], tabs: [{ urlSig: 'https://g.example.com', reopenUrl: 'https://g.example.com', title: 'G', position: 0, categoryKey: 'work', subgroupKey: null, pinned: false }, { urlSig: 'https://u1.example.com', reopenUrl: 'https://u1.example.com', title: 'U1', position: 1, categoryKey: null, subgroupKey: null, pinned: false }, { urlSig: 'https://u2.example.com', reopenUrl: 'https://u2.example.com', title: 'U2', position: 2, categoryKey: null, subgroupKey: null, pinned: false }] },
          '73': { windowId: 73, updatedAt: '2026-12-01T00:00:00.000Z', collapsedCategories: [], subgroups: [], tabs: [{ urlSig: 'https://u1.example.com', reopenUrl: 'https://u1.example.com', title: 'U1', position: 0, categoryKey: 'research', subgroupKey: null, pinned: false }, { urlSig: 'https://u2.example.com', reopenUrl: 'https://u2.example.com', title: 'U2', position: 1, categoryKey: 'research', subgroupKey: null, pinned: false }] },
        },
      };
      const match = matchFingerprintForTabs([makeTab(801, 79, 0, 'https://u1.example.com'), makeTab(802, 79, 1, 'https://u2.example.com')], env, new Set([79]), 'boot-now');
      expect(match?.key).toBe('73');
    });

    it('prevents closed-window resurrection on trailing saves or rejected chrome.windows.get', async () => {
      const tabs74 = [makeTab(1, 74, 0, 'https://r1.example.com'), makeTab(2, 74, 1, 'https://r2.example.com')];
      await saveWindowFingerprint(74, tabs74, makeTree(74, [], [makeAssignment(1, 74, 'work'), makeAssignment(2, 74, 'work')]));
      const staleSave = saveWindowFingerprint(74, tabs74, makeTree(74, [], [makeAssignment(1, 74, 'work'), makeAssignment(2, 74, 'work')]));
      const closed = recordWindowClosed(74);
      await Promise.all([staleSave, closed]);
      await saveWindowFingerprint(74, tabs74, makeTree(74, [], [makeAssignment(1, 74, 'work'), makeAssignment(2, 74, 'work')]));
      expect((await getWindowFingerprints()).active['74']).toBeUndefined();

      (chrome.windows as unknown as { get: ReturnType<typeof vi.fn> }).get = vi.fn(async () => { throw new Error('No window with id: 75'); });
      await saveWindowFingerprint(75, [makeTab(1, 75, 0, 'https://gone.example.com')], makeTree(75, [], [makeAssignment(1, 75, 'work')]));
      expect((await getWindowFingerprints()).active['75']).toBeUndefined();
    });
  });
});

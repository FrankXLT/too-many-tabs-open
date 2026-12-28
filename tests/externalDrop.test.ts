import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bindExternalLinkDropZone,
  isPotentialExternalDrag,
  parseExternalDropData,
} from '../entrypoints/sidepanel/externalDrop';
import { clearActiveTreeDrag, setActiveTreeDrag } from '../entrypoints/sidepanel/treeDragDrop';
import { createViewRouter, type PanelViewMode, type ViewRouterCallbacks } from '../entrypoints/sidepanel/viewRouter';
import {
  closeBookmarkPicker,
  createBookmarksViewState,
  hasOpenBookmarkPicker,
} from '../entrypoints/sidepanel/bookmarksView';

function makeDataTransfer(data: Record<string, string>, types?: string[]): DataTransfer {
  return {
    types: types ?? Object.keys(data),
    dropEffect: 'none',
    getData: (type: string) => data[type] ?? '',
  } as unknown as DataTransfer;
}

class MockElement {
  constructor(private readonly insideRename = false) {}
  closest(selector: string): MockElement | null {
    return selector === '.rename-input' && this.insideRename ? this : null;
  }
}

class MockZone {
  readonly classes = new Set<string>();
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  readonly classList = {
    add: (c: string): void => { this.classes.add(c); },
    remove: (c: string): void => { this.classes.delete(c); },
  };
  contains(node: unknown): boolean { return node === this; }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  dispatch(type: string, ev: Record<string, unknown>): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
}

function makeRouterFixture() {
  const bmState = createBookmarksViewState();
  let organizeMenuOpen = false;

  const makeBtn = () => ({
    focused: 0,
    attrs: {} as Record<string, string>,
    setAttribute(k: string, v: string): void { this.attrs[k] = v; },
    focus(): void { this.focused += 1; },
  });

  const el = {
    shell: { dataset: {} as Record<string, string> },
    btnBookmarks: makeBtn(),
    btnBookmarksBack: { hidden: true },
    btnSettings: makeBtn(),
    viewTree: { hidden: false },
    viewBookmarks: { hidden: true },
    viewSettings: { hidden: true },
    searchOverlay: { hidden: true },
    searchInput: { placeholder: '', value: '' },
    btnSearchToggle: makeBtn(),
  };

  const viewChanges: Array<[PanelViewMode, string]> = [];
  const cb: ViewRouterCallbacks = {
    onViewChange: vi.fn((mode, q) => { viewChanges.push([mode, q]); }),
    onCloseSearch: vi.fn(() => { el.searchOverlay.hidden = true; }),
    hasOpenBookmarkPicker: () => hasOpenBookmarkPicker(bmState),
    closeBookmarkPicker: vi.fn(() => { closeBookmarkPicker(bmState); }),
    hasOpenOrganizeMenu: () => organizeMenuOpen,
    closeOrganizeMenu: vi.fn(() => { organizeMenuOpen = false; }),
  };

  const router = createViewRouter(el as never, cb);
  return {
    router, el, cb, bmState, viewChanges,
    setOrganizeMenuOpen: (v: boolean) => { organizeMenuOpen = v; },
  };
}

function makeEscEvent(target: unknown = null) {
  const ev = {
    key: 'Escape',
    target,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
  return ev;
}

describe('externalDrop parsing and drag detection', () => {
  afterEach(() => {
    clearActiveTreeDrag();
    vi.unstubAllGlobals();
  });

  it('parses text/uri-list, skips empty lines and # comments, and returns url', () => {
    const dt = makeDataTransfer({
      'text/uri-list': '\r\n# Bookmark export\n  \n  https://example.com/docs?q=1#top  \nhttps://other.example.org\n',
      'text/plain': 'Ignored fallback text',
    });
    expect(parseExternalDropData(dt)).toEqual({ url: 'https://example.com/docs?q=1#top' });
  });

  it('falls back to text/plain strictly when matching ^https?://\\S+$ and rejects prose', () => {
    const commentsOnly = makeDataTransfer({
      'text/uri-list': '# just a comment\n   \n',
      'text/plain': '  https://developer.mozilla.org/en-US/  ',
    });
    expect(parseExternalDropData(commentsOnly)).toEqual({ url: 'https://developer.mozilla.org/en-US/' });
    expect(parseExternalDropData(makeDataTransfer({ 'text/plain': 'http://localhost:8080/health' })))
      .toEqual({ url: 'http://localhost:8080/health' });

    for (const prose of [
      'Check out https://example.com today',
      'https://example.com trailing words',
      'hello world',
      'https://example.com\nsecond line',
      '   ',
      '',
    ]) {
      expect(parseExternalDropData(makeDataTransfer({ 'text/plain': prose }))).toBeNull();
    }
  });

  it('rejects javascript:, data:, file:, chrome:, about:, and malformed URLs', () => {
    const badPayloads = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'chrome://settings',
      'about:blank',
      'not-a-url',
      'https://',
      'http://[invalid',
    ];
    for (const bad of badPayloads) {
      expect(parseExternalDropData(makeDataTransfer({ 'text/uri-list': bad }))).toBeNull();
      expect(parseExternalDropData(makeDataTransfer({ 'text/plain': bad }))).toBeNull();
    }
    expect(parseExternalDropData(null)).toBeNull();
    expect(parseExternalDropData(undefined)).toBeNull();
  });

  it('returns null when an internal tree drag is active', () => {
    const dt = makeDataTransfer({ 'text/uri-list': 'https://example.com/path' });
    setActiveTreeDrag({ kind: 'tab', tabId: 7, index: 0, categoryKey: 'work', subgroupId: null });
    expect(parseExternalDropData(dt)).toBeNull();
    clearActiveTreeDrag();
    expect(parseExternalDropData(dt)).toEqual({ url: 'https://example.com/path' });
  });

  it('evaluates isPotentialExternalDrag based on MIME types and internal drag state', () => {
    const uriDt = makeDataTransfer({}, ['text/uri-list']);
    const plainDt = makeDataTransfer({}, ['text/plain']);
    const otherDt = makeDataTransfer({}, ['Files', 'text/html']);

    expect(isPotentialExternalDrag(uriDt)).toBe(true);
    expect(isPotentialExternalDrag(plainDt)).toBe(true);
    expect(isPotentialExternalDrag(otherDt)).toBe(false);
    expect(isPotentialExternalDrag(null)).toBe(false);

    setActiveTreeDrag({ kind: 'category', categoryKey: 'work' });
    expect(isPotentialExternalDrag(uriDt)).toBe(false);
    expect(isPotentialExternalDrag(plainDt)).toBe(false);
  });

  it('binds drop zone dragover/drop handlers and ignores internal drags', () => {
    const zone = new MockZone();
    const onDrop = vi.fn();
    const unbind = bindExternalLinkDropZone(zone as unknown as HTMLElement, { categoryKey: 'work' }, onDrop);

    const dt = makeDataTransfer({ 'text/uri-list': 'https://example.com/a' }, ['text/uri-list']);
    const overEv = { dataTransfer: dt, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    zone.dispatch('dragover', overEv);
    expect(overEv.preventDefault).toHaveBeenCalledTimes(1);
    expect(dt.dropEffect).toBe('copy');
    expect(zone.classes.has('external-drop-over')).toBe(true);

    const dropEv = { dataTransfer: dt, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    zone.dispatch('drop', dropEv);
    expect(onDrop).toHaveBeenCalledWith({ url: 'https://example.com/a' }, { categoryKey: 'work' });
    expect(zone.classes.has('external-drop-over')).toBe(false);

    unbind();
  });
});

describe('createViewRouter view switching, search preservation, and Escape precedence', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('toggles Bookmarks View attributes, visibility, and placeholder', () => {
    const f = makeRouterFixture();
    f.router.toggleBookmarks();

    expect(f.router.getMode()).toBe('bookmarks');
    expect(f.el.shell.dataset.view).toBe('bookmarks');
    expect(f.el.btnBookmarks.attrs['aria-pressed']).toBe('true');
    expect(f.el.btnBookmarksBack.hidden).toBe(false);
    expect(f.el.viewBookmarks.hidden).toBe(false);
    expect(f.el.viewTree.hidden).toBe(true);
    expect(f.el.viewSettings.hidden).toBe(true);
    expect(f.el.searchInput.placeholder).toBe('Filter saved groups or bookmarks…');

    f.router.toggleBookmarks();
    expect(f.router.getMode()).toBe('tabs');
    expect(f.el.shell.dataset.view).toBe('tabs');
    expect(f.el.btnBookmarks.attrs['aria-pressed']).toBe('false');
    expect(f.el.btnBookmarksBack.hidden).toBe(true);
    expect(f.el.viewBookmarks.hidden).toBe(true);
    expect(f.el.viewTree.hidden).toBe(false);
    expect(f.el.searchInput.placeholder).toBe('Filter tabs or categories…');
  });

  it('preserves independent tabsSearchQuery and bookmarksSearchQuery across view switches', () => {
    const f = makeRouterFixture();
    f.router.setSearchQuery('react hooks');
    f.router.toggleBookmarks();
    expect(f.router.getSearchQuery()).toBe('');
    expect(f.el.searchInput.value).toBe('');

    f.router.setSearchQuery('saved design');
    f.router.openSettings();
    expect(f.router.getSearchQuery()).toBe('');
    f.router.setSearchQuery('ignored in settings');

    f.router.closeSettings();
    expect(f.router.getMode()).toBe('bookmarks');
    expect(f.router.getSearchQuery()).toBe('saved design');
    expect(f.el.searchInput.value).toBe('saved design');

    f.router.returnToTabs();
    expect(f.router.getSearchQuery()).toBe('react hooks');
    expect(f.el.searchInput.value).toBe('react hooks');
    expect(f.viewChanges.at(-1)).toEqual(['tabs', 'react hooks']);
  });

  it('enforces strict Escape precedence from .rename-input down to Bookmarks View', () => {
    vi.stubGlobal('Element', MockElement);
    const f = makeRouterFixture();

    f.router.toggleBookmarks();
    f.setOrganizeMenuOpen(true);
    f.bmState.expandedPickerFolderId = 'folder-1';
    f.el.searchOverlay.hidden = false;

    // 1. .rename-input is ignored
    const renameEv = makeEscEvent(new MockElement(true));
    expect(f.router.handleEscape(renameEv as unknown as KeyboardEvent)).toBe(false);
    expect(renameEv.defaultPrevented).toBe(false);
    expect(f.cb.closeOrganizeMenu).not.toHaveBeenCalled();

    // 2. Organize menu closed first
    const orgEv = makeEscEvent(new MockElement(false));
    expect(f.router.handleEscape(orgEv as unknown as KeyboardEvent)).toBe(true);
    expect(orgEv.defaultPrevented).toBe(true);
    expect(f.cb.closeOrganizeMenu).toHaveBeenCalledTimes(1);
    expect(f.cb.closeBookmarkPicker).not.toHaveBeenCalled();

    // 3. Inline bookmark picker closed next (in bookmarks mode)
    const pickerEv = makeEscEvent(null);
    expect(f.router.handleEscape(pickerEv as unknown as KeyboardEvent)).toBe(true);
    expect(pickerEv.defaultPrevented).toBe(true);
    expect(f.cb.closeBookmarkPicker).toHaveBeenCalledTimes(1);
    expect(hasOpenBookmarkPicker(f.bmState)).toBe(false);
    expect(f.cb.onCloseSearch).not.toHaveBeenCalled();

    // 4. Search overlay closed even when blurred (target = null)
    const searchEv = makeEscEvent(null);
    expect(f.router.handleEscape(searchEv as unknown as KeyboardEvent)).toBe(true);
    expect(searchEv.defaultPrevented).toBe(true);
    expect(f.cb.onCloseSearch).toHaveBeenCalledTimes(1);
    expect(f.el.searchOverlay.hidden).toBe(true);
    expect(f.el.btnSearchToggle.focused).toBe(1);
    expect(f.router.getMode()).toBe('bookmarks');

    // 5a. Settings opened from Bookmarks returns to Bookmarks and focuses btnSettings
    f.router.openSettings();
    const settingsFromBmEv = makeEscEvent(null);
    expect(f.router.handleEscape(settingsFromBmEv as unknown as KeyboardEvent)).toBe(true);
    expect(settingsFromBmEv.defaultPrevented).toBe(true);
    expect(f.router.getMode()).toBe('bookmarks');
    expect(f.el.btnSettings.focused).toBe(1);

    // 6. Bookmarks View returns to Live Tabs and focuses btnBookmarks
    const bmEscEv = makeEscEvent(null);
    expect(f.router.handleEscape(bmEscEv as unknown as KeyboardEvent)).toBe(true);
    expect(bmEscEv.defaultPrevented).toBe(true);
    expect(f.router.getMode()).toBe('tabs');
    expect(f.el.btnBookmarks.focused).toBe(1);

    // 5b. Settings opened from Tabs returns to Tabs
    f.router.openSettings();
    const settingsFromTabsEv = makeEscEvent(null);
    expect(f.router.handleEscape(settingsFromTabsEv as unknown as KeyboardEvent)).toBe(true);
    expect(f.router.getMode()).toBe('tabs');
    expect(f.el.btnSettings.focused).toBe(2);

    // 7. Tabs mode with nothing open returns false
    const idleEv = makeEscEvent(null);
    expect(f.router.handleEscape(idleEv as unknown as KeyboardEvent)).toBe(false);
    expect(idleEv.defaultPrevented).toBe(false);
  });
});

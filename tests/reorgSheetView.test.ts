import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBookmarksViewState } from '../entrypoints/sidepanel/bookmarksView';
import {
  formatProposalPhaseLabel,
  renderProposalBar,
  renderProposalPreviewTree,
  renderReorgSheet,
  type ReorgSheetCallbacks,
  type ReorgSheetState,
} from '../entrypoints/sidepanel/reorgSheetView';
import { createWave5Controller, type Wave5Host } from '../entrypoints/sidepanel/wave5Wiring';
import { DEFAULT_CATEGORIES } from '../src/config/constants';
import { DEFAULT_REORG_SCOPE, type ReorgProposal } from '../src/models/types';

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
  type = '';
  title = '';
  hidden = false;
  disabled = false;
  checked = false;
  value = '';
  placeholder = '';
  tabIndex = 0;
  scrollTop = 0;
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  alt = '';
  decoding = '';
  loading = '';
  src = '';

  readonly classList = {
    add: (...names: string[]): void => {
      for (const n of names) for (const t of n.split(/\s+/)) if (t) this.classes.add(t);
    },
    remove: (...names: string[]): void => { for (const n of names) this.classes.delete(n); },
    contains: (name: string): boolean => this.classes.has(name),
  };

  constructor(readonly tagName: string) {}
  get className(): string { return Array.from(this.classes).join(' '); }
  set className(val: string) { this.classes = new Set(val.split(/\s+/).filter(Boolean)); }
  get innerHTML(): string { return ''; }
  set innerHTML(_val: string) { throw new Error('innerHTML is not permitted in reorgSheetView'); }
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
  removeEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    const ev = { target: this, preventDefault() {}, stopPropagation() {}, ...extra };
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
  click(): void { if (!this.disabled) this.dispatch('click'); }
  focus(): void { activeEl = this; }
  setSelectionRange(start: number, end: number): void { this.selectionStart = start; this.selectionEnd = end; }
  contains(node: DomNode | null): boolean {
    for (let cur = node; cur; cur = cur.parent) if (cur === this) return true;
    return false;
  }
  matches(selector: string): boolean {
    return selector.split(',').some((part) => {
      const sel = part.trim();
      if (!sel) return false;
      if (sel.startsWith('.')) return this.classes.has(sel.slice(1));
      const dotIdx = sel.indexOf('.');
      if (dotIdx > 0) return this.tagName === sel.slice(0, dotIdx).toUpperCase() && this.classes.has(sel.slice(dotIdx + 1));
      return this.tagName === sel.toUpperCase();
    });
  }
  querySelectorAll(selector: string): DomNode[] {
    const out: DomNode[] = [];
    const walk = (node: DomNode): void => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): DomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
}

const makeSheetState = (over: Partial<ReorgSheetState> = {}): ReorgSheetState => ({
  open: true, mode: 'category_purpose', scope: { ...DEFAULT_REORG_SCOPE }, guidance: '',
  busy: false, tweakOpen: false, tweakText: '', phase: 'idle', elapsedMs: 0, error: null, ...over,
});

const makeSheetCallbacks = (): ReorgSheetCallbacks => ({
  onModeChange: vi.fn(), onScopeToggle: vi.fn(), onGuidanceInput: vi.fn(), onPreview: vi.fn(),
  onAccept: vi.fn(), onToggleTweak: vi.fn(), onTweakInput: vi.fn(), onSubmitTweak: vi.fn(), onReject: vi.fn(),
});

const makeProposal = (over: Partial<ReorgProposal> = {}): ReorgProposal => ({
  proposalId: 'prop-1', mode: 'category_purpose', scope: { ...DEFAULT_REORG_SCOPE }, guidance: '',
  engine: 'ai', modelId: 'gemini-4-helium', tweaked: false,
  stats: { movedCount: 4, createdFolders: 2, dedupedCount: 1, promotedCount: 1, renamedFolders: 1 },
  rootFolders: [{
    kind: 'folder', title: 'Productivity', originalTitle: 'Work Stuff', categoryKey: 'productivity',
    toolbarState: 'partial', action: 'rename',
    children: [{
      kind: 'folder', title: 'GitHub PRs', categoryKey: 'productivity', toolbarState: 'none',
      isPurposeSubfolder: true, action: 'create',
      children: [{
        kind: 'bookmark', bookmarkId: 'bm-1', title: 'PR #42', url: 'https://github.com/org/repo/pull/42',
        categoryKey: 'productivity', toolbarPromoted: true, sourceRoot: 'other', action: 'move',
      }],
    }],
  }],
  removedDuplicateIds: ['bm-dup'], excludedCount: 2, elapsedMs: 1420,
  createdAt: '2026-12-29T20:00:00.000Z', ...over,
});

function installDomStubs(): { storageMap: Map<string, string>; sendMessage: ReturnType<typeof vi.fn> } {
  activeEl = null;
  const storageMap = new Map<string, string>();
  const sendMessage = vi.fn();
  vi.stubGlobal('Element', DomNode);
  vi.stubGlobal('HTMLInputElement', DomNode);
  vi.stubGlobal('document', {
    get activeElement() { return activeEl; },
    createElement: (tag: string) => new DomNode(tag.toUpperCase()),
    createElementNS: (_ns: string, tag: string) => new DomNode(tag.toUpperCase()),
  });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storageMap.set(k, v); },
  });
  vi.stubGlobal('window', {
    setInterval: (fn: () => void, ms: number) => globalThis.setInterval(fn, ms),
    clearInterval: (id: number) => globalThis.clearInterval(id),
  });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, getURL: () => null },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  return { storageMap, sendMessage };
}

describe('reorgSheetView & wave5Wiring Wave 5 contracts', () => {
  let storageMap: Map<string, string>;
  let sendMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    ({ storageMap, sendMessage } = installDomStubs());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('hides and empties sheet container when state.open is false', () => {
    const container = new DomNode('DIV');
    container.appendChild(new DomNode('SPAN'));
    renderReorgSheet(container as unknown as HTMLElement, makeSheetState({ open: false }), makeSheetCallbacks());
    expect(container.hidden).toBe(true);
    expect(container.children).toHaveLength(0);
  });

  it('renders exactly 3 structure modes with no Intent mode and enforces purposeSubfolders lock', () => {
    const container = new DomNode('DIV');
    const cb = makeSheetCallbacks();
    renderReorgSheet(container as unknown as HTMLElement, makeSheetState({ mode: 'category_purpose' }), cb);
    const modeBtns = container.querySelectorAll('.reorg-mode-btn');
    expect(modeBtns.map((b) => b.textContent)).toEqual(['Existing', 'Category', 'Category + Purpose']);
    expect(modeBtns.some((b) => /intent/i.test(b.textContent))).toBe(false);

    const enabledChecks = container.querySelectorAll('.reorg-checkbox');
    expect(enabledChecks).toHaveLength(6);
    const purposeEnabled = enabledChecks.find((c) => c.dataset.scopeKey === 'purposeSubfolders');
    expect(purposeEnabled?.disabled).toBe(false);
    expect(purposeEnabled?.checked).toBe(true);

    for (const mode of ['category', 'existing'] as const) {
      renderReorgSheet(container as unknown as HTMLElement, makeSheetState({ mode }), cb);
      const checks = container.querySelectorAll('.reorg-checkbox');
      expect(checks).toHaveLength(6);
      const purpose = checks.find((c) => c.dataset.scopeKey === 'purposeSubfolders');
      expect(purpose?.disabled).toBe(true);
      expect(purpose?.checked).toBe(false);
    }
  });

  it('submits guidance on Enter, disables Preview while busy, and renders exclusion footnote', () => {
    const container = new DomNode('DIV');
    const cb = makeSheetCallbacks();
    renderReorgSheet(container as unknown as HTMLElement, makeSheetState({ busy: false }), cb);

    const input = container.querySelector('.reorg-guidance-input');
    input?.dispatch('keydown', { key: 'Enter', isComposing: false });
    expect(cb.onPreview).toHaveBeenCalledTimes(1);

    const footnote = container.querySelector('.reorg-exclusion-note')?.textContent ?? '';
    expect(footnote).toContain('bookmarklets');
    expect(footnote).toContain('TMTO Saved');
    expect(footnote).toContain('TMTO Backups');

    renderReorgSheet(container as unknown as HTMLElement, makeSheetState({ busy: true }), cb);
    expect(container.querySelector('.reorg-preview-btn')?.disabled).toBe(true);
    container.querySelector('.reorg-guidance-input')?.dispatch('keydown', { key: 'Enter', isComposing: false });
    expect(cb.onPreview).toHaveBeenCalledTimes(1);
  });

  it('formats all proposal phase labels and renders timer, actions, and tweak row order', () => {
    expect(formatProposalPhaseLabel('local_rules')).toBe('Local domain rules');
    expect(formatProposalPhaseLabel('sending')).toBe('Sending to Gemini');
    expect(formatProposalPhaseLabel('waiting')).toBe('Waiting');
    expect(formatProposalPhaseLabel('proposed')).toBe('Here is the proposed');
    expect(formatProposalPhaseLabel('tweaked')).toBe('Here is the proposed · Tweaked');

    const bar = new DomNode('DIV');
    const cb = makeSheetCallbacks();
    const proposal = makeProposal();
    renderProposalBar(bar as unknown as HTMLElement, makeSheetState({ phase: 'proposed', elapsedMs: 1420 }), proposal, cb);
    expect(bar.querySelector('.proposal-status-text')?.textContent).toBe('Here is the proposed');
    expect(bar.querySelector('.proposal-timer')?.textContent).toBe('1.4s');
    expect(bar.querySelectorAll('.proposal-btn').map((b) => b.textContent)).toEqual(['Accept', 'Tweak', 'Reject']);
    expect(bar.querySelector('.proposal-tweak-row')).toBeNull();

    renderProposalBar(
      bar as unknown as HTMLElement,
      makeSheetState({ phase: 'tweaked', elapsedMs: 1420, tweakOpen: true }),
      proposal,
      cb,
    );
    expect(bar.children.map((c) => c.className)).toEqual(['proposal-tweak-row', 'proposal-footer-row']);
    expect(bar.querySelector('.proposal-tweak-row')?.querySelector('.proposal-btn')?.textContent).toBe('Apply');
  });

  it('renders proposal preview tree with counts, fallback note, CR2023 slots, and zero innerHTML', () => {
    const container = new DomNode('DIV');
    const proposal = makeProposal({ fallbackReason: 'Gemini timed out; used local domain rules.' });
    renderProposalPreviewTree(container as unknown as HTMLElement, proposal, DEFAULT_CATEGORIES);

    expect(container.querySelector('.proposal-preview-title')?.textContent).toBe('Proposed structure');
    const summary = container.querySelector('.proposal-preview-summary')?.textContent ?? '';
    expect(summary).toContain('4 moved');
    expect(summary).toContain('2 new');
    expect(summary).toContain('1 deduped');
    expect(summary).toContain('1 renamed');
    expect(summary).toContain('1 bar');
    expect(container.querySelector('.proposal-fallback-note')?.textContent).toBe('Gemini timed out; used local domain rules.');

    const dots = container.querySelectorAll('.bm-cat-dot-slot');
    expect(dots.length).toBeGreaterThanOrEqual(2);
    const toolbarBtns = container.querySelectorAll('.bm-toolbar-btn');
    expect(toolbarBtns.length).toBeGreaterThanOrEqual(2);
    expect(toolbarBtns.every((b) => b.disabled)).toBe(true);
  });

  it('toggles sheet from btnReorg without sending messages, handles Escape priority, rejects in 0ms, and persists viewMode', async () => {
    vi.useFakeTimers();
    const bookmarksViewState = createBookmarksViewState();
    const btnReorg = new DomNode('BUTTON');
    const reorgSheet = new DomNode('DIV');
    const proposalBar = new DomNode('DIV');
    const statusFooter = new DomNode('DIV');
    const onRerenderBookmarks = vi.fn();

    const host: Wave5Host = {
      btnReorg: btnReorg as unknown as HTMLButtonElement,
      reorgSheet: reorgSheet as unknown as HTMLElement,
      proposalBar: proposalBar as unknown as HTMLElement,
      statusFooter: statusFooter as unknown as HTMLElement,
      bookmarksViewState,
      getLatestData: () => null,
      isBookmarksView: () => true,
      onRerenderBookmarks,
      onRefresh: vi.fn(async () => undefined),
      onToast: vi.fn(),
      onUpdateOffsets: vi.fn(),
    };
    const controller = createWave5Controller(host);

    btnReorg.click();
    expect(controller.isSheetOpen()).toBe(true);
    expect(reorgSheet.hidden).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();

    sendMessage.mockResolvedValueOnce({ ok: true, data: makeProposal() });
    reorgSheet.querySelector('.reorg-preview-btn')?.click();
    await vi.runAllTimersAsync();
    expect(controller.getActiveProposal()?.proposalId).toBe('prop-1');

    // Open both tweak bar and sheet, then verify Escape closes tweak bar before sheet.
    const tweakBtn = proposalBar.querySelectorAll('.proposal-btn').find((b) => b.textContent === 'Tweak');
    tweakBtn?.click();
    btnReorg.click();
    expect(controller.isSheetOpen()).toBe(true);
    expect(proposalBar.querySelector('.proposal-tweak-row')).not.toBeNull();

    expect(controller.handleEscape()).toBe(true);
    expect(proposalBar.querySelector('.proposal-tweak-row')).toBeNull();
    expect(controller.isSheetOpen()).toBe(true);

    expect(controller.handleEscape()).toBe(true);
    expect(controller.isSheetOpen()).toBe(false);
    expect(controller.handleEscape()).toBe(false);

    // Reject resets proposal synchronously in 0ms and returns to live tree.
    const callsBeforeReject = onRerenderBookmarks.mock.calls.length;
    const rejectBtn = proposalBar.querySelectorAll('.proposal-btn').find((b) => b.textContent === 'Reject');
    rejectBtn?.click();
    expect(controller.getActiveProposal()).toBeNull();
    expect(proposalBar.hidden).toBe(true);
    expect(onRerenderBookmarks).toHaveBeenCalledTimes(callsBeforeReject + 1);

    // View mode toggle persists to localStorage and updates bookmarksViewState.
    controller.onToggleViewMode('roots');
    expect(bookmarksViewState.viewMode).toBe('roots');
    expect(storageMap.get('tmto:bmViewMode')).toBe('roots');
    controller.onToggleViewMode('unified');
    expect(bookmarksViewState.viewMode).toBe('unified');
    expect(storageMap.get('tmto:bmViewMode')).toBe('unified');

    controller.dispose();
  });

  it('renders controls directly into container without nesting a duplicate .reorg-sheet and marks active mode pill', () => {
    const container = new DomNode('DIV');
    container.className = 'reorg-sheet';
    const cb = makeSheetCallbacks();

    renderReorgSheet(container as unknown as HTMLElement, makeSheetState({ mode: 'category_purpose' }), cb);
    expect(container.querySelectorAll('.reorg-sheet')).toHaveLength(0);
    expect(container.children.map((c) => c.className)).toEqual([
      'reorg-mode-group',
      'reorg-checks',
      'reorg-hierarchy-row',
      'reorg-guidance-row',
      'reorg-exclusion-note',
    ]);

    for (const mode of ['existing', 'category', 'category_purpose'] as const) {
      renderReorgSheet(container as unknown as HTMLElement, makeSheetState({ mode }), cb);
      const modeBtns = container.querySelectorAll('.reorg-mode-btn');
      expect(modeBtns.map((b) => b.textContent)).toEqual(['Existing', 'Category', 'Category + Purpose']);
      for (const btn of modeBtns) {
        const active = btn.dataset.mode === mode;
        expect(btn.classList.contains('reorg-mode-btn')).toBe(true);
        expect(btn.classList.contains('is-active')).toBe(active);
        expect(btn.getAttribute('aria-checked')).toBe(String(active));
      }
    }
  });

  it('keeps reorgSheet.css pill reset rules, elevated active box-shadow, zero !important, and <= 500 lines', () => {
    const cssPath = resolve(process.cwd(), 'entrypoints/sidepanel/reorgSheet.css');
    const css = readFileSync(cssPath, 'utf8');
    const lineCount = css.replace(/\r?\n$/, '').split(/\r?\n/).length;

    expect(css).toContain('appearance: none');
    expect(css).toContain('-webkit-appearance: none');
    expect(css).toContain('border-radius: 999px');
    expect(css).toMatch(/\.reorg-mode-btn\.is-active[\s\S]*?box-shadow:\s*0 1px 2px/);
    expect(css).not.toContain('!important');
    expect(lineCount).toBeLessThanOrEqual(500);
  });
});


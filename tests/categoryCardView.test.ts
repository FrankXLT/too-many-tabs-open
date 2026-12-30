import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TAB_GROUP_COLORS } from '../src/config/constants';
import type { CategoryEntry, DomainRule, TabGroupColor } from '../src/models/types';
import {
  buildCategoryAccordionCard, getCategoryLearnedRules, getUnifiedPinnedDomains,
} from '../entrypoints/sidepanel/categoryCardView';

class FakeClassList {
  private readonly items = new Set<string>();
  add(...tokens: string[]): void { for (const t of tokens) if (t) this.items.add(t); }
  remove(...tokens: string[]): void { for (const t of tokens) this.items.delete(t); }
  contains(token: string): boolean { return this.items.has(token); }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.items.has(token);
    if (next) this.items.add(token); else this.items.delete(token);
    return next;
  }
  setFromString(raw: string): void {
    this.items.clear();
    for (const part of raw.trim().split(/\s+/)) if (part) this.items.add(part);
  }
  toString(): string { return Array.from(this.items).join(' '); }
}

class FakeEvent {
  defaultPrevented = false;
  propagationStopped = false;
  target: FakeElement | null = null;
  currentTarget: FakeElement | null = null;
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
  constructor(readonly type: string, init: { key?: string; isComposing?: boolean; keyCode?: number } = {}) {
    this.key = init.key ?? '';
    this.isComposing = init.isComposing ?? false;
    this.keyCode = init.keyCode ?? 0;
  }
  preventDefault(): void { this.defaultPrevented = true; }
  stopPropagation(): void { this.propagationStopped = true; }
}

let activeDoc: FakeDocument | null = null;

class FakeElement {
  readonly classList = new FakeClassList();
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly tagName: string;
  parent: FakeElement | null = null;
  value = '';
  placeholder = '';
  title = '';
  rows = 0;
  disabled = false;
  hidden = false;
  checked = false;
  draggable = false;
  tabIndex = 0;
  private text = '';
  private readonly listeners = new Map<string, Array<(e: FakeEvent) => void>>();

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get className(): string { return this.classList.toString(); }
  set className(val: string) { this.classList.setFromString(val); }
  get type(): string { return this.attrs.get('type') ?? ''; }
  set type(val: string) { this.attrs.set('type', val); }
  get id(): string { return this.attrs.get('id') ?? ''; }
  set id(val: string) { this.attrs.set('id', val); }
  get htmlFor(): string { return this.attrs.get('for') ?? ''; }
  set htmlFor(val: string) { this.attrs.set('for', val); }
  get textContent(): string { return this.children.length === 0 ? this.text : this.children.map((c) => c.textContent).join(''); }
  set textContent(val: string) {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    this.text = val ?? '';
  }

  setAttribute(name: string, val: string): void { this.attrs.set(name, String(val)); }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }
  append(...nodes: FakeElement[]): void { for (const n of nodes) { n.parent = this; this.children.push(n); } }
  appendChild(node: FakeElement): FakeElement { this.append(node); return node; }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    this.text = '';
    this.append(...nodes);
  }
  focus(): void { if (activeDoc) activeDoc.activeElement = this; }
  click(): void { if (!this.disabled) this.dispatchEvent(new FakeEvent('click')); }

  addEventListener(type: string, fn: (e: FakeEvent) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  dispatchEvent(ev: FakeEvent): void {
    if (!ev.target) ev.target = this;
    for (let cur: FakeElement | null = this; cur && !ev.propagationStopped; cur = cur.parent) {
      ev.currentTarget = cur;
      for (const fn of cur.listeners.get(ev.type) ?? []) fn(ev);
    }
  }

  matches(selector: string): boolean {
    return selector.split(',').some((raw) => {
      let rest = raw.trim();
      if (!rest) return false;
      const attrMatches = [...rest.matchAll(/\[([^\]=]+)(?:=['"]?([^'"\]]*)['"]?)?\]/g)];
      rest = rest.replace(/\[[^\]]+\]/g, '');
      const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
      rest = rest.replace(/#[A-Za-z0-9_-]+/g, '');
      const classMatches = [...rest.matchAll(/\.([A-Za-z0-9_-]+)/g)];
      const tag = rest.replace(/\.[A-Za-z0-9_-]+/g, '').trim();
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      if (idMatch && this.id !== idMatch[1]) return false;
      for (const [, cls] of classMatches) if (!this.classList.contains(cls!)) return false;
      for (const [, attr, val] of attrMatches) {
        if (val !== undefined ? this.getAttribute(attr!) !== val : !this.hasAttribute(attr!)) return false;
      }
      return true;
    });
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null; }
}

class FakeDocument {
  activeElement: FakeElement | null = null;
  createElement(tag: string): FakeElement { return new FakeElement(tag); }
  createElementNS(_ns: string, tag: string): FakeElement { return new FakeElement(tag); }
}

function installFakeDocument(): FakeDocument {
  const doc = new FakeDocument();
  activeDoc = doc;
  vi.stubGlobal('document', doc);
  return doc;
}

const makeCat = (overrides: Partial<CategoryEntry> = {}): CategoryEntry => ({
  categoryKey: 'work', label: 'Work', enabled: true, description: 'Engineering docs and trackers',
  excludeHints: ['social media'], color: 'blue', bookmarkFolderPath: 'Work',
  matchDomains: [], keywords: [], lastActiveAt: null, appliesToTabs: true, appliesToBookmarks: true,
  ...overrides,
});

const makeRule = (overrides: Partial<DomainRule> & { scopeKind?: string } = {}): DomainRule => ({
  domain: 'example.com', categoryKey: 'work', hitCount: 1, lastUsedEpochMin: 100, pinned: false, ...overrides,
});

describe('categoryCardView', () => {
  beforeEach(() => { installFakeDocument(); });
  afterEach(() => { activeDoc = null; vi.unstubAllGlobals(); });

  it('renders solid pill with zero .cat-pill-dot or .scope-chip and quiet .category-scope-note', () => {
    const toggleSwitch = (input: FakeElement): void => {
      input.checked = !input.checked;
      input.dispatchEvent(new FakeEvent('change'));
    };

    const defaultHandle = buildCategoryAccordionCard({
      category: makeCat({ appliesToTabs: true, appliesToBookmarks: true }),
      onSave: vi.fn(), onCancel: vi.fn(),
    });
    const defRow = defaultHandle.rowEl as unknown as FakeElement;
    const defHeader = defRow.querySelector('.category-row-header')!;
    const defPill = defHeader.querySelector('.category-pill-toggle')!;
    const defNote = defHeader.querySelector('.category-scope-note')!;

    expect(defPill.querySelectorAll('.cat-pill-dot')).toHaveLength(0);
    expect(defRow.querySelectorAll('.cat-pill-dot')).toHaveLength(0);
    expect(defHeader.querySelectorAll('.scope-chip')).toHaveLength(0);
    expect(defHeader.querySelectorAll('button').map((b) => b.textContent.trim())).not.toContain('Tabs');
    expect(defHeader.querySelectorAll('button').map((b) => b.textContent.trim())).not.toContain('Bookmarks');
    expect(defHeader.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(defNote.hidden).toBe(true);
    expect(defNote.textContent).toBe('');
    expect(defRow.classList.contains('is-disabled')).toBe(false);
    expect(defPill.classList.contains('is-disabled')).toBe(false);
    expect(defRow.dataset.disabled).toBeUndefined();
    expect(defPill.dataset.disabled).toBeUndefined();

    const onToggleScope = vi.fn();
    const onSave = vi.fn();
    const handle = buildCategoryAccordionCard({
      category: makeCat({ appliesToTabs: true, appliesToBookmarks: false }),
      expanded: true, onToggleScope, onSave, onCancel: vi.fn(),
    });
    const row = handle.rowEl as unknown as FakeElement;
    const pill = row.querySelector('.category-pill-toggle')!;
    const scopeNote = row.querySelector('.category-scope-note')!;
    const switches = row.querySelectorAll('input[type="checkbox"][role="switch"]');
    expect(switches).toHaveLength(2);
    const [tabsSwitch, bmSwitch] = switches as [FakeElement, FakeElement];

    expect(scopeNote.hidden).toBe(false);
    expect(scopeNote.textContent).toBe('Tabs only');
    expect(row.classList.contains('is-disabled')).toBe(false);

    toggleSwitch(tabsSwitch);
    expect(onToggleScope).toHaveBeenCalledWith('work', false, false);
    expect(scopeNote.hidden).toBe(false);
    expect(scopeNote.textContent).toBe('Off');
    expect(row.classList.contains('is-disabled')).toBe(true);
    expect(pill.classList.contains('is-disabled')).toBe(true);
    expect(row.dataset.disabled).toBe('true');
    expect(pill.dataset.disabled).toBe('true');

    toggleSwitch(bmSwitch);
    expect(onToggleScope).toHaveBeenLastCalledWith('work', false, true);
    expect(scopeNote.hidden).toBe(false);
    expect(scopeNote.textContent).toBe('Bookmarks only');
    expect(row.classList.contains('is-disabled')).toBe(false);
    expect(pill.classList.contains('is-disabled')).toBe(false);
    expect(row.dataset.disabled).toBeUndefined();
    expect(pill.dataset.disabled).toBeUndefined();

    row.querySelector('.cat-card-actions')!.querySelector('.btn-primary')!.click();
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      appliesToTabs: false, appliesToBookmarks: true,
    }));

    toggleSwitch(tabsSwitch);
    expect(onToggleScope).toHaveBeenLastCalledWith('work', true, true);
    expect(scopeNote.hidden).toBe(true);
    expect(scopeNote.textContent).toBe('');
  });

  it('expands/collapses via pill or chevron inside the same row and supports 9-color keyboard radiogroup', () => {
    const doc = activeDoc!;
    const onToggleExpand = vi.fn();
    const handle = buildCategoryAccordionCard({
      category: makeCat({ color: 'blue' }), onToggleExpand, onSave: vi.fn(), onCancel: vi.fn(),
    });
    const row = handle.rowEl as unknown as FakeElement;
    const pillBtn = row.querySelector('.category-pill-toggle')!;
    const expandBtn = row.querySelector('.category-expand-btn')!;

    expect(pillBtn.querySelectorAll('.cat-pill-dot')).toHaveLength(0);
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false');
    expect(row.querySelector('.category-edit-form')).toBeNull();

    pillBtn.click();
    expect(expandBtn.getAttribute('aria-expanded')).toBe('true');
    expect(row.classList.contains('is-expanded')).toBe(true);
    expect(row.querySelector('.category-edit-form')?.parent).toBe(row);
    expect(onToggleExpand).toHaveBeenCalledWith('work', true);

    const swatches = row.querySelectorAll('.cat-color-swatch[role="radio"]');
    expect(swatches).toHaveLength(9);
    expect(swatches.map((s) => s.dataset.groupColor)).toEqual([...TAB_GROUP_COLORS]);
    expect(swatches.some((s) => s.dataset.groupColor === 'grey')).toBe(true);
    for (const s of swatches) {
      expect(s.getAttribute('aria-label')).toBeTruthy();
      expect(s.querySelector('.cat-color-swatch-dot')?.dataset.groupColor).toBe(s.dataset.groupColor);
    }

    const blueIdx = TAB_GROUP_COLORS.indexOf('blue');
    expect(swatches[blueIdx]!.getAttribute('aria-checked')).toBe('true');
    expect(swatches[blueIdx]!.tabIndex).toBe(0);
    expect(swatches[0]!.tabIndex).toBe(-1);

    const press = (target: FakeElement, key: string): FakeEvent => {
      const ev = new FakeEvent('keydown', { key });
      target.dispatchEvent(ev);
      return ev;
    };
    const nextColor: TabGroupColor = TAB_GROUP_COLORS[(blueIdx + 1) % 9]!;
    const rightEv = press(swatches[blueIdx]!, 'ArrowRight');
    expect(rightEv.defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(swatches[(blueIdx + 1) % 9]);
    expect(swatches[(blueIdx + 1) % 9]!.getAttribute('aria-checked')).toBe('true');
    expect(row.dataset.groupColor).toBe(nextColor);
    expect(pillBtn.dataset.groupColor).toBe(nextColor);

    press(swatches[(blueIdx + 1) % 9]!, 'End');
    const lastColor = TAB_GROUP_COLORS[8]!;
    expect(doc.activeElement).toBe(swatches[8]);
    expect(swatches[8]!.getAttribute('aria-checked')).toBe('true');
    expect(row.dataset.groupColor).toBe(lastColor);

    press(swatches[8]!, 'Home');
    expect(doc.activeElement).toBe(swatches[0]);
    expect(row.dataset.groupColor).toBe(TAB_GROUP_COLORS[0]);

    press(swatches[0]!, 'ArrowLeft');
    expect(doc.activeElement).toBe(swatches[8]);
    expect(row.dataset.groupColor).toBe(lastColor);

    expandBtn.click();
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false');
    expect(row.querySelector('.category-edit-form')).toBeNull();
    expect(onToggleExpand).toHaveBeenLastCalledWith('work', false);
  });

  it('renders ordered CR2023 editor fields with Applies-to switches and live-updates Name pill', () => {
    const handle = buildCategoryAccordionCard({
      category: makeCat({ label: 'Work' }),
      rules: [makeRule({ domain: 'docs.rs', categoryKey: 'work', pinned: false })],
      expanded: true, onSave: vi.fn(), onCancel: vi.fn(),
    });
    const row = handle.rowEl as unknown as FakeElement;
    const form = row.querySelector('.category-edit-form')!;
    const labels = row.querySelectorAll('.cat-field-label');
    const byText = (txt: string) => labels.find((l) => l.textContent === txt)!;

    expect(labels.map((l) => l.textContent)).toEqual([
      'Name', 'Color', 'Applies to', 'What belongs here', 'Keep out (route elsewhere)', 'Pinned domains',
    ]);
    expect(form.children[6]?.classList.contains('cat-learned-slot')).toBe(true);
    expect(form.children[6]?.querySelector('details.cat-learned-details')).not.toBeNull();

    for (const txt of ['Name', 'What belongs here', 'Keep out (route elsewhere)']) {
      const lbl = byText(txt);
      expect(lbl.htmlFor).toBeTruthy();
      expect(row.querySelector(`#${lbl.htmlFor}`)).not.toBeNull();
    }
    const colorLbl = byText('Color');
    expect(colorLbl.id).toBeTruthy();
    expect(row.querySelector('[role="radiogroup"]')?.getAttribute('aria-labelledby')).toBe(colorLbl.id);
    expect(row.querySelectorAll('.cat-color-swatch-dot')).toHaveLength(9);

    const appliesLbl = byText('Applies to');
    const appliesGroup = row.querySelector('.cat-applies-to[role="group"]')!;
    expect(appliesLbl.id).toBeTruthy();
    expect(appliesGroup.getAttribute('aria-labelledby')).toBe(appliesLbl.id);
    const scopeLabels = appliesGroup.querySelectorAll('.cat-scope-switch');
    expect(scopeLabels.map((l) => l.querySelector('.cat-scope-switch-label')?.textContent)).toEqual([
      'Live Tabs', 'Bookmarks',
    ]);
    const scopeInputs = appliesGroup.querySelectorAll('input[type="checkbox"][role="switch"]');
    expect(scopeInputs).toHaveLength(2);
    expect(scopeInputs.every((i) => i.checked)).toBe(true);

    const nameInput = row.querySelector(`#${byText('Name').htmlFor}`)!;
    nameInput.value = 'Product & Design';
    nameInput.dispatchEvent(new FakeEvent('input'));
    expect(row.querySelector('.cat-pill-label')!.textContent).toBe('Product & Design');
  });

  it('unifies pinned domains, pins/removes chips, guards IME & Off-state, and buffers new cards locally', () => {
    const cat = makeCat({ categoryKey: 'work', matchDomains: ['https://WWW.Linear.app/team', 'github.com'] });
    const rules = [
      makeRule({ domain: 'github.com', categoryKey: 'work', pinned: true }),
      makeRule({ domain: 'notion.so', categoryKey: 'work', pinned: true }),
      makeRule({ domain: 'docs.google.com', categoryKey: 'work', pinned: true, scopeKind: 'path_prefix' }),
      makeRule({ domain: 'learned.io', categoryKey: 'work', pinned: false }),
      makeRule({ domain: 'other.org', categoryKey: 'play', pinned: true }),
    ];
    expect(getUnifiedPinnedDomains(cat, rules)).toEqual(['github.com', 'linear.app', 'notion.so']);

    const onPinDomain = vi.fn();
    const onRemoveDomain = vi.fn();
    const handle = buildCategoryAccordionCard({
      category: cat, rules, expanded: true, onPinDomain, onRemoveDomain, onSave: vi.fn(), onCancel: vi.fn(),
    });
    const row = handle.rowEl as unknown as FakeElement;
    const domainInput = row.querySelector('.cat-domain-add-input')!;

    domainInput.value = 'ime.example.com';
    domainInput.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', isComposing: true }));
    domainInput.dispatchEvent(new FakeEvent('keydown', { key: 'Enter', keyCode: 229 }));
    domainInput.dispatchEvent(new FakeEvent('compositionstart'));
    domainInput.dispatchEvent(new FakeEvent('keydown', { key: 'Enter' }));
    domainInput.dispatchEvent(new FakeEvent('compositionend'));
    expect(onPinDomain).not.toHaveBeenCalled();

    domainInput.value = 'https://WWW.Figma.COM/files';
    domainInput.dispatchEvent(new FakeEvent('keydown', { key: 'Enter' }));
    expect(onPinDomain).toHaveBeenCalledWith('figma.com', 'work');
    expect(row.querySelectorAll('.cat-domain-chip-text').map((c) => c.textContent)).toEqual([
      'figma.com', 'github.com', 'linear.app', 'notion.so',
    ]);

    domainInput.value = 'vercel.com';
    domainInput.dispatchEvent(new FakeEvent('keydown', { key: ',' }));
    expect(onPinDomain).toHaveBeenLastCalledWith('vercel.com', 'work');

    row.querySelectorAll('.cat-domain-chip-remove')[0]!.click();
    expect(onRemoveDomain).toHaveBeenCalledWith('figma.com', 'work');

    handle.syncScopes(makeCat({ appliesToTabs: false, appliesToBookmarks: false, enabled: false }));
    expect(domainInput.disabled).toBe(true);
    const hint = row.querySelector('.cat-domain-hint')!;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toBe('Turn on Tabs or Bookmarks to pin domains');

    const newSave = vi.fn();
    const newPin = vi.fn();
    const newRemove = vi.fn();
    const newCard = buildCategoryAccordionCard({
      category: makeCat({ categoryKey: 'custom', label: 'Custom', matchDomains: ['ignored.com'] }),
      isNew: true, onPinDomain: newPin, onRemoveDomain: newRemove, onSave: newSave, onCancel: vi.fn(),
    });
    const newRow = newCard.rowEl as unknown as FakeElement;
    const newDomainIn = newRow.querySelector('.cat-domain-add-input')!;
    newDomainIn.value = 'alpha.dev';
    newDomainIn.dispatchEvent(new FakeEvent('keydown', { key: 'Enter' }));
    newDomainIn.value = 'beta.dev';
    newDomainIn.dispatchEvent(new FakeEvent('keydown', { key: ',' }));
    newRow.querySelectorAll('.cat-domain-chip-remove')[0]!.click();
    expect(newPin).not.toHaveBeenCalled();
    expect(newRemove).not.toHaveBeenCalled();
    newRow.querySelector('.cat-card-actions')!.querySelector('.btn-primary')!.click();
    expect(newSave).toHaveBeenCalledWith(expect.objectContaining({ pendingDomains: ['beta.dev'] }));
  });

  it('sorts learned rules, omits disclosure when empty, and wires Pin/Remove when populated', () => {
    const cat = makeCat({ categoryKey: 'work' });
    const rules = [
      makeRule({ domain: 'low.dev', categoryKey: 'work', hitCount: 2, lastUsedEpochMin: 500, pinned: false }),
      makeRule({ domain: 'high-old.dev', categoryKey: 'work', hitCount: 8, lastUsedEpochMin: 100, pinned: false }),
      makeRule({ domain: 'high-new.dev', categoryKey: 'work', hitCount: 8, lastUsedEpochMin: 300, pinned: false }),
      makeRule({ domain: 'pinned.dev', categoryKey: 'work', hitCount: 99, pinned: true }),
      makeRule({ domain: 'path.dev', categoryKey: 'work', hitCount: 50, pinned: false, scopeKind: 'path_prefix' }),
      makeRule({ domain: 'other.dev', categoryKey: 'play', hitCount: 50, pinned: false }),
    ];
    expect(getCategoryLearnedRules(cat, rules).map((r) => r.domain)).toEqual([
      'high-new.dev', 'high-old.dev', 'low.dev',
    ]);

    const emptyCard = buildCategoryAccordionCard({ category: cat, rules: [], expanded: true, onSave: vi.fn(), onCancel: vi.fn() });
    expect((emptyCard.rowEl as unknown as FakeElement).querySelector('details.cat-learned-details')).toBeNull();

    const onPinDomain = vi.fn();
    const onRemoveLearnedRule = vi.fn();
    const card = buildCategoryAccordionCard({
      category: cat, rules, expanded: true, onPinDomain, onRemoveLearnedRule, onSave: vi.fn(), onCancel: vi.fn(),
    });
    const row = card.rowEl as unknown as FakeElement;
    expect(row.querySelector('.cat-learned-summary')?.textContent).toBe('Learned domains (3)');

    row.querySelectorAll('.cat-learned-pin-btn')[0]!.click();
    expect(onPinDomain).toHaveBeenCalledWith('high-new.dev', 'work');
    row.querySelectorAll('.cat-learned-remove-btn')[0]!.click();
    expect(onRemoveLearnedRule).toHaveBeenCalledWith('high-old.dev', 'work');

    card.syncScopes(makeCat({ appliesToTabs: false, appliesToBookmarks: false, enabled: false }));
    expect(row.querySelector('.cat-learned-pin-btn')!.disabled).toBe(true);
  });
});

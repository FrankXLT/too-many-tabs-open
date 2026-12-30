import { describe, expect, it } from 'vitest';
import {
  COMPACT_GROUP_PLAN_SCHEMA,
  GROUPING_PLAN_SCHEMA,
  buildFourSignalTabs,
  buildPromptText,
  buildSystemInstruction,
  getSchemaForMode,
  redactEmailAddresses,
  validateGroupPlan,
  type RawTabForSignals,
  type StripNeighborTab,
} from '../src/ai/promptBuilder';
import type { GroupPlanInput, TabSignalContext } from '../src/models/types';

function makeTabSignal(i: number): TabSignalContext {
  return {
    i, title: `Tab ${i}`, subdomainHost: 'example.com', pathStem: `/item/${i}`,
    currentGroup: null, parentOpenerGroup: null, stripIndex: i,
    leftNeighborGroup: null, leftNeighborDomain: null,
    rightNeighborGroup: null, rightNeighborDomain: null, isBaseline: false,
  };
}

function makeInput(overrides: Partial<GroupPlanInput> = {}): GroupPlanInput {
  return {
    mode: 'group',
    scopeMode: 'organize_ungrouped',
    freedomMode: 'balanced',
    parentCategoryKey: null,
    categories: [
      { categoryKey: 'productivity', label: 'Productivity', description: 'Docs and dev tools.', excludeHints: ['personal email'] },
      { categoryKey: 'finance', label: 'Finance', description: 'Banking and statements.', excludeHints: [] },
    ],
    existingManualGroups: [{ title: 'Trip Prep', color: 'cyan' }],
    recentCorrections: [],
    tabs: Array.from({ length: 12 }, (_, idx) => makeTabSignal(idx)),
    ...overrides,
  };
}

describe('buildFourSignalTabs', () => {
  it('extracts all four signals, redacts query/hash secrets, and isolates neighbors per window', () => {
    const eligible: RawTabForSignals[] = [
      {
        tabId: 101,
        windowId: 1,
        index: 1,
        url: 'https://user:superpass@docs.acme.co.uk/team/roadmap/q4?token=secret123&api_key=k99#access_token=tok999',
        title: 'Q4 Roadmap Planning Doc',
        groupId: 10,
        openerTabId: 100,
        isBaseline: true,
      },
      { tabId: 200, windowId: 2, index: 0, url: 'https://news.ycombinator.com/item?id=42', title: 'Hacker News Thread', groupId: -1 },
    ];

    const window1Strip: StripNeighborTab[] = [
      { tabId: 100, index: 0, url: 'https://mail.google.com/mail/u/0/#inbox', groupId: 11 },
      { tabId: 101, index: 1, url: 'https://docs.acme.co.uk/team/roadmap/q4', groupId: 10 },
      { tabId: 102, index: 2, url: 'https://github.com/org/repo/pulls', groupId: -1 },
    ];
    const window2Strip: StripNeighborTab[] = [
      { tabId: 200, index: 0, url: 'https://news.ycombinator.com/item?id=42', groupId: -1 },
    ];

    const allWindows = new Map<number, StripNeighborTab[]>([[1, window1Strip], [2, window2Strip]]);
    const groupTitles = new Map<number, string>([[10, 'Productivity'], [11, 'Inbox']]);

    const signals = buildFourSignalTabs(eligible, allWindows, groupTitles);
    expect(signals).toHaveLength(2);

    const serialized = JSON.stringify(signals);
    expect(serialized).not.toContain('secret123');
    expect(serialized).not.toContain('superpass');
    expect(serialized).not.toContain('tok999');
    expect(serialized).not.toContain('k99');

    expect(signals[0]).toEqual({
      i: 0, title: 'Q4 Roadmap Planning Doc', subdomainHost: 'docs.acme.co.uk', pathStem: '/team/roadmap/q4',
      currentGroup: 'Productivity', parentOpenerGroup: 'Inbox', stripIndex: 1,
      leftNeighborGroup: 'Inbox', leftNeighborDomain: 'google.com',
      rightNeighborGroup: null, rightNeighborDomain: 'github.com', isBaseline: true,
    });

    // Window 2 tab at index 0 must never see Window 1's tabs as neighbors.
    expect(signals[1]).toEqual({
      i: 1, title: 'Hacker News Thread', subdomainHost: 'news.ycombinator.com', pathStem: '/item',
      currentGroup: null, parentOpenerGroup: null, stripIndex: 0,
      leftNeighborGroup: null, leftNeighborDomain: null,
      rightNeighborGroup: null, rightNeighborDomain: null, isBaseline: false,
    });
  });
});

describe('validateGroupPlan', () => {
  it('deduplicates tabIndices, drops out-of-range/non-integer indices, and drops empty groups', () => {
    const input = makeInput({ tabs: Array.from({ length: 4 }, (_, i) => makeTabSignal(i)) });
    const plan = validateGroupPlan(
      {
        groups: [
          { categoryKey: 'productivity', title: 'Productivity', isStandingBase: true, purposeNote: 'Docs', tabIndices: [0, 0, -1, 4, 1.5, 1] },
          { categoryKey: 'finance', title: 'Finance', isStandingBase: true, purposeNote: 'Duplicates only', tabIndices: [0, 1, 99] },
        ],
      },
      input,
    );

    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]?.tabIndices).toEqual([0, 1]);
  });

  it('sanitizes URL-like or empty tab titles so secrets never leak through title', () => {
    const rawUrl = 'https://alice:pw@docs.example.com/reset/eyJhbGciOiJIUzI1NiJ9.abcdef123456?access_token=tok999#id_token=idt888';
    const eligible: RawTabForSignals[] = [
      { tabId: 1, windowId: 1, index: 0, url: rawUrl, title: rawUrl, groupId: -1 },
      { tabId: 2, windowId: 1, index: 1, url: rawUrl, title: '', groupId: -1 },
    ];
    const signals = buildFourSignalTabs(eligible, new Map(), new Map());
    const serialized = JSON.stringify(signals);
    expect(serialized).not.toContain('alice');
    expect(serialized).not.toContain('pw@');
    expect(serialized).not.toContain('tok999');
    expect(serialized).not.toContain('idt888');
    expect(serialized).not.toContain('eyJhbGci');
    expect(signals[0]?.title).toContain('docs.example.com');
  });

  it('redacts emails in URL-like and file: titles and avoids ReDoS on pathological input', () => {
    const [tab, fileTab] = buildFourSignalTabs([
      { tabId: 3, windowId: 1, index: 0, url: 'https://example.com', title: 'https://example.com/users/alice@example.com', groupId: -1 },
      { tabId: 4, windowId: 1, index: 1, url: 'file:///Users/alice%40example.com/doc.pdf', title: 'file:///Users/alice%40example.com/doc.pdf', groupId: -1 },
    ], new Map(), new Map());
    expect(tab?.title).toBe('example.com/users/redacted');
    expect(fileTab?.title).toBe('/Users/redacted/doc.pdf');
    expect(redactEmailAddresses(`${'a.'.repeat(10_000)}@x`)).toBe(`${'a.'.repeat(10_000)}@x`);
  });

  it('canonicalizes standing category titles in group mode, truncates invented titles <=36 chars, and caps purposeNote <=120 chars', () => {
    const input = makeInput({ freedomMode: 'flexible' });
    const longTitle = 'Quarterly Engineering Architecture Review Notes';
    const longNote = 'word '.repeat(30).trim();

    const plan = validateGroupPlan(
      {
        groups: [
          { categoryKey: 'productivity', title: 'Invented Under Category', isStandingBase: true, purposeNote: 'Canonicalized', tabIndices: [0] },
          { categoryKey: 'invented-short', title: 'A', isStandingBase: false, purposeNote: 'Too short title', tabIndices: [1, 2] },
          { categoryKey: 'invented-long', title: longTitle, isStandingBase: false, purposeNote: longNote, tabIndices: [3, 4, 5] },
        ],
      },
      input,
    );

    expect(plan.groups).toHaveLength(2);
    expect(plan.groups[0]?.title).toBe('Productivity');
    expect(plan.groups[1]?.title.length).toBeLessThanOrEqual(36);
    expect(plan.groups[1]?.title).toBe('Quarterly Engineering Architecture');
    expect(plan.groups[1]?.purposeNote.length).toBeLessThanOrEqual(120);
  });

  it('treats existingManualGroups as first-class valid destination targets even in strict mode', () => {
    const input = makeInput({ freedomMode: 'strict' });
    const plan = validateGroupPlan(
      {
        groups: [
          { categoryKey: 'trip-prep', title: 'Trip Prep', isStandingBase: false, purposeNote: 'Existing manual group', tabIndices: [0, 1] },
        ],
      },
      input,
    );

    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]?.title).toBe('Trip Prep');
  });

  it('enforces strict, balanced, and flexible freedomMode rules on invented topic groups', () => {
    const inventedGroups = [
      { categoryKey: 'invented-a', title: 'Alpha Research', isStandingBase: false, purposeNote: '3 tabs', tabIndices: [0, 1, 2] },
      { categoryKey: 'invented-b', title: 'Beta Research', isStandingBase: false, purposeNote: '4 tabs', tabIndices: [3, 4, 5, 6] },
      { categoryKey: 'invented-c', title: 'Gamma Research', isStandingBase: false, purposeNote: '3 tabs', tabIndices: [7, 8, 9] },
      { categoryKey: 'invented-d', title: 'Delta Small', isStandingBase: false, purposeNote: '2 tabs', tabIndices: [10, 11] },
      { categoryKey: 'productivity', title: 'Productivity', isStandingBase: true, purposeNote: 'Standing', tabIndices: [12] },
    ];
    const tabs = Array.from({ length: 14 }, (_, i) => makeTabSignal(i));

    const strictPlan = validateGroupPlan({ groups: inventedGroups }, makeInput({ freedomMode: 'strict', tabs }));
    expect(strictPlan.groups.map((g) => g.title)).toEqual(['Productivity']);

    const balancedPlan = validateGroupPlan({ groups: inventedGroups }, makeInput({ freedomMode: 'balanced', tabs }));
    expect(balancedPlan.groups.map((g) => g.title)).toEqual(['Alpha Research', 'Beta Research', 'Productivity']);

    const flexibleInput = makeInput({ freedomMode: 'flexible', tabs });
    const flexiblePlan = validateGroupPlan(
      {
        groups: [
          ...inventedGroups,
          { categoryKey: 'invented-e', title: 'Single Tab', isStandingBase: false, purposeNote: '1 tab', tabIndices: [13] },
        ],
      },
      flexibleInput,
    );
    const flexibleTitles = flexiblePlan.groups.map((g) => g.title);
    expect(flexibleTitles).not.toContain('Delta Small');
    expect(flexibleTitles).not.toContain('Single Tab');
  });
});

describe('buildSystemInstruction', () => {
  it('includes excludeHints, manual groups, freedom mode, and Current-Group Gravity for clean scopes', () => {
    const cleanWindow = buildSystemInstruction(
      makeInput({ scopeMode: 'clean_window', freedomMode: 'balanced' }),
    );
    expect(cleanWindow).toContain('excludeHints');
    expect(cleanWindow).toContain('existingManualGroups');
    expect(cleanWindow).toContain('balanced');
    expect(cleanWindow).toContain('Current-Group Gravity');

    const cleanAll = buildSystemInstruction(
      makeInput({ scopeMode: 'clean_all_windows', freedomMode: 'strict' }),
    );
    expect(cleanAll).toContain('clean_all_windows');
    expect(cleanAll).toContain('strict');
    expect(cleanAll).toContain('Current-Group Gravity');
  });

  it('emits compact target/tabs schema instruction in group mode and full schema instruction in split mode', () => {
    const groupInstr = buildSystemInstruction(makeInput({ mode: 'group' }));
    expect(groupInstr).toContain('each group has target');
    expect(groupInstr).toContain('disjoint integer tabs in 0..tabs.length-1');

    const splitInstr = buildSystemInstruction(makeInput({ mode: 'split', parentCategoryKey: 'productivity' }));
    expect(splitInstr).toContain('disjoint integer tabIndices in 0..tabs.length-1, title 2-36 chars, purposeNote <= 120 chars');
  });
});

describe('getSchemaForMode & COMPACT_GROUP_PLAN_SCHEMA', () => {
  it('selects COMPACT_GROUP_PLAN_SCHEMA for group mode and GROUPING_PLAN_SCHEMA for split mode', () => {
    expect(getSchemaForMode('group')).toBe(COMPACT_GROUP_PLAN_SCHEMA);
    expect(getSchemaForMode('split')).toBe(GROUPING_PLAN_SCHEMA);
    expect(COMPACT_GROUP_PLAN_SCHEMA.properties.groups.items.required).toEqual(['target', 'tabs']);
    expect(COMPACT_GROUP_PLAN_SCHEMA.properties.groups.items.additionalProperties).toBe(false);
  });
});

describe('buildPromptText', () => {
  it('omits null, empty string, false isBaseline, and empty arrays in group mode while preserving i=0 and stripIndex=0', () => {
    const compactInput = makeInput({
      mode: 'group',
      parentCategoryKey: null,
      existingManualGroups: [],
      recentCorrections: [],
      tabs: [
        { ...makeTabSignal(0), title: '', subdomainHost: '', pathStem: '', stripIndex: 0, isBaseline: false },
        { ...makeTabSignal(1), stripIndex: 2, currentGroup: 'Productivity', leftNeighborDomain: 'google.com', isBaseline: true },
      ],
    });
    const text = buildPromptText(compactInput);
    const payload = JSON.parse(text.slice(text.indexOf('\n') + 1)) as Record<string, unknown>;

    expect(payload).not.toHaveProperty('parentCategoryKey');
    expect(payload).not.toHaveProperty('existingManualGroups');
    expect(payload).not.toHaveProperty('recentCorrections');

    const categories = payload.categories as Array<Record<string, unknown>>;
    expect(categories[0]).toHaveProperty('excludeHints', ['personal email']);
    expect(categories[1]).not.toHaveProperty('excludeHints');

    const tabs = payload.tabs as Array<Record<string, unknown>>;
    expect(tabs[0]).toEqual({ i: 0, stripIndex: 0 });
    expect(tabs[1]).toEqual({
      i: 1,
      stripIndex: 2,
      title: 'Tab 1',
      subdomainHost: 'example.com',
      pathStem: '/item/1',
      currentGroup: 'Productivity',
      leftNeighborDomain: 'google.com',
      isBaseline: true,
    });
  });

  it('redacts email addresses in tab titles in buildFourSignalTabs and buildPromptText while keeping @handle intact', () => {
    const rawTabs: RawTabForSignals[] = [
      {
        tabId: 1,
        windowId: 1,
        index: 0,
        url: 'https://mail.google.com/mail/u/0/#inbox',
        title: 'Inbox (3) - frank.katz+work@gmail.com - Gmail',
        groupId: -1,
      },
      {
        tabId: 2,
        windowId: 1,
        index: 1,
        url: 'https://x.com/frankkatz',
        title: 'Posts from @frankkatz on X',
        groupId: -1,
      },
    ];
    const signals = buildFourSignalTabs(rawTabs, new Map(), new Map());
    expect(signals[0]?.title).toBe('Inbox (3) - redacted - Gmail');
    expect(signals[1]?.title).toBe('Posts from @frankkatz on X');

    const rawSignalInput = makeInput({
      tabs: [
        { ...makeTabSignal(0), title: 'Inbox (3) - frank.katz+work@gmail.com - Gmail' },
        { ...makeTabSignal(1), title: 'Posts from @frankkatz on X' },
      ],
    });
    const text = buildPromptText(rawSignalInput);
    const payload = JSON.parse(text.slice(text.indexOf('\n') + 1)) as { tabs: Array<Record<string, unknown>> };
    expect(payload.tabs[0]?.title).toBe('Inbox (3) - redacted - Gmail');
    expect(payload.tabs[1]?.title).toBe('Posts from @frankkatz on X');
  });

  it('omits title when it duplicates subdomainHost case-insensitively with optional www. prefix', () => {
    const input = makeInput({
      tabs: [
        { ...makeTabSignal(0), title: 'www.example.com', subdomainHost: 'example.com' },
        { ...makeTabSignal(1), title: 'Docs.Google.COM', subdomainHost: 'docs.google.com' },
        { ...makeTabSignal(2), title: 'Design Spec', subdomainHost: 'docs.google.com' },
      ],
    });
    const text = buildPromptText(input);
    const payload = JSON.parse(text.slice(text.indexOf('\n') + 1)) as { tabs: Array<Record<string, unknown>> };

    expect(payload.tabs[0]).not.toHaveProperty('title');
    expect(payload.tabs[1]).not.toHaveProperty('title');
    expect(payload.tabs[2]).toHaveProperty('title', 'Design Spec');
  });

  it('omits neighbor domains only for contiguous same-window rows and emits them across gaps or windows', () => {
    const contiguousInput = makeInput({
      tabs: [
        { ...makeTabSignal(0), stripIndex: 0, leftNeighborDomain: 'left.com', rightNeighborDomain: 'example.com' },
        { ...makeTabSignal(1), stripIndex: 1, leftNeighborDomain: 'example.com', rightNeighborDomain: 'example.com' },
        { ...makeTabSignal(2), stripIndex: 2, leftNeighborDomain: 'example.com', rightNeighborDomain: 'right.com' },
      ],
    });
    const contiguousPayload = JSON.parse(
      buildPromptText(contiguousInput).split('\n')[1]!,
    ) as { tabs: Array<Record<string, unknown>> };
    expect(contiguousPayload.tabs[0]).toHaveProperty('leftNeighborDomain', 'left.com');
    expect(contiguousPayload.tabs[0]).not.toHaveProperty('rightNeighborDomain');
    expect(contiguousPayload.tabs[1]).not.toHaveProperty('leftNeighborDomain');
    expect(contiguousPayload.tabs[1]).not.toHaveProperty('rightNeighborDomain');
    expect(contiguousPayload.tabs[2]).not.toHaveProperty('leftNeighborDomain');
    expect(contiguousPayload.tabs[2]).toHaveProperty('rightNeighborDomain', 'right.com');

    const gapInput = makeInput({
      tabs: [
        { ...makeTabSignal(0), stripIndex: 0, rightNeighborDomain: 'protected.com' },
        { ...makeTabSignal(1), stripIndex: 2, leftNeighborDomain: 'protected.com' },
      ],
    });
    const gapPayload = JSON.parse(
      buildPromptText(gapInput).split('\n')[1]!,
    ) as { tabs: Array<Record<string, unknown>> };
    expect(gapPayload.tabs[0]).toHaveProperty('rightNeighborDomain', 'protected.com');
    expect(gapPayload.tabs[1]).toHaveProperty('leftNeighborDomain', 'protected.com');

    const multiWinInput = makeInput({
      tabs: [
        { ...makeTabSignal(0), stripIndex: 0, rightNeighborDomain: 'win1-next.com' },
        { ...makeTabSignal(1), stripIndex: 1, leftNeighborDomain: 'win2-prev.com' },
      ],
    });
    const multiWinPayload = JSON.parse(
      buildPromptText(multiWinInput, [1, 2]).split('\n')[1]!,
    ) as { tabs: Array<Record<string, unknown>> };
    expect(multiWinPayload.tabs[0]).toHaveProperty('rightNeighborDomain', 'win1-next.com');
    expect(multiWinPayload.tabs[1]).toHaveProperty('leftNeighborDomain', 'win2-prev.com');
  });

  it('retains full input payload in split mode', () => {
    const splitInput = makeInput({
      mode: 'split',
      parentCategoryKey: 'productivity',
      tabs: [makeTabSignal(0)],
    });
    const text = buildPromptText(splitInput);
    const payload = JSON.parse(text.slice(text.indexOf('\n') + 1));
    expect(payload).toEqual(splitInput);
  });
});

describe('validateGroupPlan compact & split modes', () => {
  it('normalizes compact { target, tabs } targets, deduplicates/bounds-checks tabs, and enforces freedomMode', () => {
    const tabs = Array.from({ length: 12 }, (_, i) => makeTabSignal(i));
    const strictInput = makeInput({ freedomMode: 'strict', tabs });
    const strictPlan = validateGroupPlan(
      {
        groups: [
          { target: 'Productivity', tabs: [0, 0, -1, 12, 1.5, 1] },
          { target: 'finance', tabs: [1, 2] },
          { target: 'Trip Prep', tabs: [3] },
          { target: 'Solar Research', tabs: [4, 5, 6] },
        ],
      },
      strictInput,
    );

    expect(strictPlan.groups).toEqual([
      { categoryKey: 'productivity', title: 'Productivity', isStandingBase: false, purposeNote: '', tabIndices: [0, 1] },
      { categoryKey: 'finance', title: 'Finance', isStandingBase: false, purposeNote: '', tabIndices: [2] },
      { categoryKey: 'trip-prep', title: 'Trip Prep', isStandingBase: false, purposeNote: '', tabIndices: [3] },
    ]);

    const balancedPlan = validateGroupPlan(
      {
        groups: [
          { target: 'Solar Research', tabs: [0, 1, 2] },
          { target: 'Wind Energy', tabs: [3, 4, 5, 6] },
          { target: 'Hydro Power', tabs: [7, 8, 9] },
          { target: 'Tiny Topic', tabs: [10, 11] },
        ],
      },
      makeInput({ freedomMode: 'balanced', tabs }),
    );
    expect(balancedPlan.groups).toEqual([
      { categoryKey: 'solar-research', title: 'Solar Research', isStandingBase: false, purposeNote: '', tabIndices: [0, 1, 2] },
      { categoryKey: 'wind-energy', title: 'Wind Energy', isStandingBase: false, purposeNote: '', tabIndices: [3, 4, 5, 6] },
    ]);
  });

  it('validates Wave 4 split mode with prefixing, unassigned base fallback, and max 8 groups', () => {
    const tabs = Array.from({ length: 11 }, (_, i) => makeTabSignal(i));
    const input = makeInput({ mode: 'split', parentCategoryKey: 'productivity', tabs });
    const rawGroups = Array.from({ length: 9 }, (_, idx) => ({
      categoryKey: 'productivity',
      title: idx === 0 ? 'Productivity' : (idx === 1 ? 'Productivity - API' : `Topic ${idx}`),
      isStandingBase: idx === 0,
      purposeNote: `Note ${idx}`,
      tabIndices: [idx],
    }));

    const plan = validateGroupPlan({ groups: rawGroups }, input);
    expect(plan.groups).toHaveLength(8);
    expect(plan.groups[0]).toEqual({
      categoryKey: 'productivity',
      title: 'Productivity',
      isStandingBase: true,
      purposeNote: 'Note 0',
      tabIndices: [0, 9, 10],
    });
    expect(plan.groups[1]?.title).toBe('Productivity - API');
    expect(plan.groups[2]?.title).toBe('Productivity - Topic 2');
    expect(plan.groups[2]?.isStandingBase).toBe(false);
  });

  it('ignores extra compact target and tabs fields in split mode', () => {
    const tabs = Array.from({ length: 3 }, (_, i) => makeTabSignal(i));
    const input = makeInput({ mode: 'split', parentCategoryKey: 'productivity', tabs });
    const plan = validateGroupPlan(
      {
        groups: [
          {
            target: 'Shadowed',
            tabs: [9],
            categoryKey: 'productivity',
            title: 'Productivity',
            isStandingBase: true,
            purposeNote: 'Primary workspace',
            tabIndices: [0, 1],
          },
          {
            target: 'Shadowed Sub',
            tabs: [8],
            categoryKey: 'api-work',
            title: 'API Specs',
            isStandingBase: false,
            purposeNote: 'Endpoint docs',
            tabIndices: [2],
          },
        ],
      },
      input,
    );

    expect(plan.groups).toEqual([
      {
        categoryKey: 'productivity',
        title: 'Productivity',
        isStandingBase: true,
        purposeNote: 'Primary workspace',
        tabIndices: [0, 1],
      },
      {
        categoryKey: 'productivity',
        title: 'Productivity - API Specs',
        isStandingBase: false,
        purposeNote: 'Endpoint docs',
        tabIndices: [2],
      },
    ]);
  });
});

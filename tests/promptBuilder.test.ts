import { describe, expect, it } from 'vitest';
import {
  buildFourSignalTabs,
  buildSystemInstruction,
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
      { categoryKey: 'work-and-projects', label: 'Work and Projects', description: 'Docs and dev tools.', excludeHints: ['personal email'] },
      { categoryKey: 'finance-and-bills', label: 'Finance and Bills', description: 'Banking and statements.', excludeHints: [] },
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
    const groupTitles = new Map<number, string>([[10, 'Work and Projects'], [11, 'Inbox and Social']]);

    const signals = buildFourSignalTabs(eligible, allWindows, groupTitles);
    expect(signals).toHaveLength(2);

    const serialized = JSON.stringify(signals);
    expect(serialized).not.toContain('secret123');
    expect(serialized).not.toContain('superpass');
    expect(serialized).not.toContain('tok999');
    expect(serialized).not.toContain('k99');

    expect(signals[0]).toEqual({
      i: 0, title: 'Q4 Roadmap Planning Doc', subdomainHost: 'docs.acme.co.uk', pathStem: '/team/roadmap/q4',
      currentGroup: 'Work and Projects', parentOpenerGroup: 'Inbox and Social', stripIndex: 1,
      leftNeighborGroup: 'Inbox and Social', leftNeighborDomain: 'google.com',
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
          { categoryKey: 'work-and-projects', title: 'Work and Projects', isStandingBase: true, purposeNote: 'Docs', tabIndices: [0, 0, -1, 4, 1.5, 1] },
          { categoryKey: 'finance-and-bills', title: 'Finance and Bills', isStandingBase: true, purposeNote: 'Duplicates only', tabIndices: [0, 1, 99] },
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

  it('canonicalizes standing category titles in group mode, truncates invented titles <=36 chars, and caps purposeNote <=120 chars', () => {
    const input = makeInput({ freedomMode: 'flexible' });
    const longTitle = 'Quarterly Engineering Architecture Review Notes';
    const longNote = 'word '.repeat(30).trim();

    const plan = validateGroupPlan(
      {
        groups: [
          { categoryKey: 'work-and-projects', title: 'Invented Under Category', isStandingBase: true, purposeNote: 'Canonicalized', tabIndices: [0] },
          { categoryKey: 'invented-short', title: 'A', isStandingBase: false, purposeNote: 'Too short title', tabIndices: [1, 2] },
          { categoryKey: 'invented-long', title: longTitle, isStandingBase: false, purposeNote: longNote, tabIndices: [3, 4] },
        ],
      },
      input,
    );

    expect(plan.groups).toHaveLength(2);
    expect(plan.groups[0]?.title).toBe('Work and Projects');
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
      { categoryKey: 'work-and-projects', title: 'Work and Projects', isStandingBase: true, purposeNote: 'Standing', tabIndices: [12] },
    ];
    const tabs = Array.from({ length: 14 }, (_, i) => makeTabSignal(i));

    const strictPlan = validateGroupPlan({ groups: inventedGroups }, makeInput({ freedomMode: 'strict', tabs }));
    expect(strictPlan.groups.map((g) => g.title)).toEqual(['Work and Projects']);

    const balancedPlan = validateGroupPlan({ groups: inventedGroups }, makeInput({ freedomMode: 'balanced', tabs }));
    expect(balancedPlan.groups.map((g) => g.title)).toEqual(['Alpha Research', 'Beta Research', 'Work and Projects']);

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
    expect(flexibleTitles).toContain('Delta Small');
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
});

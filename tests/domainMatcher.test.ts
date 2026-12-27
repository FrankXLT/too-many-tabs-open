import { describe, expect, it } from 'vitest';
import { createDefaultTaxonomy } from '../src/config/constants';
import {
  applyCurrentGroupGravity,
  buildLocalGroupPlan,
  matchTabToCategory,
} from '../src/grouping/domainMatcher';
import type { CategoryEntry, EligibleTabInfo, GroupPlanInput, GroupingPlan } from '../src/models/types';

function makeEnabledCategories(): CategoryEntry[] {
  return createDefaultTaxonomy('dev-test').categories.filter((c) => c.enabled);
}

function makeTab(index: number, overrides: Partial<EligibleTabInfo> = {}): EligibleTabInfo {
  const title = overrides.title ?? `Tab ${index}`;
  const subdomainHost = overrides.subdomainHost ?? 'example.com';
  const pathStem = overrides.pathStem ?? '/';
  const registrableDomain = overrides.registrableDomain ?? subdomainHost;
  return {
    tabId: 100 + index, windowId: 1, index, url: overrides.url ?? `https://${subdomainHost}${pathStem}`,
    title, groupId: -1, currentGroupTitle: null, currentGroupColor: null, currentGroupKey: null,
    isManualGroup: false, subdomainHost, pathStem, registrableDomain,
    signal: {
      i: index, title, subdomainHost, pathStem, currentGroup: overrides.currentGroupTitle ?? null,
      parentOpenerGroup: null, stripIndex: index, leftNeighborGroup: null,
      leftNeighborDomain: null, rightNeighborGroup: null, rightNeighborDomain: null, isBaseline: false,
    },
    ...overrides,
  };
}

function makePlanInput(tabs: EligibleTabInfo[], categories: CategoryEntry[], overrides: Partial<GroupPlanInput> = {}): GroupPlanInput {
  return {
    mode: 'group', scopeMode: 'organize_ungrouped', freedomMode: 'balanced', parentCategoryKey: null,
    categories: categories.map(({ categoryKey, label, description, excludeHints }) => ({ categoryKey, label, description, excludeHints })),
    existingManualGroups: [], recentCorrections: [], tabs: tabs.map((t) => t.signal),
    ...overrides,
  };
}

describe('matchTabToCategory', () => {
  it('routes mail, docs, and maps subdomains to distinct starter categories', () => {
    const categories = makeEnabledCategories();
    const mail = matchTabToCategory({ title: 'Inbox (3)', subdomainHost: 'mail.google.com', pathStem: '/mail/u/0', registrableDomain: 'google.com' }, categories);
    const docs = matchTabToCategory({ title: 'Q4 Roadmap', subdomainHost: 'docs.google.com', pathStem: '/document/d/1', registrableDomain: 'google.com' }, categories);
    const maps = matchTabToCategory({ title: 'Portland Directions', subdomainHost: 'maps.google.com', pathStem: '/maps', registrableDomain: 'google.com' }, categories);

    expect(mail?.categoryKey).toBe('inbox-and-social');
    expect(docs?.categoryKey).toBe('work-and-projects');
    expect(maps?.categoryKey).toBe('travel-and-plans');
  });

  it('gives user matchDomains precedence over builtin domain rules', () => {
    const categories = makeEnabledCategories();
    categories.find((c) => c.categoryKey === 'reading-and-research')?.matchDomains.push('docs.google.com');

    const result = matchTabToCategory(
      { title: 'Research Notes', subdomainHost: 'docs.google.com', pathStem: '/document/d/2', registrableDomain: 'google.com' },
      categories,
    );
    expect(result?.categoryKey).toBe('reading-and-research');
    expect(result?.source).toBe('user-domain');
  });

  it('vetoes a matching category cleanly when excludeHints match', () => {
    const categories = makeEnabledCategories();
    categories.find((c) => c.categoryKey === 'work-and-projects')?.excludeHints.push('personal-notes');

    const result = matchTabToCategory(
      { title: 'Personal-Notes Scratchpad', subdomainHost: 'docs.google.com', pathStem: '/document/d/3', registrableDomain: 'google.com' },
      categories,
    );
    expect(result).toBeNull();
  });
});

describe('applyCurrentGroupGravity', () => {
  it('leaves the plan untouched in organize_ungrouped mode', () => {
    const categories = makeEnabledCategories();
    const tab = makeTab(0, {
      title: 'Chase Checking Statement', subdomainHost: 'chase.com', registrableDomain: 'chase.com',
      groupId: 10, currentGroupTitle: 'Work and Projects', currentGroupKey: 'work-and-projects',
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'finance-and-bills', title: 'Finance and Bills', isStandingBase: true, purposeNote: 'Bank', tabIndices: [0] }],
    };

    expect(applyCurrentGroupGravity([tab], plan, 'organize_ungrouped', categories)).toBe(plan);
  });

  it('keeps a YouTube TypeScript tutorial inside Work and Projects during clean_window', () => {
    const categories = makeEnabledCategories();
    const tab = makeTab(0, {
      title: 'TypeScript Generics Tutorial', subdomainHost: 'youtube.com', registrableDomain: 'youtube.com',
      groupId: 10, currentGroupTitle: 'Work and Projects', currentGroupColor: 'blue', currentGroupKey: 'work-and-projects',
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'media-and-entertainment', title: 'Media and Entertainment', isStandingBase: true, purposeNote: 'Video', tabIndices: [0] }],
    };

    const result = applyCurrentGroupGravity([tab], plan, 'clean_window', categories);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.categoryKey).toBe('work-and-projects');
    expect(result.groups[0]?.title).toBe('Work and Projects');
  });

  it('moves a Chase Checking Statement out of Work and Projects to Finance and Bills during clean_window', () => {
    const categories = makeEnabledCategories();
    const tab = makeTab(0, {
      title: 'Chase Checking Statement', subdomainHost: 'chase.com', registrableDomain: 'chase.com',
      groupId: 10, currentGroupTitle: 'Work and Projects', currentGroupColor: 'blue', currentGroupKey: 'work-and-projects',
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'finance-and-bills', title: 'Finance and Bills', isStandingBase: true, purposeNote: 'Banking', tabIndices: [0] }],
    };

    const result = applyCurrentGroupGravity([tab], plan, 'clean_window', categories);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.categoryKey).toBe('finance-and-bills');
    expect(result.groups[0]?.title).toBe('Finance and Bills');
  });

  it('keeps tabs inside a manual group unless overridden by an explicit user matchDomains rule', () => {
    const categories = makeEnabledCategories();
    const manualTab = makeTab(0, {
      title: 'Solar Inverter Wiring', subdomainHost: 'amazon.com', registrableDomain: 'amazon.com',
      groupId: 25, currentGroupTitle: 'Cabin Solar Build', currentGroupColor: 'green', currentGroupKey: null, isManualGroup: true,
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'shopping-and-deals', title: 'Shopping and Deals', isStandingBase: true, purposeNote: 'Store', tabIndices: [0] }],
    };

    const kept = applyCurrentGroupGravity([manualTab], plan, 'clean_window', categories);
    expect(kept.groups[0]?.title).toBe('Cabin Solar Build');

    categories.find((c) => c.categoryKey === 'shopping-and-deals')?.matchDomains.push('amazon.com');
    const overridden = applyCurrentGroupGravity([manualTab], plan, 'clean_window', categories);
    expect(overridden.groups[0]?.categoryKey).toBe('shopping-and-deals');
    expect(overridden.groups[0]?.title).toBe('Shopping and Deals');
  });

  it('allows moving a tab out of a standing category when excludeHints match', () => {
    const categories = makeEnabledCategories();
    categories.find((c) => c.categoryKey === 'work-and-projects')?.excludeHints.push('personal-budget');
    const tab = makeTab(0, {
      title: 'Personal-Budget Spreadsheet', subdomainHost: 'sheets.google.com', registrableDomain: 'google.com',
      groupId: 10, currentGroupTitle: 'Work and Projects', currentGroupColor: 'blue', currentGroupKey: 'work-and-projects',
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'finance-and-bills', title: 'Finance and Bills', isStandingBase: true, purposeNote: 'Budget', tabIndices: [0] }],
    };

    const result = applyCurrentGroupGravity([tab], plan, 'clean_window', categories);
    expect(result.groups[0]?.categoryKey).toBe('finance-and-bills');
  });
});

describe('buildLocalGroupPlan', () => {
  function makeClusterTabs(): EligibleTabInfo[] {
    const domains = [
      'alpha.io', 'alpha.io', 'alpha.io', 'alpha.io',
      'bravo.org', 'bravo.org', 'bravo.org',
      'charlie.net', 'charlie.net', 'charlie.net',
      'delta.dev', 'delta.dev',
      'single.app',
    ];
    return domains.map((domain, idx) => makeTab(idx, { title: `${domain} page ${idx}`, subdomainHost: domain, registrableDomain: domain }));
  }

  it('creates zero invented groups in strict mode', () => {
    const categories = makeEnabledCategories();
    const tabs = makeClusterTabs();
    const plan = buildLocalGroupPlan(makePlanInput(tabs, categories, { freedomMode: 'strict' }), tabs, categories);
    expect(plan.groups).toHaveLength(0);
  });

  it('creates at most 2 invented clusters of >= 3 tabs in balanced mode', () => {
    const categories = makeEnabledCategories();
    const tabs = makeClusterTabs();
    const plan = buildLocalGroupPlan(makePlanInput(tabs, categories, { freedomMode: 'balanced' }), tabs, categories);
    expect(plan.groups.map((g) => g.title)).toEqual(['Alpha', 'Bravo']);
    expect(plan.groups.every((g) => !g.isStandingBase)).toBe(true);
  });

  it('creates invented clusters of >= 2 tabs in flexible mode without singletons', () => {
    const categories = makeEnabledCategories();
    const tabs = makeClusterTabs();
    const plan = buildLocalGroupPlan(makePlanInput(tabs, categories, { freedomMode: 'flexible' }), tabs, categories);
    expect(plan.groups.map((g) => g.title)).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);
  });
});

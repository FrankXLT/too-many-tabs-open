import { describe, expect, it } from 'vitest';
import { createDefaultTaxonomy } from '../src/config/constants';
import {
  applyCurrentGroupGravity,
  buildLocalGroupPlan,
  matchesExcludeHint,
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

    expect(mail?.categoryKey).toBe('inbox');
    expect(docs?.categoryKey).toBe('productivity');
    expect(maps?.categoryKey).toBe('travel');
  });

  it('gives user matchDomains precedence over builtin domain rules', () => {
    const categories = makeEnabledCategories();
    categories.find((c) => c.categoryKey === 'research')?.matchDomains.push('docs.google.com');

    const result = matchTabToCategory(
      { title: 'Research Notes', subdomainHost: 'docs.google.com', pathStem: '/document/d/2', registrableDomain: 'google.com' },
      categories,
    );
    expect(result?.categoryKey).toBe('research');
    expect(result?.source).toBe('user-domain');
  });

  it('vetoes a matching category cleanly when excludeHints match', () => {
    const categories = makeEnabledCategories();
    categories.find((c) => c.categoryKey === 'productivity')?.excludeHints.push('personal-notes');

    const result = matchTabToCategory(
      { title: 'Personal-Notes Scratchpad', subdomainHost: 'docs.google.com', pathStem: '/document/d/3', registrableDomain: 'google.com' },
      categories,
    );
    expect(result).toBeNull();
  });

  it('routes social DM paths to inbox', () => {
    const categories = makeEnabledCategories();
    const cases = [
      { title: 'Messenger', subdomainHost: 'facebook.com', pathStem: '/messages/t/123', registrableDomain: 'facebook.com' },
      { title: 'Direct', subdomainHost: 'instagram.com', pathStem: '/direct/inbox', registrableDomain: 'instagram.com' },
      { title: 'Messages', subdomainHost: 'x.com', pathStem: '/messages', registrableDomain: 'x.com' },
      { title: 'Messaging', subdomainHost: 'linkedin.com', pathStem: '/messaging', registrableDomain: 'linkedin.com' },
      { title: 'Messenger', subdomainHost: 'messenger.com', pathStem: '/', registrableDomain: 'messenger.com' },
      { title: 'Chat', subdomainHost: 'reddit.com', pathStem: '/chat', registrableDomain: 'reddit.com' },
    ];
    for (const tab of cases) {
      expect(matchTabToCategory(tab, categories)?.categoryKey).toBe('inbox');
    }
  });

  it('routes social feeds and forums to social', () => {
    const categories = makeEnabledCategories();
    const cases = [
      { title: 'r/typescript', subdomainHost: 'reddit.com', pathStem: '/r/typescript', registrableDomain: 'reddit.com' },
      { title: 'Home', subdomainHost: 'x.com', pathStem: '/home', registrableDomain: 'x.com' },
      { title: 'Feed', subdomainHost: 'facebook.com', pathStem: '/feed', registrableDomain: 'facebook.com' },
      { title: 'Feed', subdomainHost: 'linkedin.com', pathStem: '/feed', registrableDomain: 'linkedin.com' },
      { title: 'Hacker News', subdomainHost: 'news.ycombinator.com', pathStem: '/item', registrableDomain: 'ycombinator.com' },
    ];
    for (const tab of cases) {
      expect(matchTabToCategory(tab, categories)?.categoryKey).toBe('social');
    }
  });

  it('routes government, healthcare, and benefits portals to finance', () => {
    const categories = makeEnabledCategories();
    const cases = [
      { title: 'Virginia DMV', subdomainHost: 'dmv.virginia.gov', pathStem: '/', registrableDomain: 'virginia.gov' },
      { title: 'HealthCare.gov', subdomainHost: 'healthcare.gov', pathStem: '/', registrableDomain: 'healthcare.gov' },
      { title: 'MyChart', subdomainHost: 'mychart.com', pathStem: '/', registrableDomain: 'mychart.com' },
      { title: 'CVS Pharmacy', subdomainHost: 'cvs.com', pathStem: '/pharmacy', registrableDomain: 'cvs.com' },
      { title: 'Benefitsolver', subdomainHost: 'benefitsolver.com', pathStem: '/', registrableDomain: 'benefitsolver.com' },
    ];
    for (const tab of cases) {
      expect(matchTabToCategory(tab, categories)?.categoryKey).toBe('finance');
    }
  });

  it('does not hard-veto inbox or social tabs on single-word substrings or cross-domain titles', () => {
    const categories = makeEnabledCategories();
    const gmailComments = matchTabToCategory(
      { title: '3 new comments on PR #42 - Gmail', subdomainHost: 'mail.google.com', pathStem: '/mail/u/0', registrableDomain: 'google.com' },
      categories,
    );
    const hnEmail = matchTabToCategory(
      { title: 'Show HN: Self-hosted email server', subdomainHost: 'news.ycombinator.com', pathStem: '/item', registrableDomain: 'ycombinator.com' },
      categories,
    );

    expect(gmailComments?.categoryKey).toBe('inbox');
    expect(hnEmail?.categoryKey).toBe('social');
    expect(matchesExcludeHint('voicemail settings', 'example.com', '/', ['email'])).toBe(false);
  });
});

describe('applyCurrentGroupGravity', () => {
  it('leaves the plan untouched in organize_ungrouped mode', () => {
    const categories = makeEnabledCategories();
    const tab = makeTab(0, {
      title: 'Chase Checking Statement', subdomainHost: 'chase.com', registrableDomain: 'chase.com',
      groupId: 10, currentGroupTitle: 'Productivity', currentGroupKey: 'productivity',
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'finance', title: 'Finance', isStandingBase: true, purposeNote: 'Bank', tabIndices: [0] }],
    };

    expect(applyCurrentGroupGravity([tab], plan, 'organize_ungrouped', categories)).toBe(plan);
  });

  it('keeps a YouTube TypeScript tutorial inside Productivity during clean_window', () => {
    const categories = makeEnabledCategories();
    const tab = makeTab(0, {
      title: 'TypeScript Generics Tutorial', subdomainHost: 'youtube.com', registrableDomain: 'youtube.com',
      groupId: 10, currentGroupTitle: 'Productivity', currentGroupColor: 'blue', currentGroupKey: 'productivity',
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'media', title: 'Media', isStandingBase: true, purposeNote: 'Video', tabIndices: [0] }],
    };

    const result = applyCurrentGroupGravity([tab], plan, 'clean_window', categories);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.categoryKey).toBe('productivity');
    expect(result.groups[0]?.title).toBe('Productivity');
  });

  it('moves a Chase Checking Statement out of Productivity to Finance during clean_window', () => {
    const categories = makeEnabledCategories();
    const tab = makeTab(0, {
      title: 'Chase Checking Statement', subdomainHost: 'chase.com', registrableDomain: 'chase.com',
      groupId: 10, currentGroupTitle: 'Productivity', currentGroupColor: 'blue', currentGroupKey: 'productivity',
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'finance', title: 'Finance', isStandingBase: true, purposeNote: 'Banking', tabIndices: [0] }],
    };

    const result = applyCurrentGroupGravity([tab], plan, 'clean_window', categories);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.categoryKey).toBe('finance');
    expect(result.groups[0]?.title).toBe('Finance');
  });

  it('keeps tabs inside a manual group unless overridden by an explicit user matchDomains rule', () => {
    const categories = makeEnabledCategories();
    const manualTab = makeTab(0, {
      title: 'Solar Inverter Wiring', subdomainHost: 'amazon.com', registrableDomain: 'amazon.com',
      groupId: 25, currentGroupTitle: 'Cabin Solar Build', currentGroupColor: 'green', currentGroupKey: null, isManualGroup: true,
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'shopping', title: 'Shopping', isStandingBase: true, purposeNote: 'Store', tabIndices: [0] }],
    };

    const kept = applyCurrentGroupGravity([manualTab], plan, 'clean_window', categories);
    expect(kept.groups[0]?.title).toBe('Cabin Solar Build');

    categories.find((c) => c.categoryKey === 'shopping')?.matchDomains.push('amazon.com');
    const overridden = applyCurrentGroupGravity([manualTab], plan, 'clean_window', categories);
    expect(overridden.groups[0]?.categoryKey).toBe('shopping');
    expect(overridden.groups[0]?.title).toBe('Shopping');
  });

  it('allows moving a tab out of a standing category when excludeHints match', () => {
    const categories = makeEnabledCategories();
    categories.find((c) => c.categoryKey === 'productivity')?.excludeHints.push('personal-budget');
    const tab = makeTab(0, {
      title: 'Personal-Budget Spreadsheet', subdomainHost: 'sheets.google.com', registrableDomain: 'google.com',
      groupId: 10, currentGroupTitle: 'Productivity', currentGroupColor: 'blue', currentGroupKey: 'productivity',
    });
    const plan: GroupingPlan = {
      groups: [{ categoryKey: 'finance', title: 'Finance', isStandingBase: true, purposeNote: 'Budget', tabIndices: [0] }],
    };

    const result = applyCurrentGroupGravity([tab], plan, 'clean_window', categories);
    expect(result.groups[0]?.categoryKey).toBe('finance');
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

  it('creates invented clusters of >= 3 tabs in flexible mode while leaving 2-tab and singleton clusters unclustered', () => {
    const categories = makeEnabledCategories();
    const tabs = makeClusterTabs();
    const plan = buildLocalGroupPlan(makePlanInput(tabs, categories, { freedomMode: 'flexible' }), tabs, categories);
    expect(plan.groups.map((g) => g.title)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(plan.groups.flatMap((g) => g.tabIndices)).not.toContain(10);
  });
});

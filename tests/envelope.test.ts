import { describe, expect, it, vi } from 'vitest';
import { TAB_GROUP_COLOR_HEX, createDefaultTaxonomy } from '../src/config/constants';
import { parseEnvelope, updateEnvelope } from '../src/storage/envelope';
import type { TaxonomyEnvelope, WithUnknownFields } from '../src/models/types';

type IndexEnvelope = WithUnknownFields<{
  schemaVersion: 1;
  revision: number;
  updatedAt: string;
  groups: Array<WithUnknownFields<{ groupUuid: string; title: string }>>;
}>;

describe('parseEnvelope', () => {
  it('preserves unknown top-level, nested, and categoryKey-matched item keys and forces schemaVersion 1', () => {
    const fallback = createDefaultTaxonomy('dev-local');
    const raw = {
      schemaVersion: 99,
      revision: 4,
      updatedAt: '2026-01-01T00:00:00.000Z',
      originDeviceId: 'dev-remote',
      futureTopFlag: { syncMode: 'delta' },
      protectedTabs: { ...fallback.protectedTabs, ignorePinned: false, futureFlag: 'keep-me' },
      categories: [
        {
          ...fallback.categories[0],
          categoryKey: 'productivity',
          label: 'Work Custom',
          futureCategoryMeta: { weight: 10 },
        },
      ],
    };

    const parsed = parseEnvelope<TaxonomyEnvelope>(raw, fallback, { categories: 'categoryKey' });

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed['futureTopFlag']).toEqual({ syncMode: 'delta' });
    expect(Reflect.get(parsed.protectedTabs, 'futureFlag')).toBe('keep-me');
    expect(parsed.protectedTabs.ignorePinned).toBe(false);
    expect(parsed.categories).toHaveLength(1);
    expect(parsed.categories[0]?.['futureCategoryMeta']).toEqual({ weight: 10 });
  });

  it('preserves unknown item fields matched by groupUuid and resets invalid input to schemaVersion 1', () => {
    const fallback: IndexEnvelope = {
      schemaVersion: 1,
      revision: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      groups: [{ groupUuid: 'g-1', title: 'Default', fallbackExtra: 'from-fallback' }],
    };

    const parsed = parseEnvelope<IndexEnvelope>(
      { revision: 2, groups: [{ groupUuid: 'g-1', title: 'Trips', cloudRank: 7 }] },
      fallback,
      { groups: 'groupUuid' },
    );

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.groups[0]?.['cloudRank']).toBe(7);
    expect(parsed.groups[0]?.['fallbackExtra']).toBe('from-fallback');

    const parsedInvalid = parseEnvelope<IndexEnvelope>(null, fallback, { groups: 'groupUuid' });
    expect(parsedInvalid.schemaVersion).toBe(1);
    expect(parsedInvalid.groups).toHaveLength(1);
  });
});

describe('updateEnvelope', () => {
  it('increments revision, updates updatedAt, and preserves unknown fields verbatim on read-modify-write', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:30:00.000Z'));

    try {
      const fallback = createDefaultTaxonomy('dev-local');
      const current = {
        ...fallback,
        revision: 5,
        updatedAt: '2026-01-01T00:00:00.000Z',
        futureEnvelopeTag: 'v2-field',
        protectedTabs: { ...fallback.protectedTabs, futureFlag: true },
        categories: fallback.categories.map((cat) =>
          cat.categoryKey === 'productivity'
            ? { ...cat, futureItemTag: 'keep-category-extra' }
            : cat,
        ),
      };

      const updated = updateEnvelope<TaxonomyEnvelope>(
        current,
        {
          protectedTabs: { ...fallback.protectedTabs, ignorePinned: false },
          categories: current.categories.map((cat) =>
            cat.categoryKey === 'productivity' ? { ...cat, label: 'Work Updated' } : cat,
          ),
        },
        fallback,
        { categories: 'categoryKey' },
      );

      expect(updated.schemaVersion).toBe(1);
      expect(updated.revision).toBe(6);
      expect(updated.updatedAt).toBe('2026-06-15T12:30:00.000Z');
      expect(updated['futureEnvelopeTag']).toBe('v2-field');
      expect(Reflect.get(updated.protectedTabs, 'futureFlag')).toBe(true);
      expect(updated.protectedTabs.ignorePinned).toBe(false);

      const workCat = updated.categories.find((cat) => cat.categoryKey === 'productivity');
      expect(workCat?.label).toBe('Work Updated');
      expect(workCat?.['futureItemTag']).toBe('keep-category-extra');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('createDefaultTaxonomy', () => {
  it('produces 9 enabled one-word categories in exact order with Chrome colors and excludeHints', () => {
    const taxonomy = createDefaultTaxonomy('device-123');
    expect(taxonomy.schemaVersion).toBe(1);
    expect(taxonomy.originDeviceId).toBe('device-123');
    expect(taxonomy.wave7eNewsSeeded).toBe(true);
    expect(taxonomy.categories).toHaveLength(9);

    const enabled = taxonomy.categories.filter((cat) => cat.enabled);
    const disabled = taxonomy.categories.filter((cat) => !cat.enabled);
    expect(enabled).toHaveLength(9);
    expect(disabled).toHaveLength(0);

    expect(taxonomy.categories.map((cat) => [cat.categoryKey, cat.color])).toEqual([
      ['productivity', 'blue'],
      ['inbox', 'cyan'],
      ['social', 'pink'],
      ['shopping', 'orange'],
      ['finance', 'green'],
      ['research', 'purple'],
      ['news', 'grey'],
      ['entertainment', 'red'],
      ['travel', 'yellow'],
    ]);

    const excludeHintsByKey = Object.fromEntries(
      taxonomy.categories.map((cat) => [cat.categoryKey, cat.excludeHints]),
    );
    expect(excludeHintsByKey).toEqual({
      productivity: ['email inboxes', 'social feeds', 'store checkouts'],
      inbox: ['social feeds', 'public forums', 'discussion threads'],
      social: ['email inboxes', 'direct-message portals'],
      shopping: [],
      finance: [],
      research: ['breaking news', 'daily news headlines', 'weather forecasts', 'live traffic alerts'],
      news: ['deep technical documentation', 'how-to tutorials', 'reference manuals', 'two-way discussion forums'],
      entertainment: [],
      travel: [],
    });

    for (const cat of taxonomy.categories) {
      expect(TAB_GROUP_COLOR_HEX[cat.color]).toMatch(/^#[0-9A-F]{6}$/);
    }
  });
});

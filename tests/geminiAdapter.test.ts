import { describe, expect, it, vi } from 'vitest';
import {
  GeminiError,
  filterAndSortModels,
  requestGroupingPlan,
  verifyAndLoadModels,
} from '../src/ai/geminiAdapter';
import { GROUPING_PLAN_SCHEMA } from '../src/ai/promptBuilder';
import type { GeminiRawModel, GroupPlanInput } from '../src/models/types';

function makePlanInput(): GroupPlanInput {
  return {
    mode: 'group',
    scopeMode: 'organize_ungrouped',
    freedomMode: 'balanced',
    parentCategoryKey: null,
    categories: [
      {
        categoryKey: 'work-and-projects',
        label: 'Work and Projects',
        description: 'Docs and dev tools.',
        excludeHints: [],
      },
    ],
    existingManualGroups: [],
    recentCorrections: [],
    tabs: [
      {
        i: 0,
        title: 'Sprint Board',
        subdomainHost: 'linear.app',
        pathStem: '/team/sprint',
        currentGroup: null,
        parentOpenerGroup: null,
        stripIndex: 0,
        leftNeighborGroup: null,
        leftNeighborDomain: null,
        rightNeighborGroup: null,
        rightNeighborDomain: null,
        isBaseline: false,
      },
    ],
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('filterAndSortModels', () => {
  it('filters non-text/non-generateContent models, strips models/ prefix, deduplicates, and sorts by tier/version/stability', () => {
    const raw: GeminiRawModel[] = [
      { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-preview', displayName: 'Flash 2.5 Preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash', displayName: 'Flash 2.5', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash', displayName: 'Duplicate Flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.0-flash-lite', displayName: 'Flash Lite 2.0', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-lite', displayName: 'Flash Lite 2.5', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-embedding-001', displayName: 'Embed', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/text-embedding-004', displayName: 'Embed Gen', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/imagen-3.0-generate-002', displayName: 'Imagen', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/veo-2.0-generate-001', displayName: 'Veo', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-tts', displayName: 'TTS', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-image', displayName: 'Image', supportedGenerationMethods: ['generateContent'] },
    ];

    const sorted = filterAndSortModels(raw);
    expect(sorted.map((m) => m.id)).toEqual([
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash-lite',
      'gemini-2.5-flash',
      'gemini-2.5-flash-preview',
      'gemini-2.5-pro',
    ]);
    expect(sorted[0]?.isFastTier).toBe(true);
    expect(sorted[4]?.isFastTier).toBe(false);
  });
});

describe('verifyAndLoadModels', () => {
  it('sends x-goog-api-key header without ?key= and paginates via nextPageToken', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({
          models: [
            { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
          ],
          nextPageToken: 'page-2-tok',
        }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          models: [
            { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
          ],
        }),
      );

    const models = await verifyAndLoadModels('  secret-api-key-123  ', fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [firstUrl, firstInit] = fetchMock.mock.calls[0]!;
    const [secondUrl, secondInit] = fetchMock.mock.calls[1]!;
    expect(String(firstUrl)).not.toContain('key=');
    expect(String(secondUrl)).toContain('pageToken=page-2-tok');
    expect(String(secondUrl)).not.toContain('key=');
    expect((firstInit?.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-api-key-123');
    expect((secondInit?.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-api-key-123');
    expect(models.map((m) => m.id)).toEqual(['gemini-2.5-flash-lite', 'gemini-2.5-pro']);
  });

  it('rejects empty key with GeminiError(unauthorized) without calling fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    await expect(verifyAndLoadModels('   ', fetchMock)).rejects.toMatchObject({
      name: 'GeminiError',
      kind: 'unauthorized',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps 401 to unauthorized without echoing the key', async () => {
    const secret = 'AIzaSySecretKeyNeverEcho999';
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(makeJsonResponse({}, 401));

    let caught: unknown;
    try {
      await verifyAndLoadModels(secret, fetchMock);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(GeminiError);
    expect((caught as GeminiError).kind).toBe('unauthorized');
    expect((caught as GeminiError).message).not.toContain(secret);
  });

  it('maps 429 to quota with zero retries (fetch called exactly once)', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(makeJsonResponse({}, 429));

    await expect(verifyAndLoadModels('valid-key', fetchMock)).rejects.toMatchObject({
      name: 'GeminiError',
      kind: 'quota',
      status: 429,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps AbortError to GeminiError(timeout)', async () => {
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(abortErr);

    await expect(verifyAndLoadModels('valid-key', fetchMock)).rejects.toMatchObject({
      name: 'GeminiError',
      kind: 'timeout',
    });
  });
});

describe('requestGroupingPlan', () => {
  it('posts structured JSON schema config without temperature and validates candidate plan', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    groups: [
                      {
                        categoryKey: 'work-and-projects',
                        title: 'Work and Projects',
                        isStandingBase: true,
                        purposeNote: 'Active sprint board',
                        tabIndices: [0, 0, 99],
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    );

    const plan = await requestGroupingPlan('my-key', 'models/gemini-2.5-flash', makePlanInput(), fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/models\/gemini-2\.5-flash:generateContent$/);
    expect(String(url)).not.toContain('key=');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('my-key');

    const parsedBody = JSON.parse(String(init?.body)) as {
      generationConfig: Record<string, unknown>;
    };
    expect(parsedBody.generationConfig.responseMimeType).toBe('application/json');
    expect(parsedBody.generationConfig.responseJsonSchema).toEqual(GROUPING_PLAN_SCHEMA);
    expect('temperature' in parsedBody.generationConfig).toBe(false);

    expect(plan.groups).toEqual([
      {
        categoryKey: 'work-and-projects',
        title: 'Work and Projects',
        isStandingBase: true,
        purposeNote: 'Active sprint board',
        tabIndices: [0],
      },
    ]);
  });

  it('rejects malformed candidate JSON with GeminiError(invalid_response)', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        candidates: [{ content: { parts: [{ text: '{not-valid-json' }] } }],
      }),
    );

    await expect(
      requestGroupingPlan('my-key', 'gemini-2.5-flash', makePlanInput(), fetchMock),
    ).rejects.toMatchObject({
      name: 'GeminiError',
      kind: 'invalid_response',
    });
  });
});

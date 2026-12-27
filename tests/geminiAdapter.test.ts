import { describe, expect, it, vi } from 'vitest';
import {
  GeminiError,
  filterAndSortModels,
  filterCachedModels,
  requestGroupingPlan,
  verifyAndLoadModels,
} from '../src/ai/geminiAdapter';
import { GROUPING_PLAN_SCHEMA } from '../src/ai/promptBuilder';
import type { CachedModelEntry, GeminiRawModel, GroupPlanInput } from '../src/models/types';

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

function makeValidPlanPayload(): Record<string, unknown> {
  return {
    groups: [
      {
        categoryKey: 'work-and-projects',
        title: 'Work and Projects',
        isStandingBase: true,
        purposeNote: 'Active sprint board',
        tabIndices: [0],
      },
    ],
  };
}

describe('filterAndSortModels', () => {
  it('enforces strict Gemini 2/3/4 text filtering and strips non-text/retired variants', () => {
    const raw: GeminiRawModel[] = [
      { name: 'models/gemini-4.0-pro', displayName: 'Gemini 4 Pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.0-flash', displayName: 'Gemini 3 Flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-preview', displayName: 'Flash 2.5 Preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash', displayName: 'Flash 2.5', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-lite', displayName: 'Flash Lite 2.5', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.0-flash-lite', displayName: 'Flash Lite 2.0', supportedGenerationMethods: ['generateContent'] },
      // Retired Gemini 1.x & non-text/excluded variants:
      { name: 'models/gemini-1.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-1.5-pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemma-3-27b-it', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/learnlm-2.0-flash-experimental', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/chat-bison-001', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/aqa', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/imagen-3.0-generate-002', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/veo-2.0-generate-001', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-tts', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-audio', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-native-audio-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.0-flash-live-001', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-vision-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-robotics-er-1.5-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-computer-use-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-deep-research-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-customtools', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-tuning', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.0-flash-thinking-exp-01-21', supportedGenerationMethods: ['generateContent'] },
    ];

    const sorted = filterAndSortModels(raw);
    expect(sorted.map((m) => m.id)).toEqual([
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash-lite',
      'gemini-3.0-flash',
      'gemini-2.5-flash',
      'gemini-2.5-flash-preview',
      'gemini-4.0-pro',
      'gemini-2.5-pro',
    ]);
    expect(sorted[0]?.isFastTier).toBe(true);
    expect(sorted[6]?.isFastTier).toBe(false);
  });

  it('deduplicates -latest and dated/numeric aliases when base ID exists, but keeps orphan dated previews', () => {
    const raw: GeminiRawModel[] = [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-latest', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-001', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-05-20', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-20250520', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-09-2025', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-preview-05-20', supportedGenerationMethods: ['generateContent'] },
      // No base gemini-3.5-flash or gemini-3.5-flash-preview exists: keep dated preview.
      { name: 'models/gemini-3.5-flash-preview-06-17', supportedGenerationMethods: ['generateContent'] },
    ];

    expect(filterAndSortModels(raw).map((m) => m.id)).toEqual([
      'gemini-3.5-flash-preview-06-17',
      'gemini-2.5-flash',
    ]);
  });
});

describe('filterCachedModels', () => {
  it('strips stale retired, non-text, and alias entries from cached models and re-sorts', () => {
    const cached: CachedModelEntry[] = [
      { id: 'gemini-1.5-flash', displayName: 'Old 1.5 Flash', isFastTier: true },
      { id: 'gemma-3-12b-it', displayName: 'Gemma', isFastTier: false },
      { id: 'gemini-2.5-flash-tts', displayName: 'TTS', isFastTier: true },
      { id: 'gemini-2.5-flash-001', displayName: 'Flash 001', isFastTier: true },
      { id: 'gemini-2.5-pro', displayName: 'Pro 2.5', isFastTier: false },
      { id: 'gemini-2.5-flash', displayName: 'Flash 2.5', isFastTier: true },
    ];

    expect(filterCachedModels(cached)).toEqual([
      { id: 'gemini-2.5-flash', displayName: 'Flash 2.5', isFastTier: true },
      { id: 'gemini-2.5-pro', displayName: 'Pro 2.5', isFastTier: false },
    ]);
  });
});

describe('verifyAndLoadModels', () => {
  it('sends x-goog-api-key header without ?key= and paginates via nextPageToken', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({
          models: [{ name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] }],
          nextPageToken: 'page-2-tok',
        }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          models: [{ name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] }],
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
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ error: { message: `API key ${secret} not valid.` } }, 401),
    );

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
  it('posts structured JSON schema config, skips thought parts, and strips markdown fences', async () => {
    const fencedJson = `\`\`\`json\n${JSON.stringify({
      groups: [
        {
          categoryKey: 'work-and-projects',
          title: 'Work and Projects',
          isStandingBase: true,
          purposeNote: 'Active sprint board',
          tabIndices: [0, 0, 99],
        },
      ],
    })}\n\`\`\``;

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'Internal reasoning should be skipped {not json' },
                { text: fencedJson },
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

  it('retries ONCE without responseJsonSchema on HTTP 400 and invokes onSchemaRetry', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({ error: { message: 'Schema field additionalProperties is not supported.' } }, 400),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          candidates: [{ content: { parts: [{ text: JSON.stringify(makeValidPlanPayload()) }] } }],
        }),
      );
    const onSchemaRetry = vi.fn<(reason: string) => void>();

    const plan = await requestGroupingPlan('my-key', 'gemini-2.5-flash', makePlanInput(), fetchMock, { onSchemaRetry });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onSchemaRetry).toHaveBeenCalledTimes(1);
    expect(onSchemaRetry.mock.calls[0]?.[0]).toContain('HTTP 400');

    const retryBody = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body)) as {
      systemInstruction: { parts: Array<{ text: string }> };
      generationConfig: Record<string, unknown>;
    };
    expect(retryBody.generationConfig).toEqual({ responseMimeType: 'application/json' });
    expect('responseJsonSchema' in retryBody.generationConfig).toBe(false);
    expect(retryBody.systemInstruction.parts[0]?.text).toContain(
      `Return strict JSON matching this JSON Schema:\n${JSON.stringify(GROUPING_PLAN_SCHEMA)}`,
    );
    expect(plan.groups).toHaveLength(1);
  });

  it('surfaces sanitized HTTP 400 detail without key if retry also fails (max 2 attempts)', async () => {
    const secret = 'AIzaSySecretKeyNeverLeak400';
    const longDetail = `Invalid   payload   for key=${secret}   ${'x'.repeat(240)}`;
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: 'Schema unsupported' } }, 400))
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: longDetail } }, 400));

    let caught: unknown;
    try {
      await requestGroupingPlan(secret, 'gemini-2.5-flash', makePlanInput(), fetchMock);
    } catch (err) {
      caught = err;
    }

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(caught).toBeInstanceOf(GeminiError);
    const err = caught as GeminiError;
    expect(err.kind).toBe('http');
    expect(err.status).toBe(400);
    expect(err.message).toContain('Gemini API request failed (HTTP 400):');
    expect(err.message).not.toContain(secret);
    expect(err.message).not.toContain('   ');
    const detailPart = err.message.split('Gemini API request failed (HTTP 400): ')[1] ?? '';
    expect(detailPart.length).toBeLessThanOrEqual(180);
  });

  it('performs zero retries on 429 or malformed candidate JSON', async () => {
    const fetchQuota = vi.fn<typeof fetch>().mockResolvedValueOnce(makeJsonResponse({}, 429));
    await expect(
      requestGroupingPlan('my-key', 'gemini-2.5-flash', makePlanInput(), fetchQuota),
    ).rejects.toMatchObject({ kind: 'quota', status: 429 });
    expect(fetchQuota).toHaveBeenCalledTimes(1);

    const fetchMalformed = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse({ candidates: [{ content: { parts: [{ text: '{not-valid-json' }] } }] }),
    );
    await expect(
      requestGroupingPlan('my-key', 'gemini-2.5-flash', makePlanInput(), fetchMalformed),
    ).rejects.toMatchObject({ name: 'GeminiError', kind: 'invalid_response' });
    expect(fetchMalformed).toHaveBeenCalledTimes(1);
  });
});

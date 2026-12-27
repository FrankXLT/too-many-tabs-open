import { describe, expect, it, vi } from 'vitest';
import {
  GeminiError,
  filterAndSortModels,
  filterCachedModels,
  getModelSpeedHint,
  getPreferredThinkingLevel,
  requestGroupingPlan,
  verifyAndLoadModels,
} from '../src/ai/geminiAdapter';
import { COMPACT_GROUP_PLAN_SCHEMA, GROUPING_PLAN_SCHEMA } from '../src/ai/promptBuilder';
import type { CachedModelEntry, GeminiRawModel, GroupPlanInput } from '../src/models/types';

function makePlanInput(mode: GroupPlanInput['mode'] = 'group'): GroupPlanInput {
  return {
    mode,
    scopeMode: 'organize_ungrouped',
    freedomMode: 'balanced',
    parentCategoryKey: mode === 'split' ? 'productivity' : null,
    categories: [
      {
        categoryKey: 'productivity',
        label: 'Productivity',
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
        categoryKey: 'productivity',
        title: 'Productivity',
        isStandingBase: true,
        purposeNote: 'Active sprint board',
        tabIndices: [0],
      },
    ],
  };
}

function makeCandidatePayload(text = JSON.stringify(makeValidPlanPayload())): Record<string, unknown> {
  return { candidates: [{ content: { parts: [{ text }] } }] };
}

describe('filterAndSortModels', () => {
  it('enforces Gemini 4-only filtering, strips retired/excluded variants, and sorts fastest-first', () => {
    const raw: GeminiRawModel[] = [
      { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-helium', displayName: 'Gemini Helium', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-helium', displayName: 'Gemini 4 Helium', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-carbon', displayName: 'Gemini 4 Carbon', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', supportedGenerationMethods: ['generateContent'] },
      // Deprecated Gemini 4 Argon + legacy Gemini 1.x/2.x/3.x + non-text/excluded variants:
      { name: 'models/gemini-4-argon', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.0-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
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
      { name: 'models/gemini-4-hydrogen-tts', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-audio', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-native-audio-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-live-001', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-image', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-vision-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-robotics-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-deep-research-preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-tuning', supportedGenerationMethods: ['generateContent'] },
    ];

    const sorted = filterAndSortModels(raw);
    expect(sorted.map((m) => m.id)).toEqual([
      'gemini-4-helium',
      'gemini-helium',
      'gemini-4-hydrogen',
      'gemini-4-carbon',
      'gemini-4-neon',
    ]);
    expect(sorted.map((m) => m.isFastTier)).toEqual([true, true, true, false, false]);
    expect(sorted.map((m) => getModelSpeedHint(m.id))).toEqual([
      'Fastest default · Minimal thinking',
      'Fastest default · Minimal thinking',
      'Fast · Low thinking',
      'Balanced · Low thinking',
      'Deep reasoning · Low thinking',
    ]);
    expect(getModelSpeedHint('gemini-4-other')).toBe('Gemini 4 · Low thinking');
  });

  it('deduplicates -latest and dated/numeric aliases when base ID exists, but keeps orphan dated previews', () => {
    const raw: GeminiRawModel[] = [
      { name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-latest', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-001', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-05-20', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-20260520', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-hydrogen-preview-05-20', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-4-carbon-preview-06-17', supportedGenerationMethods: ['generateContent'] },
    ];

    expect(filterAndSortModels(raw).map((m) => m.id)).toEqual([
      'gemini-4-hydrogen',
      'gemini-4-carbon-preview-06-17',
    ]);
  });
});

describe('filterCachedModels', () => {
  it('strips stale 1/2/3, argon, non-text, and alias entries from cached models and re-sorts', () => {
    const cached: CachedModelEntry[] = [
      { id: 'gemini-1.5-flash', displayName: 'Old 1.5 Flash', isFastTier: true },
      { id: 'gemini-2.5-flash', displayName: 'Old 2.5 Flash', isFastTier: true },
      { id: 'gemini-3.0-flash', displayName: 'Old 3.0 Flash', isFastTier: true },
      { id: 'gemini-4-argon', displayName: 'Argon', isFastTier: false },
      { id: 'gemma-3-12b-it', displayName: 'Gemma', isFastTier: false },
      { id: 'gemini-4-hydrogen-tts', displayName: 'TTS', isFastTier: true },
      { id: 'gemini-4-hydrogen-001', displayName: 'Hydrogen 001', isFastTier: true },
      { id: 'gemini-4-carbon', displayName: 'Carbon', isFastTier: true },
      { id: 'gemini-4-hydrogen', displayName: 'Hydrogen', isFastTier: false },
    ];

    expect(filterCachedModels(cached)).toEqual([
      { id: 'gemini-4-hydrogen', displayName: 'Hydrogen', isFastTier: true },
      { id: 'gemini-4-carbon', displayName: 'Carbon', isFastTier: false },
    ]);
  });
});

describe('verifyAndLoadModels', () => {
  it('sends x-goog-api-key header without ?key= and paginates via nextPageToken', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({
          models: [{ name: 'models/gemini-4-carbon', supportedGenerationMethods: ['generateContent'] }],
          nextPageToken: 'page-2-tok',
        }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          models: [{ name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] }],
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
    expect(models.map((m) => m.id)).toEqual(['gemini-4-hydrogen', 'gemini-4-carbon']);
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

  it('maps 429 to quota with zero retries and AbortError to timeout', async () => {
    const fetchQuota = vi.fn<typeof fetch>().mockResolvedValueOnce(makeJsonResponse({}, 429));
    await expect(verifyAndLoadModels('valid-key', fetchQuota)).rejects.toMatchObject({
      name: 'GeminiError',
      kind: 'quota',
      status: 429,
    });
    expect(fetchQuota).toHaveBeenCalledTimes(1);

    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    const fetchTimeout = vi.fn<typeof fetch>().mockRejectedValueOnce(abortErr);
    await expect(verifyAndLoadModels('valid-key', fetchTimeout)).rejects.toMatchObject({
      name: 'GeminiError',
      kind: 'timeout',
    });
  });
});

describe('requestGroupingPlan', () => {
  it('posts mode-aware schema (compact for group, full for split), skips thought parts, and strips fences', async () => {
    const fencedJson = `\`\`\`json\n${JSON.stringify({
      groups: [{
        categoryKey: 'productivity',
        title: 'Productivity',
        isStandingBase: true,
        purposeNote: 'Active sprint board',
        tabIndices: [0, 0, 99],
      }],
    })}\n\`\`\``;
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: 'Internal reasoning should be skipped {not json' },
              { text: fencedJson },
            ],
          },
        }],
      }))
      .mockResolvedValueOnce(makeJsonResponse(makeCandidatePayload()));
    const onComplete = vi.fn();

    const groupPlan = await requestGroupingPlan(
      'my-key',
      'models/gemini-4-hydrogen',
      makePlanInput('group'),
      fetchMock,
      { onComplete },
    );
    await requestGroupingPlan('my-key', 'gemini-4-hydrogen', makePlanInput('split'), fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [url, groupInit] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/models\/gemini-4-hydrogen:generateContent$/);
    expect(String(url)).not.toContain('key=');
    expect((groupInit?.headers as Record<string, string>)['x-goog-api-key']).toBe('my-key');

    const groupBody = JSON.parse(String(groupInit?.body)) as { generationConfig: Record<string, unknown> };
    expect(groupBody.generationConfig.responseMimeType).toBe('application/json');
    expect(groupBody.generationConfig.responseJsonSchema).toEqual(COMPACT_GROUP_PLAN_SCHEMA);
    expect(JSON.stringify(groupBody.generationConfig.responseJsonSchema)).toContain('target');
    expect(JSON.stringify(groupBody.generationConfig.responseJsonSchema)).toContain('tabs');
    expect('temperature' in groupBody.generationConfig).toBe(false);

    const splitBody = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body)) as {
      generationConfig: Record<string, unknown>;
    };
    expect(splitBody.generationConfig.responseJsonSchema).toEqual(GROUPING_PLAN_SCHEMA);

    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'gemini-4-hydrogen',
      thinkingLevel: 'LOW',
    }));
    expect(groupPlan.groups).toEqual([{
      categoryKey: 'productivity',
      title: 'Productivity',
      isStandingBase: true,
      purposeNote: 'Active sprint board',
      tabIndices: [0],
    }]);
  });

  it.each([
    ['gemini-4-helium', 'MINIMAL'],
    ['gemini-helium', 'MINIMAL'],
    ['gemini-4-hydrogen', 'LOW'],
    ['gemini-4-carbon', 'LOW'],
    ['gemini-4-neon', 'LOW'],
    ['gemini-4-other', 'LOW'],
  ] as const)('sends thinkingLevel %s for %s without thinkingBudget', async (modelId, expectedLevel) => {
    expect(getPreferredThinkingLevel(modelId)).toBe(expectedLevel);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(makeJsonResponse(makeCandidatePayload()));

    await requestGroupingPlan('my-key', modelId, makePlanInput(), fetchMock);
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)) as {
      generationConfig: Record<string, unknown>;
    };
    expect(body.generationConfig.thinkingConfig).toEqual({
      thinkingLevel: expectedLevel,
      includeThoughts: false,
    });
    expect('thinkingBudget' in body.generationConfig).toBe(false);
    expect('thinkingBudget' in (body.generationConfig.thinkingConfig as Record<string, unknown>)).toBe(false);
  });

  it('downgrades MINIMAL to LOW on HTTP 400 rejecting MINIMAL (keeping responseJsonSchema)', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: 'thinkingLevel MINIMAL is not supported.' } }, 400))
      .mockResolvedValueOnce(makeJsonResponse(makeCandidatePayload()));
    const onThinkingRetry = vi.fn();
    const onSchemaRetry = vi.fn();
    const onComplete = vi.fn();

    const plan = await requestGroupingPlan('my-key', 'gemini-4-helium', makePlanInput(), fetchMock, {
      onThinkingRetry,
      onSchemaRetry,
      onComplete,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onThinkingRetry).toHaveBeenCalledWith(expect.stringContaining('MINIMAL'), 'LOW');
    expect(onSchemaRetry).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'gemini-4-helium',
      thinkingLevel: 'LOW',
    }));

    const retryBody = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body)) as {
      generationConfig: Record<string, unknown>;
    };
    expect(retryBody.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW', includeThoughts: false });
    expect(retryBody.generationConfig.responseJsonSchema).toEqual(COMPACT_GROUP_PLAN_SCHEMA);
    expect(plan.groups).toHaveLength(1);
  });

  it('recovers on 3rd attempt when first 400 rejects MINIMAL and second 400 rejects schema', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: 'thinkingConfig MINIMAL unsupported' } }, 400))
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: 'responseJsonSchema additionalProperties invalid' } }, 400))
      .mockResolvedValueOnce(makeJsonResponse(makeCandidatePayload()));
    const onThinkingRetry = vi.fn();
    const onSchemaRetry = vi.fn();
    const onComplete = vi.fn();

    const plan = await requestGroupingPlan('my-key', 'gemini-4-helium', makePlanInput(), fetchMock, {
      onThinkingRetry,
      onSchemaRetry,
      onComplete,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onThinkingRetry).toHaveBeenCalledTimes(1);
    expect(onSchemaRetry).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ thinkingLevel: 'LOW' }));

    const thirdBody = JSON.parse(String(fetchMock.mock.calls[2]![1]?.body)) as {
      systemInstruction: { parts: Array<{ text: string }> };
      generationConfig: Record<string, unknown>;
    };
    expect(thirdBody.generationConfig).toEqual({
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: 'LOW', includeThoughts: false },
    });
    expect('responseJsonSchema' in thirdBody.generationConfig).toBe(false);
    expect(thirdBody.systemInstruction.parts[0]?.text).toContain(
      `Return strict JSON matching this JSON Schema:\n${JSON.stringify(COMPACT_GROUP_PLAN_SCHEMA)}`,
    );
    expect(plan.groups).toHaveLength(1);
  });

  it('retries once on gemini-4-hydrogen with LOW + plain JSON when HTTP 400 rejects schema', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        makeJsonResponse({ error: { message: 'Schema field additionalProperties is not supported.' } }, 400),
      )
      .mockResolvedValueOnce(makeJsonResponse(makeCandidatePayload()));
    const onSchemaRetry = vi.fn();

    const plan = await requestGroupingPlan('my-key', 'gemini-4-hydrogen', makePlanInput(), fetchMock, { onSchemaRetry });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onSchemaRetry).toHaveBeenCalledTimes(1);
    const retryBody = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body)) as {
      systemInstruction: { parts: Array<{ text: string }> };
      generationConfig: Record<string, unknown>;
    };
    expect(retryBody.generationConfig).toEqual({
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: 'LOW', includeThoughts: false },
    });
    expect(retryBody.systemInstruction.parts[0]?.text).toContain(
      `Return strict JSON matching this JSON Schema:\n${JSON.stringify(COMPACT_GROUP_PLAN_SCHEMA)}`,
    );
    expect(plan.groups).toHaveLength(1);
  });

  it('surfaces sanitized HTTP 400 detail without key if retry also fails (max 2 attempts on hydrogen)', async () => {
    const secret = 'AIzaSySecretKeyNeverLeak400';
    const longDetail = `Invalid   payload   for key=${secret}   ${'x'.repeat(240)}`;
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: 'Schema unsupported' } }, 400))
      .mockResolvedValueOnce(makeJsonResponse({ error: { message: longDetail } }, 400));

    let caught: unknown;
    try {
      await requestGroupingPlan(secret, 'gemini-4-hydrogen', makePlanInput(), fetchMock);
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

  it('performs zero retries on 401/403/429/500/timeout/network or malformed candidate JSON', async () => {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    const cases: Array<{ setup: () => Promise<Response>; expectedKind: string }> = [
      { setup: () => Promise.resolve(makeJsonResponse({}, 401)), expectedKind: 'unauthorized' },
      { setup: () => Promise.resolve(makeJsonResponse({}, 403)), expectedKind: 'forbidden' },
      { setup: () => Promise.resolve(makeJsonResponse({}, 429)), expectedKind: 'quota' },
      { setup: () => Promise.resolve(makeJsonResponse({}, 500)), expectedKind: 'http' },
      { setup: () => Promise.reject(abortErr), expectedKind: 'timeout' },
      { setup: () => Promise.reject(new TypeError('Failed to fetch')), expectedKind: 'network' },
    ];

    for (const { setup, expectedKind } of cases) {
      const fetchMock = vi.fn<typeof fetch>().mockImplementationOnce(setup);
      await expect(
        requestGroupingPlan('my-key', 'gemini-4-helium', makePlanInput(), fetchMock),
      ).rejects.toMatchObject({ name: 'GeminiError', kind: expectedKind });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }

    const fetchMalformed = vi.fn<typeof fetch>().mockResolvedValueOnce(
      makeJsonResponse(makeCandidatePayload('{not-valid-json')),
    );
    await expect(
      requestGroupingPlan('my-key', 'gemini-4-hydrogen', makePlanInput(), fetchMalformed),
    ).rejects.toMatchObject({ name: 'GeminiError', kind: 'invalid_response' });
    expect(fetchMalformed).toHaveBeenCalledTimes(1);
  });

  it('throws timeout without retrying HTTP 400 once the 25s deadline has elapsed', async () => {
    let now = 1_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const fetchMock = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
      now += 25_000;
      return makeJsonResponse({ error: { message: 'Schema unsupported' } }, 400);
    });
    try {
      await expect(
        requestGroupingPlan('my-key', 'gemini-4-hydrogen', makePlanInput(), fetchMock),
      ).rejects.toMatchObject({ name: 'GeminiError', kind: 'timeout' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

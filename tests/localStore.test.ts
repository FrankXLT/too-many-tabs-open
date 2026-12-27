import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GEMINI_MODEL, STORAGE_KEYS } from '../src/config/constants';
import {
  commitVerifiedModelsIfKeyMatches,
  getModelCache,
  getSecrets,
  saveSecrets,
} from '../src/storage/localStore';

let store: Record<string, unknown>;
let setSpy: ReturnType<typeof vi.fn>;

function createChromeLocalStorageMock() {
  store = {};
  setSpy = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(store, items);
  });
  const get = vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
    if (typeof keys === 'string') {
      return keys in store ? { [keys]: store[keys] } : {};
    }
    if (Array.isArray(keys)) {
      const result: Record<string, unknown> = {};
      for (const key of keys) {
        if (key in store) result[key] = store[key];
      }
      return result;
    }
    if (keys && typeof keys === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, fallback] of Object.entries(keys)) {
        result[key] = key in store ? store[key] : fallback;
      }
      return result;
    }
    return { ...store };
  });
  const remove = vi.fn(async (keys: string | string[]) => {
    const keyList = Array.isArray(keys) ? keys : [keys];
    for (const key of keyList) {
      delete store[key];
    }
  });

  return {
    storage: {
      local: {
        get,
        set: setSpy,
        remove,
      },
    },
  };
}

describe('localStore Gemini 4 migration and model cache', () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', createChromeLocalStorageMock());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    'gemini-3.8-flash',
    'gemini-2.5-flash',
    'gemini-2.0-pro',
    'gemini-1.5-pro',
    'gemini-4-argon',
  ])('getSecrets() auto-migrates %s to gemini-4-hydrogen and preserves geminiApiKey', async (legacyModel) => {
    store[STORAGE_KEYS.local.secrets] = {
      geminiApiKey: 'AIza-test-key',
      geminiModel: legacyModel,
    };

    const secrets = await getSecrets();

    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-4-hydrogen');
    expect(secrets).toEqual({
      geminiApiKey: 'AIza-test-key',
      geminiModel: 'gemini-4-hydrogen',
    });
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(store[STORAGE_KEYS.local.secrets]).toEqual({
      geminiApiKey: 'AIza-test-key',
      geminiModel: 'gemini-4-hydrogen',
    });
  });

  it.each([
    'gemini-4-carbon',
    'gemini-4-helium',
    'gemini-helium',
    'gemini-4-neon',
  ])('getSecrets() leaves valid Gemini 4 model %s untouched without extra writes', async (validModel) => {
    store[STORAGE_KEYS.local.secrets] = {
      geminiApiKey: 'AIza-test-key',
      geminiModel: validModel,
    };

    const secrets = await getSecrets();

    expect(secrets).toEqual({
      geminiApiKey: 'AIza-test-key',
      geminiModel: validModel,
    });
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('getSecrets() leaves absent geminiModel undefined without extra writes', async () => {
    const emptySecrets = await getSecrets();
    expect(emptySecrets).toEqual({});
    expect(emptySecrets.geminiModel).toBeUndefined();

    store[STORAGE_KEYS.local.secrets] = { geminiApiKey: 'AIza-only-key' };
    const keyOnlySecrets = await getSecrets();
    expect(keyOnlySecrets).toEqual({ geminiApiKey: 'AIza-only-key' });
    expect(keyOnlySecrets.geminiModel).toBeUndefined();
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('saveSecrets() normalizes a legacy model to gemini-4-hydrogen', async () => {
    store[STORAGE_KEYS.local.secrets] = { geminiApiKey: 'AIza-existing' };

    const updated = await saveSecrets({ geminiModel: 'gemini-2.5-flash' });

    expect(updated).toEqual({
      geminiApiKey: 'AIza-existing',
      geminiModel: 'gemini-4-hydrogen',
    });
    expect(store[STORAGE_KEYS.local.secrets]).toEqual({
      geminiApiKey: 'AIza-existing',
      geminiModel: 'gemini-4-hydrogen',
    });
  });

  it('getModelCache() strips Gemini 1/2/3 entries and sorts Gemini 4 entries Hydrogen -> Carbon -> Helium -> Neon', async () => {
    store[STORAGE_KEYS.local.modelCache] = {
      verifiedAt: '2026-12-27T00:00:00.000Z',
      models: [
        { id: 'gemini-1.5-pro', displayName: 'Gemini 1.5 Pro', isFastTier: false },
        { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', isFastTier: false },
        { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', isFastTier: true },
        { id: 'gemini-4-helium', displayName: 'Gemini 4 Helium', isFastTier: true },
        { id: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', isFastTier: true },
        { id: 'gemini-4-carbon', displayName: 'Gemini 4 Carbon', isFastTier: true },
        { id: 'gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', isFastTier: true },
      ],
    };

    const cache = await getModelCache();

    expect(cache).not.toBeNull();
    expect(cache?.models.map((model) => model.id)).toEqual([
      'gemini-4-hydrogen',
      'gemini-4-carbon',
      'gemini-4-helium',
      'gemini-4-neon',
    ]);
  });

  it('commitVerifiedModelsIfKeyMatches() migrates a legacy preferred model to the first verified Gemini 4 model', async () => {
    store[STORAGE_KEYS.local.secrets] = {
      geminiApiKey: 'AIza-match',
      geminiModel: 'gemini-2.5-flash',
    };

    const result = await commitVerifiedModelsIfKeyMatches(
      'AIza-match',
      {
        verifiedAt: '2026-12-27T00:00:00.000Z',
        models: [
          { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', isFastTier: true },
          { id: 'gemini-4-helium', displayName: 'Gemini 4 Helium', isFastTier: true },
          { id: 'gemini-4-carbon', displayName: 'Gemini 4 Carbon', isFastTier: true },
        ],
      },
      'gemini-2.5-flash',
    );

    expect(result).toEqual({
      saved: true,
      geminiModel: 'gemini-4-carbon',
    });
    expect(store[STORAGE_KEYS.local.secrets]).toEqual({
      geminiApiKey: 'AIza-match',
      geminiModel: 'gemini-4-carbon',
    });
  });
});

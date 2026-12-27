import type {
  ActiveRunKind, ActiveRunState, ActivityTone, BackgroundResponse, FreedomMode, ModelCache, ScopeMode,
} from '../models/types';
import { GeminiError, redactSecret, verifyAndLoadModels } from '../ai/geminiAdapter';
import { appendActivity, getActiveRun, getActivityLog, setActiveRun } from '../storage/activityLog';
import { isPlainObject } from '../storage/envelope';
import { commitVerifiedModelsIfKeyMatches, getSecrets } from '../storage/localStore';
import { runOrganize, undoLastGrouping } from './groupExecutor';

const STALE_RUN_MS = 150_000;
const IDLE_RUN: ActiveRunState = { running: false, kind: null, startedAt: null };
let inMemoryRunning = false;

async function safeLog(message: string, tone: ActivityTone = 'info'): Promise<void> {
  try { await appendActivity(message, tone); } catch { /* ignore log errors */ }
}

function scrubError(error: unknown, secret?: string): { message: string; kind?: string } {
  const rawMsg = error instanceof Error ? error.message : 'Background operation failed.';
  const message = redactSecret(rawMsg, secret?.trim());
  return error instanceof GeminiError ? { message, kind: error.kind } : { message };
}

function parseScopeMode(value: unknown): ScopeMode | undefined {
  return value === 'organize_ungrouped' || value === 'clean_window' || value === 'clean_all_windows' ? value : undefined;
}

function parseFreedomMode(value: unknown): FreedomMode | undefined {
  return value === 'strict' || value === 'balanced' || value === 'flexible' ? value : undefined;
}

function isStaleRun(state: ActiveRunState): boolean {
  if (!state.startedAt) return true;
  const startedMs = Date.parse(state.startedAt);
  if (!Number.isFinite(startedMs)) return true;
  const now = Date.now();
  return now - startedMs > STALE_RUN_MS || startedMs > now + 5_000;
}

async function readEffectiveActiveRun(): Promise<ActiveRunState> {
  const current = await getActiveRun();
  if (!current.running || inMemoryRunning) return current;
  if (isStaleRun(current)) {
    await setActiveRun(IDLE_RUN);
    return { ...IDLE_RUN };
  }
  return current;
}

async function runWithActiveState<T>(
  kind: ActiveRunKind,
  fn: () => Promise<BackgroundResponse<T>>,
  secretToScrub?: string,
): Promise<BackgroundResponse<T>> {
  if (inMemoryRunning) return { ok: false, error: 'Another operation is already running.' };
  inMemoryRunning = true;
  try {
    if ((await readEffectiveActiveRun()).running) {
      return { ok: false, error: 'Another operation is already running.' };
    }
    await setActiveRun({ running: true, kind, startedAt: new Date().toISOString() });
    try {
      return await fn();
    } catch (error) {
      let secret = secretToScrub?.trim();
      if (!secret) {
        try { secret = (await getSecrets()).geminiApiKey?.trim(); } catch { /* ignore */ }
      }
      const { message, kind: errorKind } = scrubError(error, secret);
      await safeLog(message, 'error');
      return errorKind ? { ok: false, error: message, kind: errorKind } : { ok: false, error: message };
    } finally {
      try { await setActiveRun(IDLE_RUN); } catch { /* ignore cleanup error */ }
    }
  } finally {
    inMemoryRunning = false;
  }
}

async function executeVerifyModels(): Promise<BackgroundResponse<unknown>> {
  const secrets = await getSecrets();
  const apiKey = secrets.geminiApiKey?.trim() ?? '';
  if (!apiKey) {
    return { ok: false, error: 'Enter a Gemini API key first.', kind: 'unauthorized' };
  }
  const preferredModel = secrets.geminiModel?.trim() || undefined;
  await safeLog('Verifying Gemini API key and loading models...');
  try {
    const models = await verifyAndLoadModels(apiKey);
    const cache: ModelCache = { verifiedAt: new Date().toISOString(), models };
    const { saved, geminiModel } = await commitVerifiedModelsIfKeyMatches(apiKey, cache, preferredModel);
    if (!saved) {
      await safeLog('API key changed or was cleared — cancelled saving model list.', 'warning');
      return { ok: false, error: 'Gemini API key changed while verifying.' };
    }
    await safeLog(`Loaded ${models.length} usable Gemini text models (Gemini 4, Hydrogen first).`, 'success');
    return { ok: true, data: { cache, geminiModel, modelsCount: models.length } };
  } catch (error) {
    const { message, kind: errorKind } = scrubError(error, apiKey);
    await safeLog(message, 'error');
    return errorKind ? { ok: false, error: message, kind: errorKind } : { ok: false, error: message };
  }
}

/** Handles validated background control messages and returns a structured response envelope. */
export async function handleBackgroundMessage(raw: unknown): Promise<BackgroundResponse<unknown>> {
  if (!isPlainObject(raw) || typeof raw.type !== 'string') {
    return { ok: false, error: 'Unknown background request.' };
  }
  if (raw.type === 'tmto:getStatus') {
    const [activeRun, activityLog] = await Promise.all([readEffectiveActiveRun(), getActivityLog()]);
    return { ok: true, data: { activeRun, activityLog } };
  }
  if (raw.type === 'tmto:organize') {
    const scopeMode = parseScopeMode(raw.scopeMode);
    const freedomMode = parseFreedomMode(raw.freedomMode);
    return runWithActiveState('organize', async () => {
      const options = {
        ...(scopeMode !== undefined ? { scopeMode } : {}),
        ...(freedomMode !== undefined ? { freedomMode } : {}),
      };
      return { ok: true, data: await runOrganize(options) };
    });
  }
  if (raw.type === 'tmto:undo') {
    return runWithActiveState('undo', async () => ({ ok: true, data: await undoLastGrouping() }));
  }
  if (raw.type === 'tmto:verifyModels') {
    return runWithActiveState('verify_models', () => executeVerifyModels());
  }
  return { ok: false, error: 'Unknown background request.' };
}

/** Registers the Chrome runtime message listener for `tmto:` background commands. */
export function registerBackgroundMessageListener(): void {
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const extOrigin = typeof chrome.runtime.getURL === 'function' ? chrome.runtime.getURL('') : '';
    if (
      !sender
      || sender.id !== chrome.runtime.id
      || sender.tab !== undefined
      || (extOrigin && typeof sender.url === 'string' && !sender.url.startsWith(extOrigin))
    ) {
      return false;
    }
    if (!isPlainObject(message) || typeof message.type !== 'string' || !message.type.startsWith('tmto:')) {
      return false;
    }
    void (async () => {
      try {
        sendResponse(await handleBackgroundMessage(message));
      } catch (error) {
        let secret: string | undefined;
        try { secret = (await getSecrets()).geminiApiKey?.trim(); } catch { /* ignore */ }
        sendResponse({ ok: false, error: scrubError(error, secret).message } satisfies BackgroundResponse);
      }
    })();
    return true;
  });
}

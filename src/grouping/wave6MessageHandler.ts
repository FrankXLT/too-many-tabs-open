import type {
  ActivityTone, BackgroundRequest, BackgroundResponse, TaxonomyEnvelope,
} from '../models/types';
import type { GraduationAction, ScopedRuleKind } from '../models/wave6Types';
import { redactSecret } from '../ai/geminiAdapter';
import { appendActivity } from '../storage/activityLog';
import {
  clearPendingCorrections, getWave6SettingsSnapshot, resolveGraduationAction, setLearnFromDrags,
} from '../storage/correctionTracker';
import { isPlainObject } from '../storage/envelope';
import { getSecrets, getTaxonomy } from '../storage/localStore';
import {
  addCustomChameleonHub, pinScopedRule, removeCustomChameleonHub, removeScopedRule,
} from '../storage/scopedRuleStore';
import { scrubSecretsFromText } from '../utils/urlUtils';
import { invalidReq, parseReqStr } from './messageValidators';

const MAX_HOST_LEN = 253;
const MAX_SCOPE_VALUE_LEN = 128;
const MAX_CATEGORY_KEY_LEN = 80;
const MAX_SIGNATURE_KEY_LEN = 256;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const WHITESPACE_OR_CONTROL_RE = /[\s\x00-\x1f\x7f]/;

const WAVE6_MESSAGE_TYPES = new Set<string>([
  'tmto:getWave6State',
  'tmto:pinScopedRule',
  'tmto:removeScopedRule',
  'tmto:setLearnFromDrags',
  'tmto:clearPendingCorrections',
  'tmto:resolveGraduation',
  'tmto:addCustomChameleonHub',
  'tmto:removeCustomChameleonHub',
]);

/** Dependencies injected into the Wave 6 background message handler. */
export interface Wave6HandlerDeps {
  getTaxonomy?: () => Promise<TaxonomyEnvelope>;
  logStep?: (message: string, tone?: ActivityTone) => Promise<void>;
}

async function safeLog(
  deps: Wave6HandlerDeps | undefined,
  message: string,
  tone: ActivityTone = 'info',
): Promise<void> {
  try {
    if (deps?.logStep) await deps.logStep(message, tone);
    else await appendActivity(message, tone);
  } catch { /* ignore log errors */ }
}

async function scrubMessage(rawMsg: string): Promise<string> {
  let secret: string | undefined;
  try { secret = (await getSecrets()).geminiApiKey?.trim(); } catch { /* ignore secret read errors */ }
  return scrubSecretsFromText(redactSecret(rawMsg, secret));
}

async function failScrubbed(rawMsg: string): Promise<BackgroundResponse<unknown>> {
  return { ok: false, error: await scrubMessage(rawMsg) };
}

async function runSafeOp<T>(
  deps: Wave6HandlerDeps | undefined,
  fn: () => Promise<BackgroundResponse<T>>,
): Promise<BackgroundResponse<T>> {
  try {
    return await fn();
  } catch (error) {
    const rawMsg = error instanceof Error && error.message.trim()
      ? error.message
      : 'Background operation failed.';
    const message = await scrubMessage(rawMsg);
    await safeLog(deps, message, 'error');
    return { ok: false, error: message };
  }
}

function resolveTaxonomy(deps: Wave6HandlerDeps | undefined): Promise<TaxonomyEnvelope> {
  return deps?.getTaxonomy ? deps.getTaxonomy() : getTaxonomy();
}

function parseSafeStr(value: unknown, maxLen: number, allowSpaces: boolean): string | undefined {
  const trimmed = parseReqStr(value);
  if (!trimmed || trimmed.length > maxLen) return undefined;
  const badRe = allowSpaces ? CONTROL_CHAR_RE : WHITESPACE_OR_CONTROL_RE;
  return badRe.test(trimmed) ? undefined : trimmed;
}

function parseScopeKind(value: unknown): ScopedRuleKind | undefined {
  return value === 'p' || value === 'r' || value === 'h' || value === 't' ? value : undefined;
}

function parseGraduationAction(value: unknown): GraduationAction | undefined {
  return value === 'save_scoped' || value === 'save_host' || value === 'dismiss' ? value : undefined;
}

async function handleScopedRuleMessage(
  message: Record<string, unknown>,
  type: 'tmto:pinScopedRule' | 'tmto:removeScopedRule',
  deps?: Wave6HandlerDeps,
): Promise<BackgroundResponse<unknown>> {
  const hubHost = parseSafeStr(message.hubHost, MAX_HOST_LEN, false);
  const scopeKind = parseScopeKind(message.scopeKind);
  const scopeValue = parseSafeStr(message.scopeValue, MAX_SCOPE_VALUE_LEN, true);
  if (type === 'tmto:pinScopedRule') {
    const categoryKey = parseSafeStr(message.categoryKey, MAX_CATEGORY_KEY_LEN, false);
    if (!hubHost || !scopeKind || !scopeValue || !categoryKey) {
      return invalidReq('Invalid pinScopedRule parameters.');
    }
    return runSafeOp(deps, async () => {
      const res = await pinScopedRule(
        hubHost, scopeKind, scopeValue, categoryKey, await resolveTaxonomy(deps),
      );
      if (!res.ok) return failScrubbed(res.error ?? 'Failed to pin scoped rule.');
      await safeLog(deps, await scrubMessage(`Pinned scoped rule ${res.rule?.displayLabel ?? hubHost} → ${categoryKey}.`), 'success');
      return { ok: true, data: res };
    });
  }
  if (!hubHost || !scopeKind || !scopeValue) return invalidReq('Invalid removeScopedRule parameters.');
  return runSafeOp(deps, async () => {
    const removed = await removeScopedRule(hubHost, scopeKind, scopeValue);
    if (removed) await safeLog(deps, await scrubMessage(`Removed scoped rule ${hubHost} (${scopeKind}: ${scopeValue}).`), 'info');
    return { ok: true, data: removed };
  });
}

async function handleCustomHubMessage(
  message: Record<string, unknown>,
  type: 'tmto:addCustomChameleonHub' | 'tmto:removeCustomChameleonHub',
  deps?: Wave6HandlerDeps,
): Promise<BackgroundResponse<unknown>> {
  const isAdd = type === 'tmto:addCustomChameleonHub';
  const hubHost = parseSafeStr(message.hubHost, MAX_HOST_LEN, false);
  if (!hubHost) {
    return invalidReq(isAdd ? 'Invalid addCustomChameleonHub parameters.' : 'Invalid removeCustomChameleonHub parameters.');
  }
  return runSafeOp(deps, async () => {
    const res = isAdd ? await addCustomChameleonHub(hubHost) : await removeCustomChameleonHub(hubHost);
    if (!res.ok) return failScrubbed(res.error ?? 'Failed to update custom multi-topic site.');
    await safeLog(
      deps,
      await scrubMessage(`${isAdd ? 'Added' : 'Removed'} custom multi-topic site ${hubHost.toLowerCase()}.`),
      isAdd ? 'success' : 'info',
    );
    return { ok: true, data: res };
  });
}

async function dispatchWave6Message(
  message: Record<string, unknown>,
  type: string,
  deps?: Wave6HandlerDeps,
): Promise<BackgroundResponse<unknown>> {
  if (type === 'tmto:getWave6State') {
    return runSafeOp(deps, async () => ({
      ok: true,
      data: await getWave6SettingsSnapshot(await resolveTaxonomy(deps)),
    }));
  }
  if (type === 'tmto:pinScopedRule' || type === 'tmto:removeScopedRule') {
    return handleScopedRuleMessage(message, type, deps);
  }
  if (type === 'tmto:setLearnFromDrags') {
    if (typeof message.enabled !== 'boolean') return invalidReq('Invalid setLearnFromDrags parameters.');
    const enabled = message.enabled;
    return runSafeOp(deps, async () => {
      const prefs = await setLearnFromDrags(enabled);
      await safeLog(deps, await scrubMessage(`Drag learning ${enabled ? 'enabled' : 'disabled'}.`), 'info');
      return { ok: true, data: prefs };
    });
  }
  if (type === 'tmto:clearPendingCorrections') {
    return runSafeOp(deps, async () => {
      const cleared = await clearPendingCorrections();
      if (cleared > 0) await safeLog(deps, await scrubMessage(`Cleared ${cleared} pending drag correction(s).`), 'info');
      return { ok: true, data: cleared };
    });
  }
  if (type === 'tmto:resolveGraduation') {
    const signatureKey = parseSafeStr(message.signatureKey, MAX_SIGNATURE_KEY_LEN, true);
    const action = parseGraduationAction(message.action);
    if (!signatureKey || !action) return invalidReq('Invalid resolveGraduation parameters.');
    return runSafeOp(deps, async () => {
      const res = await resolveGraduationAction(signatureKey, action, await resolveTaxonomy(deps));
      if (!res.ok) return failScrubbed(res.error ?? 'Failed to resolve graduation.');
      await safeLog(
        deps,
        await scrubMessage(
          action === 'dismiss' ? 'Dismissed drag rule suggestion.' : `Graduated rule ${res.savedRuleLabel ?? signatureKey}.`,
        ),
        action === 'dismiss' ? 'info' : 'success',
      );
      return { ok: true, data: res };
    });
  }
  return handleCustomHubMessage(
    message,
    type as 'tmto:addCustomChameleonHub' | 'tmto:removeCustomChameleonHub',
    deps,
  );
}

/**
 * Handles Wave 6 scoped-rule, drag-graduation, and custom Chameleon Hub messages,
 * returning `null` synchronously when the request type is not a Wave 6 message.
 */
export function handleWave6Message(
  req: BackgroundRequest | Record<string, unknown>,
  deps?: Wave6HandlerDeps,
): Promise<BackgroundResponse<unknown>> | null {
  if (!isPlainObject(req) || typeof req.type !== 'string' || !WAVE6_MESSAGE_TYPES.has(req.type)) {
    return null;
  }
  return dispatchWave6Message(req, req.type, deps);
}

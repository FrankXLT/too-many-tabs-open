/**
 * Side Panel Wave 6 controller: drag-graduation banner lifecycle & focus
 * restoration, Scoped Rules & Chameleon Hub settings callbacks, and smart
 * Chameleon-aware tab pinning.
 */
import {
  classifyChameleonHub, extractScopedCandidate, formatScopedRuleLabel,
} from '../../src/grouping/chameleonHubs';
import type { BackgroundRequest, BackgroundResponse } from '../../src/models/types';
import type { DomainRulePinResult } from '../../src/models/wave3Types';
import type {
  GraduationAction, GraduationSignature, ScopedRule, Wave6GraduationResult,
} from '../../src/models/wave6Types';
import { renderGraduationBanner } from './graduationBannerView';
import type { PanelData } from './panelState';
import type { ScopedRulesUiCallbacks } from './scopedRulesUi';

/** Host dependencies injected from Side Panel `main.ts` into the Wave 6 controller. */
export interface Wave6Host {
  bannerEl: HTMLElement;
  getActiveView: () => string;
  getLatestData: () => PanelData | null;
  runAction: <T>(req: BackgroundRequest) => Promise<BackgroundResponse<T>>;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'info' | 'warning' | 'error') => void;
}

/** Public API exposed to Side Panel `main.ts` and views for Wave 6 interactions. */
export interface Wave6Controller {
  renderBanner: (data: PanelData | null) => void;
  isBannerOpen: () => boolean;
  dismissBanner: () => Promise<void>;
  callbacks: ScopedRulesUiCallbacks;
  onPinTabSmart: (tab: { url: string; title: string }, categoryKey: string) => Promise<void>;
}

interface PinScopedRulePayload {
  ok: boolean;
  rule?: ScopedRule;
  error?: string;
}

function extractNormalizedHostname(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.replace(/^www\./, '');
    return host || null;
  } catch {
    return null;
  }
}

async function runSettingsMutation<T>(
  host: Wave6Host,
  req: BackgroundRequest,
  formatSuccessToast: (data: T) => string,
): Promise<boolean> {
  const res = await host.runAction<T>(req);
  if (!res.ok) {
    host.onToast(res.error, 'error');
    return false;
  }
  await host.onRefresh();
  host.onToast(formatSuccessToast(res.data), 'info');
  return true;
}

function buildScopedRulesCallbacks(host: Wave6Host): ScopedRulesUiCallbacks {
  return {
    onToggleLearnFromDrags: (enabled) => {
      void runSettingsMutation(host, { type: 'tmto:setLearnFromDrags', enabled }, () =>
        enabled ? 'Drag-learning suggestions enabled' : 'Drag-learning suggestions paused',
      );
    },
    onClearPendingDrags: () => {
      void runSettingsMutation<number>(host, { type: 'tmto:clearPendingCorrections' }, (cleared) =>
        cleared > 0
          ? `Cleared ${cleared} pending drag suggestion${cleared === 1 ? '' : 's'}`
          : 'No pending drag suggestions to clear',
      );
    },
    onPinScopedRule: (hubHost, scopeKind, scopeValue, categoryKey) => {
      void runSettingsMutation<PinScopedRulePayload>(
        host,
        { type: 'tmto:pinScopedRule', hubHost, scopeKind, scopeValue, categoryKey },
        (data) => `Pinned rule: ${data.rule?.displayLabel ?? formatScopedRuleLabel(hubHost, scopeKind, scopeValue)}`,
      );
    },
    onRemoveScopedRule: (hubHost, scopeKind, scopeValue) => {
      void runSettingsMutation<boolean>(
        host,
        { type: 'tmto:removeScopedRule', hubHost, scopeKind, scopeValue },
        () => `Removed rule: ${formatScopedRuleLabel(hubHost, scopeKind, scopeValue)}`,
      );
    },
    onAddCustomHub: (hubHost) => {
      void runSettingsMutation(
        host,
        { type: 'tmto:addCustomChameleonHub', hubHost },
        () => `Added hub: ${hubHost.trim().toLowerCase()}`,
      );
    },
    onRemoveCustomHub: (hubHost) => {
      void runSettingsMutation(
        host,
        { type: 'tmto:removeCustomChameleonHub', hubHost },
        () => `Removed hub: ${hubHost.trim().toLowerCase()}`,
      );
    },
  };
}

async function pinTabSmart(
  host: Wave6Host, tab: { url: string; title: string }, categoryKey: string,
): Promise<void> {
  const customHubs = host.getLatestData()?.wave6?.customChameleonHubs;
  if (classifyChameleonHub(tab.url, customHubs)) {
    const candidate = extractScopedCandidate(tab.url, tab.title, customHubs);
    if (!candidate) {
      host.onToast('Open Settings → Domain Rules to choose a scope for this hub.', 'info');
      return;
    }
    await runSettingsMutation<PinScopedRulePayload>(
      host,
      {
        type: 'tmto:pinScopedRule', hubHost: candidate.hubHost,
        scopeKind: candidate.scopeKind, scopeValue: candidate.scopeValue, categoryKey,
      },
      (data) => `Pinned rule: ${data.rule?.displayLabel ?? candidate.displayLabel}`,
    );
    return;
  }
  const hostname = extractNormalizedHostname(tab.url);
  if (!hostname) {
    host.onToast('Only http/https domains can be pinned.', 'warning');
    return;
  }
  const res = await host.runAction<DomainRulePinResult>({
    type: 'tmto:pinDomainRule', domain: hostname, categoryKey,
  });
  if (!res.ok) {
    host.onToast(res.error, 'error');
    return;
  }
  if (!res.data.ok) {
    host.onToast(res.data.error, 'error');
    return;
  }
  await host.onRefresh();
  host.onToast(`Pinned rule: ${res.data.rule?.domain ?? hostname}`, 'info');
}

/** Creates the Side Panel Wave 6 controller for graduation prompts, scoped rules, and smart pinning. */
export function createWave6Controller(host: Wave6Host): Wave6Controller {
  let activeSigKey: string | null = null;
  let restoreFocusEl: HTMLElement | null = null;
  let resolvingKey: string | null = null;

  const hideBanner = (restoreFocus: boolean): void => {
    const focusTarget = restoreFocus && host.bannerEl.contains(document.activeElement) ? restoreFocusEl : null;
    activeSigKey = null;
    restoreFocusEl = null;
    renderGraduationBanner(host.bannerEl, null, { onResolve });
    if (focusTarget?.isConnected) focusTarget.focus();
  };

  async function resolveGraduation(
    signatureKey: string, action: GraduationAction, restoreOnEscape: boolean,
  ): Promise<void> {
    if (resolvingKey === signatureKey) return;
    resolvingKey = signatureKey;
    const pendingPattern = host.getLatestData()?.wave6?.pendingGraduation?.displayPattern;
    let res: BackgroundResponse<Wave6GraduationResult>;
    try {
      res = await host.runAction<Wave6GraduationResult>({ type: 'tmto:resolveGraduation', signatureKey, action });
    } finally {
      resolvingKey = null;
    }
    if (!res.ok) {
      host.onToast(res.error, 'error');
      return;
    }
    if (res.data && res.data.ok === false) {
      host.onToast(res.data.error ?? 'Failed to resolve rule suggestion.', 'error');
      return;
    }
    hideBanner(restoreOnEscape);
    const toastMsg = action === 'dismiss'
      ? 'Suggestion dismissed'
      : `Saved rule: ${res.data?.savedRuleLabel || pendingPattern || signatureKey}`;
    host.onToast(toastMsg, 'info');
    await host.onRefresh();
  }

  function onResolve(signatureKey: string, action: GraduationAction): void {
    void resolveGraduation(signatureKey, action, false);
  }

  const renderBanner = (data: PanelData | null): void => {
    const pending: GraduationSignature | null = host.getActiveView() === 'tabs'
      ? (data?.wave6?.pendingGraduation ?? null)
      : null;
    if (!pending) {
      activeSigKey = null;
      restoreFocusEl = null;
      renderGraduationBanner(host.bannerEl, null, { onResolve });
      return;
    }
    if (activeSigKey === null) {
      const active = document.activeElement;
      restoreFocusEl = active instanceof HTMLElement && !host.bannerEl.contains(active) ? active : null;
    }
    activeSigKey = pending.signatureKey;
    renderGraduationBanner(host.bannerEl, pending, { onResolve });
  };

  const dismissBanner = async (): Promise<void> => {
    if (!activeSigKey) return;
    const focusInsideBanner = host.bannerEl.contains(document.activeElement);
    await resolveGraduation(activeSigKey, 'dismiss', focusInsideBanner);
  };

  return {
    renderBanner,
    isBannerOpen: () => activeSigKey !== null && !host.bannerEl.hidden,
    dismissBanner,
    callbacks: buildScopedRulesCallbacks(host),
    onPinTabSmart: (tab, categoryKey) => pinTabSmart(host, tab, categoryKey),
  };
}

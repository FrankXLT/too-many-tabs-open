/**
 * Pure DOM controller for Settings -> AI Engine (4-mode selector, Built-in AI download status,
 * and Gemini API card visibility + helper copy).
 */
import type { AiEngineMode, BuiltInAiStatusSnapshot } from '../../src/models/wave8Types';
import { createEl } from './panelState';

/** Callbacks invoked by the AI Engine Settings section. */
export interface SettingsAiEngineCallbacks {
  onModeChange: (mode: AiEngineMode) => void | Promise<void>;
  onDownload: () => void;
  onCancelDownload: () => void;
  onHideApiKey: () => void;
}

/** Public controller API for updating and disposing the AI Engine Settings section. */
export interface SettingsAiEngineController {
  render(mode: AiEngineMode, snapshot: BuiltInAiStatusSnapshot): void;
  dispose(): void;
}

interface AiEngineOptionSpec {
  value: AiEngineMode;
  title: string;
  desc: string;
}

interface StatusViewModel {
  text: string;
  showDownload: boolean;
  showCancel: boolean;
}

interface GeminiVisibilityModel {
  sectionHidden: boolean;
  helperHidden: boolean;
  helperText: string;
  shouldHideKey: boolean;
}

const AI_ENGINE_OPTIONS: readonly AiEngineOptionSpec[] = [
  { value: 'auto', title: 'Auto', desc: 'Offline Chrome AI first; Gemini key for > 40 items or failover' },
  { value: 'builtin', title: 'Built-in Chrome AI (Offline)', desc: 'Local Gemini Nano only; never calls the cloud' },
  { value: 'cloud', title: 'Gemini API Key (Cloud)', desc: 'Prefer Gemini 4; falls back to Built-in AI, then local rules' },
  { value: 'off', title: 'Off (Local Rules Only)', desc: 'Instant local rules and heuristics only' },
];

const AUTO_HELPER_COPY = 'Optional for > 40 items or devices without Built-in AI.';

function describeStatus(snapshot: BuiltInAiStatusSnapshot): StatusViewModel {
  if (snapshot.availability === 'downloading' || (snapshot.downloading && snapshot.availability !== 'available')) {
    const pct = snapshot.progressPct === null || !Number.isFinite(snapshot.progressPct)
      ? null
      : Math.max(0, Math.min(100, Math.round(snapshot.progressPct)));
    return {
      text: pct === null ? 'Downloading local model…' : `Downloading local model · ${pct}%`,
      showDownload: false,
      showCancel: true,
    };
  }
  if (snapshot.availability === 'available') {
    return { text: 'Ready offline (Gemini Nano · no API key needed)', showDownload: false, showCancel: false };
  }
  if (snapshot.availability === 'downloadable') {
    return { text: 'Ready to download for offline use', showDownload: true, showCancel: false };
  }
  return { text: 'Not supported on this device — using local rules', showDownload: false, showCancel: false };
}

function describeGeminiVisibility(mode: AiEngineMode): GeminiVisibilityModel {
  if (mode === 'auto') {
    return { sectionHidden: false, helperHidden: false, helperText: AUTO_HELPER_COPY, shouldHideKey: false };
  }
  if (mode === 'cloud') {
    return { sectionHidden: false, helperHidden: true, helperText: '', shouldHideKey: false };
  }
  return { sectionHidden: true, helperHidden: true, helperText: '', shouldHideKey: true };
}

function buildOptionRow(spec: AiEngineOptionSpec): { label: HTMLLabelElement; input: HTMLInputElement } {
  const label = createEl('label', 'ai-engine-option');
  const input = document.createElement('input');
  input.type = 'radio';
  input.className = 'ai-engine-radio';
  input.name = 'tmto-ai-engine';
  input.value = spec.value;
  const body = createEl('span', 'ai-engine-option-body');
  body.append(
    createEl('span', 'ai-engine-option-title', spec.title),
    createEl('span', 'ai-engine-option-desc', spec.desc),
  );
  label.append(input, body);
  return { label, input };
}

function setTextIfChanged(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function setHiddenIfChanged(el: HTMLElement, hidden: boolean): void {
  if (el.hidden !== hidden) el.hidden = hidden;
}

/** Creates the CR2023 AI Engine Settings controller mounted in `elements.container`. */
export function createSettingsAiEngineController(
  elements: { container: HTMLElement; geminiSection: HTMLElement; geminiHelperCopy: HTMLElement },
  callbacks: SettingsAiEngineCallbacks,
): SettingsAiEngineController {
  const ac = new AbortController();
  let disposed = false;
  let lastRenderedMode: AiEngineMode | null = null;

  elements.container.textContent = '';

  const fieldset = createEl('fieldset', 'ai-engine-fieldset');
  const legend = createEl('legend', 'section-title ai-engine-legend', 'AI Engine');
  legend.id = 'heading-ai-engine';
  const optionsWrap = createEl('div', 'ai-engine-options');
  const radios = new Map<AiEngineMode, HTMLInputElement>();

  for (const spec of AI_ENGINE_OPTIONS) {
    const { label, input } = buildOptionRow(spec);
    radios.set(spec.value, input);
    optionsWrap.appendChild(label);
  }

  const statusRow = createEl('div', 'ai-engine-status-row');
  statusRow.setAttribute('role', 'status');
  statusRow.setAttribute('aria-live', 'polite');
  const statusTextEl = createEl('span', 'ai-engine-status-text');
  const actionsWrap = createEl('div', 'ai-engine-actions');
  const downloadBtn = createEl('button', 'btn-pill btn-pill-sm', 'Download Local AI');
  downloadBtn.type = 'button';
  downloadBtn.hidden = true;
  const cancelBtn = createEl('button', 'btn-text', 'Cancel');
  cancelBtn.type = 'button';
  cancelBtn.hidden = true;
  actionsWrap.hidden = true;
  actionsWrap.append(downloadBtn, cancelBtn);
  statusRow.append(statusTextEl, actionsWrap);

  fieldset.append(legend, optionsWrap);
  elements.container.append(fieldset, statusRow);

  function syncModeUi(mode: AiEngineMode): void {
    for (const [optMode, input] of radios) {
      const checked = optMode === mode;
      if (input.checked !== checked) input.checked = checked;
    }
    const vis = describeGeminiVisibility(mode);
    const wasSectionHidden = elements.geminiSection.hidden;
    setHiddenIfChanged(elements.geminiSection, vis.sectionHidden);
    setHiddenIfChanged(elements.geminiHelperCopy, vis.helperHidden);
    setTextIfChanged(elements.geminiHelperCopy, vis.helperText);
    if (vis.shouldHideKey && (lastRenderedMode !== mode || !wasSectionHidden)) {
      callbacks.onHideApiKey();
    }
    lastRenderedMode = mode;
  }

  function syncStatusUi(snapshot: BuiltInAiStatusSnapshot): void {
    const status = describeStatus(snapshot);
    setTextIfChanged(statusTextEl, status.text);
    setHiddenIfChanged(downloadBtn, !status.showDownload);
    setHiddenIfChanged(cancelBtn, !status.showCancel);
    setHiddenIfChanged(actionsWrap, !status.showDownload && !status.showCancel);
  }

  for (const [optMode, input] of radios) {
    input.addEventListener('change', () => {
      if (disposed || !input.checked) return;
      const prevMode = lastRenderedMode;
      syncModeUi(optMode);
      void Promise.resolve(callbacks.onModeChange(optMode)).catch((err) => {
        console.warn('[TMTO] Failed to persist AI engine mode change:', err);
        if (!disposed && prevMode !== null && lastRenderedMode === optMode) syncModeUi(prevMode);
      });
    }, { signal: ac.signal });
  }
  downloadBtn.addEventListener('click', () => { if (!disposed) callbacks.onDownload(); }, { signal: ac.signal });
  cancelBtn.addEventListener('click', () => { if (!disposed) callbacks.onCancelDownload(); }, { signal: ac.signal });

  return {
    render(mode: AiEngineMode, snapshot: BuiltInAiStatusSnapshot): void {
      if (disposed) return;
      syncModeUi(mode);
      syncStatusUi(snapshot);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      ac.abort();
    },
  };
}

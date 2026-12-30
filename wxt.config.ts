import { defineConfig } from 'wxt';

/**
 * Wave 7 (v0.7.0) Manifest V3 configuration — Left Side Panel Tab & Intent Manager.
 * Builds on learned/pinned domain rules, combined one-pass intent grouping,
 * window fingerprint rehydration, and Multi-Topic Site scoped rules with
 * personalized taxonomy, Multi-Topic Sites, category scopes, adaptive min-3
 * hierarchy, category split guardrail, and a zero-creep onboarding tuner
 * (optional `history` requested only on opt-in and revoked immediately in
 * `finally`; Wave 8 reserved for Chrome Built-in AI), while keeping zero
 * `<all_urls>` host warnings and zero Google Cloud OAuth.
 */
export default defineConfig({
  manifest: {
    name: 'TMTO - Tab Manager',
    short_name: 'TMTO',
    description:
      'Calm Left Side Panel tab & intent manager with a virtual two-level tree, learned domain rules, window rehydration, and optional Gemini 4 grouping.',
    version: '0.7.0',
    permissions: ['tabs', 'tabGroups', 'storage', 'sidePanel', 'bookmarks', 'alarms', 'favicon'],
    optional_permissions: ['history'],
    host_permissions: ['https://generativelanguage.googleapis.com/*'],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'TMTO - Tab Manager',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    },
    side_panel: {
      default_path: 'sidepanel.html',
    },
    commands: {
      _execute_action: {
        suggested_key: {
          default: 'Alt+Shift+G',
          mac: 'Alt+Shift+G',
        },
        description: 'Toggle the TMTO Side Panel',
      },
    },
  },
});

import { defineConfig } from 'wxt';

/**
 * v0.8.0 Manifest V3 configuration — Left Side Panel Tab & Intent Manager.
 * Combines learned/pinned domain rules, one-pass intent grouping, window
 * fingerprint rehydration, Multi-Topic Site scoped rules, and active offline
 * Chrome Built-in AI (LanguageModel) in Side Panel alongside optional Gemini 4
 * cloud grouping, while keeping zero `<all_urls>` host warnings and zero OAuth.
 */
export default defineConfig({
  manifest: {
    name: 'TMTO - Tab Manager',
    short_name: 'TMTO',
    description:
      'Calm Left Side Panel tab & intent manager with virtual two-level tree, learned rules, offline Chrome Built-in AI, and optional Gemini 4 grouping.',
    version: '0.8.0',
    permissions: ['tabs', 'tabGroups', 'storage', 'sidePanel', 'bookmarks', 'alarms', 'favicon'],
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

import { defineConfig } from 'wxt';

/**
 * Wave 6 Manifest V3 configuration — Left Side Panel Tab & Intent Manager.
 * Builds on learned/pinned domain rules, combined one-pass intent grouping,
 * window fingerprint rehydration, and on-demand Mobile Group strip export with
 * Chameleon Hub scoped rules, entity-token matching, and search-epoch provenance
 * while keeping zero `<all_urls>` host warnings and zero Google Cloud OAuth.
 */
export default defineConfig({
  manifest: {
    name: 'TMTO - Tab Manager',
    short_name: 'TMTO',
    description:
      'Calm Left Side Panel tab & intent manager with a virtual two-level tree, learned domain rules, window rehydration, and optional Gemini 4 grouping.',
    version: '0.6.0',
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

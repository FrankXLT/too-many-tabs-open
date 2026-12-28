import { defineConfig } from 'wxt';

/**
 * Wave 2 Manifest V3 configuration — Left Side Panel Tab & Intent Manager.
 * Adds `sidePanel`, `bookmarks`, and `alarms` (zero `<all_urls>` host warning,
 * zero Google Cloud OAuth). Retains `tabGroups` strictly for the one-click
 * `Ungroup Native Strip` migration helper.
 */
export default defineConfig({
  manifest: {
    name: 'Too Many Tabs Open (TMTO)',
    short_name: 'TMTO',
    description:
      'Calm Left Side Panel tab & intent manager with a virtual two-level tree, Bookmark bundles, per-device sync, and optional Gemini 4 grouping.',
    version: '0.2.0',
    permissions: ['tabs', 'tabGroups', 'storage', 'sidePanel', 'bookmarks', 'alarms', 'favicon'],
    host_permissions: ['https://generativelanguage.googleapis.com/*'],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'Too Many Tabs Open',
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

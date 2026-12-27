import { defineConfig } from 'wxt';

/**
 * Wave 1 Manifest V3 configuration (WF-05 minimal permissions only).
 * Later waves add bookmarks/identity/oauth2 (W2), sidePanel/contextMenus/commands (W3),
 * and optional_host_permissions for dwell previews (W4).
 */
export default defineConfig({
  manifest: {
    name: 'Too Many Tabs Open (TMTO)',
    short_name: 'TMTO',
    description:
      'Calm, on-demand native Chrome tab group organizer using local rules and an optional Gemini API key.',
    version: '0.1.0',
    permissions: ['tabs', 'tabGroups', 'storage', 'activeTab'],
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
  },
});

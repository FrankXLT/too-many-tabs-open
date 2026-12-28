import { ALARM_NAMES, STORAGE_KEYS } from '../src/config/constants';
import { registerBackgroundMessageListener } from '../src/grouping/backgroundRunner';
import { sortWindowTabsContiguously } from '../src/grouping/undoReopen';
import {
  acquireMutationLock, ensureDeviceInfo, getTaxonomy, releaseMutationLock,
} from '../src/storage/localStore';
import { flushDeviceSnapshot, pullTaxonomyFromCloud, scheduleDeviceSync } from '../src/storage/syncStore';
import { getVirtualTree, recordOpenerInheritance, removeTabFromTree } from '../src/storage/virtualTreeStore';

function ensureSidePanelBehavior(): void {
  chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
}

async function bootstrapDefaults(): Promise<void> {
  try {
    await ensureDeviceInfo();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.local.taxonomy);
    if (stored[STORAGE_KEYS.local.taxonomy] === undefined) {
      await chrome.storage.local.set({ [STORAGE_KEYS.local.taxonomy]: await getTaxonomy() });
    }
    await pullTaxonomyFromCloud().catch(() => undefined);
  } catch (err: unknown) {
    console.warn('[TMTO] background init failed:', err);
  }
}

async function handleTabCreated(tab: chrome.tabs.Tab): Promise<void> {
  try {
    const inherited = await recordOpenerInheritance(tab);
    if (inherited && !tab.pinned) {
      const lockToken = await acquireMutationLock();
      if (lockToken) {
        try {
          const [taxonomy, tree] = await Promise.all([getTaxonomy(), getVirtualTree()]);
          await sortWindowTabsContiguously(
            tab.windowId,
            tree,
            taxonomy.categories.map((c) => c.categoryKey),
          );
        } finally {
          await releaseMutationLock(lockToken);
        }
      }
    }
    await scheduleDeviceSync();
  } catch { /* ignore transient tab creation errors */ }
}

export default defineBackground(() => {
  ensureSidePanelBehavior();
  registerBackgroundMessageListener();

  chrome.runtime.onInstalled.addListener(() => {
    ensureSidePanelBehavior();
    void bootstrapDefaults();
  });

  chrome.runtime.onStartup.addListener(() => {
    ensureSidePanelBehavior();
    void bootstrapDefaults();
  });

  chrome.tabs.onCreated.addListener((tab) => {
    void handleTabCreated(tab);
  });

  chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
    void removeTabFromTree(tabId, removeInfo.windowId)
      .then(() => scheduleDeviceSync())
      .catch(() => undefined);
  });

  chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
    if (changeInfo.url || changeInfo.title || changeInfo.status === 'complete') {
      void scheduleDeviceSync().catch(() => undefined);
    }
  });

  chrome.alarms?.onAlarm.addListener((alarm) => {
    if (alarm.name !== ALARM_NAMES.syncFlush) return;
    void Promise.all([chrome.tabs.query({}), getVirtualTree()])
      .then(([allTabs, tree]) => flushDeviceSnapshot(allTabs, tree))
      .catch(() => undefined);
  });
});

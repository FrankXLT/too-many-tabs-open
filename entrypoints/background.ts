import { ALARM_NAMES, STORAGE_KEYS } from '../src/config/constants';
import { registerBackgroundMessageListener } from '../src/grouping/backgroundRunner';
import { reconcileMobileGroups } from '../src/grouping/mobileGroupBridge';
import { maybeAutoRoutePinnedTab } from '../src/grouping/organizePipeline';
import { sortWindowTabsContiguously } from '../src/grouping/undoReopen';
import { pullDomainRulesFromCloud, syncDomainRulesToCloud } from '../src/storage/domainRuleStore';
import {
  acquireMutationLock, ensureDeviceInfo, getTaxonomy, releaseMutationLock,
} from '../src/storage/localStore';
import { flushDeviceSnapshot, pullTaxonomyFromCloud, scheduleDeviceSync } from '../src/storage/syncStore';
import { getVirtualTree, recordOpenerInheritance, removeTabFromTree } from '../src/storage/virtualTreeStore';
import {
  recordWindowClosed, scheduleWindowFingerprintSave, tryRehydrateWindow,
} from '../src/storage/windowPersistence';

const HTTP_URL_RE = /^https?:\/\//i;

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
    await pullDomainRulesFromCloud().catch(() => undefined);
    if (typeof chrome.windows?.getAll === 'function') {
      const windows = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
      for (const win of windows) {
        if (typeof win.id === 'number' && win.id > 0 && (win.type === undefined || win.type === 'normal')) {
          await tryRehydrateWindow(win.id).catch(() => undefined);
        }
      }
    }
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
    const rawUrl = tab.url || tab.pendingUrl || '';
    if (HTTP_URL_RE.test(rawUrl)) {
      await maybeAutoRoutePinnedTab(tab).catch(() => false);
    }
    scheduleWindowFingerprintSave(tab.windowId);
    await scheduleDeviceSync();
  } catch { /* ignore transient tab creation errors */ }
}

async function handleTabUpdated(tab: chrome.tabs.Tab, urlChanged: boolean): Promise<void> {
  try {
    await tryRehydrateWindow(tab.windowId).catch(() => undefined);
    await maybeAutoRoutePinnedTab(tab, { urlChanged }).catch(() => false);
    scheduleWindowFingerprintSave(tab.windowId);
    await scheduleDeviceSync();
  } catch { /* ignore transient tab update errors */ }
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

  chrome.windows?.onCreated?.addListener((win) => {
    if (typeof win.id === 'number' && win.id > 0 && (win.type === undefined || win.type === 'normal')) {
      void tryRehydrateWindow(win.id).catch(() => undefined);
    }
  });

  chrome.windows?.onRemoved?.addListener((windowId) => {
    if (windowId > 0) void recordWindowClosed(windowId).catch(() => undefined);
  });

  chrome.tabs.onCreated.addListener((tab) => {
    void handleTabCreated(tab);
  });

  chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
    void removeTabFromTree(tabId, removeInfo.windowId)
      .then(() => {
        if (!removeInfo.isWindowClosing) scheduleWindowFingerprintSave(removeInfo.windowId);
        return scheduleDeviceSync();
      })
      .catch(() => undefined);
  });

  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (changeInfo.url || changeInfo.status === 'complete') {
      void handleTabUpdated(tab, Boolean(changeInfo.url));
    } else if (changeInfo.title) {
      scheduleWindowFingerprintSave(tab.windowId);
      void scheduleDeviceSync().catch(() => undefined);
    }
  });

  chrome.tabGroups?.onRemoved?.addListener((group) => {
    if (typeof group?.windowId !== 'number' || group.windowId <= 0) return;
    void chrome.tabGroups.query({ windowId: group.windowId })
      .then((liveGroups) => reconcileMobileGroups(group.windowId, liveGroups))
      .catch(() => undefined);
  });

  chrome.alarms?.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_NAMES.syncFlush) {
      void Promise.all([chrome.tabs.query({}), getVirtualTree()])
        .then(([allTabs, tree]) => flushDeviceSnapshot(allTabs, tree))
        .catch(() => undefined);
    } else if (alarm.name === ALARM_NAMES.rulesSyncFlush) {
      void syncDomainRulesToCloud().catch(() => undefined);
    }
  });
});

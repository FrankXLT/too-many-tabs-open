import { ALARM_NAMES, STORAGE_KEYS } from '../src/config/constants';
import { registerBackgroundMessageListener } from '../src/grouping/backgroundRunner';
import { reconcileMobileGroups } from '../src/grouping/mobileGroupBridge';
import { maybeAutoRoutePinnedTab } from '../src/grouping/organizePipeline';
import { sortWindowTabsContiguously } from '../src/grouping/undoReopen';
import { pullDomainRulesFromCloud, syncDomainRulesToCloud } from '../src/storage/domainRuleStore';
import { pullFolderColorsFromCloud } from '../src/storage/folderColorStore';
import {
  acquireMutationLock, ensureDeviceInfo, getTaxonomy, releaseMutationLock,
} from '../src/storage/localStore';
import {
  onTabActivatedProvenance, onTabCreatedProvenance, onTabRemovedProvenance,
  onTabUpdatedProvenance, onWindowFocusChangedProvenance,
} from '../src/storage/provenanceTracker';
import { flushDeviceSnapshot, pullTaxonomyFromCloud, scheduleDeviceSync } from '../src/storage/syncStore';
import { getVirtualTree, recordOpenerInheritance, removeTabFromTree } from '../src/storage/virtualTreeStore';
import { ensureWave7SessionId } from '../src/storage/wave7Store';
import {
  recordWindowClosed, scheduleWindowFingerprintSave, tryRehydrateWindow,
} from '../src/storage/windowPersistence';

const HTTP_URL_RE = /^https?:\/\//i;

function runSafe(fn: () => Promise<unknown>): void {
  void (async () => {
    try {
      await fn();
    } catch { /* ignore transient service-worker listener errors */ }
  })();
}

function ensureSidePanelBehavior(): void {
  chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
}

async function bootstrapDefaults(): Promise<void> {
  try {
    await ensureDeviceInfo();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.local.taxonomy);
    const taxonomy = await getTaxonomy().catch(() => undefined);
    if (stored[STORAGE_KEYS.local.taxonomy] === undefined && taxonomy) {
      await chrome.storage.local.set({ [STORAGE_KEYS.local.taxonomy]: taxonomy });
    }
    await ensureWave7SessionId().catch(() => undefined);
    await pullTaxonomyFromCloud().catch(() => undefined);
    await pullDomainRulesFromCloud().catch(() => undefined);
    await pullFolderColorsFromCloud().catch(() => undefined);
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
    let blockOpenerInheritance = false;
    try {
      const openerTab = typeof tab.openerTabId === 'number'
        ? await chrome.tabs.get(tab.openerTabId).catch(() => null)
        : null;
      ({ blockOpenerInheritance } = await onTabCreatedProvenance(tab, openerTab));
    } catch { /* ignore transient provenance errors */ }
    const inherited = blockOpenerInheritance ? false : await recordOpenerInheritance(tab);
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

async function handleTabActivated(activeInfo: { tabId: number; windowId: number }): Promise<void> {
  try {
    let tab: chrome.tabs.Tab | null = null;
    try {
      tab = await chrome.tabs.get(activeInfo.tabId);
    } catch {
      tab = null;
    }
    await onTabActivatedProvenance(activeInfo, tab);
  } catch { /* ignore transient tab activation errors */ }
}

async function handleTabUpdated(
  tabId: number,
  changeInfo: { url?: string; title?: string; status?: string },
  tab: chrome.tabs.Tab,
): Promise<void> {
  try {
    await onTabUpdatedProvenance(tabId, changeInfo, tab).catch(() => undefined);
    if (changeInfo.url || changeInfo.status === 'complete') {
      await tryRehydrateWindow(tab.windowId).catch(() => undefined);
      await maybeAutoRoutePinnedTab(tab, { urlChanged: Boolean(changeInfo.url) }).catch(() => false);
    }
    scheduleWindowFingerprintSave(tab.windowId);
    await scheduleDeviceSync();
  } catch { /* ignore transient tab update errors */ }
}

async function handleTabRemoved(
  tabId: number,
  removeInfo: { windowId: number; isWindowClosing: boolean },
): Promise<void> {
  try {
    await Promise.all([
      removeTabFromTree(tabId, removeInfo.windowId).catch(() => undefined),
      onTabRemovedProvenance(tabId, removeInfo.windowId).catch(() => undefined),
    ]);
    if (!removeInfo.isWindowClosing) scheduleWindowFingerprintSave(removeInfo.windowId);
    await scheduleDeviceSync();
  } catch { /* ignore transient tab removal errors */ }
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
      const winId = win.id;
      runSafe(() => tryRehydrateWindow(winId));
    }
  });

  chrome.windows?.onRemoved?.addListener((windowId) => {
    if (windowId > 0) runSafe(() => recordWindowClosed(windowId));
  });

  chrome.windows?.onFocusChanged?.addListener((windowId) => {
    runSafe(() => onWindowFocusChangedProvenance(windowId));
  });

  chrome.tabs.onCreated.addListener((tab) => {
    void handleTabCreated(tab);
  });

  chrome.tabs.onActivated?.addListener((activeInfo) => {
    void handleTabActivated(activeInfo);
  });

  chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
    void handleTabRemoved(tabId, removeInfo);
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url || changeInfo.title || changeInfo.status === 'complete') {
      void handleTabUpdated(tabId, changeInfo, tab);
    }
  });

  chrome.tabGroups?.onRemoved?.addListener((group) => {
    if (typeof group?.windowId !== 'number' || group.windowId <= 0) return;
    const windowId = group.windowId;
    runSafe(async () => {
      const lockToken = await acquireMutationLock();
      if (!lockToken) return;
      try {
        const [liveGroups, liveTabs] = await Promise.all([
          chrome.tabGroups.query({ windowId }),
          chrome.tabs.query({ windowId }),
        ]);
        await reconcileMobileGroups(windowId, liveGroups, liveTabs);
      } finally {
        await releaseMutationLock(lockToken);
      }
    });
  });

  chrome.alarms?.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_NAMES.syncFlush) {
      runSafe(async () => {
        const [allTabs, tree] = await Promise.all([chrome.tabs.query({}), getVirtualTree()]);
        await flushDeviceSnapshot(allTabs, tree);
      });
    } else if (alarm.name === ALARM_NAMES.rulesSyncFlush) {
      runSafe(() => syncDomainRulesToCloud());
    }
  });
});

import { STORAGE_KEYS } from '../src/config/constants';
import { registerBackgroundMessageListener } from '../src/grouping/backgroundRunner';
import { ensureDeviceInfo, getTaxonomy } from '../src/storage/localStore';

async function bootstrapDefaults(): Promise<void> {
  try {
    await ensureDeviceInfo();
    const stored = await chrome.storage.local.get(STORAGE_KEYS.local.taxonomy);
    if (stored[STORAGE_KEYS.local.taxonomy] === undefined) {
      const initialTaxonomy = await getTaxonomy();
      await chrome.storage.local.set({ [STORAGE_KEYS.local.taxonomy]: initialTaxonomy });
    }
  } catch (err: unknown) {
    console.warn('[TMTO] background init failed:', err);
  }
}

export default defineBackground(() => {
  registerBackgroundMessageListener();
  chrome.runtime.onInstalled.addListener(() => {
    void bootstrapDefaults();
  });
});

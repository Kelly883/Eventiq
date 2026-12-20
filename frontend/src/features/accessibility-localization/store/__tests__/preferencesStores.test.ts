import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPatch = vi.fn();
vi.mock('../../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
  },
  showToast: vi.fn(),
}));

import {
  useAccessibilityPreferencesStore,
  useLocalizationPreferencesStore,
  useDeviceSyncStore,
} from '../preferencesStores';

describe('step 241 preferences stores', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPatch.mockReset();
    localStorage.clear();
    useAccessibilityPreferencesStore.getState().resetStore();
    useLocalizationPreferencesStore.getState().resetStore();
    useDeviceSyncStore.getState().resetStore();
  });

  it('accessibility: load applies, preview is dirty+uncached, save persists', async () => {
    apiGet.mockResolvedValue({ data: { fontSize: 18, highContrast: true } });
    await useAccessibilityPreferencesStore.getState().loadAccessibilityPreferences();
    let state = useAccessibilityPreferencesStore.getState();
    expect(state.loaded).toBe(true);
    expect(state.preferences.fontSize).toBe(18);
    expect(document.documentElement.style.fontSize).toBe('18px');
    expect(localStorage.getItem('eventiq-accessibility-preferences')).toContain('"fontSize":18');

    state.updateAccessibilitySetting('fontSize', 22);
    state = useAccessibilityPreferencesStore.getState();
    expect(state.isDirty).toBe(true);
    expect(document.documentElement.style.fontSize).toBe('22px');
    // Preview must not overwrite the boot cache.
    expect(localStorage.getItem('eventiq-accessibility-preferences')).toContain('"fontSize":18');

    apiPatch.mockResolvedValue({ data: {} });
    await state.saveAccessibilityPreferences();
    expect(apiPatch).toHaveBeenCalledWith(
      '/users/me/accessibility-preferences/update',
      expect.objectContaining({ fontSize: 22, highContrast: true }),
    );
    state = useAccessibilityPreferencesStore.getState();
    expect(state.isDirty).toBe(false);
    expect(state.savedPreferences.fontSize).toBe(22);
    expect(localStorage.getItem('eventiq-accessibility-preferences')).toContain('"fontSize":22');
  });

  it('accessibility: load failure blocks save; discard/revert restore saved', async () => {
    apiGet.mockRejectedValue(new Error('boom'));
    await expect(
      useAccessibilityPreferencesStore.getState().loadAccessibilityPreferences(),
    ).rejects.toThrow('boom');
    let state = useAccessibilityPreferencesStore.getState();
    expect(state.loaded).toBe(false);
    expect(state.error).toMatch(/Unable to load/);
    await state.saveAccessibilityPreferences();
    expect(apiPatch).not.toHaveBeenCalled();

    apiGet.mockResolvedValue({ data: { fontSize: 16, screenReaderOptimized: true } });
    await state.loadAccessibilityPreferences();
    state = useAccessibilityPreferencesStore.getState();
    state.updateAccessibilitySetting('fontSize', 24);
    state.revertPreview();
    state = useAccessibilityPreferencesStore.getState();
    expect(state.preferences.fontSize).toBe(16);
    expect(state.isDirty).toBe(false);

    state.resetToDefaults();
    state = useAccessibilityPreferencesStore.getState();
    // Reset preview keeps the server-held screenReaderOptimized value.
    expect(state.preferences.screenReaderOptimized).toBe(true);
    expect(state.preferences.fontSize).toBe(16);
  });

  it('localization: load clamps unbundled language, save applies + caches formats', async () => {
    apiGet.mockResolvedValue({
      data: { language: 'xx', region: 'NG', dateFormat: 'DD/MM/YYYY', timeFormat: '24-hour', currency: 'NGN', numberFormat: 'comma', rtlEnabled: false },
    });
    await useLocalizationPreferencesStore.getState().loadLocalizationPreferences();
    let state = useLocalizationPreferencesStore.getState();
    expect(state.preferences.language).toBe('en');
    expect(state.preferences.currency).toBe('NGN');

    state.updateLanguage('ar');
    state = useLocalizationPreferencesStore.getState();
    expect(state.preferences.rtlEnabled).toBe(true);

    apiPatch.mockResolvedValue({ data: {} });
    await state.saveLocalizationPreferences();
    expect(apiPatch).toHaveBeenCalledWith(
      '/users/me/language-preferences/update',
      expect.objectContaining({ language: 'ar', rtlEnabled: true, currency: 'NGN' }),
    );
    state = useLocalizationPreferencesStore.getState();
    expect(state.saved).toBe(true);
    expect(document.documentElement.dir).toBe('rtl');
    expect(localStorage.getItem('eventiq-date-format')).toBe('DD/MM/YYYY');
    expect(state.getCurrentLocale()).toBe('ar-NG');
  });

  it('localization: load/save failures set errors and rethrow', async () => {
    apiGet.mockRejectedValue(new Error('down'));
    await expect(
      useLocalizationPreferencesStore.getState().loadLocalizationPreferences(),
    ).rejects.toThrow('down');
    expect(useLocalizationPreferencesStore.getState().loadError).toMatch(/Unable to load/);

    apiPatch.mockRejectedValue(new Error('nope'));
    await expect(
      useLocalizationPreferencesStore.getState().saveLocalizationPreferences(),
    ).rejects.toThrow('nope');
    const state = useLocalizationPreferencesStore.getState();
    expect(state.saveError).toMatch(/not saved/);
    expect(state.saved).toBe(false);
  });

  it('device: honest this-device list, sync delegates to registered handler', async () => {
    const store = useDeviceSyncStore.getState();
    store.loadDevices();
    let state = useDeviceSyncStore.getState();
    expect(state.devices).toHaveLength(1);
    expect(state.devices[0].id).toBe('this-device');
    expect(state.devices[0].syncStatus).toBe('pending');

    // No handler registered yet: error, no fake success.
    await state.syncAllDevices();
    expect(useDeviceSyncStore.getState().error).toMatch(/not available/);

    const handler = vi.fn(async () => undefined);
    state.registerSyncHandler(handler);
    await useDeviceSyncStore.getState().syncAllDevices();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(useDeviceSyncStore.getState().error).toBeNull();

    // Unknown device cannot be synced from here.
    await useDeviceSyncStore.getState().syncDevice('someone-elses-phone');
    expect(useDeviceSyncStore.getState().error).toMatch(/Only this device/);
    expect(handler).toHaveBeenCalledTimes(1);

    useDeviceSyncStore.getState().setSyncSnapshot({
      isSyncing: false,
      syncError: null,
      ticketsCount: 3,
      lastSyncedAt: '2026-12-20T00:00:00Z',
      syncVersion: 7,
      isStale: false,
    });
    state = useDeviceSyncStore.getState();
    expect(state.devices[0].syncStatus).toBe('synced');
    expect(state.ticketsCount).toBe(3);
    expect(state.syncVersion).toBe(7);
  });
});

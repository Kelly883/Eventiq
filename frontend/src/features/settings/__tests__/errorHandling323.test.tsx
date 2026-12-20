import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const apiGet = vi.fn();
const apiPatch = vi.fn();
const showToastWithAction = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
  },
  showToast: vi.fn(),
  showToastWithAction: (...args: unknown[]) => showToastWithAction(...args),
}));

import {
  useAccessibilityPreferencesStore,
  useLocalizationPreferencesStore,
  useDeviceSyncStore,
} from '../../accessibility-localization/store/preferencesStores';
// @ts-ignore JSX page
import AccessibilitySettingsPage from '../pages/AccessibilitySettingsPage';
// @ts-ignore JSX page
import LanguagePreferencePage from '../pages/LanguagePreferencePage';

const httpError = (status: number, data: Record<string, unknown> = {}) => ({
  response: { status, data },
});

describe('step 323 accessibility/localization error handling', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPatch.mockReset();
    showToastWithAction.mockReset();
    useAccessibilityPreferencesStore.getState().resetStore();
    useLocalizationPreferencesStore.getState().resetStore();
    useDeviceSyncStore.getState().resetStore();
  });

  it.each([
    [401, /Sign in to customize accessibility/],
    [403, /Access Denied/],
    [429, /Too many changes, please wait a moment/],
    [500, /Service temporarily unavailable/],
  ])('accessibility load %s shows a clear full-screen error with Retry', async (status, text) => {
    apiGet.mockRejectedValue(httpError(status));
    render(<AccessibilitySettingsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Font size')).not.toBeInTheDocument();
  });

  it('accessibility timeout is named as a connection timeout', async () => {
    apiGet.mockRejectedValue({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' });
    await expect(
      useAccessibilityPreferencesStore.getState().loadAccessibilityPreferences(),
    ).rejects.toBeTruthy();
    expect(useAccessibilityPreferencesStore.getState().error).toMatch(/Connection timeout/);
  });

  it('accessibility save network failure keeps the change pending; retry succeeds', async () => {
    apiGet.mockResolvedValue({ data: { fontSize: 16 } });
    render(<AccessibilitySettingsPage />);
    fireEvent.change(await screen.findByLabelText('Font size'), { target: { value: '20' } });
    apiPatch.mockRejectedValueOnce(new Error('Network Error'));
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    expect(await screen.findByText(/Failed to save setting/)).toBeInTheDocument();
    expect(showToastWithAction).toHaveBeenCalledWith(
      'Failed to save setting', expect.stringMatching(/pending/), 'warning', 'Retry', expect.any(Function),
    );
    // Optimistic value stays, marked unsaved.
    expect(screen.getByLabelText('Font size')).toHaveValue('20');
    expect(screen.getByText(/Unsaved changes/)).toBeInTheDocument();
    apiPatch.mockResolvedValue({ data: {} });
    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]);
    await vi.waitFor(() =>
      expect(useAccessibilityPreferencesStore.getState().isDirty).toBe(false));
  });

  it('accessibility validation error explains the range and reverts', async () => {
    apiGet.mockResolvedValue({ data: { fontSize: 16 } });
    await useAccessibilityPreferencesStore.getState().loadAccessibilityPreferences();
    useAccessibilityPreferencesStore.getState().updateAccessibilitySetting('fontSize', 24);
    apiPatch.mockRejectedValue(httpError(422, { errors: { fontSize: ['too big'] } }));
    await expect(
      useAccessibilityPreferencesStore.getState().saveAccessibilityPreferences(),
    ).rejects.toBeTruthy();
    const state = useAccessibilityPreferencesStore.getState();
    expect(state.error).toMatch(/between 12px and 24px/);
    expect(state.preferences.fontSize).toBe(16);
    expect(state.isDirty).toBe(false);
  });

  it.each([
    [401, /Sign in to change language/],
    [403, /Access Denied/],
    [429, /Too many language changes, please wait/],
    [500, /Service temporarily unavailable/],
  ])('language load %s shows a clear error with Retry', async (status, text) => {
    apiGet.mockRejectedValue(httpError(status));
    render(<LanguagePreferencePage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('language save failure keeps selection pending; unsupported language reverts', async () => {
    apiGet.mockResolvedValue({ data: { language: 'en', dateFormat: 'MM/DD/YYYY', timeFormat: '12-hour' } });
    await useLocalizationPreferencesStore.getState().loadLocalizationPreferences();
    useLocalizationPreferencesStore.getState().updateLanguage('fr');
    apiPatch.mockRejectedValueOnce(new Error('Network Error'));
    await expect(
      useLocalizationPreferencesStore.getState().saveLocalizationPreferences(),
    ).rejects.toBeTruthy();
    let state = useLocalizationPreferencesStore.getState();
    expect(state.saveError).toMatch(/Failed to save language.*pending/);
    expect(state.preferences.language).toBe('fr');

    apiPatch.mockRejectedValueOnce(httpError(422, { errors: { language: ['unsupported'] } }));
    await expect(
      useLocalizationPreferencesStore.getState().saveLocalizationPreferences(),
    ).rejects.toBeTruthy();
    state = useLocalizationPreferencesStore.getState();
    expect(state.saveError).toMatch(/Language not supported/);
    expect(state.preferences.language).toBe('en');

    // Invalid date format explains valid options and reverts.
    useLocalizationPreferencesStore.getState().updateLocaleFormat('dateFormat', 'bogus');
    apiPatch.mockRejectedValueOnce(httpError(422, { errors: { dateFormat: ['invalid'] } }));
    await expect(
      useLocalizationPreferencesStore.getState().saveLocalizationPreferences(),
    ).rejects.toBeTruthy();
    state = useLocalizationPreferencesStore.getState();
    expect(state.saveError).toMatch(/MM\/DD\/YYYY/);
    expect(state.preferences.dateFormat).toBe('MM/DD/YYYY');
  });

  it('offline device shows Pending sync and sync failure keeps an error with retry state', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    useDeviceSyncStore.getState().loadDevices();
    let device = useDeviceSyncStore.getState().devices[0];
    expect(device.syncStatus).toBe('pending');
    expect(device.syncMessage).toMatch(/Pending sync.*back online/);
    onLine.mockRestore();

    useDeviceSyncStore.getState().registerSyncHandler(async () => false);
    useDeviceSyncStore.getState().setSyncSnapshot({
      isSyncing: false, syncError: 'Sync failed. Please try again.', ticketsCount: 0,
      lastSyncedAt: null, syncVersion: 0, isStale: true,
    });
    const ok = await useDeviceSyncStore.getState().syncAllDevices();
    expect(ok).toBe(false);
    expect(useDeviceSyncStore.getState().error).toMatch(/Sync failed/);
    device = useDeviceSyncStore.getState().devices[0];
    expect(device.syncStatus).toBe('error');
  });
});

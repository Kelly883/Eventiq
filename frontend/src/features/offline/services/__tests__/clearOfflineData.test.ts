import { describe, it, expect, vi } from 'vitest';

const { clearAllStores, clearAll, clearStoredDeviceToken, deleteOfflineDeviceKey, resetOfflineState } =
  vi.hoisted(() => ({
    clearAllStores: vi.fn(async () => {}),
    clearAll: vi.fn(async () => {}),
    clearStoredDeviceToken: vi.fn(async () => {}),
    deleteOfflineDeviceKey: vi.fn(async () => {}),
    resetOfflineState: vi.fn(),
  }));

vi.mock('../offlineTicketStore', () => ({ offlineTicketStore: { clearAllStores } }));
vi.mock('../indexedDbStore', () => ({ indexedDbStore: { clearAll } }));
vi.mock('../deviceToken', () => ({ clearStoredDeviceToken }));
vi.mock('../offlineCrypto', () => ({ deleteOfflineDeviceKey }));
vi.mock('../offlineSyncStore', () => ({
  useOfflineSyncStore: { getState: () => ({ resetOfflineState }) },
}));

import { clearOfflineData } from '../clearOfflineData';

describe('clearOfflineData (logout / session expiry)', () => {
  it('wipes ticket stores, check-in queue, device identity and key', async () => {
    await clearOfflineData();
    expect(resetOfflineState).toHaveBeenCalledOnce();
    expect(clearAllStores).toHaveBeenCalledOnce();
    expect(clearAll).toHaveBeenCalledOnce();
    expect(clearStoredDeviceToken).toHaveBeenCalledOnce();
    expect(deleteOfflineDeviceKey).toHaveBeenCalledOnce();
  });

  it('clears check-in recent searches, recent events and fcm_token residue', async () => {
    localStorage.setItem('eventiq-checkin-recent-searches', '["amina"]');
    localStorage.setItem('eventiq_recent_events', '["7"]');
    localStorage.setItem('fcm_token', 'push-token-1');
    await clearOfflineData();
    expect(localStorage.getItem('eventiq-checkin-recent-searches')).toBeNull();
    expect(localStorage.getItem('eventiq_recent_events')).toBeNull();
    expect(localStorage.getItem('fcm_token')).toBeNull();
  });

  it('never throws when a store wipe fails', async () => {
    clearAllStores.mockRejectedValueOnce(new Error('idb gone'));
    await expect(clearOfflineData()).resolves.toBeUndefined();
    expect(deleteOfflineDeviceKey).toHaveBeenCalled();
  });
});

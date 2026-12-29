import { clearStoredDeviceToken } from './deviceToken';
import { indexedDbStore } from './indexedDbStore';
import { deleteOfflineDeviceKey } from './offlineCrypto';
import { useOfflineSyncStore } from './offlineSyncStore';
import { offlineTicketStore } from './offlineTicketStore';

/**
 * Wipe all offline data on logout / session expiry so the next user
 * on a shared browser cannot inherit cached tickets (attendee names
 * + QR data), queued check-ins, sync metadata, or the device
 * identity/secret. The encryption key is deleted last: any
 * ciphertext that survives a partial wipe is then undecryptable.
 *
 * Never throws — each step is best-effort and independent.
 */
// Per-user localStorage residue that must not survive logout/expiry
// to the next user on this browser: check-in recent searches (attendee
// names), analytics recent events, and the FCM push token. Logout
// unregisters the push token server-side first; on expiry the local
// copy is still dropped so it cannot be re-registered to a new user.
const RESIDUE_STORAGE_KEYS = [
  'eventiq-checkin-recent-searches',
  'eventiq_recent_events',
  'fcm_token',
  'event-discovery-filters',
  'dashboard-ui-preferences',
] as const;

export async function clearOfflineData(): Promise<void> {
  try {
    for (const key of RESIDUE_STORAGE_KEYS) localStorage.removeItem(key);
  } catch {
    // storage unavailable — nothing to clear
  }
  useOfflineSyncStore.getState().resetOfflineState();
  await Promise.allSettled([
    offlineTicketStore.clearAllStores(),
    indexedDbStore.clearAll(),
  ]);
  await Promise.allSettled([clearStoredDeviceToken()]);
  await Promise.allSettled([deleteOfflineDeviceKey()]);
}

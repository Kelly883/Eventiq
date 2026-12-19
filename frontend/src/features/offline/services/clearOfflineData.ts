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
export async function clearOfflineData(): Promise<void> {
  useOfflineSyncStore.getState().resetOfflineState();
  await Promise.allSettled([
    offlineTicketStore.clearAllStores(),
    indexedDbStore.clearAll(),
  ]);
  await Promise.allSettled([clearStoredDeviceToken()]);
  await Promise.allSettled([deleteOfflineDeviceKey()]);
}

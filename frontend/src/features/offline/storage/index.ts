// Storage layer for offline features: encrypted IndexedDB ticket store,
// generic IDB store, and device-token/secret persistence. Implementations
// live in ../services; this barrel is the stable import surface.
export { indexedDbStore } from '../services/indexedDbStore';
export { offlineTicketStore } from '../services/offlineTicketStore';
export type { OfflineTicketRecord, OfflineSyncMetadata } from '../services/offlineTicketStore';
export {
  getDeviceToken,
  restoreDeviceToken,
  forceNewDeviceToken,
  clearStoredDeviceToken,
  getDeviceSecret,
  storeDeviceSecret,
} from '../services/deviceToken';
export { clearOfflineData } from '../services/clearOfflineData';

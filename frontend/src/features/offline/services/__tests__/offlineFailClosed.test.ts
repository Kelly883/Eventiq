import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Offline crypto fail-closed: when WebCrypto is unavailable
 * (encryptJson -> null) ticket/PII/check-in records must NOT be
 * persisted as plaintext.
 */
const put = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('idb', () => ({
  openDB: async () => ({
    objectStoreNames: { contains: () => true },
    put,
    get: async () => undefined,
    getAll: async () => [],
    delete: async () => {},
    clear: async () => {},
    getAllFromIndex: async () => [],
    transaction: () => ({ store: { put, delete: async () => {} }, objectStore: () => ({ clear: async () => {} }), done: Promise.resolve() }),
  }),
}));
vi.mock('../offlineCrypto', () => ({
  encryptJson: async () => null, // WebCrypto unavailable
  decryptJson: async (row: unknown) => row,
  isEncryptedRecord: (row: Record<string, unknown>) => row?.__enc === 1,
  deleteOfflineDeviceKey: async () => {},
}));

import { offlineTicketStore } from '../offlineTicketStore';
import { indexedDbStore } from '../indexedDbStore';

describe('offline stores fail closed without encryption', () => {
  beforeEach(() => put.mockClear());

  it('cacheTickets refuses plaintext ticket/PII caching', async () => {
    await expect(offlineTicketStore.cacheTickets([
      { id: '1', ticket_code: 'TCK-SECRET', attendeeName: 'Ada' } as never,
    ])).rejects.toThrow(/refusing to cache ticket data unencrypted/);
    expect(put).not.toHaveBeenCalled();
  });

  it('setMetadata refuses plaintext metadata (device token)', async () => {
    await expect(offlineTicketStore.setMetadata('deviceToken', 'abc'))
      .rejects.toThrow(/refusing to store offline metadata unencrypted/);
    expect(put).not.toHaveBeenCalled();
  });

  it('saveCheckIn refuses plaintext queued check-in', async () => {
    await expect(indexedDbStore.saveCheckIn(
      { id: 'q1', ticketCode: 'TCK-SECRET', eventId: '1', scannedAt: '', status: 'pending', retryCount: 0 } as never,
    )).rejects.toThrow(/refusing to queue check-in unencrypted/);
    expect(put).not.toHaveBeenCalled();
  });
});

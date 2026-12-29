import { describe, it, expect, vi, beforeAll } from 'vitest';
import { webcrypto } from 'node:crypto';

/**
 * Offline QR matching by hash: the server syncs only the SHA-256
 * hash of each QR payload (never the raw bearer payload), so a
 * scanned code must match via qrCodeHash. Manual codes match
 * orderNumber case-insensitively.
 */
const rows = vi.hoisted(() => [
  {
    id: 't1', ticket_code: null, qrCodeData: null,
    // sha256('abc')
    qrCodeHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    event_id: '9', eventId: '9', orderNumber: 'TCK-1234', attendeeName: 'Ada',
    status: 'valid', updated_at: null, updatedAt: null,
  },
]);
vi.mock('idb', () => ({
  openDB: async () => ({
    objectStoreNames: { contains: () => true },
    put: async () => {},
    get: async () => undefined,
    getAll: async () => rows,
    delete: async () => {},
    clear: async () => {},
    getAllFromIndex: async () => [],
    transaction: () => ({
      store: { put: async () => {}, delete: async () => {} },
      objectStore: () => ({ clear: async () => {} }),
      done: Promise.resolve(),
    }),
  }),
}));
vi.mock('../offlineCrypto', () => ({
  encryptJson: async (v: unknown) => ({ __enc: 1, v }),
  decryptJson: async (row: unknown) => row,
  isEncryptedRecord: () => true,
  deleteOfflineDeviceKey: async () => {},
}));

import { offlineTicketStore, sha256Hex } from '../offlineTicketStore';

describe('offline QR hash matching', () => {
  beforeAll(() => {
    // jsdom has no WebCrypto; secure browsers do (offline
    // encryption already fails closed without it).
    vi.stubGlobal('crypto', webcrypto);
  });

  it('sha256Hex matches the known vector', async () => {
    await expect(sha256Hex('abc')).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('scanned payload matches cached ticket by hash, without raw payload stored', async () => {
    const found = await offlineTicketStore.getTicketByCode('abc');
    expect(found?.id).toBe('t1');
    expect(found?.qrCodeData).toBeNull();
  });

  it('manual code matches orderNumber case-insensitively; unknown code misses', async () => {
    await expect(offlineTicketStore.getTicketByCode('tck-1234')).resolves.toMatchObject({ id: 't1' });
    await expect(offlineTicketStore.getTicketByCode('v2:not-a-ticket')).resolves.toBeUndefined();
  });
});

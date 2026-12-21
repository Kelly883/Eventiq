import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * PRD 322 corrupted cache: undecryptable / schema-invalid rows are
 * deleted and reported; valid rows survive; the check-in outbox
 * (separate DB, not mocked here because this store never touches it)
 * is untouched by construction.
 */
const stores = vi.hoisted(() => ({
  tickets: new Map<string, unknown>(),
  events: new Map<string, unknown>(),
  tiers: new Map<string, unknown>(),
  syncMetadata: new Map<string, unknown>(),
}));

vi.mock('idb', () => ({
  openDB: async () => ({
    objectStoreNames: { contains: () => true },
    getAll: async (store: string) => [...stores[store as keyof typeof stores].values()],
    get: async (store: string, key: string) => stores[store as keyof typeof stores].get(key),
    put: async (store: string, row: { id?: string; key?: string }) => {
      stores[store as keyof typeof stores].set(String(row.id ?? row.key), row);
    },
    delete: async (store: string, key: string) => {
      stores[store as keyof typeof stores].delete(String(key));
    },
    clear: async (store: string) => stores[store as keyof typeof stores].clear(),
    getAllFromIndex: async () => [],
    transaction: (store: string) => ({
      store: {
        put: async (row: { id?: string; key?: string }) => {
          stores[store as keyof typeof stores].set(String(row.id ?? row.key), row);
        },
        delete: async (key: string) => {
          stores[store as keyof typeof stores].delete(String(key));
        },
      },
      objectStore: (name: string) => ({
        clear: async () => stores[name as keyof typeof stores].clear(),
      }),
      done: Promise.resolve(),
    }),
  }),
}));

vi.mock('../services/offlineCrypto', () => ({
  isEncryptedRecord: (row: Record<string, unknown>) => row?.__enc === 1,
  encryptJson: async () => null, // plaintext fallback path
  decryptJson: async (row: Record<string, unknown>) => {
    if (row?.__enc === 1) {
      // 'corrupt' ciphertext never decrypts; others carry their payload.
      return row.data === 'corrupt' ? null : row.payload;
    }
    return row;
  },
}));

import { offlineTicketStore, cacheRecordValidators } from '../services/offlineTicketStore';

const validTicket = {
  id: 't1', ticket_code: 'TCK-1', event_id: 'e1', eventId: 'e1', status: 'valid',
};

describe('PRD 322 corrupted cache detection + safe rebuild', () => {
  beforeEach(() => {
    Object.values(stores).forEach((s) => s.clear());
    offlineTicketStore.clearCorruptionReport();
  });

  it('validators reject schema-invalid records', () => {
    expect(cacheRecordValidators.tickets(validTicket)).toBe(true);
    expect(cacheRecordValidators.tickets({ id: 'x' })).toBe(false);
    expect(cacheRecordValidators.tickets('garbage')).toBe(false);
    expect(cacheRecordValidators.tickets(null)).toBe(false);
    expect(cacheRecordValidators.events({ id: 'e1' })).toBe(true);
    expect(cacheRecordValidators.events({ name: 'no id' })).toBe(false);
  });

  it('undecryptable + invalid rows are deleted and reported; valid rows survive', async () => {
    stores.tickets.set('t1', validTicket);
    stores.tickets.set('bad-enc', { id: 'bad-enc', __enc: 1, iv: 'x', data: 'corrupt' });
    stores.tickets.set('bad-shape', { id: 'bad-shape', nope: true });
    const tickets = await offlineTicketStore.getTickets();
    expect(tickets.map((t) => t.id)).toEqual(['t1']);
    expect(stores.tickets.has('bad-enc')).toBe(false);
    expect(stores.tickets.has('bad-shape')).toBe(false);
    expect(stores.tickets.has('t1')).toBe(true);
    const report = offlineTicketStore.getCorruptionReport();
    expect(report?.corruptedRows).toBe(2);
    expect(report?.stores).toContain('tickets');
  });

  it('corrupted metadata key is dropped + reported, other keys intact', async () => {
    stores.syncMetadata.set('lastSyncedAt', {
      key: 'lastSyncedAt', __enc: 1, iv: 'x', data: 'ok', payload: { value: 'not-a-date' },
    });
    stores.syncMetadata.set('syncVersion', {
      key: 'syncVersion', __enc: 1, iv: 'x', data: 'ok', payload: { value: 3 },
    });
    await expect(offlineTicketStore.getMetadata('lastSyncedAt')).resolves.toBeNull();
    expect(stores.syncMetadata.has('lastSyncedAt')).toBe(false);
    await expect(offlineTicketStore.getMetadata('syncVersion')).resolves.toBe(3);
    expect(offlineTicketStore.getCorruptionReport()?.stores).toContain('syncMetadata');
  });

  it('clean cache reports no corruption', async () => {
    stores.tickets.set('t1', validTicket);
    await offlineTicketStore.getTickets();
    expect(offlineTicketStore.getCorruptionReport()).toBeNull();
  });
});

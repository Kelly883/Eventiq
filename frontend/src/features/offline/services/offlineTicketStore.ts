import { openDB, type IDBPDatabase, type IDBPObjectStore } from 'idb';
import type { OfflineEvent, OfflineSyncPayload, OfflineTicket, OfflineTier } from '../types';

/** Cached ticket row = wire OfflineTicket (id always string in IDB). */
export type OfflineTicketRecord = OfflineTicket & { [key: string]: unknown };

export type OfflineSyncMetadata = {
  key: string;
  value: unknown;
  updatedAt: string;
};

const DB_NAME = 'eventiq-offline-sync-db';
// v4: normalized events/tiers stores (protocol v2). Old ticket rows
// remain readable; the next sync rewrites them in v2 shape.
const DB_VERSION = 4;
const TICKETS_STORE = 'tickets';
const EVENTS_STORE = 'events';
const TIERS_STORE = 'tiers';
const METADATA_STORE = 'syncMetadata';
const TICKET_CODE_INDEX = 'by_ticket_code';
const EVENT_ID_INDEX = 'by_event_id';
const UPDATED_AT_INDEX = 'by_updated_at';

let dbPromise: Promise<IDBPDatabase> | null = null;

function ensureTicketIndexes(store: IDBPObjectStore<unknown, ArrayLike<string>, string, 'versionchange'>): void {
  if (!store.indexNames.contains(TICKET_CODE_INDEX)) {
    store.createIndex(TICKET_CODE_INDEX, 'ticket_code', { unique: false });
  }
  if (!store.indexNames.contains(EVENT_ID_INDEX)) {
    store.createIndex(EVENT_ID_INDEX, 'event_id', { unique: false });
  }
  if (!store.indexNames.contains(UPDATED_AT_INDEX)) {
    store.createIndex(UPDATED_AT_INDEX, 'updated_at', { unique: false });
  }
}

function getDB(): Promise<IDBPDatabase> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('IndexedDB is only available in browser environments.'));
  }

  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, transaction) {
        // Single owner of the 'eventiq-offline-sync-db' schema.
        let ticketStore: IDBPObjectStore<unknown, ArrayLike<string>, string, 'versionchange'>;
        if (!db.objectStoreNames.contains(TICKETS_STORE)) {
          ticketStore = db.createObjectStore(TICKETS_STORE, { keyPath: 'id' }) as IDBPObjectStore<unknown, ArrayLike<string>, string, 'versionchange'>;
        } else {
          ticketStore = transaction.objectStore(TICKETS_STORE) as IDBPObjectStore<unknown, ArrayLike<string>, string, 'versionchange'>;
        }
        ensureTicketIndexes(ticketStore);

        if (!db.objectStoreNames.contains(EVENTS_STORE)) {
          db.createObjectStore(EVENTS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(TIERS_STORE)) {
          db.createObjectStore(TIERS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(METADATA_STORE)) {
          db.createObjectStore(METADATA_STORE, { keyPath: 'key' });
        }
      },
    });
  }

  return dbPromise;
}

export const offlineTicketStore = {
  async cacheTickets(tickets: OfflineTicket[]): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(TICKETS_STORE, 'readwrite');
    await Promise.all(tickets.map((ticket) => tx.store.put({ ...ticket, id: String(ticket.id) })));
    await tx.done;
  },

  async cacheEvents(events: OfflineEvent[]): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(EVENTS_STORE, 'readwrite');
    await Promise.all(events.map((event) => tx.store.put({ ...event, id: String(event.id) })));
    await tx.done;
  },

  async cacheTiers(tiers: OfflineTier[]): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(TIERS_STORE, 'readwrite');
    await Promise.all(tiers.map((tier) => tx.store.put({ ...tier, id: String(tier.id) })));
    await tx.done;
  },

  /**
   * Apply one sync page: upsert events/tiers/tickets, delete
   * tombstoned tickets. Callers loop while payload.hasMore and only
   * advance lastSyncedAt after the final page.
   */
  async applySyncPayload(payload: OfflineSyncPayload): Promise<void> {
    await this.cacheEvents(payload.events);
    await this.cacheTiers(payload.tiers);
    await this.cacheTickets(payload.tickets);
    await this.removeTickets(payload.deletedTicketIds);
    await this.setMetadata('maxCacheAgeHours', payload.maxCacheAgeHours);
    if (!payload.hasMore) {
      await this.setMetadata('lastSyncedAt', payload.lastSyncedAt);
      await this.setMetadata('syncVersion', payload.syncVersion);
    }
  },

  /** True when the cache is older than the server max age (or never synced). */
  async isCacheStale(now: Date = new Date()): Promise<boolean> {
    const lastSyncedAt = await this.getMetadata<string>('lastSyncedAt');
    if (!lastSyncedAt) return true;
    const maxAgeHours = (await this.getMetadata<number>('maxCacheAgeHours')) ?? 24;
    return now.getTime() - new Date(lastSyncedAt).getTime() > maxAgeHours * 3600_000;
  },

  async getTickets(): Promise<OfflineTicketRecord[]> {
    const db = await getDB();
    return db.getAll(TICKETS_STORE);
  },

  async getEvents(): Promise<OfflineEvent[]> {
    const db = await getDB();
    return db.getAll(EVENTS_STORE);
  },

  async getTiers(): Promise<OfflineTier[]> {
    const db = await getDB();
    return db.getAll(TIERS_STORE);
  },

  async getTicketByCode(ticketCode: string): Promise<OfflineTicketRecord | undefined> {
    const db = await getDB();
    return db.getFromIndex(TICKETS_STORE, TICKET_CODE_INDEX, ticketCode);
  },

  async getTicketsByEventId(eventId: string | number): Promise<OfflineTicketRecord[]> {
    const db = await getDB();
    return db.getAllFromIndex(TICKETS_STORE, EVENT_ID_INDEX, String(eventId));
  },

  async removeTickets(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = await getDB();
    const tx = db.transaction(TICKETS_STORE, 'readwrite');
    await Promise.all(ids.map((id) => tx.store.delete(String(id))));
    await tx.done;
  },

  async clearTickets(): Promise<void> {
    const db = await getDB();
    await db.clear(TICKETS_STORE);
  },

  async setMetadata(key: string, value: unknown): Promise<void> {
    const db = await getDB();
    await db.put(METADATA_STORE, {
      key,
      value,
      updatedAt: new Date().toISOString(),
    } satisfies OfflineSyncMetadata);
  },

  async getMetadata<TValue = unknown>(key: string): Promise<TValue | null> {
    const db = await getDB();
    const record = (await db.get(METADATA_STORE, key)) as OfflineSyncMetadata | undefined;
    return (record?.value as TValue | undefined) ?? null;
  },

  async deleteMetadata(key: string): Promise<void> {
    const db = await getDB();
    await db.delete(METADATA_STORE, key);
  },
};

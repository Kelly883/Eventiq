import { openDB, type IDBPDatabase, type IDBPObjectStore } from 'idb';
import type { OfflineEvent, OfflineSyncPayload, OfflineTicket, OfflineTier } from '../types';
import { decryptJson, encryptJson, isEncryptedRecord } from './offlineCrypto';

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
// v5: records encrypted at rest (AES-GCM device key, see offlineCrypto).
// Only non-sensitive index mirrors stay plaintext on ticket rows
// (id, event_id, updated_at); ticket_code/attendee PII/QR data live in
// the encrypted payload, so getTicketByCode decrypt-scans instead of
// using the by_ticket_code index (kept in schema for downgrade safety).
// Legacy plaintext rows pass through on read and are rewritten encrypted.
const DB_VERSION = 5;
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

type StoredRow = Record<string, unknown> & { id?: string; key?: string };

/** Encrypt a record, keeping only the given plaintext mirror fields. */
async function toStoredRow(
  record: Record<string, unknown>,
  mirrors: string[],
): Promise<StoredRow> {
  const encrypted = await encryptJson(record);
  if (!encrypted) {
    // Fail closed: never cache ticket/PII records as plaintext.
    throw new Error('Offline encryption unavailable; refusing to cache ticket data unencrypted.');
  }
  const row: StoredRow = { ...encrypted };
  for (const field of mirrors) row[field] = record[field];
  return row;
}

/**
 * PRD 322 corrupted-cache detection. A row is corrupted when it cannot
 * be decrypted/parsed or fails its schema check. Corrupted rows are
 * deleted (safe rebuild: the next sync re-fetches them) and counted in
 * a report the UI surfaces as "cached data was corrupted — please sync
 * again" instead of silently showing a partial cache. The queued
 * check-in outbox lives in a different database and is never touched
 * here, so unsynced scans survive a cache rebuild.
 */
export interface CacheCorruptionReport {
  corruptedRows: number;
  stores: string[];
  detectedAt: string;
}

let corruptionReport: CacheCorruptionReport | null = null;

function noteCorruption(store: string, count: number): void {
  if (count <= 0) return;
  const stores = new Set(corruptionReport?.stores ?? []);
  stores.add(store);
  corruptionReport = {
    corruptedRows: (corruptionReport?.corruptedRows ?? 0) + count,
    stores: [...stores],
    detectedAt: new Date().toISOString(),
  };
}

/** SHA-256 hex of a scanned QR payload, or null when WebCrypto is unavailable. */
export async function sha256Hex(value: string): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasId = (v: unknown): boolean =>
  isRecord(v) && (typeof v.id === 'string' || typeof v.id === 'number') && String(v.id) !== '';

/** Schema checks per store: enough shape that the UI cannot crash on it. */
export const cacheRecordValidators = {
  tickets: (v: unknown): boolean =>
    hasId(v) && isRecord(v)
    && (typeof v.ticket_code === 'string' || typeof v.qrCodeData === 'string'
      || typeof v.qrCodeHash === 'string' || v.ticket_code === null)
    && (typeof v.eventId === 'string' || typeof v.event_id === 'string' || typeof v.event_id === 'number'),
  events: (v: unknown): boolean => hasId(v),
  tiers: (v: unknown): boolean => hasId(v),
};

/**
 * Decrypt + schema-validate rows. Corrupted rows are reported and
 * returned by key so the caller deletes exactly those rows; valid and
 * legacy-plaintext rows pass through.
 */
async function fromStoredRows<T>(
  rows: StoredRow[],
  store: string,
  validate: (v: unknown) => boolean,
): Promise<{ records: T[]; legacy: T[] }> {
  const records: T[] = [];
  const legacy: T[] = [];
  const corruptedKeys: string[] = [];
  for (const row of rows) {
    const decrypted = await decryptJson<T>(row);
    if (decrypted === null || typeof decrypted !== 'object' || !validate(decrypted)) {
      const key = row.id ?? row.key;
      if (key !== undefined) corruptedKeys.push(String(key));
      continue;
    }
    records.push(decrypted);
    if (!isEncryptedRecord(row)) legacy.push(decrypted);
  }
  if (corruptedKeys.length > 0) {
    noteCorruption(store, corruptedKeys.length);
    try {
      const db = await getDB();
      const tx = db.transaction(store, 'readwrite');
      await Promise.all(corruptedKeys.map((key) => tx.store.delete(key)));
      await tx.done;
    } catch {
      // Deletion is best-effort; the report still tells the user to sync.
    }
  }
  return { records, legacy };
}

export const offlineTicketStore = {
  async cacheTickets(tickets: OfflineTicket[]): Promise<void> {
    const db = await getDB();
    const rows = await Promise.all(
      tickets.map((ticket) =>
        toStoredRow({ ...ticket, id: String(ticket.id) }, ['id', 'event_id', 'updated_at'])),
    );
    const tx = db.transaction(TICKETS_STORE, 'readwrite');
    await Promise.all(rows.map((row) => tx.store.put(row)));
    await tx.done;
  },

  async cacheEvents(events: OfflineEvent[]): Promise<void> {
    const db = await getDB();
    const rows = await Promise.all(
      events.map((event) => toStoredRow({ ...event, id: String(event.id) }, ['id'])),
    );
    const tx = db.transaction(EVENTS_STORE, 'readwrite');
    await Promise.all(rows.map((row) => tx.store.put(row)));
    await tx.done;
  },

  async cacheTiers(tiers: OfflineTier[]): Promise<void> {
    const db = await getDB();
    const rows = await Promise.all(
      tiers.map((tier) => toStoredRow({ ...tier, id: String(tier.id) }, ['id'])),
    );
    const tx = db.transaction(TIERS_STORE, 'readwrite');
    await Promise.all(rows.map((row) => tx.store.put(row)));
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
    const { records, legacy } = await fromStoredRows<OfflineTicketRecord>(await db.getAll(TICKETS_STORE), TICKETS_STORE, cacheRecordValidators.tickets);
    if (legacy.length > 0) {
      // Migrate legacy plaintext rows to encrypted form (best effort).
      this.cacheTickets(legacy as OfflineTicket[]).catch(() => {});
    }
    return records;
  },

  async getEvents(): Promise<OfflineEvent[]> {
    const db = await getDB();
    const { records, legacy } = await fromStoredRows<OfflineEvent>(await db.getAll(EVENTS_STORE), EVENTS_STORE, cacheRecordValidators.events);
    if (legacy.length > 0) this.cacheEvents(legacy).catch(() => {});
    return records;
  },

  async getTiers(): Promise<OfflineTier[]> {
    const db = await getDB();
    const { records, legacy } = await fromStoredRows<OfflineTier>(await db.getAll(TIERS_STORE), TIERS_STORE, cacheRecordValidators.tiers);
    if (legacy.length > 0) this.cacheTiers(legacy).catch(() => {});
    return records;
  },

  async getTicketByCode(ticketCode: string): Promise<OfflineTicketRecord | undefined> {
    // The server syncs only the SHA-256 hash of each QR payload
    // (never the raw bearer payload), so hash the scanned code and
    // match on qrCodeHash. Manual TCK-/TKT- codes match orderNumber.
    // Legacy cached rows with a raw payload still match directly
    // until the next sync rewrites them. Decrypt-scans the cache;
    // cache sizes are venue-scale.
    const code = ticketCode.trim();
    const hash = await sha256Hex(code);
    const tickets = await this.getTickets();
    return tickets.find(
      (ticket) => (hash !== null && typeof ticket.qrCodeHash === 'string'
          && ticket.qrCodeHash.toLowerCase() === hash)
        || ticket.ticket_code === code
        || ticket.qrCodeData === code
        || (typeof ticket.orderNumber === 'string'
          && ticket.orderNumber.toLowerCase() === code.toLowerCase()),
    );
  },

  async getTicketsByEventId(eventId: string | number): Promise<OfflineTicketRecord[]> {
    const db = await getDB();
    const rows = await db.getAllFromIndex(TICKETS_STORE, EVENT_ID_INDEX, String(eventId));
    const { records } = await fromStoredRows<OfflineTicketRecord>(rows, TICKETS_STORE, cacheRecordValidators.tickets);
    // Legacy rows may carry numeric event_id and miss the string index.
    if (records.length === 0) {
      const all = await this.getTickets();
      return all.filter((ticket) => String(ticket.event_id) === String(eventId));
    }
    return records;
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

  /** Wipe every offline store (logout / session expiry). */
  async clearAllStores(): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(
      [TICKETS_STORE, EVENTS_STORE, TIERS_STORE, METADATA_STORE],
      'readwrite',
    );
    await Promise.all([
      tx.objectStore(TICKETS_STORE).clear(),
      tx.objectStore(EVENTS_STORE).clear(),
      tx.objectStore(TIERS_STORE).clear(),
      tx.objectStore(METADATA_STORE).clear(),
    ]);
    await tx.done;
  },

  async setMetadata(key: string, value: unknown): Promise<void> {
    const db = await getDB();
    const updatedAt = new Date().toISOString();
    const encrypted = await encryptJson({ value, updatedAt });
    if (!encrypted) {
      // Metadata can hold the device token: fail closed, no plaintext.
      throw new Error('Offline encryption unavailable; refusing to store offline metadata unencrypted.');
    }
    await db.put(METADATA_STORE, { key, ...encrypted });
  },

  async getMetadata<TValue = unknown>(key: string): Promise<TValue | null> {
    const db = await getDB();
    const record = (await db.get(METADATA_STORE, key)) as
      | (OfflineSyncMetadata & Record<string, unknown>)
      | undefined;
    if (!record) return null;
    if (isEncryptedRecord(record)) {
      const decrypted = await decryptJson<{ value: TValue }>(record);
      if (!decrypted || typeof decrypted !== 'object' || !('value' in decrypted)) {
        // Corrupted metadata: drop just this key so the next sync
        // rebuilds it; queued check-ins (separate DB) are untouched.
        noteCorruption(METADATA_STORE, 1);
        await db.delete(METADATA_STORE, key).catch(() => {});
        return null;
      }
      // Schema-check the well-known keys: a wrong-typed value would
      // poison staleness/version logic downstream.
      const value = decrypted.value as unknown;
      const knownBad =
        (key === 'lastSyncedAt' && value !== null
          && (typeof value !== 'string' || Number.isNaN(Date.parse(value))))
        || ((key === 'syncVersion' || key === 'maxCacheAgeHours') && value !== null
          && (typeof value !== 'number' || !Number.isFinite(value)));
      if (knownBad) {
        noteCorruption(METADATA_STORE, 1);
        await db.delete(METADATA_STORE, key).catch(() => {});
        return null;
      }
      return decrypted.value ?? null;
    }
    // Legacy plaintext metadata: migrate on read.
    const value = (record.value as TValue | undefined) ?? null;
    if (value !== null) this.setMetadata(key, value).catch(() => {});
    return value;
  },

  /** PRD 322: corruption found since last clear (null when cache is clean). */
  getCorruptionReport(): CacheCorruptionReport | null {
    return corruptionReport;
  },

  clearCorruptionReport(): void {
    corruptionReport = null;
  },

  async deleteMetadata(key: string): Promise<void> {
    const db = await getDB();
    await db.delete(METADATA_STORE, key);
  },
};

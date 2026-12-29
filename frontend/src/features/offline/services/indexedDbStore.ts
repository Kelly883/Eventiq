import { openDB, IDBPDatabase } from 'idb';
import { QueuedCheckIn } from './offlineSyncStore';
import { decryptJson, encryptJson, isEncryptedRecord } from './offlineCrypto';

const DB_NAME = 'eventiq-offline-db';
const STORE_NAME = 'checkins';
// v2: records encrypted at rest (AES-GCM, see offlineCrypto). The store
// shape/keyPath is unchanged ({id, __enc, iv, data}); v1 plaintext rows
// are read through and rewritten encrypted on first read.
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase> | null = null;

const getDB = (): Promise<IDBPDatabase> => {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('IndexedDB is only available in browser environment.'));
  }

  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
};

export const indexedDbStore = {
  /**
   * Save a single queued check-in to IndexedDB (encrypted at rest; the
   * row id stays plaintext as the keyPath).
   */
  async saveCheckIn(checkIn: QueuedCheckIn): Promise<void> {
    const db = await getDB();
    const encrypted = await encryptJson(checkIn);
    if (!encrypted) {
      // Fail closed: a queued check-in carries a ticket code; it stays
      // in memory only and is never persisted as plaintext.
      throw new Error('Offline encryption unavailable; refusing to queue check-in unencrypted.');
    }
    await db.put(STORE_NAME, { id: checkIn.id, ...encrypted });
  },

  /**
   * Retrieve all queued check-ins. Legacy plaintext rows are migrated to
   * encrypted form; undecryptable rows (key lost) are dropped + deleted.
   */
  async getAllCheckIns(): Promise<QueuedCheckIn[]> {
    try {
      const db = await getDB();
      const rows = await db.getAll(STORE_NAME);
      const checkIns: QueuedCheckIn[] = [];
      for (const row of rows) {
        const decrypted = await decryptJson<QueuedCheckIn>(row);
        if (!decrypted || typeof decrypted !== 'object' || !('ticketCode' in decrypted)) {
          // Stored rows carry the plaintext keyPath id alongside __enc.
          const rowId = (row as { id?: string }).id;
          if (isEncryptedRecord(row) && rowId) await db.delete(STORE_NAME, rowId).catch(() => {});
          continue;
        }
        checkIns.push(decrypted);
        if (!isEncryptedRecord(row)) {
          // Migrate legacy plaintext row.
          await this.saveCheckIn(decrypted).catch(() => {});
        }
      }
      return checkIns;
    } catch (e) {
      console.warn('Failed to read check-ins from IndexedDB:', e);
      return [];
    }
  },

  /**
   * Delete a checked-in item by ID once it is synchronized or dismissed.
   */
  async deleteCheckIn(id: string): Promise<void> {
    const db = await getDB();
    await db.delete(STORE_NAME, id);
  },

  /**
   * Clear all items in the store.
   */
  async clearAll(): Promise<void> {
    const db = await getDB();
    await db.clear(STORE_NAME);
  },
};

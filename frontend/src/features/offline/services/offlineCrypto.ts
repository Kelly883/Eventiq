import { openDB } from 'idb';

/**
 * At-rest encryption for offline IndexedDB data (cached tickets with
 * attendee PII, queued check-ins with ticket codes, device token).
 *
 * AES-GCM-256 via WebCrypto with a non-extractable device key generated
 * on first use and stored as a CryptoKey in its own IndexedDB database.
 * The key never leaves the device and cannot be exported through the
 * WebCrypto API.
 *
 * Honest limits:
 * - This protects against casual inspection / a copied IDB profile being
 *   read without the key store, NOT against XSS or a fully compromised
 *   unlocked device: any script on the origin can ask WebCrypto to
 *   decrypt, exactly like the app does.
 * - WebCrypto requires a secure context (https / localhost). Where it is
 *   unavailable, encryptJson returns null and callers FAIL CLOSED:
 *   ticket/PII/check-in records are not cached at all (with a one-time
 *   console warning) rather than stored as plaintext.
 * - If the key store is evicted while data remains, records become
 *   undecryptable: decryptJson returns null and callers drop them (the
 *   ticket cache re-syncs; a queued scan that cannot be decrypted cannot
 *   be recovered by any means).
 * - Legacy plaintext records are passed through on read and rewritten
 *   encrypted by callers (migration), so existing caches are not lost.
 */

export interface EncryptedRecord {
  __enc: 1;
  iv: string; // base64
  data: string; // base64 ciphertext
}

const KEY_DB_NAME = 'eventiq-offline-keys';
const KEY_STORE = 'keys';
const KEY_ID = 'device-key-v1';

let keyPromise: Promise<CryptoKey | null> | null = null;
let warnedUnavailable = false;

function subtle(): SubtleCrypto | null {
  if (typeof window === 'undefined' || !window.crypto?.subtle) return null;
  return window.crypto.subtle;
}

export function isEncryptionAvailable(): boolean {
  return subtle() !== null;
}

const toB64 = (bytes: Uint8Array): string => {
  let binary = '';
  bytes.forEach((b) => { binary += String.fromCharCode(b); });
  return btoa(binary);
};

const fromB64 = (value: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

async function getOrCreateDeviceKey(): Promise<CryptoKey | null> {
  const cryptoSubtle = subtle();
  if (!cryptoSubtle) {
    if (!warnedUnavailable) {
      warnedUnavailable = true;
      console.warn('[offline] WebCrypto unavailable (insecure context?) — refusing to cache offline ticket/PII data unencrypted.');
    }
    return null;
  }
  if (!keyPromise) {
    keyPromise = (async () => {
      try {
        const db = await openDB(KEY_DB_NAME, 1, {
          upgrade(database) {
            if (!database.objectStoreNames.contains(KEY_STORE)) {
              database.createObjectStore(KEY_STORE, { keyPath: 'id' });
            }
          },
        });
        const existing = await db.get(KEY_STORE, KEY_ID);
        if (existing?.key) return existing.key as CryptoKey;
        const key = await cryptoSubtle.generateKey(
          { name: 'AES-GCM', length: 256 },
          false, // non-extractable
          ['encrypt', 'decrypt'],
        );
        await db.put(KEY_STORE, { id: KEY_ID, key });
        return key;
      } catch {
        // IDB key storage failed (e.g. CryptoKey not cloneable in an old
        // browser): fall back to an ephemeral session key so data at
        // least is not plaintext for this session. Records written with
        // it will be dropped as undecryptable next session.
        try {
          return await cryptoSubtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        } catch {
          return null;
        }
      }
    })();
  }
  return keyPromise;
}

/** Delete the device key (logout): any ciphertext that survives a
 * partial store wipe becomes permanently undecryptable. */
export async function deleteOfflineDeviceKey(): Promise<void> {
  keyPromise = null;
  const db = await openDB(KEY_DB_NAME, 1, {
    upgrade(database) {
      if (!database.objectStoreNames.contains(KEY_STORE)) {
        database.createObjectStore(KEY_STORE, { keyPath: 'id' });
      }
    },
  });
  await db.delete(KEY_STORE, KEY_ID);
  db.close();
}

/** Test hook: forget the cached key promise. */
export function resetOfflineCryptoForTests(): void {
  keyPromise = null;
  warnedUnavailable = false;
}

export function isEncryptedRecord(value: unknown): value is EncryptedRecord {
  return Boolean(
    value && typeof value === 'object' && (value as EncryptedRecord).__enc === 1
    && typeof (value as EncryptedRecord).iv === 'string'
    && typeof (value as EncryptedRecord).data === 'string',
  );
}

/** Encrypt a JSON-serializable value; null when encryption unavailable. */
export async function encryptJson(value: unknown): Promise<EncryptedRecord | null> {
  const cryptoSubtle = subtle();
  const key = await getOrCreateDeviceKey();
  if (!cryptoSubtle || !key) return null;
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ciphertext = await cryptoSubtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return { __enc: 1, iv: toB64(iv), data: toB64(new Uint8Array(ciphertext)) };
}

/**
 * Decrypt a record. Plaintext (legacy) values pass through unchanged.
 * Returns null for encrypted records that cannot be decrypted.
 */
export async function decryptJson<T = unknown>(record: unknown): Promise<T | null> {
  if (!isEncryptedRecord(record)) return record as T;
  const cryptoSubtle = subtle();
  const key = await getOrCreateDeviceKey();
  if (!cryptoSubtle || !key) return null;
  try {
    const plaintext = await cryptoSubtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(record.iv) },
      key,
      fromB64(record.data),
    );
    return JSON.parse(new TextDecoder().decode(plaintext)) as T;
  } catch {
    return null;
  }
}

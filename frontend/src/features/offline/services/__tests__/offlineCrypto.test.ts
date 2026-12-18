import { describe, it, expect, beforeAll } from 'vitest';
import { webcrypto } from 'node:crypto';
import {
  decryptJson, encryptJson, isEncryptedRecord, resetOfflineCryptoForTests,
} from '../offlineCrypto';

describe('offlineCrypto (AES-GCM device key)', () => {
  beforeAll(() => {
    // tests/setup.ts stubs global crypto without subtle; restore WebCrypto.
    Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
    resetOfflineCryptoForTests();
  });

  it('round-trips JSON and does not store plaintext', async () => {
    const record = await encryptJson({ ticketCode: 'TCK-SECRET-1', attendeeName: 'Ada' });
    expect(record).not.toBeNull();
    expect(isEncryptedRecord(record)).toBe(true);
    expect(JSON.stringify(record)).not.toContain('TCK-SECRET-1');
    expect(JSON.stringify(record)).not.toContain('Ada');
    await expect(decryptJson(record)).resolves.toEqual({
      ticketCode: 'TCK-SECRET-1', attendeeName: 'Ada',
    });
  });

  it('passes legacy plaintext records through (migration path)', async () => {
    await expect(decryptJson({ id: '1', ticketCode: 'OLD' })).resolves.toEqual({
      id: '1', ticketCode: 'OLD',
    });
  });

  it('returns null for tampered ciphertext instead of throwing', async () => {
    const record = await encryptJson({ a: 1 });
    const tampered = { ...record!, data: record!.data.slice(0, -4) + 'AAAA' };
    await expect(decryptJson(tampered)).resolves.toBeNull();
  });
});

import { describe, expect, it, vi, beforeEach } from 'vitest';

const { get, post, storeDeviceSecret, secret } = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), storeDeviceSecret: vi.fn(),
  secret: { value: 'secret' as string | null },
}));
vi.mock('../../../lib/api', () => ({ api: { get, post } }));
vi.mock('../services/deviceToken', () => ({
  getDeviceToken: () => 'a'.repeat(64),
  getDeviceSecret: () => secret.value,
  storeDeviceSecret,
}));

import {
  registerOfflineDevice, syncOfflineTickets,
  enqueueOfflineOperation, applyDueOfflineOperations,
} from '../services/offlineSyncClient';

/**
 * Step 344 offline testing gaps. Deviation kept: this-device only —
 * registration/sync/enqueue always carry this device's token+secret
 * headers; there is no other-device listing or toggle in the client.
 * Already covered elsewhere: settings/tickets pages + toggle revert +
 * staleness banner (offlinePages213, offlineComponents185,
 * errorHandling322), crypto/clear-on-logout/device-token minting
 * (offlineCrypto, clearOfflineData, deviceToken tests), 429 backoff
 * (offlineSyncClient.test), backend sync envelope/tombstones/auth
 * (OfflineSyncUnifiedTest, OfflineSyncApiAuthorizationTest,
 * Testing341To345GapsTest).
 */
describe('step 344 offline client gaps', () => {
  beforeEach(() => {
    get.mockReset(); post.mockReset(); storeDeviceSecret.mockReset();
    secret.value = 'secret';
  });

  it('registration stores the one-time device secret when issued', async () => {
    post.mockResolvedValue({
      data: { success: true, data: { id: 1, deviceSecret: 'issued-once' } },
    });
    await registerOfflineDevice();
    expect(post).toHaveBeenCalledWith('/notifications/device-tokens', {
      token: 'a'.repeat(64), provider: 'offline',
      device_type: 'web', offline_enabled: true,
    });
    expect(storeDeviceSecret).toHaveBeenCalledWith('issued-once');
  });

  it('registration without a secret does not overwrite the stored one', async () => {
    post.mockResolvedValue({ data: { success: true, data: { id: 1 } } });
    await registerOfflineDevice();
    expect(storeDeviceSecret).not.toHaveBeenCalled();
  });

  it('rejected secret (404) re-registers this device once, then retries sync', async () => {
    const notFound = Object.assign(new Error('Device not found'), {
      response: { status: 404 },
    });
    get.mockRejectedValueOnce(notFound)
      .mockResolvedValueOnce({ data: { data: { tickets: [], hasMore: false } } });
    post.mockResolvedValue({
      data: { success: true, data: { id: 1, deviceSecret: 'rotated' } },
    });
    await expect(syncOfflineTickets()).resolves.toEqual({ tickets: [], hasMore: false });
    expect(post).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[0][1].headers).toEqual({
      'X-Device-Token': 'a'.repeat(64), 'X-Device-Secret': 'secret',
    });
  });

  it('a second 404 propagates instead of looping re-registration', async () => {
    const notFound = Object.assign(new Error('Device not found'), {
      response: { status: 404 },
    });
    get.mockRejectedValue(notFound);
    post.mockResolvedValue({ data: { success: true, data: { id: 1 } } });
    await expect(syncOfflineTickets()).rejects.toBe(notFound);
    expect(post).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('enqueue/apply-due carry this-device headers', async () => {
    post.mockResolvedValue({ data: { queued: true } });
    await enqueueOfflineOperation({ type: 'check_in', payload: { ticketId: 't1' } } as never);
    expect(post).toHaveBeenCalledWith(
      '/offline-sync/enqueue',
      { type: 'check_in', payload: { ticketId: 't1' } },
      { headers: { 'X-Device-Token': 'a'.repeat(64), 'X-Device-Secret': 'secret' } },
    );
    await applyDueOfflineOperations(10);
    expect(post).toHaveBeenLastCalledWith('/offline-sync/apply-due?limit=10', null, {
      headers: { 'X-Device-Token': 'a'.repeat(64), 'X-Device-Secret': 'secret' },
    });
  });
});

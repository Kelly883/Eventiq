import { describe, expect, it, vi } from 'vitest';
const { post } = vi.hoisted(() => ({ post: vi.fn(async () => ({ data: { data: { ok: true } } })) }));
vi.mock('../../../lib/api', () => ({ api: { post, get: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock('../../../config/firebase', () => ({ requestNotificationPermissionAndToken: vi.fn(async () => 'tok') }));
import { registerDeviceToken, sendPushNotification } from '../services/pushNotificationService';
import { requestNotificationPermission } from '../utils/permissionRequests';
describe('push notifications structure', () => {
  it('registers device token through authenticated api', async () => {
    await expect(registerDeviceToken({ token: 'abc' })).resolves.toEqual({ ok: true });
    expect(post).toHaveBeenCalledWith('/device-tokens', expect.objectContaining({ token: 'abc', provider: 'fcm' }));
  });
  it('rejects missing token and sends own-device test', async () => {
    await expect(registerDeviceToken({})).rejects.toThrow('required');
    await sendPushNotification({ title: 'Hi', body: 'There' });
    expect(post).toHaveBeenCalledWith('/push-notifications/test', { title: 'Hi', body: 'There', data: undefined });
  });
  it('permission helper returns token', async () => {
    await expect(requestNotificationPermission()).resolves.toBe('tok');
  });
});

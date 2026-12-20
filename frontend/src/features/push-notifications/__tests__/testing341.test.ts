import { describe, expect, it, vi, beforeEach } from 'vitest';

const { get, put, del } = vi.hoisted(() => ({
  get: vi.fn(), put: vi.fn(), del: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({ api: { get, put, delete: del, post: vi.fn() } }));

// @ts-ignore JS service module
import {
  getPushPreferences, updatePushPreferences, unregisterDeviceToken,
} from '../services/pushNotificationService';

/**
 * Step 341 push testing gaps (frontend service contract). Already
 * covered elsewhere: preference toggles/master-switch/rollback
 * (NotificationPreferencesPage.test), template editor 65/178 counters
 * + admin page + send-test modal (pushComponents180, wiring263,
 * errorHandling317), device registration + own-device test
 * (pushNotifications.test), backend templates/device-tokens/send-test
 * (PushNotificationTest, Testing341To345GapsTest).
 */
describe('step 341 push service gaps', () => {
  beforeEach(() => { get.mockReset(); put.mockReset(); del.mockReset(); });

  it('loads all five delivery preferences unwrapped from data', async () => {
    const prefs = {
      push_notifications_enabled: true, event_reminders: true,
      ticket_updates: false, organizer_messages: true, marketing: false,
    };
    get.mockResolvedValue({ data: { data: prefs } });
    await expect(getPushPreferences()).resolves.toEqual(prefs);
    expect(get).toHaveBeenCalledWith('/push-notifications/preferences');
  });

  it('saves a toggled preference with PUT and returns server state', async () => {
    put.mockResolvedValue({ data: { data: { marketing: true } } });
    await expect(updatePushPreferences({ marketing: true }))
      .resolves.toEqual({ marketing: true });
    expect(put).toHaveBeenCalledWith('/push-notifications/preferences', { marketing: true });
  });

  it('401 on load/save propagates instead of faking preferences', async () => {
    const unauthorized = Object.assign(new Error('Unauthenticated'), {
      response: { status: 401 },
    });
    get.mockRejectedValue(unauthorized);
    await expect(getPushPreferences()).rejects.toBe(unauthorized);
    put.mockRejectedValue(unauthorized);
    await expect(updatePushPreferences({ marketing: false })).rejects.toBe(unauthorized);
  });

  it('unregister deletes this device token (encoded) and no-ops empty', async () => {
    del.mockResolvedValue({});
    await unregisterDeviceToken('tok/with+special=chars');
    expect(del).toHaveBeenCalledWith(
      `/device-tokens/${encodeURIComponent('tok/with+special=chars')}`,
    );
    await unregisterDeviceToken('');
    await unregisterDeviceToken(undefined);
    expect(del).toHaveBeenCalledTimes(1);
  });
});

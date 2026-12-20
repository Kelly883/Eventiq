import { api } from '../../../lib/api';

/** Transport-only push API client; auth/device headers come from shared api. */
export async function registerDeviceToken({ token, previousToken = null, deviceName = null } = {}) {
  if (!token) throw new Error('A device token is required');
  const { data } = await api.post('/device-tokens', {
    token, provider: 'fcm', device_type: 'web',
    ...(previousToken && previousToken !== token ? { previous_token: previousToken } : {}),
    ...(deviceName ? { device_name: deviceName } : {}),
  });
  return data?.data ?? data;
}
export async function unregisterDeviceToken(token) {
  if (!token) return;
  await api.delete(`/device-tokens/${encodeURIComponent(token)}`);
}
export async function getPushPreferences() {
  const { data } = await api.get('/push-notifications/preferences');
  return data?.data ?? data;
}
export async function updatePushPreferences(preferences) {
  const { data } = await api.put('/push-notifications/preferences', preferences);
  return data?.data ?? data;
}
/** Sends a test push to the signed-in user's own devices (backend-scoped). */
export async function sendPushNotification({ title, body, data: payload } = {}) {
  const { data } = await api.post('/push-notifications/test', { title, body, data: payload });
  return data?.data ?? data;
}

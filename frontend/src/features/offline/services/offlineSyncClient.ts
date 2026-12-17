import { api } from '../../../lib/api';
import type { DeviceToken, OfflineSyncPayload } from '../types';
import type {
  ApplyDueResponse,
  OfflineEnqueueRequest,
  OfflineEnqueueResponse,
} from '../types/OfflineSyncTypes';
import { getDeviceSecret, getDeviceToken, storeDeviceSecret } from './deviceToken';

/**
 * Unified offline sync protocol v2 client.
 * Canonical endpoint: GET /offline-sync/tickets (the old
 * /me/tickets/for-offline-sync is a deprecated alias server-side).
 * Every call carries X-Device-Token + X-Device-Secret; the secret is
 * issued once at registration and rotated on re-enable.
 */
export async function registerOfflineDevice(): Promise<DeviceToken> {
  const response = await api.post<{ success: boolean; data: DeviceToken }>(
    '/notifications/device-tokens',
    {
      token: getDeviceToken(),
      provider: 'offline',
      device_type: 'web',
      offline_enabled: true,
    },
  );
  const device = response.data.data;
  if (device.deviceSecret) {
    storeDeviceSecret(device.deviceSecret);
  }
  return device;
}

async function deviceHeaders(): Promise<Record<string, string>> {
  if (!getDeviceSecret()) {
    await registerOfflineDevice();
  }
  return {
    'X-Device-Token': getDeviceToken(),
    'X-Device-Secret': getDeviceSecret() ?? '',
  };
}

export async function syncOfflineTickets(params?: {
  lastSyncAt?: string | null;
  cursor?: string | null;
  perPage?: number;
}): Promise<OfflineSyncPayload> {
  const query: Record<string, string | number> = {};
  if (params?.lastSyncAt) query.last_sync_at = params.lastSyncAt;
  if (params?.cursor) query.cursor = params.cursor;
  if (params?.perPage) query.per_page = params.perPage;

  try {
    const response = await api.get<{ data: OfflineSyncPayload }>('/offline-sync/tickets', {
      params: query,
      headers: await deviceHeaders(),
    });
    return response.data.data;
  } catch (error) {
    // Stored secret rejected (rotated elsewhere / device re-owned):
    // re-register once to rotate, then retry.
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      await registerOfflineDevice();
      const response = await api.get<{ data: OfflineSyncPayload }>('/offline-sync/tickets', {
        params: query,
        headers: await deviceHeaders(),
      });
      return response.data.data;
    }
    throw error;
  }
}

export async function enqueueOfflineOperation<TPayload extends Record<string, unknown>>(
  payload: OfflineEnqueueRequest<TPayload>,
): Promise<OfflineEnqueueResponse> {
  const response = await api.post<OfflineEnqueueResponse>('/offline-sync/enqueue', payload, {
    headers: await deviceHeaders(),
  });
  return response.data;
}

export async function applyDueOfflineOperations(limit = 50): Promise<ApplyDueResponse> {
  const response = await api.post<ApplyDueResponse>(`/offline-sync/apply-due?limit=${limit}`, null, {
    headers: await deviceHeaders(),
  });
  return response.data;
}

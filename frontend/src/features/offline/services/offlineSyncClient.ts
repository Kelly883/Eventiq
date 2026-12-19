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

/** Parse a Retry-After header (delta-seconds or HTTP-date) to ms. */
export function parseRetryAfterMs(
  headers: Record<string, unknown> | undefined,
  now: number = Date.now(),
): number | null {
  const raw = headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (raw === undefined || raw === null) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(String(raw));
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

const MAX_429_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 60_000;

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function syncOfflineTickets(params?: {
  lastSyncAt?: string | null;
  cursor?: string | null;
  perPage?: number;
  signal?: AbortSignal;
}): Promise<OfflineSyncPayload> {
  const query: Record<string, string | number> = {};
  if (params?.lastSyncAt) query.last_sync_at = params.lastSyncAt;
  if (params?.cursor) query.cursor = params.cursor;
  if (params?.perPage) query.per_page = params.perPage;

  let reregistered = false;
  let rateLimitRetries = 0;
  for (;;) {
    try {
      const response = await api.get<{ data: OfflineSyncPayload }>('/offline-sync/tickets', {
        params: query,
        headers: await deviceHeaders(),
        signal: params?.signal,
      });
      return response.data.data;
    } catch (error) {
      const response = (error as { response?: { status?: number; headers?: Record<string, unknown> } })
        ?.response;
      // Stored secret rejected (rotated elsewhere / device re-owned):
      // re-register once to rotate, then retry.
      if (response?.status === 404 && !reregistered) {
        reregistered = true;
        await registerOfflineDevice();
        continue;
      }
      // Rate limited mid-pagination: honour Retry-After (capped) with
      // exponential fallback, then retry the same page — the cursor
      // has not advanced, so no data is skipped.
      if (response?.status === 429 && rateLimitRetries < MAX_429_RETRIES) {
        const wait = Math.min(
          parseRetryAfterMs(response.headers) ?? 1000 * 2 ** rateLimitRetries,
          MAX_RETRY_WAIT_MS,
        );
        rateLimitRetries += 1;
        await abortableSleep(wait, params?.signal);
        continue;
      }
      throw error;
    }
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

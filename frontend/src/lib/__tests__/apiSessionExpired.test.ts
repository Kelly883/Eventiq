import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';

const deviceMocks = vi.hoisted(() => ({
  getDeviceToken: vi.fn(() => 'device-token-1'),
  restoreDeviceToken: vi.fn(async () => {}),
}));
const tokenState = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('../../features/offline/services/deviceToken', () => deviceMocks);
vi.mock('../../features/auth/services/authTokenStorage', () => ({
  getAuthToken: vi.fn(() => tokenState.value),
  clearAuthToken: vi.fn(() => { tokenState.value = null; }),
}));

import { api, shouldDispatchSessionExpired } from '../api';
import { queryClient } from '../queryClient';

// Axios stores interceptor handlers internally; invoking them
// directly is the unit under test (request/response transforms).
const requestHandler = () => (api.interceptors.request as any).handlers[0].fulfilled;
const responseRejected = () => (api.interceptors.response as any).handlers[0].rejected;
const responseFulfilled = () => (api.interceptors.response as any).handlers[0].fulfilled;

const err401 = (config: any) => Object.assign(new Error('unauthorized'), {
  config,
  response: { status: 401 },
});

describe('shouldDispatchSessionExpired', () => {
  it('never fires for guests (guest cart verify must not look like expiry)', () => {
    expect(shouldDispatchSessionExpired({ url: '/cart/verify' }, false)).toBe(false);
    expect(shouldDispatchSessionExpired({ url: '/orders/1' }, false)).toBe(false);
    expect(shouldDispatchSessionExpired(undefined, false)).toBe(false);
  });

  it('never fires for auth endpoints or explicit opt-outs', () => {
    expect(shouldDispatchSessionExpired({ url: '/auth/me' }, true)).toBe(false);
    expect(shouldDispatchSessionExpired({ url: '/cart/verify', skipSessionExpired: true }, true)).toBe(false);
  });

  it('fires for an authenticated request that 401s', () => {
    expect(shouldDispatchSessionExpired({ url: '/checkout/create-payment-intent' }, true)).toBe(true);
    expect(shouldDispatchSessionExpired({ url: '/cart/verify' }, true)).toBe(true);
  });
});

describe('api 401 handling (M5)', () => {
  let adapter: ReturnType<typeof vi.fn>;
  let csrfGet: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    tokenState.value = null;
    deviceMocks.getDeviceToken.mockReturnValue('device-token-1');
    deviceMocks.restoreDeviceToken.mockResolvedValue(undefined);
    adapter = vi.fn(async (config: any) => ({
      data: { ok: true }, status: 200, statusText: 'OK', headers: {}, config,
    }));
    (api.defaults as any).adapter = adapter;
    csrfGet = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} } as never);
    // Re-arm the once-per-token expiry guard between tests.
    responseFulfilled()({ data: {}, status: 200, statusText: 'OK', headers: {}, config: {} });
  });

  afterEach(() => {
    csrfGet.mockRestore();
  });

  it('bearer 401 expires immediately: no CSRF refresh, no retry of the dead token', async () => {
    tokenState.value = 'tok-bearer-1';
    const expired = vi.fn();
    window.addEventListener('session-expired', expired);
    const config = { url: '/orders', headers: { Authorization: 'Bearer tok-bearer-1' } };

    await expect(responseRejected()(err401(config))).rejects.toBeTruthy();

    expect(csrfGet).not.toHaveBeenCalled();
    expect(adapter).not.toHaveBeenCalled();
    expect(expired).toHaveBeenCalledTimes(1);
    expect(tokenState.value).toBeNull();
    window.removeEventListener('session-expired', expired);
  });

  it('concurrent bearer 401s dispatch expiry exactly once', async () => {
    tokenState.value = 'tok-bearer-2';
    const expired = vi.fn();
    window.addEventListener('session-expired', expired);
    const make = () => err401({
      url: '/orders', headers: { Authorization: 'Bearer tok-bearer-2' },
    });

    const results = await Promise.allSettled([
      responseRejected()(make()),
      responseRejected()(make()),
      responseRejected()(make()),
    ]);

    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(csrfGet).not.toHaveBeenCalled();
    expect(adapter).not.toHaveBeenCalled();
    window.removeEventListener('session-expired', expired);
  });

  it('a stale bearer 401 after re-login does not expire the new session', async () => {
    tokenState.value = 'tok-new';
    const expired = vi.fn();
    window.addEventListener('session-expired', expired);
    const config = { url: '/orders', headers: { Authorization: 'Bearer tok-old' } };

    await expect(responseRejected()(err401(config))).rejects.toBeTruthy();

    expect(expired).not.toHaveBeenCalled();
    expect(tokenState.value).toBe('tok-new');
    window.removeEventListener('session-expired', expired);
  });

  it('non-bearer 401 refreshes CSRF single-flight and retries each request once', async () => {
    tokenState.value = 'tok-cookie';
    let releaseCsrf: (v: unknown) => void = () => {};
    csrfGet.mockImplementation(() => new Promise((resolve) => { releaseCsrf = resolve; }));
    const make = () => err401({ url: '/orders', headers: {} });

    const first = responseRejected()(make());
    const second = responseRejected()(make());
    // Both are parked on the SAME refresh, not in a dead queue.
    await Promise.resolve();
    expect(csrfGet).toHaveBeenCalledTimes(1);
    releaseCsrf({ data: {} });

    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it('non-bearer 401 with failed CSRF refresh expires once and rejects', async () => {
    tokenState.value = 'tok-cookie-2';
    csrfGet.mockRejectedValue(new Error('csrf down'));
    const expired = vi.fn();
    window.addEventListener('session-expired', expired);

    const results = await Promise.allSettled([
      responseRejected()(err401({ url: '/orders', headers: {} })),
      responseRejected()(err401({ url: '/orders', headers: {} })),
    ]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);

    expect(expired).toHaveBeenCalledTimes(1);
    expect(adapter).not.toHaveBeenCalled();
    window.removeEventListener('session-expired', expired);
  });

  it('skipDeviceToken suppresses device restore/minting but still attaches the bearer', async () => {
    tokenState.value = 'tok-logout';
    const config: any = { url: '/auth/logout', headers: {}, skipDeviceToken: true };
    const out = await requestHandler()(config);
    expect(deviceMocks.restoreDeviceToken).not.toHaveBeenCalled();
    expect(deviceMocks.getDeviceToken).not.toHaveBeenCalled();
    expect(out.headers['X-Device-Token']).toBeUndefined();
    expect(out.headers.Authorization).toBe('Bearer tok-logout');
  });

  it('normal requests still restore and attach the device token', async () => {
    tokenState.value = 'tok-normal';
    const config: any = { url: '/orders', headers: {} };
    const out = await requestHandler()(config);
    expect(deviceMocks.restoreDeviceToken).toHaveBeenCalled();
    expect(out.headers['X-Device-Token']).toBe('device-token-1');
    expect(out.headers.Authorization).toBe('Bearer tok-normal');
  });
});

describe('queryClient retry (M5)', () => {
  it('never retries 401/403, retries transient failures up to 3', () => {
    const retry = queryClient.getDefaultOptions().queries!.retry as (
      failureCount: number, error: unknown,
    ) => boolean;
    expect(retry(0, { response: { status: 401 } })).toBe(false);
    expect(retry(0, { response: { status: 403 } })).toBe(false);
    expect(retry(0, { response: { status: 500 } })).toBe(true);
    expect(retry(2, new Error('network'))).toBe(true);
    expect(retry(3, { response: { status: 500 } })).toBe(false);
  });
});

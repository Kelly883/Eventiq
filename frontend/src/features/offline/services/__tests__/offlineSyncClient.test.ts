import { describe, it, expect, vi, beforeEach } from 'vitest';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../../../lib/api', () => ({ api: { get, post: vi.fn() } }));
vi.mock('../deviceToken', () => ({
  getDeviceToken: () => 'a'.repeat(64),
  getDeviceSecret: () => 'secret',
  storeDeviceSecret: vi.fn(),
}));

import { parseRetryAfterMs, syncOfflineTickets } from '../offlineSyncClient';

const payload = { data: { data: { tickets: [], hasMore: false } } };
const rateLimited = (retryAfter: string) =>
  Object.assign(new Error('Too Many Requests'), {
    response: { status: 429, headers: { 'retry-after': retryAfter } },
  });

describe('parseRetryAfterMs', () => {
  it('parses delta-seconds and HTTP-date, rejects garbage', () => {
    expect(parseRetryAfterMs({ 'retry-after': '5' })).toBe(5000);
    const now = Date.parse('2026-12-19T00:00:00Z');
    expect(parseRetryAfterMs({ 'retry-after': 'Sat, 19 Dec 2026 00:00:10 GMT' }, now)).toBe(10_000);
    expect(parseRetryAfterMs({ 'retry-after': 'soon' })).toBeNull();
    expect(parseRetryAfterMs(undefined)).toBeNull();
  });
});

describe('syncOfflineTickets 429 backoff', () => {
  beforeEach(() => get.mockReset());

  it('honours Retry-After and retries the same page', async () => {
    get.mockRejectedValueOnce(rateLimited('0')).mockResolvedValueOnce(payload);
    await expect(syncOfflineTickets({ cursor: '42' })).resolves.toEqual(payload.data.data);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1][1].params).toEqual({ cursor: '42' });
  });

  it('gives up after bounded retries', async () => {
    get
      .mockRejectedValueOnce(rateLimited('0'))
      .mockRejectedValueOnce(rateLimited('0'))
      .mockRejectedValueOnce(rateLimited('0'))
      .mockRejectedValueOnce(rateLimited('0'));
    await expect(syncOfflineTickets()).rejects.toThrow('Too Many Requests');
    expect(get).toHaveBeenCalledTimes(4); // initial + 3 retries
  });

  it('passes the abort signal through to axios', async () => {
    get.mockResolvedValueOnce(payload);
    const controller = new AbortController();
    await syncOfflineTickets({ signal: controller.signal });
    expect(get.mock.calls[0][1].signal).toBe(controller.signal);
  });
});

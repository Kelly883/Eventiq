import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const getDeliveryStatus = vi.fn();
const resendDelivery = vi.fn();
const listAdminDeliveryEvents = vi.fn();
vi.mock('../services/deliveryService', () => ({
  deliveryService: {
    getDeliveryStatus: (...a: unknown[]) => getDeliveryStatus(...a),
    resendDelivery: (...a: unknown[]) => resendDelivery(...a),
    listAdminDeliveryEvents: (...a: unknown[]) => listAdminDeliveryEvents(...a),
  },
}));

// @ts-ignore JS hooks
import { useDeliveryStatus } from '../hooks/useDeliveryStatus';
// @ts-ignore JS hooks
import { useAdminDeliveryEvents } from '../hooks/useAdminDeliveryEvents';
// @ts-ignore JS utils
import { deliverySettingsErrorMessage } from '../utils/deliveryErrors';

/**
 * Step 338 delivery testing gaps. Already covered elsewhere: service
 * transport (deliveryService.test), pages (delivery.test,
 * errorHandling313 resend/load mapping), badge/timeline components
 * (deliveryComponents175), admin filter page-reset (state221_230),
 * backend status/resend ownership 403 + nonexistent 404, rate limits,
 * fraud-held resend rejection, admin authz/filters/retry
 * (DeliveryEndpointsTest, DeliveryCheckInHardeningTest).
 */
describe('step 338 delivery testing gaps', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('polls while non-terminal and stops on terminal status', async () => {
    vi.useFakeTimers();
    getDeliveryStatus
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'sent' })
      .mockResolvedValue({ status: 'delivered' });
    const { result } = renderHook(() => useDeliveryStatus('t1', 15_000));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.status).toEqual({ status: 'pending' });

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(result.current.status).toEqual({ status: 'sent' });

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(result.current.status).toEqual({ status: 'delivered' });
    expect(getDeliveryStatus).toHaveBeenCalledTimes(3);

    // Terminal: no further polling (throttle-friendly).
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(getDeliveryStatus).toHaveBeenCalledTimes(3);
  });

  it('load error surfaces and stops polling; missing ticket id fetches nothing', async () => {
    vi.useFakeTimers();
    getDeliveryStatus.mockRejectedValue(new Error('down'));
    const bad = renderHook(() => useDeliveryStatus('t1', 15_000));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(bad.result.current.error).toBeTruthy();
    expect(bad.result.current.loading).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(getDeliveryStatus).toHaveBeenCalledTimes(1);

    getDeliveryStatus.mockClear();
    const idle = renderHook(() => useDeliveryStatus(null));
    expect(idle.result.current.loading).toBe(false);
    expect(getDeliveryStatus).not.toHaveBeenCalled();
  });

  it('resend forwards overrides and refetches status; failure propagates', async () => {
    getDeliveryStatus.mockResolvedValue({ status: 'failed' });
    resendDelivery.mockResolvedValue({ status: 'pending' });
    const { result } = renderHook(() => useDeliveryStatus('t9', 0));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let returned: unknown;
    await act(async () => {
      returned = await result.current.resend({ channel: 'sms', recipient: '+2348000000000' });
    });
    expect(resendDelivery).toHaveBeenCalledWith('t9', {
      channel: 'sms', recipient: '+2348000000000',
    });
    expect(returned).toEqual({ status: 'pending' });
    await waitFor(() => expect(getDeliveryStatus).toHaveBeenCalledTimes(2));

    resendDelivery.mockRejectedValueOnce(new Error('fraud blocked'));
    await expect(result.current.resend()).rejects.toThrow('fraud blocked');
  });

  it('admin list: realtime polling refreshes, error is distinct from empty', async () => {
    vi.useFakeTimers();
    listAdminDeliveryEvents
      .mockResolvedValueOnce({ data: { data: [{ id: 1 }], meta: { total: 1 } } })
      .mockResolvedValueOnce({ data: { data: [{ id: 1 }, { id: 2 }], meta: { total: 2 } } })
      .mockRejectedValue(new Error('down'));
    const { result, unmount } = renderHook(() =>
      useAdminDeliveryEvents({ status: 'failed' }, { realtime: true, pollMs: 30_000 }),
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.events).toHaveLength(1);
    expect(result.current.meta).toEqual({ total: 1 });
    expect(result.current.error).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.events).toHaveLength(2);

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.error).toBeTruthy();
    expect(result.current.events).toEqual([]);

    unmount();
    const calls = listAdminDeliveryEvents.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(listAdminDeliveryEvents).toHaveBeenCalledTimes(calls);
  });

  it('settings error mapping: taken/code/rate-limit, otherwise caller fallback', () => {
    const err = (status: number, message: string) => ({
      response: { status, data: { message } },
    });
    expect(deliverySettingsErrorMessage(err(422, 'email already registered'), 'fb'))
      .toMatch(/already registered/i);
    expect(deliverySettingsErrorMessage(err(422, 'invalid verification code'), 'fb'))
      .toMatch(/invalid verification code/i);
    expect(deliverySettingsErrorMessage(err(429, 'slow down'), 'fb'))
      .toMatch(/too many changes/i);
    // Unmapped errors return null so the caller uses its own copy —
    // raw server text is never returned by this mapper.
    expect(deliverySettingsErrorMessage(err(500, 'SQLSTATE raw'), 'fb')).toBeNull();
    // PRD 313: offline/network failures get an actionable message
    // instead of the generic caller fallback.
    expect(deliverySettingsErrorMessage(new Error('Network Error'), 'fb'))
      .toMatch(/could not reach the server/i);
  });
});

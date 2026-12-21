import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const getOrganizerPayouts = vi.hoisted(() => vi.fn());
const getOrganizerPayoutSummary = vi.hoisted(() => vi.fn());
vi.mock('../services', () => ({
  payoutService: {
    getOrganizerPayouts: (...a: unknown[]) => getOrganizerPayouts(...a),
    getOrganizerPayoutSummary: (...a: unknown[]) => getOrganizerPayoutSummary(...a),
  },
}));

// @ts-ignore JS module
import { payoutErrorMessage, withTransientRetry } from '../utils/payoutErrors';
// @ts-ignore JS module
import { usePayouts } from '../hooks/usePayouts';

const err = (status: number, message = 'raw', headers: Record<string, string> = {}) =>
  ({ response: { status, data: { message }, headers } });

describe('PRD 319 payout error handling', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('mapping: 400 field, 403, 429, 500+support, network plain', () => {
    expect(payoutErrorMessage(
      { response: { status: 400, data: { errors: { start_date: ['Start date must be before end date'] } } } }, 'x',
    )).toMatch(/Start date must be before end date/);
    expect(payoutErrorMessage(err(403, 'raw'), 'x')).toMatch(/Access Denied/);
    expect(payoutErrorMessage(err(429, 'raw'), 'x')).toMatch(/Too many requests — please wait a moment/);
    expect(payoutErrorMessage(err(500, 'SQLSTATE'), 'x')).not.toMatch(/SQLSTATE/);
    expect(payoutErrorMessage(err(500, 'SQLSTATE'), 'x')).toMatch(/Something went wrong/);
    expect(payoutErrorMessage(new Error('Network Error'), 'Failed to load payouts.')).toBe('Failed to load payouts.');
  });

  it('retry: transient 5xx retries with backoff, permanent 403 does not, 429 honors Retry-After', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fn = vi.fn()
      .mockRejectedValueOnce(err(500))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValue('ok');
    await expect(withTransientRetry(fn, { sleep })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);

    const permanent = vi.fn().mockRejectedValue(err(403));
    await expect(withTransientRetry(permanent, { sleep })).rejects.toBeTruthy();
    expect(permanent).toHaveBeenCalledTimes(1);

    const limited = vi.fn()
      .mockRejectedValueOnce(err(429, 'raw', { 'retry-after': '3' }))
      .mockResolvedValue('ok');
    await expect(withTransientRetry(limited, { sleep })).resolves.toBe('ok');
    expect(sleep).toHaveBeenLastCalledWith(3000);
  });

  it('60s background refresh failure is silent and keeps rows', async () => {
    vi.useFakeTimers();
    getOrganizerPayouts.mockResolvedValue({ data: [{ id: 1 }], meta: { total: 1 } });
    getOrganizerPayoutSummary.mockResolvedValue({});
    const { result } = renderHook(() => usePayouts({}));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.payouts).toHaveLength(1);
    getOrganizerPayouts.mockRejectedValue(err(403, 'raw'));
    getOrganizerPayoutSummary.mockRejectedValue(err(403, 'raw'));
    await act(async () => { vi.advanceTimersByTime(60000); await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.error).toBeNull();
    expect(result.current.summaryError).toBeNull();
    expect(result.current.payouts).toHaveLength(1);
  });
});

import React from 'react';
import { render, screen, fireEvent, act as rtlAct } from '@testing-library/react';
// @ts-ignore JS module
import PayoutFailureDialog, { payoutRetryBackoffSeconds } from '../components/PayoutFailureDialog';

describe('PRD 319 payout failure dialog + retry backoff', () => {
  afterEach(() => vi.useRealTimers());

  it('backoff doubles and caps at 30s', () => {
    expect(payoutRetryBackoffSeconds(1)).toBe(2);
    expect(payoutRetryBackoffSeconds(2)).toBe(4);
    expect(payoutRetryBackoffSeconds(3)).toBe(8);
    expect(payoutRetryBackoffSeconds(10)).toBe(30);
  });

  it('shows reason, gates Retry behind backoff, then retries on confirm', () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    const onClose = vi.fn();
    render(
      <PayoutFailureDialog
        failure={{ title: 'Payout action failed', message: 'Something went wrong — our team has been notified.', attempt: 1 }}
        onRetry={onRetry}
        onClose={onClose}
      />,
    );
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(/Something went wrong/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing was charged or paid/)).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: /Retry in 2s/ });
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(onRetry).not.toHaveBeenCalled();
    rtlAct(() => { vi.advanceTimersByTime(2000); });
    const ready = screen.getByRole('button', { name: 'Retry' });
    expect(ready).not.toBeDisabled();
    fireEvent.click(ready);
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

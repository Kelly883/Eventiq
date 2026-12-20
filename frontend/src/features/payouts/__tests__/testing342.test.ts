import { describe, expect, it, vi, afterEach } from 'vitest';

import { getDateRange, getDateRangeOptions } from '../utils/dateRanges';
import {
  coolingOffMessage, formatCurrency, formatPayoutMethod, formatStatus, isCoolingOff,
} from '../utils/formatting';

/**
 * Step 342 payouts testing gaps (prompt body is empty; scope is the
 * revenue-settlement flow it names). Already covered elsewhere:
 * settlement math/idempotency/hold/minimum (SettlementEngineTest),
 * organizer list/summary auth+filters+pagination (PayoutListEndpointTest),
 * admin approve/process/retry + maker-checker (PayoutBlockersTest,
 * payouts.test), reject/cancel/fail transitions
 * (Testing341To345GapsTest), fee/share/net calculations
 * (calculations.test), error mapping/retry (errorHandling319).
 */
describe('step 342 payout date ranges', () => {
  afterEach(() => vi.useRealTimers());

  it('offers the preset ranges the filter bar renders', () => {
    expect(getDateRangeOptions().map((o) => o.value))
      .toEqual(['7d', '30d', '90d', 'this_month', 'last_month', 'this_year', 'custom']);
  });

  it('presets resolve against today; custom/unknown stay open-ended', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 20, 15, 30)); // 20 Dec 2026 local
    const today = new Date(2026, 11, 20);
    expect(getDateRange('7d')).toEqual({ start: new Date(2026, 11, 13), end: today });
    expect(getDateRange('30d').start).toEqual(new Date(2026, 10, 20));
    expect(getDateRange('this_month')).toEqual({ start: new Date(2026, 11, 1), end: today });
    expect(getDateRange('last_month'))
      .toEqual({ start: new Date(2026, 10, 1), end: new Date(2026, 10, 30) });
    expect(getDateRange('this_year')).toEqual({ start: new Date(2026, 0, 1), end: today });
    expect(getDateRange('custom')).toEqual({ start: null, end: null });
    expect(getDateRange('banana')).toEqual({ start: null, end: null });
  });
});

describe('step 342 payout formatting', () => {
  it('status/method labels cover every settlement state, unknown passes through', () => {
    for (const [raw, label] of [
      ['pending', 'Pending'], ['calculated', 'Calculated'], ['approved', 'Approved'],
      ['processing', 'Processing'], ['completed', 'Completed'], ['failed', 'Failed'],
      ['cancelled', 'Cancelled'],
    ]) expect(formatStatus(raw)).toBe(label);
    expect(formatStatus('held_for_review')).toBe('held_for_review');
    expect(formatStatus(null)).toBe('Unknown');
    expect(formatPayoutMethod('bank_transfer')).toBe('Bank Transfer');
    expect(formatPayoutMethod('paystack')).toBe('Paystack');
    expect(formatPayoutMethod(null)).toBe('—');
  });

  it('currency formatting never renders NaN for junk amounts', () => {
    expect(formatCurrency('8750', 'NGN')).toContain('8,750');
    expect(formatCurrency('not-a-number')).toContain('0');
    expect(formatCurrency(null, 'usd')).toContain('0');
    expect(formatCurrency(100, 'TOOLONGCODE')).toContain('100');
  });

  it('cooling-off and retry-backoff messages only while in the future', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    const cooling = { status: 'approved', cooling_off_until: '2026-12-21T12:00:00Z' };
    expect(coolingOffMessage(cooling, now)).toContain('Cooling-off until');
    expect(isCoolingOff(cooling, now)).toBe(true);
    expect(coolingOffMessage({ ...cooling, cooling_off_until: '2026-12-19T12:00:00Z' }, now))
      .toBeNull();
    const failed = { status: 'failed', next_retry_at: '2026-12-20T13:00:00Z' };
    expect(coolingOffMessage(failed, now)).toContain('Retry backoff until');
    expect(isCoolingOff(failed, now)).toBe(false);
    expect(coolingOffMessage({ status: 'pending' }, now)).toBeNull();
    expect(coolingOffMessage(null, now)).toBeNull();
  });
});

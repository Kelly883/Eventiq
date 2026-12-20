import { describe, expect, it } from 'vitest';
import { calculateRefundAmount, refundBreakdown } from '../refundCalculator';
import { formatRefundDate } from '../dateUtils';
describe('refund utils', () => {
  it('applies before/after percentages, clamps and rounds', () => {
    const p = { refund_percentage_before_event: 80, refund_percentage_after_event_start: 25 };
    expect(calculateRefundAmount(10000, p)).toBe(8000);
    expect(calculateRefundAmount(10000, p, { eventStarted: true })).toBe(2500);
    expect(calculateRefundAmount(99.99, { refund_percentage_before_event: 150 })).toBe(99.99);
    expect(calculateRefundAmount(-5, p)).toBe(0);
    expect(refundBreakdown(100, p)).toEqual({ original: 100, refund: 80, retained: 20, percentage: 80 });
  });
  it('formats dates safely', () => {
    expect(formatRefundDate(null)).toBe('—');
    expect(formatRefundDate('not-a-date')).toBe('—');
    expect(formatRefundDate('2026-12-20T12:00:00Z', 'en-GB')).toContain('2026');
  });
});

import { describe, expect, it } from 'vitest';
import {
  calculateTrend,
  formatCurrency,
  formatTimestamp,
} from '../dashboardUtils';

describe('dashboardUtils', () => {
  it('formats currency and never renders NaN', () => {
    expect(formatCurrency(1500, 'NGN')).toContain('1,500');
    expect(formatCurrency(Number.NaN, 'NGN')).toContain('0');
    expect(formatCurrency(10, 'USD', 'en-US')).toContain('10');
  });

  it('mirrors the backend trend shape', () => {
    expect(calculateTrend(150, 100)).toEqual({
      direction: 'up',
      percentageChange: 50,
      delta: 50,
    });
    expect(calculateTrend(50, 100)).toEqual({
      direction: 'down',
      percentageChange: -50,
      delta: -50,
    });
    expect(calculateTrend(10, 0)).toEqual({
      direction: 'up',
      percentageChange: 100,
      delta: 10,
    });
    expect(calculateTrend(0, 0)).toEqual({
      direction: 'flat',
      percentageChange: 0,
      delta: 0,
    });
    expect(calculateTrend(Number.NaN, Number.NaN).direction).toBe('flat');
  });

  it('formats timestamps relatively, then absolutely, never Invalid Date', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    expect(formatTimestamp('2026-12-20T11:59:30Z', now)).toBe('just now');
    expect(formatTimestamp('2026-12-20T11:30:00Z', now)).toBe('30m ago');
    expect(formatTimestamp('2026-12-20T09:00:00Z', now)).toBe('3h ago');
    expect(formatTimestamp('2026-12-18T12:00:00Z', now)).toBe('2d ago');
    expect(formatTimestamp('2026-11-01T12:00:00Z', now)).toContain('2026');
    expect(formatTimestamp('not-a-date', now)).toBe('');
    expect(formatTimestamp(null, now)).toBe('');
    expect(formatTimestamp(undefined, now)).toBe('');
  });
});

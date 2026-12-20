import { describe, expect, it } from 'vitest';
import { formatConversionRate, formatRevenue, getTrendIndicator } from '../analyticsFormat';
describe('analyticsFormat', () => {
  it('formats', () => {
    expect(formatRevenue(1500.5, 'USD')).toContain('1,500.50');
    expect(formatConversionRate(0.123)).toBe('12.3%');
    expect(getTrendIndicator(2,1)).toBe('up');
    expect(getTrendIndicator(1,2)).toBe('down');
    expect(getTrendIndicator(1,1)).toBe('flat');
  });
});

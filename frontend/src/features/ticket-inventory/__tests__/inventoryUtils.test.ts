import { describe, it, expect } from 'vitest';

import {
  formatUtilizationPercentage,
  calculateLowStock,
  formatQuantityDelta,
} from '../utils/inventoryUtils';

describe('formatUtilizationPercentage', () => {
  it('rounds sold/allocated to a whole percentage', () => {
    expect(formatUtilizationPercentage(40, 100)).toBe('40%');
    expect(formatUtilizationPercentage(1, 3)).toBe('33%');
    expect(formatUtilizationPercentage(100, 100)).toBe('100%');
  });

  it('returns 0% for empty or invalid totals instead of NaN%', () => {
    expect(formatUtilizationPercentage(0, 0)).toBe('0%');
    expect(formatUtilizationPercentage(5, 0)).toBe('0%');
    expect(formatUtilizationPercentage(undefined as unknown as number, undefined as unknown as number)).toBe('0%');
    expect(formatUtilizationPercentage('x' as unknown as number, 'y' as unknown as number)).toBe('0%');
  });
});

describe('calculateLowStock', () => {
  it('matches backend is_low_stock: 0 < available <= threshold', () => {
    expect(calculateLowStock(10)).toBe(true);
    expect(calculateLowStock(1)).toBe(true);
    expect(calculateLowStock(11)).toBe(false);
    expect(calculateLowStock(5, 5)).toBe(true);
    expect(calculateLowStock(6, 5)).toBe(false);
  });

  it('does not count sold-out tiers as low stock', () => {
    expect(calculateLowStock(0)).toBe(false);
    expect(calculateLowStock({ totalAvailable: 0 })).toBe(false);
  });

  it('accepts summary/detail tier rows (available / totalAvailable)', () => {
    expect(calculateLowStock({ available: 3 })).toBe(true);
    expect(calculateLowStock({ totalAvailable: 3 })).toBe(true);
    expect(calculateLowStock({ totalAvailable: 50, available: 3 })).toBe(false);
  });

  it('never throws on missing input', () => {
    expect(calculateLowStock(null)).toBe(false);
    expect(calculateLowStock(undefined)).toBe(false);
    expect(calculateLowStock({})).toBe(false);
  });
});

describe('formatQuantityDelta', () => {
  it('signs positive and zero deltas, keeps negative sign', () => {
    expect(formatQuantityDelta(20)).toBe('+20');
    expect(formatQuantityDelta(0)).toBe('+0');
    expect(formatQuantityDelta(-5)).toBe('-5');
    expect(formatQuantityDelta(undefined as unknown as number)).toBe('0');
  });
});

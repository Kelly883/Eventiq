import { describe, expect, it } from 'vitest';
import { compareTiers, formatPrice, getRemainingQuantity, sortTiersByPrice } from '../index.js';

describe('ticketing utils', () => {
  it('formats prices currency-aware and guards non-finite', () => {
    expect(formatPrice(5000)).toContain('5,000');
    expect(formatPrice(50, 'USD')).toContain('50');
    expect(formatPrice(Number.NaN)).toBe('—');
  });
  it('remaining quantity is not recursive and floors at zero', () => {
    expect(getRemainingQuantity({ quantity: 10, sold_count: 3 })).toBe(7);
    expect(getRemainingQuantity({ quantity: 2, sold_count: 5 })).toBe(0);
  });
  it('compares tiers by effective price then order', () => {
    const tiers = [
      { name: 'VIP', price: 20000, tier_order: 2 },
      { name: 'Regular', price: 5000, tier_order: 1 },
      { name: 'Early', price: 8000, early_bird_price: 4000, early_bird_end_date: '2999-01-01', tier_order: 0 },
    ];
    expect(sortTiersByPrice(tiers).map((t: { name: string }) => t.name)).toEqual(['Early', 'Regular', 'VIP']);
    expect(compareTiers(tiers[1], tiers[0])).toBeLessThan(0);
  });
});

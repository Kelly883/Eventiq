import { describe, expect, it } from 'vitest';
import { calculateNetAmount, calculateOrganizerShare, calculatePlatformFee, sumPayoutsByStatus } from '../calculations';
describe('payout calculations', () => {
  it('rounds and clamps', () => {
    expect(calculatePlatformFee(10000, 10)).toBe(1000);
    expect(calculatePlatformFee('99.99', 150)).toBe(99.99);
    expect(calculateOrganizerShare(100, 150)).toBe(0);
    expect(calculateNetAmount(100, 10, 5)).toBe(85);
    expect(calculateNetAmount('x')).toBe(0);
  });
  it('sums only matching status safely', () => {
    expect(sumPayoutsByStatus([{status:'paid',amount:'10.10'},{status:'paid',amount:5},{status:'pending',amount:99},null], 'paid')).toBe(15.1);
    expect(sumPayoutsByStatus(null, 'paid')).toBe(0);
  });
});

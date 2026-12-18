import { describe, it, expect } from 'vitest';
// @ts-expect-error plain JS utils
import { rawEventStatus, editableEventStatus, publishToggleStatus } from '../eventStatus';
// @ts-expect-error plain JS utils
import { tierPriceError, tierQuantityError, validateEventTiers, TIER_PRICE_ERROR } from '../tierValidation';

describe('eventStatus normalization (API live/past vs stored published/archived)', () => {
  it('normalizes display statuses to stored values', () => {
    expect(rawEventStatus({ status: 'live', raw_status: 'published' })).toBe('published');
    expect(rawEventStatus({ status: 'live' })).toBe('published');
    expect(rawEventStatus({ status: 'past' })).toBe('archived');
    expect(rawEventStatus({ status: 'draft' })).toBe('draft');
  });

  it('only draft/published are editable or toggleable', () => {
    expect(editableEventStatus({ status: 'live' })).toBe('published');
    expect(editableEventStatus({ status: 'draft' })).toBe('draft');
    expect(editableEventStatus({ status: 'past' })).toBe('');
    expect(editableEventStatus({ status: 'cancelled' })).toBe('');
    expect(publishToggleStatus({ status: 'draft' })).toBe('published');
    expect(publishToggleStatus({ status: 'live', raw_status: 'published' })).toBe('draft');
    expect(publishToggleStatus({ status: 'past' })).toBeNull();
    expect(publishToggleStatus({ status: 'flagged' })).toBeNull();
  });
});

describe('tier price/quantity validation (no free tiers, no zero stock)', () => {
  it('rejects blank, zero and negative prices with a clear message', () => {
    expect(tierPriceError('')).toBe(TIER_PRICE_ERROR);
    expect(tierPriceError(null)).toBe(TIER_PRICE_ERROR);
    expect(tierPriceError('0')).toBe(TIER_PRICE_ERROR);
    expect(tierPriceError(0)).toBe(TIER_PRICE_ERROR);
    expect(tierPriceError('-5')).toBe(TIER_PRICE_ERROR);
    expect(tierPriceError('2500')).toBeNull();
    expect(tierPriceError('0.01')).toBeNull();
  });

  it('blank quantity: required for new tiers, keep-current for existing', () => {
    expect(tierQuantityError({ quantity: '' })).not.toBeNull();
    expect(tierQuantityError({ id: 3, quantity: '' })).toBeNull();
    expect(tierQuantityError({ id: 3, quantity: '0' })).not.toBeNull();
    expect(tierQuantityError({ quantity: '10' })).toBeNull();
    expect(tierQuantityError({ id: 3, quantity: '2', sold_count: 5 })).toMatch(/5 already sold/);
  });

  it('validateEventTiers keys errors per tier field', () => {
    const errors = validateEventTiers([
      { name: 'Regular', price: '', quantity: '' },
      { id: 9, name: 'VIP', price: '5000', quantity: '' },
    ]);
    expect(errors['tierPrice-0']).toBe(TIER_PRICE_ERROR);
    expect(errors['tierQuantity-0']).toBeTruthy();
    expect(errors['tierPrice-1']).toBeUndefined();
    expect(errors['tierQuantity-1']).toBeUndefined();
  });
});

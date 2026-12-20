import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const getTicketTiers = vi.fn();
vi.mock('../../services/ticketingService', () => ({
  ticketingService: { getTicketTiers: (...a: unknown[]) => getTicketTiers(...a) },
}));

// @ts-ignore JS hook
import { useTicketTiers } from '../useTicketTiers';
// @ts-ignore JS util
import { validateTicketTiers } from '../../utils/ticketingErrors';

describe('step 333 ticket tiers testing gaps', () => {
  beforeEach(() => getTicketTiers.mockReset());

  it('loads event + tiers and resolves loading', async () => {
    getTicketTiers.mockResolvedValue({ event: { id: 5 }, tiers: [{ id: 1, name: 'GA' }] });
    const { result } = renderHook(() => useTicketTiers(5));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.event).toEqual({ id: 5 });
    expect(result.current.tiers).toEqual([{ id: 1, name: 'GA' }]);
    expect(result.current.error).toBeNull();
  });

  it('missing event id errors without calling the API', async () => {
    const { result } = renderHook(() => useTicketTiers(null));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Missing event ID');
    expect(getTicketTiers).not.toHaveBeenCalled();
  });

  it('API failure surfaces the server message, not a stuck spinner', async () => {
    getTicketTiers.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { response: { data: { message: 'Forbidden' } } }));
    const { result } = renderHook(() => useTicketTiers(5));
    await act(async () => {});
    await waitFor(() => expect(result.current.error).toBe('Forbidden'));
    expect(result.current.loading).toBe(false);
    expect(result.current.tiers).toEqual([]);
  });

  it('a slow response for the previous event cannot overwrite the current one', async () => {
    let resolveOld!: (v: unknown) => void;
    getTicketTiers
      .mockImplementationOnce(() => new Promise((r) => { resolveOld = r; }))
      .mockResolvedValueOnce({ event: { id: 2 }, tiers: [{ id: 2, name: 'New' }] });

    const { result, rerender } = renderHook(({ id }) => useTicketTiers(id), {
      initialProps: { id: 1 },
    });
    rerender({ id: 2 });
    await waitFor(() => expect(result.current.tiers).toEqual([{ id: 2, name: 'New' }]));

    await act(async () => {
      resolveOld({ event: { id: 1 }, tiers: [{ id: 1, name: 'Stale' }] });
    });
    expect(result.current.event).toEqual({ id: 2 });
    expect(result.current.tiers).toEqual([{ id: 2, name: 'New' }]);
    expect(result.current.loading).toBe(false);
  });

  it('validateTicketTiers mirrors backend min/max purchase rules', () => {
    const base = { name: 'GA', price: '1000', quantity: '10' };
    expect(validateTicketTiers([{ ...base, min_purchase: 5, max_purchase: 2 }])['max_purchase-0'])
      .toMatch(/at least min/);
    expect(validateTicketTiers([{ ...base, min_purchase: 0 }])['min_purchase-0']).toBeTruthy();
    expect(validateTicketTiers([{ ...base, max_purchase: 1.5 }])['max_purchase-0']).toBeTruthy();
    expect(validateTicketTiers([{ ...base, min_purchase: 2, max_purchase: 2 }])).toEqual({});
    expect(validateTicketTiers([{ ...base, min_purchase: '', max_purchase: null }])).toEqual({});
  });

  it('validateTicketTiers rejects negative price and equal sales dates', () => {
    const errors = validateTicketTiers([{
      name: 'GA', price: '-5', quantity: '10',
      sales_start_date: '2027-01-01', sales_end_date: '2027-01-01',
      max_per_customer: 2.5,
    }]);
    expect(errors['price-0']).toBeTruthy();
    expect(errors['sales_end_date-0']).toBeTruthy();
    expect(errors['max_per_customer-0']).toBeTruthy();
  });
});

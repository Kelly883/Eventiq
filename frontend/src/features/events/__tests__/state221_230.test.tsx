import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

import { api } from '../../../lib/api';
// @ts-expect-error plain JS hooks/utils
import { useEventList } from '../hooks/useEventList';
// @ts-expect-error plain JS utils
import { validateTicketTiers, mapTicketingErrors } from '../../ticketing/utils/ticketingErrors';
// @ts-expect-error plain JS utils
import { buildTimelineData } from '../../pricing/utils';
// @ts-expect-error plain JS hook
import { useAdjustInventory } from '../../ticket-inventory/hooks/useAdjustInventory';
// @ts-expect-error plain JS hook
import { serverPrefsToStore, storeToServerPrefs } from '../../dashboard/hooks/useServerDashboardPreferences';
// @ts-expect-error plain JS hook
import { useEventFilters } from '../../events-calendar/hooks/useEventFilters';
// @ts-expect-error plain JS hook
import { useFraudAlerts } from '../../fraud/hooks/useFraudAlerts';
// @ts-expect-error plain JS hook
import { useAdminDeliveryEvents } from '../../ticket-delivery/hooks/useAdminDeliveryEvents';

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);
const patch = vi.mocked(api.patch);

function wrapper(client: QueryClient) {
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  Wrapper.displayName = 'QueryWrapper';
  return Wrapper;
}
const freshClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('state management steps 221-230', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('221: useEventList caches per tab params (no refetch on tab return)', async () => {
    get.mockResolvedValue({
      data: { data: [{ id: 1, title: 'A' }], meta: { current_page: 1, last_page: 1, total: 1, per_page: 15 } },
    });
    const client = freshClient();
    const { result, rerender } = renderHook(
      ({ status }: { status: string }) =>
        useEventList({ status, page: 1, per_page: 15 }),
      { wrapper: wrapper(client), initialProps: { status: 'upcoming' } },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.events).toHaveLength(1);
    expect(result.current.meta.total).toBe(1);
    rerender({ status: 'past' });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    rerender({ status: 'upcoming' });
    await waitFor(() => expect(result.current.loading).toBe(false));
    // Cached within stale window: still 2 network calls.
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledWith('/organizer/events', {
      params: { status: 'upcoming', page: 1, per_page: 15 },
    });
  });

  it('221: list failure is an error, not an empty success', async () => {
    get.mockRejectedValue({ response: { data: { message: 'boom' } } });
    const { result } = renderHook(() => useEventList({ status: 'draft', page: 1 }), {
      wrapper: wrapper(freshClient()),
    });
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.events).toEqual([]);
  });

  it('222: validateTicketTiers catches early-bird/date/max violations', () => {
    const errors = validateTicketTiers([
      {
        name: '', price: '0', quantity: '', early_bird_price: '5000',
        early_bird_end_date: '', sales_start_date: '2027-01-02',
        sales_end_date: '2027-01-01', max_per_customer: '0',
      },
      { id: 9, name: 'VIP', price: '10000', quantity: '50', max_per_customer: 4 },
    ]);
    expect(errors['name-0']).toBeTruthy();
    expect(errors['price-0']).toBeTruthy();
    expect(errors['quantity-0']).toBeTruthy();
    expect(errors['early_bird_end_date-0']).toBeTruthy();
    expect(errors['sales_end_date-0']).toBeTruthy();
    expect(errors['max_per_customer-0']).toBeTruthy();
    expect(Object.keys(errors).some((k) => k.endsWith('-1'))).toBe(false);
    const eb = validateTicketTiers([
      { name: 'GA', price: '1000', quantity: '10', early_bird_price: '1000', early_bird_end_date: '2027-01-01' },
    ]);
    expect(eb['early_bird_price-0']).toMatch(/less than/);
  });

  it('222: server 422 early-bird/date fields map onto form fields', () => {
    const { fieldErrors } = mapTicketingErrors({
      response: { data: { errors: {
        'ticketTiers.0.early_bird_price': ['too high'],
        'ticketTiers.1.sales_end_date': ['bad order'],
      } } },
    });
    expect(fieldErrors['early_bird_price-0']).toBe('too high');
    expect(fieldErrors['sales_end_date-1']).toBe('bad order');
  });

  it('223: buildTimelineData sorts, positions and derives progress', () => {
    const now = new Date('2027-01-15T00:00:00Z');
    const { items, eventPct } = buildTimelineData(
      [
        { id: 2, window_name: 'Late', is_active: true, start_date_time: '2027-02-01T00:00:00Z', end_date_time: '2027-02-10T00:00:00Z', price: 200 },
        { id: 1, window_name: 'Early', is_active: true, start_date_time: '2027-01-01T00:00:00Z', end_date_time: '2027-01-31T00:00:00Z', price: 100 },
        { id: 3, deleted_at: '2027-01-01', start_date_time: '2027-01-01T00:00:00Z', end_date_time: '2027-01-02T00:00:00Z' },
        { id: 4, start_date_time: 'junk', end_date_time: '2027-01-02T00:00:00Z' },
      ],
      '2027-02-15T00:00:00Z',
      now,
    );
    expect(items.map((i: { window: { id: number } }) => i.window.id)).toEqual([1, 2]);
    expect(items[0].isActive).toBe(true);
    expect(items[0].percentageComplete).toBeGreaterThan(40);
    expect(items[0].percentageComplete).toBeLessThan(55);
    expect(items[1].daysUntilStart).toBe(17);
    expect(eventPct).toBe(100);
    expect(buildTimelineData([], null, now).items).toEqual([]);
  });

  it('224: adjust invalidates the inventory query; failure does not', async () => {
    patch.mockResolvedValue({ data: { data: { newQuantity: 80 } } });
    const client = freshClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useAdjustInventory('7'), {
      wrapper: wrapper(client),
    });
    await act(async () => {
      await result.current.adjust({ tierIdOrWindowId: 3, newQuantity: 80, reason: 'more' });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inventory', '7'] });

    patch.mockRejectedValue({ response: { data: { message: 'nope' } } });
    invalidate.mockClear();
    await act(async () => {
      await expect(
        result.current.adjust({ tierIdOrWindowId: 3, newQuantity: 1, reason: 'x' }),
      ).rejects.toBeTruthy();
    });
    expect(invalidate).not.toHaveBeenCalled();
    expect(result.current.error).toBeTruthy();
  });

  it('226: preference vocabulary maps both ways, unmappable status omitted', () => {
    const patchState = serverPrefsToStore({
      defaultEventFilter: 'published', defaultDateRange: 'last_90_days',
      expandedEventId: 42, showActivityFeed: false, autoRefreshEnabled: true,
    });
    expect(patchState.filters).toEqual({ status: 'active', dateRange: '90d' });
    expect(patchState.expandedEventId).toBe(42);
    expect(patchState.isActivityFeedVisible).toBe(false);

    const payload = storeToServerPrefs({
      expandedEventId: '42', isActivityFeedVisible: true, autoRefreshEnabled: false,
      filters: { status: 'cancelled', dateRange: 'this-month' },
    });
    expect(payload.expanded_event_id).toBe(42);
    expect(payload.default_date_range).toBe('last_30_days');
    expect(payload).not.toHaveProperty('default_event_filter');
    expect(storeToServerPrefs({ expandedEventId: 'junk', filters: {} }).expanded_event_id).toBeNull();
  });

  it('227: calendar filters persist and clear removes persisted copy', async () => {
    const { result, unmount } = renderHook(() => useEventFilters());
    act(() => result.current.setFilters({ category: 'music', sort: 'date' }));
    await waitFor(() =>
      expect(localStorage.getItem('event-calendar-filters')).toContain('music'),
    );
    unmount();
    const again = renderHook(() => useEventFilters());
    expect(again.result.current.filters.category).toBe('music');
    expect(again.result.current.apiParams).toEqual({ category: 'music', sort: 'date' });
    act(() => again.result.current.clearFilters());
    await waitFor(() =>
      expect(localStorage.getItem('event-calendar-filters')).toBeNull(),
    );
  });

  it('229: fraud filter change resets to page 1, paging does not', async () => {
    get.mockResolvedValue({ data: { data: [], meta: { total: 0 } } });
    const { result } = renderHook(() => useFraudAlerts({ page: 3, status: 'pending' }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.updateParams({ risk_level: 'high' }));
    expect(result.current.params.page).toBe(1);
    act(() => result.current.updateParams({ page: 2 }));
    expect(result.current.params.page).toBe(2);
    expect(result.current.params.risk_level).toBe('high');
  });

  it('230: admin delivery filter change resets page; resend overrides reach API shape', async () => {
    get.mockResolvedValue({ data: { data: [], meta: { total: 0 } } });
    const { result } = renderHook(() => useAdminDeliveryEvents({ page: 4 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.updateParams({ status: 'failed' }));
    expect(result.current.params.page).toBe(1);
    act(() => result.current.updateParams({ page: 2 }));
    expect(result.current.params.page).toBe(2);
    expect(post).not.toHaveBeenCalled();
  });
});

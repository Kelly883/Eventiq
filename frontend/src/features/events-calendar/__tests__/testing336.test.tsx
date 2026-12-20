import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const fetchCalendarEvents = vi.fn();
const fetchDayEvents = vi.fn();
vi.mock('../services/eventsCalendarService', () => ({
  eventsCalendarService: {
    fetchCalendarEvents: (...a: unknown[]) => fetchCalendarEvents(...a),
    fetchDayEvents: (...a: unknown[]) => fetchDayEvents(...a),
  },
}));

// @ts-ignore JS hooks
import { useDateSelection } from '../hooks/useDateSelection';
// @ts-ignore JS hooks
import { useEventFilters } from '../hooks/useEventFilters';
// @ts-ignore JS hooks
import { useCalendarEvents } from '../hooks/useCalendarEvents';
// @ts-ignore JS hooks
import { useRealTimeInventory } from '../hooks/useRealTimeInventory';
// @ts-ignore JS utils
import { debounceSearch } from '../utils/calendarUtils';

/**
 * Step 336 calendar testing gaps. Already covered elsewhere: service
 * paging/day/range transport + availability/grouping/debounce basics
 * (eventsCalendarService.test), filter persistence (state221_230),
 * page/modal/grid components (calendar172/200/256, EventCalendarPage),
 * backend calendar endpoints incl. published-only, filters, rate
 * limit, invalid params as 422 (CalendarEndpointsTest,
 * PublicEventsCalendarHardeningTest). Deviation kept: invalid query
 * params are 422, not the PRD's 400.
 */
describe('step 336 calendar testing gaps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });
  afterEach(() => vi.useRealTimers());

  it('date selection accepts Date and YYYY-MM-DD, rejects impossible dates, clears', () => {
    const { result } = renderHook(() => useDateSelection('2026-12-20'));
    expect(result.current.selectedDateKey).toBe('2026-12-20');

    act(() => result.current.setSelectedDate(new Date(2026, 0, 5)));
    expect(result.current.selectedDateKey).toBe('2026-01-05');

    // Impossible calendar date must not roll over into the next month.
    act(() => result.current.setSelectedDate('2026-02-31'));
    expect(result.current.selectedDate).toBeNull();
    expect(result.current.selectedDateKey).toBeNull();

    act(() => result.current.setSelectedDate('2026-12-25'));
    act(() => result.current.clearSelectedDate());
    expect(result.current.selectedDate).toBeNull();
  });

  it('filter apiParams omit empty values but keep false/0; clear resets persisted copy', () => {
    const { result } = renderHook(() => useEventFilters());
    act(() =>
      result.current.setFilters({ category: 'music', search: '', max_price: 0, free: false, city: null }),
    );
    expect(result.current.apiParams).toEqual({ category: 'music', max_price: 0, free: false });
    expect(JSON.parse(localStorage.getItem('event-calendar-filters') as string).category).toBe('music');

    act(() => result.current.clearFilters());
    expect(result.current.filters).toEqual({});
    expect(result.current.apiParams).toEqual({});
    expect(localStorage.getItem('event-calendar-filters')).toBeNull();
  });

  it('corrupt persisted filters degrade to empty instead of crashing', () => {
    localStorage.setItem('event-calendar-filters', '{not json');
    const { result } = renderHook(() => useEventFilters({ category: 'arts' }));
    expect(result.current.filters).toEqual({ category: 'arts' });
  });

  it('changing filters re-queries; a failure is an error with empty data, refetch recovers', async () => {
    fetchCalendarEvents
      .mockResolvedValueOnce([{ id: 1 }])
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([{ id: 2 }]);
    const visible = new Date(2026, 11, 15);
    const { result, rerender } = renderHook(
      ({ filters }: { filters: Record<string, string> }) => useCalendarEvents(visible, filters),
      { initialProps: { filters: {} } },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toEqual([{ id: 1 }]);

    rerender({ filters: { category: 'music' } });
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.data).toEqual([]);
    expect(fetchCalendarEvents).toHaveBeenLastCalledWith(visible, { category: 'music' });

    act(() => result.current.refetch());
    await waitFor(() => expect(result.current.data).toEqual([{ id: 2 }]));
    expect(result.current.error).toBeNull();
  });

  it('inventory polls on interval, stops on unmount, keeps last known on poll failure', async () => {
    vi.useFakeTimers();
    fetchDayEvents
      .mockResolvedValueOnce([
        { id: 7, total_available: 40, total_sold: 10, availability_status: 'available' },
      ])
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValue([
        { id: 7, total_available: 0, total_sold: 50, availability_status: 'sold_out' },
      ]);
    const { result, unmount } = renderHook(() =>
      useRealTimeInventory(7, '2026-12-20', 30_000),
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.inventory).toEqual({
      totalAvailable: 40, totalSold: 10, availabilityStatus: 'available',
    });
    expect(result.current.error).toBeNull();

    // Poll failure after a good load: keep showing last known, no error.
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.inventory?.totalAvailable).toBe(40);
    expect(result.current.error).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.inventory?.availabilityStatus).toBe('sold_out');
    expect(fetchDayEvents).toHaveBeenCalledTimes(3);

    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(fetchDayEvents).toHaveBeenCalledTimes(3);
  });

  it('inventory initial failure surfaces error; no event/date means no fetch', async () => {
    fetchDayEvents.mockRejectedValue(new Error('down'));
    const bad = renderHook(() => useRealTimeInventory(7, '2026-12-20'));
    await waitFor(() => expect(bad.result.current.loading).toBe(false));
    expect(bad.result.current.error).toBeTruthy();
    expect(bad.result.current.inventory).toBeNull();

    fetchDayEvents.mockClear();
    const idle = renderHook(() => useRealTimeInventory(null, null));
    expect(idle.result.current.loading).toBe(false);
    expect(fetchDayEvents).not.toHaveBeenCalled();
  });

  it('debounced search cancel drops the pending call', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounceSearch(fn, 300);
    debounced('lagos');
    debounced.cancel();
    vi.advanceTimersByTime(1_000);
    expect(fn).not.toHaveBeenCalled();
  });
});

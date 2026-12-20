import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../lib/api', () => ({ api: { get: vi.fn() } }));

import { api } from '../../../../lib/api';
import { eventsCalendarService } from '../eventsCalendarService';
import {
  calculateAvailabilityStatus,
  debounceSearch,
  formatDate,
  groupEventsByDate,
} from '../../utils/calendarUtils';

const get = vi.mocked(api.get);
const page = (rows: unknown[], lastPage = 1) => ({
  data: { success: true, data: { events: { data: rows, current_page: 1, last_page: lastPage, total: rows.length } } },
});

describe('eventsCalendarService', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('pages through the month endpoint and unwraps rows', async () => {
    get.mockResolvedValueOnce(page([{ id: 1 }], 2)).mockResolvedValueOnce(page([{ id: 2 }], 2));
    const events = await eventsCalendarService.fetchCalendarEvents(new Date(2026, 11, 15));
    expect(events.map((e: { id: number }) => e.id)).toEqual([1, 2]);
    expect(get.mock.calls[0][0]).toBe('/events/public/calendar');
    expect((get.mock.calls[0][1] as { params: { per_page: number } }).params.per_page).toBe(200);
  });

  it('day and range endpoints use local date keys', async () => {
    get.mockResolvedValue(page([]));
    await eventsCalendarService.fetchDayEvents(new Date(2026, 11, 20));
    expect(get.mock.calls[0][0]).toBe('/events/public/calendar/day/2026-12-20');
    await eventsCalendarService.fetchEventRange('2026-12-01', '2026-12-31');
    expect(get.mock.calls[1][0]).toBe('/events/public/calendar/range');
    expect((get.mock.calls[1][1] as { params: { start_date: string } }).params.start_date).toBe('2026-12-01');
  });

  it('propagates errors instead of returning a silent empty calendar', async () => {
    get.mockRejectedValue(new Error('down'));
    let caught: unknown = null;
    try {
      await eventsCalendarService.fetchDayEvents('2026-12-20');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('down');
  });
});

describe('calendarUtils', () => {
  it('availability mirrors backend rules', () => {
    expect(calculateAvailabilityStatus(0, 0)).toBe('unavailable');
    expect(calculateAvailabilityStatus(0, 5)).toBe('sold_out');
    expect(calculateAvailabilityStatus(3, 5)).toBe('low_stock');
    expect(calculateAvailabilityStatus(50, 5)).toBe('available');
  });

  it('groups by local date and formats safely', () => {
    const groups = groupEventsByDate([
      { start_datetime: '2026-12-20T10:00:00' },
      { start_datetime: 'bad' },
    ]);
    expect(Object.keys(groups)).toEqual(['2026-12-20']);
    expect(formatDate('bad')).toBe('');
    expect(formatDate('2026-12-20T10:00:00')).toContain('2026');
  });

  it('debounces search', async () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const debounced = debounceSearch(fn, 200);
    debounced('a');
    debounced('ab');
    vi.advanceTimersByTime(200);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('ab');
    vi.useRealTimers();
  });
});

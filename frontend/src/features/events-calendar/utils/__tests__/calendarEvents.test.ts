import { describe, expect, it } from 'vitest';
import type { CalendarApiEvent } from '../../types';
import {
  calendarMonthParams,
  eventsOnDate,
  localDateKey,
  parseCalendarResponse,
  parseLocalDateKey,
  toCalendarGridEvent,
  toCalendarGridEvents,
} from '../calendarEvents';

const apiEvent = (overrides: Partial<CalendarApiEvent> = {}): CalendarApiEvent => ({
  id: 1,
  organizer_id: 7,
  title: 'Lagos Jazz Night',
  start_datetime: '2026-12-01T19:00:00',
  end_datetime: '2026-12-01T23:00:00',
  venue_name: 'Eko Convention Centre',
  venue_address: 'Lagos',
  status: 'published',
  category: 'Music',
  capacity: 200,
  total_available: 160,
  total_sold: 40,
  min_price: 50,
  max_price: 150,
  popularity: 40,
  availability_status: 'available',
  organizer: { id: 7, displayName: 'Amaka Okonkwo', avatarUrl: null },
  ...overrides,
});

describe('parseCalendarResponse', () => {
  it('unwraps the real envelope { data: { events: { data, last_page } } }', () => {
    const parsed = parseCalendarResponse({
      success: true,
      data: {
        events: {
          data: [apiEvent(), apiEvent({ id: 2 })],
          current_page: 2,
          last_page: 3,
          per_page: 200,
          total: 401,
        },
        summary: [],
        filters: {},
      },
    });
    expect(parsed.events.map((e) => e.id)).toEqual([1, 2]);
    expect(parsed.currentPage).toBe(2);
    expect(parsed.lastPage).toBe(3);
    expect(parsed.total).toBe(401);
  });

  it('returns an empty page for malformed payloads instead of throwing', () => {
    for (const payload of [null, undefined, {}, { data: [] }, { data: { events: [] } }]) {
      expect(parseCalendarResponse(payload)).toEqual({
        events: [],
        currentPage: 1,
        lastPage: 1,
        total: 0,
      });
    }
  });
});

describe('toCalendarGridEvent', () => {
  it('maps start_datetime/end_datetime/title to { start, end, title } Dates', () => {
    const mapped = toCalendarGridEvent(apiEvent());
    expect(mapped).not.toBeNull();
    expect(mapped!.id).toBe(1);
    expect(mapped!.title).toBe('Lagos Jazz Night');
    expect(mapped!.start).toBeInstanceOf(Date);
    expect(localDateKey(mapped!.start)).toBe('2026-12-01');
    expect(mapped!.start.getHours()).toBe(19);
    expect(mapped!.end.getHours()).toBe(23);
    expect(mapped!.availability_status).toBe('available');
    expect(mapped!.resource.title).toBe('Lagos Jazz Night');
  });

  it('drops rows with an unusable start and clamps inverted ends', () => {
    expect(toCalendarGridEvent(apiEvent({ start_datetime: 'not-a-date' }))).toBeNull();
    const clamped = toCalendarGridEvent(
      apiEvent({ end_datetime: '2026-12-01T18:00:00' }),
    );
    expect(clamped!.end.getTime()).toBe(clamped!.start.getTime());
    expect(
      toCalendarGridEvents([apiEvent(), apiEvent({ id: 2, start_datetime: '' })]),
    ).toHaveLength(1);
  });
});

describe('local date keys', () => {
  it('uses the local day, not the UTC day', () => {
    // 00:30 local on Dec 1 is still Nov 30 in UTC for UTC+ zones; the key
    // must stay Dec 1 regardless of the runner timezone.
    expect(localDateKey(new Date(2026, 11, 1, 0, 30))).toBe('2026-12-01');
    expect(parseLocalDateKey('2026-12-01')!.getDate()).toBe(1);
    expect(parseLocalDateKey('2026-02-30')).toBeNull();
    expect(parseLocalDateKey('12/01/2026')).toBeNull();
  });
});

describe('calendarMonthParams', () => {
  it('covers the month grid including spillover weeks, at backend max per_page', () => {
    // Dec 2026: Dec 1 is a Tuesday, Dec 31 a Thursday (Sunday week start).
    const params = calendarMonthParams(new Date(2026, 11, 15));
    expect(params.start_date).toBe('2026-11-29');
    expect(params.end_date).toBe('2027-01-02');
    expect(params.per_page).toBe(200);
    expect(params.timezone).toBeTruthy();
  });
});

describe('eventsOnDate', () => {
  it('filters to the selected day and includes multi-day overlaps', () => {
    const events = [
      apiEvent({ id: 1 }),
      apiEvent({
        id: 2,
        start_datetime: '2026-11-30T20:00:00',
        end_datetime: '2026-12-02T02:00:00',
      }),
      apiEvent({
        id: 3,
        start_datetime: '2026-12-05T10:00:00',
        end_datetime: '2026-12-05T12:00:00',
      }),
    ];
    expect(eventsOnDate(events, '2026-12-01').map((e) => e.id)).toEqual([1, 2]);
    expect(eventsOnDate(events, '2026-12-03')).toEqual([]);
    expect(eventsOnDate(events, 'bogus')).toEqual([]);
  });
});

import { endOfMonth, endOfWeek, startOfMonth, startOfWeek } from 'date-fns';
import type {
  CalendarApiEvent,
  CalendarAvailabilityStatus,
} from '../types';

/**
 * Shape react-big-calendar expects for each event ({ title, start, end }
 * with real Date objects), plus the availability fields the grid styles
 * by and the untouched API row for selection/detail navigation.
 */
export interface CalendarGridEvent {
  id: number;
  title: string;
  start: Date;
  end: Date;
  availability_status: CalendarAvailabilityStatus;
  total_available: number;
  resource: CalendarApiEvent;
}

/** Local (not UTC) YYYY-MM-DD key — toISOString() shifts the day in UTC+ zones. */
export function localDateKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Parse a YYYY-MM-DD key as a local date; null when malformed/impossible. */
export function parseLocalDateKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return localDateKey(date) === key ? date : null;
}

/**
 * Map one CalendarEventResource row to a react-big-calendar event.
 * Returns null for rows without a usable start datetime so a single bad
 * row cannot blank the whole calendar.
 */
export function toCalendarGridEvent(event: CalendarApiEvent): CalendarGridEvent | null {
  const start = new Date(event.start_datetime);
  if (Number.isNaN(start.getTime())) return null;
  const parsedEnd = new Date(event.end_datetime);
  // Missing/inverted end: render as an instant at start rather than
  // handing react-big-calendar a negative-duration event.
  const end =
    Number.isNaN(parsedEnd.getTime()) || parsedEnd.getTime() < start.getTime()
      ? start
      : parsedEnd;
  return {
    id: event.id,
    title: event.title,
    start,
    end,
    availability_status: event.availability_status,
    total_available: event.total_available,
    resource: event,
  };
}

export function toCalendarGridEvents(
  events: readonly CalendarApiEvent[],
): CalendarGridEvent[] {
  return events
    .map(toCalendarGridEvent)
    .filter((event): event is CalendarGridEvent => event !== null);
}

export interface CalendarPage {
  events: CalendarApiEvent[];
  currentPage: number;
  lastPage: number;
  total: number;
}

/**
 * Unwrap the real envelope:
 *   { success, data: { events: { data: [...rows], current_page, last_page, total } } }
 * Anything else yields an empty first page instead of throwing.
 */
export function parseCalendarResponse(payload: unknown): CalendarPage {
  const empty: CalendarPage = { events: [], currentPage: 1, lastPage: 1, total: 0 };
  if (!payload || typeof payload !== 'object') return empty;
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return empty;
  const paginator = (data as { events?: unknown }).events;
  if (!paginator || typeof paginator !== 'object') return empty;
  const rows = (paginator as { data?: unknown }).data;
  if (!Array.isArray(rows)) return empty;
  const num = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const p = paginator as Record<string, unknown>;
  return {
    events: rows as CalendarApiEvent[],
    currentPage: num(p.current_page, 1),
    lastPage: Math.max(1, num(p.last_page, 1)),
    total: num(p.total, rows.length),
  };
}

/**
 * Query params covering the visible month grid, including the spillover
 * days from adjacent months that react-big-calendar renders, in the
 * viewer's timezone (the backend converts local dates to UTC).
 * per_page is the backend maximum; callers page through last_page.
 */
export function calendarMonthParams(visibleDate: Date): {
  start_date: string;
  end_date: string;
  timezone: string;
  per_page: number;
} {
  return {
    start_date: localDateKey(startOfWeek(startOfMonth(visibleDate))),
    end_date: localDateKey(endOfWeek(endOfMonth(visibleDate))),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    per_page: 200,
  };
}

/** API events overlapping the given local calendar day (multi-day aware). */
export function eventsOnDate(
  events: readonly CalendarApiEvent[],
  dateKey: string,
): CalendarApiEvent[] {
  const day = parseLocalDateKey(dateKey);
  if (!day) return [];
  const dayStart = day.getTime();
  const nextDay = new Date(day);
  nextDay.setDate(nextDay.getDate() + 1);
  const dayEnd = nextDay.getTime() - 1;
  return events.filter((event) => {
    const start = new Date(event.start_datetime).getTime();
    if (Number.isNaN(start)) return false;
    const parsedEnd = new Date(event.end_datetime).getTime();
    const end = Number.isNaN(parsedEnd) || parsedEnd < start ? start : parsedEnd;
    return start <= dayEnd && end >= dayStart;
  });
}

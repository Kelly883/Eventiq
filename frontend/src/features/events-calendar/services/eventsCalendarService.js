import { api } from '../../../lib/api';
import { calendarMonthParams, localDateKey, parseCalendarResponse } from '../utils/calendarEvents';

/**
 * Transport for the public calendar endpoints
 * (backend Features/EventsCalendar, throttle:discovery):
 *   GET /events/public/calendar            ?start_date&end_date&timezone
 *   GET /events/public/calendar/day/{date}
 *   GET /events/public/calendar/range      ?start_date&end_date
 * All return { success, data: { events: paginator } }; callers get the
 * unwrapped event rows. Errors propagate — no silent empty calendar.
 */
async function fetchAllPages(path, params) {
  const collected = [];
  let page = 1;
  let lastPage = 1;
  do {
    const res = await api.get(path, { params: { ...params, page } });
    const parsed = parseCalendarResponse(res.data);
    collected.push(...parsed.events);
    lastPage = parsed.lastPage;
    page += 1;
    if (parsed.events.length === 0) break;
  } while (page <= lastPage);
  return collected;
}

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export const eventsCalendarService = {
  /** Events covering the visible month grid of `visibleDate`. */
  fetchCalendarEvents: (visibleDate = new Date(), filters = {}) =>
    fetchAllPages('/events/public/calendar', {
      ...calendarMonthParams(visibleDate),
      ...filters,
    }),

  fetchDayEvents: (date, filters = {}) => {
    const key = typeof date === 'string' ? date : localDateKey(date);
    return fetchAllPages(`/events/public/calendar/day/${key}`, {
      timezone: tz(),
      per_page: 200,
      ...filters,
    });
  },

  fetchEventRange: (startDate, endDate, filters = {}) =>
    fetchAllPages('/events/public/calendar/range', {
      start_date: typeof startDate === 'string' ? startDate : localDateKey(startDate),
      end_date: typeof endDate === 'string' ? endDate : localDateKey(endDate),
      timezone: tz(),
      per_page: 200,
      ...filters,
    }),

  /** Filtered month fetch (category/search/status pass through). */
  applyFilters: (visibleDate, filters = {}) =>
    eventsCalendarService.fetchCalendarEvents(visibleDate, filters),
};

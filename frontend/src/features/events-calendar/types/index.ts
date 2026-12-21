/**
 * Wire types for the public events calendar.
 *
 * Source of truth (backend):
 *   GET /api/events/public/calendar
 *   backend/app/Features/EventsCalendar/Routes/api.php
 *   backend/app/Features/EventsCalendar/Controllers/EventCalendarController.php
 *   backend/app/Features/EventsCalendar/Services/EventCalendarService.php
 *   backend/app/Features/EventsCalendar/Http/Resources/CalendarEventResource.php
 *
 * Response envelope:
 *   { success: true,
 *     data: { events: <Laravel paginator of CalendarEventResource>,
 *             summary: [...], filters: {...} } }
 *
 * There is no banner image or ticket-tier list on this resource — do not
 * invent them in the UI. `min_price`/`max_price` are the effective prices
 * across valid pricing windows, null when none exists (that is not
 * "Free"); `currency` is the tiers' currency and `is_free` is true only
 * for genuinely free events.
 */

export type Category = string;

/** Values CalendarEventResource::computeAvailabilityStatus() can return. */
export type CalendarAvailabilityStatus =
  | 'available'
  | 'low_stock'
  | 'sold_out'
  | 'unavailable';

/** Organizer subset exposed by CalendarEventResource (may be null). */
export interface CalendarOrganizer {
  readonly id: number;
  readonly displayName: string | null;
  readonly avatarUrl: string | null;
}

/** One row of CalendarEventResource, exactly as serialized. */
export interface CalendarApiEvent {
  readonly id: number;
  readonly organizer_id: number;
  readonly title: string;
  /** ISO-8601 datetime string (Event.start_datetime). */
  readonly start_datetime: string;
  /** ISO-8601 datetime string (Event.end_datetime). */
  readonly end_datetime: string;
  readonly venue_name: string | null;
  readonly venue_address: string | null;
  readonly status: string;
  readonly category: string | null;
  readonly capacity: number | null;
  readonly total_available: number;
  readonly total_sold: number;
  readonly min_price: number | null;
  readonly max_price: number | null;
  /** Tier currency for min/max price; may be absent on older payloads. */
  readonly currency?: string | null;
  /** True only when the event is genuinely free. */
  readonly is_free?: boolean;
  readonly popularity: number;
  readonly availability_status: CalendarAvailabilityStatus;
  readonly organizer: CalendarOrganizer | null;
  /** Banner thumbnail (CalendarEventResource); null when no banner. */
  readonly banner_image_url?: string | null;
  readonly image_url?: string | null;
}

/** Back-compat alias; the calendar API event is the only event shape here. */
export type Event = CalendarApiEvent;

/** Laravel LengthAwarePaginator serialization (subset we rely on). */
export interface CalendarPaginator<T> {
  readonly data: readonly T[];
  readonly current_page: number;
  readonly last_page: number;
  readonly per_page: number;
  readonly total: number;
}

/** One row of the events_calendar_summary aggregate in the response. */
export interface CalendarSummaryDay {
  readonly event_date: string;
  readonly total_events: number;
  readonly published_events: number;
  readonly published_capacity: number;
  readonly last_refreshed_at: string | null;
}

/** PRD step 92: one calendar day cell (date + its events + availability). */
export interface CalendarDate {
  readonly date: string;
  readonly events: readonly CalendarApiEvent[];
  readonly totalEvents: number;
  readonly availability: 'available' | 'limited' | 'sold_out' | 'none';
  readonly isToday: boolean;
  readonly isCurrentMonth: boolean;
}

export interface CalendarFiltersEcho {
  readonly start_date: string;
  readonly end_date: string;
  readonly status: string;
  readonly category: string | null;
  readonly location: string | null;
  readonly min_price: number | null;
  readonly max_price: number | null;
  readonly organizer_id: number | null;
  readonly per_page: number;
  readonly sort_by: string;
  readonly sort: string;
  readonly timezone: string;
}

/** GET /events/public/calendar (also /day/{date} and /range). */
export interface CalendarResponse {
  readonly success: boolean;
  readonly data: {
    readonly events: CalendarPaginator<CalendarApiEvent>;
    readonly summary: readonly CalendarSummaryDay[];
    readonly filters: CalendarFiltersEcho;
  };
}

export function formatEventDate(dateString: string): string {
  // Parse date-only strings as local dates so the displayed day does not
  // shift backwards in timezones ahead of UTC.
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  const date = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(dateString);

  if (Number.isNaN(date.getTime())) {
    return dateString;
  }

  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/** Day/range endpoints return the same envelope as the calendar endpoint. */
export type DayDetailResponse = CalendarResponse;
export type RangeResponse = CalendarResponse;

export function getAvailabilityStatus(event: CalendarApiEvent): CalendarAvailabilityStatus {
  return event.availability_status;
}

export function isEventAvailable(event: CalendarApiEvent): boolean {
  return event.availability_status === 'available' || event.availability_status === 'low_stock';
}

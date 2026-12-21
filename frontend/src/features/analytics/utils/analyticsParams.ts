/**
 * URL search-param handling for organizer analytics.
 *
 * The range lives in the URL (startDate / endDate / interval / timezone)
 * so dashboard -> detailed -> back and the comparison page all preserve
 * it, and a deep link loads exactly the range it names. Invalid values
 * fall back to the defaults and are reported in `invalid` so the page
 * can show a notice instead of silently querying something else.
 */

export type AnalyticsInterval = 'day' | 'week' | 'month';

export interface AnalyticsRangeParams {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  interval: AnalyticsInterval;
  timezone: string; // IANA name, sent to the API for bucketing
}

export interface ParsedAnalyticsParams {
  params: AnalyticsRangeParams;
  /** Human-readable descriptions of params that were ignored. */
  invalid: string[];
  /**
   * PRD 309: set when endDate is before startDate. The entered dates are
   * kept (not silently reset) so the user sees and fixes their own
   * input; query hooks stay disabled while this is set, so no API call
   * is made with an invalid range.
   */
  rangeError: string | null;
}

export const RANGE_ORDER_ERROR = 'End date must be on or after start date.';

/** True when the range is ordered and safe to send to the API. */
export function isValidAnalyticsRange(params: AnalyticsRangeParams): boolean {
  return isValidDateString(params.startDate)
    && isValidDateString(params.endDate)
    && params.startDate <= params.endDate;
}

/** Inclusive day count of the range (0 when invalid). */
export function analyticsRangeDays(params: AnalyticsRangeParams): number {
  if (!isValidAnalyticsRange(params)) return 0;
  const start = Date.parse(`${params.startDate}T00:00:00Z`);
  const end = Date.parse(`${params.endDate}T00:00:00Z`);
  return Math.round((end - start) / 86400000) + 1;
}

export const ANALYTICS_INTERVALS: AnalyticsInterval[] = ['day', 'week', 'month'];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateString(value: string | null | undefined): value is string {
  if (!value || !DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function isValidTimezone(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function formatLocalDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Default range: the last 30 days including today, bucketed by day. */
export function defaultAnalyticsParams(now: Date = new Date()): AnalyticsRangeParams {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end);
  start.setDate(start.getDate() - 29);
  return {
    startDate: formatLocalDate(start),
    endDate: formatLocalDate(end),
    interval: 'day',
    timezone: browserTimezone(),
  };
}

export function parseAnalyticsParams(
  search: URLSearchParams | string,
  now: Date = new Date(),
): ParsedAnalyticsParams {
  const searchParams = typeof search === 'string' ? new URLSearchParams(search) : search;
  const defaults = defaultAnalyticsParams(now);
  const invalid: string[] = [];
  const params: AnalyticsRangeParams = { ...defaults };

  const startDate = searchParams.get('startDate');
  if (startDate !== null) {
    if (isValidDateString(startDate)) params.startDate = startDate;
    else invalid.push(`startDate "${startDate}" is not a valid date`);
  }

  const endDate = searchParams.get('endDate');
  if (endDate !== null) {
    if (isValidDateString(endDate)) params.endDate = endDate;
    else invalid.push(`endDate "${endDate}" is not a valid date`);
  }

  let rangeError: string | null = null;
  if (params.startDate > params.endDate) {
    rangeError = RANGE_ORDER_ERROR;
    invalid.push(RANGE_ORDER_ERROR);
  }

  const interval = searchParams.get('interval');
  if (interval !== null) {
    if ((ANALYTICS_INTERVALS as string[]).includes(interval)) {
      params.interval = interval as AnalyticsInterval;
    } else {
      invalid.push(`interval "${interval}" is not one of day, week, month`);
    }
  }

  const timezone = searchParams.get('timezone');
  if (timezone !== null) {
    if (isValidTimezone(timezone)) params.timezone = timezone;
    else invalid.push(`timezone "${timezone}" is not a valid timezone`);
  }

  return { params, invalid, rangeError };
}

/** Serialize range params (plus any extras, e.g. event_ids) to a query string. */
export function analyticsSearch(
  params: AnalyticsRangeParams,
  extra: Record<string, string> = {},
): string {
  const searchParams = new URLSearchParams();
  searchParams.set('startDate', params.startDate);
  searchParams.set('endDate', params.endDate);
  searchParams.set('interval', params.interval);
  searchParams.set('timezone', params.timezone);
  for (const [key, value] of Object.entries(extra)) {
    if (value) searchParams.set(key, value);
  }
  return `?${searchParams.toString()}`;
}

export interface ParsedEventIds {
  ids: number[];
  invalid: boolean;
}

/** Parse `event_ids=1,2,3` for the comparison page; dedupes, keeps order. */
export function parseEventIds(value: string | null | undefined): ParsedEventIds {
  if (!value) return { ids: [], invalid: false };
  const ids: number[] = [];
  let invalid = false;
  for (const part of value.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const id = Number(trimmed);
    if (Number.isInteger(id) && id > 0) {
      if (!ids.includes(id)) ids.push(id);
    } else {
      invalid = true;
    }
  }
  return { ids, invalid };
}

import { localDateKey } from './calendarEvents';

/** Human date label; empty string for unusable input (never "Invalid Date"). */
export function formatDate(value, options = {}) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...options,
  });
}

/**
 * Mirror of backend CalendarEventResource::computeAvailabilityStatus so
 * client-derived rows agree with server rows.
 */
export function calculateAvailabilityStatus(totalAvailable, totalSold = 0, lowStockThreshold = 10) {
  const available = Number(totalAvailable) || 0;
  const sold = Number(totalSold) || 0;
  if (available === 0 && sold === 0) return 'unavailable';
  if (available <= 0) return 'sold_out';
  if (available <= lowStockThreshold) return 'low_stock';
  return 'available';
}

/** Group API events by local start-date key (YYYY-MM-DD). */
export function groupEventsByDate(events = []) {
  const groups = {};
  for (const event of events) {
    const start = new Date(event?.start_datetime);
    if (Number.isNaN(start.getTime())) continue;
    const key = localDateKey(start);
    (groups[key] ??= []).push(event);
  }
  return groups;
}

/** Trailing-edge debounce with cancel, for search inputs. */
export function debounceSearch(fn, waitMs = 300) {
  let timer = null;
  const debounced = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, waitMs);
  };
  debounced.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return debounced;
}

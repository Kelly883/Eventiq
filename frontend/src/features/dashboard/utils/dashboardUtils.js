import { formatCurrency as formatCurrencyIntl } from '../../../lib/currencyUtils';

/**
 * Dashboard formatting helpers.
 *
 * These were empty stubs returning `undefined`; anything importing
 * them rendered blank values. They now delegate to the shared
 * currency formatter and mirror the backend trend shape
 * (`{ direction, percentageChange, delta }` from DashboardController)
 * so frontend-computed trends read the same as API ones.
 */

/**
 * Format an amount in major units. Non-finite amounts render as a
 * zero in the given currency instead of "NaN".
 */
export const formatCurrency = (amount, currency = 'NGN', locale = 'en-NG') => {
  const value = Number(amount);
  return formatCurrencyIntl(
    Number.isFinite(value) ? value : 0,
    currency || 'NGN',
    locale,
  );
};

/**
 * Trend of `current` against `previous`, matching the backend's
 * calculateTrend: percentage change is relative to |previous|, a
 * rise from zero is +100%, and no movement either way is flat.
 * Non-finite inputs are treated as zero rather than propagating NaN
 * into the UI.
 */
export const calculateTrend = (current, previous) => {
  const cur = Number.isFinite(Number(current)) ? Number(current) : 0;
  const prev = Number.isFinite(Number(previous)) ? Number(previous) : 0;
  const delta = Math.round((cur - prev) * 100) / 100;
  const percentageChange =
    prev !== 0
      ? Math.round((delta / Math.abs(prev)) * 10000) / 100
      : cur > 0
        ? 100
        : 0;
  return {
    direction:
      percentageChange > 0.01 ? 'up' : percentageChange < -0.01 ? 'down' : 'flat',
    percentageChange,
    delta,
  };
};

/**
 * Human timestamp for activity rows: relative for the last week
 * ("just now", "5m ago", "3h ago", "2d ago"), an absolute date
 * beyond that, and an empty string for missing/invalid input
 * instead of "Invalid Date".
 */
export const formatTimestamp = (timestamp, now = new Date()) => {
  if (timestamp === null || timestamp === undefined || timestamp === '') {
    return '';
  }
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';

  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 0) {
    return date.toLocaleDateString('en-NG', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
};

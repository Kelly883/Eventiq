import React from 'react';
import { AVAILABILITY_COLORS, AvailabilityStatus } from '../../utils/dateConstants';

const ICONS: Record<string, string> = {
  available: '✓',
  low_stock: '!',
  sold_out: '×',
  unavailable: '—',
  low: '!',
  unknown: '?',
};

const AvailabilityIndicator = ({
  availability,
  ticketsRemaining,
}: {
  // CalendarEventResource availability_status, plus the legacy 'low'
  // alias the events browse card still passes. Missing/unrecognised
  // values are unknown — never claim tickets are available for them.
  availability?: AvailabilityStatus | string | null;
  ticketsRemaining?: number;
}) => {
  const known = availability != null && availability in AVAILABILITY_COLORS;
  const status = known ? availability : 'unknown';
  const color = known
    ? AVAILABILITY_COLORS[availability as AvailabilityStatus]
    : AVAILABILITY_COLORS.unavailable;
  const remainingText = ticketsRemaining != null
    ? `${ticketsRemaining} ticket${ticketsRemaining === 1 ? '' : 's'} remaining`
    : null;
  const label =
    status === 'unknown'
      ? 'Check availability'
      : status === 'available'
        ? remainingText ?? 'Tickets available'
        : status === 'low_stock' || status === 'low'
        ? remainingText ?? 'Few tickets remaining'
        : status === 'unavailable'
          ? 'Tickets unavailable'
          : 'Sold Out';

  return (
    <span
      className="inline-flex items-center gap-1.5 text-sm"
      aria-label={label}
    >
      <span
        aria-hidden="true"
        style={{ backgroundColor: color }}
        className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
      />
      <span className="font-medium" aria-hidden="true">
        {ICONS[status]}
      </span>
      <span>{label}</span>
    </span>
  );
};

export default AvailabilityIndicator;

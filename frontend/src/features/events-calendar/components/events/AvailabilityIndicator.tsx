import React from 'react';
import { AVAILABILITY_COLORS, AvailabilityStatus } from '../../utils/dateConstants';

const ICONS: Record<AvailabilityStatus, string> = {
  available: '✓',
  low_stock: '⚠',
  sold_out: '✗',
  unavailable: '—',
  low: '⚠',
};

const AvailabilityIndicator = ({
  availability = 'available',
  ticketsRemaining,
}: {
  // CalendarEventResource availability_status, plus the legacy 'low'
  // alias the events browse card still passes.
  availability: AvailabilityStatus;
  ticketsRemaining?: number;
}) => {
  const color = AVAILABILITY_COLORS[availability] ?? AVAILABILITY_COLORS.available;
  const remainingText = ticketsRemaining != null
    ? `${ticketsRemaining} ticket${ticketsRemaining === 1 ? '' : 's'} remaining`
    : null;
  const label =
    availability === 'available'
      ? remainingText ?? 'Tickets available'
      : availability === 'low_stock' || availability === 'low'
        ? remainingText ?? 'Few tickets remaining'
        : availability === 'unavailable'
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
        {ICONS[availability]}
      </span>
      <span>{label}</span>
    </span>
  );
};

export default AvailabilityIndicator;

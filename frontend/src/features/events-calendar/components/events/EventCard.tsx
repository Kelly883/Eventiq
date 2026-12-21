import React from 'react';
import { format } from 'date-fns';
import type { CalendarApiEvent } from '../../types';
import AvailabilityIndicator from './AvailabilityIndicator';

/**
 * Calendar event card, bound to the real CalendarEventResource shape
 * (GET /events/public/calendar). Price is the effective min/max across valid pricing
 * windows, null when none exists (not "Free"). Currency and the free
 * flag come from the API (`currency`, `is_free`) — never hardcoded:
 * a 0 min_price without is_free is not labelled Free.
 */
const CURRENCY_SYMBOLS: Record<string, string> = {
  NGN: '₦',
  USD: '$',
  EUR: '€',
  GBP: '£',
  GHS: '₵',
  KES: 'KSh',
  ZAR: 'R',
};

const formatPrice = (event: CalendarApiEvent): string => {
  if (event.is_free) return 'Free';
  const minPrice = event.min_price;
  if (minPrice === null || minPrice === undefined || !Number.isFinite(minPrice)) {
    return 'Price TBA';
  }
  const amount = minPrice.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (!event.currency) return `from ${amount}`;
  const code = event.currency.toUpperCase();
  const symbol = CURRENCY_SYMBOLS[code];
  return symbol ? `from ${symbol}${amount}` : `from ${code} ${amount}`;
};

const formatRange = (startIso: string, endIso: string): string => {
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) return '';
  const end = new Date(endIso);
  const startText = format(start, 'EEE, MMM d, yyyy · h:mm a');
  if (Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    return startText;
  }
  const sameDay = format(start, 'yyyy-MM-dd') === format(end, 'yyyy-MM-dd');
  return sameDay
    ? `${startText} to ${format(end, 'h:mm a')}`
    : `${startText} to ${format(end, 'EEE, MMM d, yyyy · h:mm a')}`;
};

interface EventCardProps {
  event: CalendarApiEvent;
  onClick: () => void;
}

const EventCard = ({ event, onClick }: EventCardProps) => {
  const organizerName = event.organizer?.displayName || 'Organizer';
  const brand = (event.organizer as any)?.brandingColors;
  const brandColor = brand && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(brand.primaryColor || '')
    ? brand.primaryColor : null;
  const venue = event.venue_name || event.venue_address || 'Venue TBA';
  const when = formatRange(event.start_datetime, event.end_datetime);

  return (
    <article
      style={brandColor ? { borderTop: `4px solid ${brandColor}` } : undefined}
      className="group relative flex min-h-[180px] cursor-pointer flex-col gap-2 rounded-lg border border-gray-200 bg-white p-4 transition-all duration-200 hover:shadow-md hover:shadow-gray-200/20"
      onClick={onClick}
      aria-label={`${event.title} event by ${organizerName}${when ? `, ${when}` : ''}`}
    >
      {(event.banner_image_url || event.image_url) && (
        <img
          src={(event.banner_image_url || event.image_url) as string}
          alt=""
          loading="lazy"
          className="-mx-4 -mt-4 mb-1 h-32 w-[calc(100%+2rem)] max-w-none rounded-t-lg object-cover"
        />
      )}
      <div className="flex items-start justify-between gap-2">
        {event.category ? (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {event.category}
          </span>
        ) : (
          <span />
        )}
        <AvailabilityIndicator
          availability={event.availability_status}
          ticketsRemaining={event.total_available}
        />
      </div>

      <h3 className="line-clamp-2 text-base font-semibold text-slate-900" title={event.title}>
        {event.title}
      </h3>
      <p className="flex items-center gap-2 text-sm text-slate-600" title={organizerName}>
        {event.organizer?.avatarUrl ? (
          <img src={event.organizer.avatarUrl} alt="" loading="lazy" className="h-5 w-5 rounded-full object-cover" />
        ) : (
          <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-100 text-[10px] font-bold text-indigo-700">
            {organizerName.charAt(0).toUpperCase()}
          </span>
        )}
        <span>{organizerName}</span>
      </p>

      <div className="mt-auto flex flex-col gap-1 text-sm text-gray-600">
        {when && <span>{when}</span>}
        <span>{venue}</span>
        <span className="text-base font-medium text-gray-800">
          {formatPrice(event)}
        </span>
      </div>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        className="btn-view-event self-end"
        aria-label={`View details for ${event.title}`}
      >
        View Event
      </button>
    </article>
  );
};

export default React.memo(EventCard);

import React from 'react';
import { Link } from 'react-router-dom';

/**
 * Event context banner for check-in sub-pages: shows the event's real
 * name (never "Event #id"), a distinct not-found state for invalid
 * ids, and the no-event warning. `venue` is a useVenueEvent result.
 */
const EventContextBanner = ({ eventId, venue, actionLabel, noEventLabel }) => {
  if (!eventId) {
    return (
      <div role="status" className="px-4 py-3 bg-amber-50 border border-amber-100 rounded-xl text-sm text-amber-800 mb-4">
        No event selected — {noEventLabel}
      </div>
    );
  }

  if (venue.notFound) {
    return (
      <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800 mb-4" role="alert">
        <p className="font-semibold">Event not found</p>
        <p className="mt-1">
          This event doesn&apos;t exist or you don&apos;t have access to it. It may have been
          deleted, or the link is incorrect.
        </p>
        <Link to="/venue/events" className="mt-2 inline-flex min-h-[44px] items-center font-semibold underline">
          Choose one of your events →
        </Link>
      </div>
    );
  }

  if (venue.error) {
    return (
      <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800 mb-4" role="alert">
        {venue.error}{' '}
        <button type="button" onClick={() => venue.refetch()} className="inline-flex min-h-[44px] items-center font-semibold underline">
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50 px-4 py-2 text-sm text-indigo-800">
      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-emerald-500 animate-pulse" />
      {actionLabel}:{' '}
      <span className="min-w-0 font-bold [overflow-wrap:anywhere]">{venue.loading ? 'Loading event…' : venue.eventName || 'Selected event'}</span>
    </div>
  );
};

export default EventContextBanner;

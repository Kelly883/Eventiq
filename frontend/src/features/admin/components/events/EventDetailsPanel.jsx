import React from 'react';
import VenueStaffManager from '../../../venue-staff/components/VenueStaffManager';

export const EventDetailsPanel = ({ event, loading, notes, onFlag, onUnflag, onCancel, actionError }) => {
  if (loading) return <div className="animate-pulse h-40 bg-gray-100 rounded" />;
  if (!event) return <div className="text-sm text-gray-500">Select an event</div>;
  const reason = (notes ?? '').trim();
  return (
    <div className="p-4 border rounded">
      <div className="font-semibold text-gray-900">{event.title ?? 'Event'}</div>
      <div className="text-sm text-gray-600 mt-1">Status: {event.status ?? '—'} · Organizer: {event.organizerName ?? '—'}</div>
      <div className="text-sm text-gray-600 mt-1">
        Tickets sold: {event.ticketsSold} · Attendees: {event.attendeeCount} · Revenue: {event.revenue}
      </div>
      {event.venueName && <div className="text-sm text-gray-600 mt-1">Venue: {event.venueName}</div>}
      {event.flagReason && (
        <div className="text-sm text-amber-700 mt-1">
          Flagged{event.flagDate ? ` on ${new Date(event.flagDate).toLocaleString()}` : ''}: {event.flagReason}
        </div>
      )}
      {event.moderationReason && event.status === 'cancelled' && (
        <div className="text-sm text-red-700 mt-1">Cancellation reason: {event.moderationReason}</div>
      )}
      {actionError && <div className="text-sm text-red-700 mt-2" role="alert">{actionError}</div>}
      {/* Admins may assign door staff for any event. */}
      <div className="mt-4">
        <VenueStaffManager eventId={event.id} />
      </div>
      <div className="mt-3 flex gap-2 flex-wrap">
        {event.status !== 'flagged' && event.status !== 'cancelled' && (
          <button
            type="button"
            disabled={!reason}
            title={reason ? '' : 'Enter a moderation note as the reason first'}
            className="px-3 py-1.5 rounded bg-amber-600 text-white text-sm disabled:opacity-50"
            onClick={() => { if (window.confirm(`Flag "${event.title}"?`)) onFlag?.(event.id, reason); }}
          >
            Flag event
          </button>
        )}
        {event.status === 'flagged' && (
          <button
            type="button"
            className="px-3 py-1.5 rounded bg-gray-900 text-white text-sm"
            onClick={() => { if (window.confirm(`Unflag "${event.title}"?`)) onUnflag?.(event.id, reason || undefined); }}
          >
            Unflag event
          </button>
        )}
        {event.status !== 'cancelled' && (
          <button
            type="button"
            disabled={!reason}
            title={reason ? '' : 'Enter a moderation note as the reason first'}
            className="px-3 py-1.5 rounded bg-red-600 text-white text-sm disabled:opacity-50"
            onClick={() => { if (window.confirm(`Cancel "${event.title}"? This cannot be undone here.`)) onCancel?.(event.id, reason); }}
          >
            Cancel event
          </button>
        )}
      </div>
    </div>
  );
};

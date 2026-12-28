import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { accessLabel, canManageStaff } from '../venueApi';
import VenueStaffManager from './VenueStaffManager';

const formatWhen = (value) => {
  if (!value) return 'Date TBA';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
};

const statusClass = (status) => {
  switch (String(status || '').toLowerCase()) {
    case 'live':
    case 'published':
    case 'active':
      return 'bg-green-100 text-green-800';
    case 'draft':
      return 'bg-amber-100 text-amber-800';
    case 'ended':
    case 'cancelled':
      return 'bg-gray-100 text-gray-800';
    default:
      return 'bg-slate-100 text-slate-800';
  }
};

/**
 * One scoped venue event: status + visibility are always shown (private
 * and draft assignments included), with real sold/checked-in counts and
 * a check-in entry that carries the event into the check-in desk.
 */
const VenueEventCard = ({ event }) => {
  const navigate = useNavigate();
  const [managing, setManaging] = useState(false);
  const title = event.title || event.name || `Event #${event.id}`;
  const access = accessLabel(event.access);

  return (
    <article className="min-w-0 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="mb-3 flex items-start justify-between gap-3">
        <h3 className="min-w-0 break-words text-lg font-semibold text-slate-900">{title}</h3>
        <span
          className={`inline-flex flex-shrink-0 rounded-full px-2 py-1 text-sm font-medium capitalize ${statusClass(event.status)}`}
        >
          {event.status || 'unknown'}
        </span>
      </div>

      <dl className="space-y-1 break-words text-sm text-slate-600">
        <div>
          <dt className="sr-only">Starts</dt>
          <dd>{formatWhen(event.starts_at || event.start_datetime || event.start_date)}</dd>
        </div>
        {event.venue_name && (
          <div>
            <dt className="sr-only">Venue</dt>
            <dd>{event.venue_name}</dd>
          </div>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
          {event.visibility && (
            <span className="capitalize">Visibility: {event.visibility}</span>
          )}
          {access && <span className="capitalize">Access: {access}</span>}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>Tickets sold: {event.tickets_sold ?? 0}</span>
          <span>Checked in: {event.checked_in ?? 0}</span>
        </div>
      </dl>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => navigate(`/check-in?eventId=${event.id}`)}
          className="inline-flex min-h-[44px] items-center rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
        >
          Start check-in
        </button>
        {canManageStaff(event.access) && (
          <button
            type="button"
            aria-expanded={managing}
            onClick={() => setManaging((v) => !v)}
            className="inline-flex min-h-[44px] items-center rounded-md border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            {managing ? 'Hide door staff' : 'Manage door staff'}
          </button>
        )}
      </div>

      {managing && (
        <div className="mt-4">
          <VenueStaffManager eventId={event.id} />
        </div>
      )}
    </article>
  );
};

export default VenueEventCard;

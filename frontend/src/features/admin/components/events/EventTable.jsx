import React from 'react';
import { StatusBadge } from '../common/StatusBadge';

export const EventTable = ({ loading, events, onRowClick, selectedIds = null, onToggleSelect = null }) => {
  if (loading && !(events || []).length) return <div className="animate-pulse h-48 bg-gray-100 rounded" role="status" aria-label="Loading events" />;
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm" aria-label="Events">
      <thead>
        <tr className="text-left text-gray-500 border-b">
          {onToggleSelect && <th scope="col" className="py-2 px-2"><span className="sr-only">Select for bulk action</span></th>}
          <th scope="col" className="py-2 px-2">Event</th>
          <th scope="col" className="py-2 px-2">Organizer</th>
          <th scope="col" className="py-2 px-2">Status</th>
          <th scope="col" className="py-2 px-2">Tickets sold</th>
          <th scope="col" className="py-2 px-2">Attendees</th>
          <th scope="col" className="py-2 px-2">Revenue</th>
          <th scope="col" className="py-2 px-2">Starts</th>
          <th scope="col" className="sticky right-0 bg-white py-2 px-2 shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.25)]"><span className="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {(events || []).length === 0 ? (
          <tr><td colSpan={onToggleSelect ? 9 : 8} className="py-6 px-2 text-gray-500">No events found</td></tr>
        ) : (
          events.map((ev) => (
            <tr key={ev.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => onRowClick?.(ev)}>
              {onToggleSelect && (
                <td className="py-2 px-2" onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" className="h-4 w-4 accent-indigo-600"
                    aria-label={`Select event ${ev.title ?? ev.id} for bulk action`}
                    checked={Boolean(selectedIds?.has(ev.id))}
                    onChange={(e) => onToggleSelect(ev, e.target.checked)} />
                </td>
              )}
              <td className="py-2 px-2 font-medium text-gray-900"><button type="button" className="min-h-[44px] text-left underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2" aria-label={`View event ${ev.title ?? '—'}`} onClick={(e) => { e.stopPropagation(); onRowClick?.(ev); }}>{ev.title ?? '—'}</button></td>
              <td className="py-2 px-2 text-gray-600">{ev.organizerName ?? '—'}</td>
              <td className="py-2 px-2"><StatusBadge status={ev.status} /></td>
              <td className="py-2 px-2 text-gray-600">{ev.ticketsSold}</td>
              <td className="py-2 px-2 text-gray-600">{ev.attendeeCount}</td>
              <td className="py-2 px-2 text-gray-600">{ev.revenue}</td>
              <td className="py-2 px-2 text-gray-600">{ev.startDatetime ? new Date(ev.startDatetime).toLocaleString() : '—'}</td>
            <td className="sticky right-0 bg-white py-2 px-2 shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.25)]"><button type="button" className="min-h-[44px] whitespace-nowrap underline" onClick={(e) => { e.stopPropagation(); onRowClick?.(ev); }}>View Event</button></td>
            </tr>
          ))
        )}
      </tbody>
    </table></div>
  );
};

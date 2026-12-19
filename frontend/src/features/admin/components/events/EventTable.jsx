import React from 'react';
import { StatusBadge } from '../common/StatusBadge';

export const EventTable = ({ loading, events, onRowClick }) => {
  if (loading && !(events || []).length) return <div className="animate-pulse h-48 bg-gray-100 rounded" />;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-gray-500 border-b">
          <th className="py-2 px-2">Event</th>
          <th className="py-2 px-2">Organizer</th>
          <th className="py-2 px-2">Status</th>
          <th className="py-2 px-2">Tickets sold</th>
          <th className="py-2 px-2">Attendees</th>
          <th className="py-2 px-2">Revenue</th>
          <th className="py-2 px-2">Starts</th>
        </tr>
      </thead>
      <tbody>
        {(events || []).length === 0 ? (
          <tr><td colSpan={7} className="py-6 px-2 text-gray-500">No events</td></tr>
        ) : (
          events.map((ev) => (
            <tr key={ev.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => onRowClick?.(ev)}>
              <td className="py-2 px-2 font-medium text-gray-900">{ev.title ?? '—'}</td>
              <td className="py-2 px-2 text-gray-600">{ev.organizerName ?? '—'}</td>
              <td className="py-2 px-2"><StatusBadge status={ev.status} /></td>
              <td className="py-2 px-2 text-gray-600">{ev.ticketsSold}</td>
              <td className="py-2 px-2 text-gray-600">{ev.attendeeCount}</td>
              <td className="py-2 px-2 text-gray-600">{ev.revenue}</td>
              <td className="py-2 px-2 text-gray-600">{ev.startDatetime ? new Date(ev.startDatetime).toLocaleString() : '—'}</td>
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
};

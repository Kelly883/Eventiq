import React from 'react';
import EventCard from '../components/events/EventCard';
import { formatEventDate } from '../types';

/**
 * Day detail panel. `events` must already be filtered to `selectedDate`
 * (see eventsOnDate in utils/calendarEvents) and be CalendarEventResource
 * rows, which is exactly what the calendar EventCard renders.
 */
const CalendarDayDetailModal = ({ selectedDate, events, onClose, onSelectEvent }) => {
  if (!selectedDate) {
    return null;
  }
  const dateEvents = events || [];
  return (
    <section aria-label={`Events on ${formatEventDate(selectedDate)}`} className="mb-6">
      <div className="mb-3 flex items-center justify-between gap-4">
        <h2 className="text-xl font-bold text-slate-900">
          Events on {formatEventDate(selectedDate)}
        </h2>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded border px-3 py-1 text-sm font-medium"
            aria-label="Close day details"
          >
            Close
          </button>
        )}
      </div>
      {dateEvents.length > 0 ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {dateEvents.map((event) => (
            <EventCard
              key={event.id}
              event={event}
              onClick={() => onSelectEvent?.(event)}
            />
          ))}
        </div>
      ) : (
        <p>No events scheduled for this date.</p>
      )}
    </section>
  );
};

export default CalendarDayDetailModal;

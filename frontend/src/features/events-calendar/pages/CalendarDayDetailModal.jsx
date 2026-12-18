import React, { useEffect, useRef } from 'react';
import EventCard from '../components/events/EventCard';
import { formatEventDate } from '../types';

/**
 * Day detail panel. `events` must already be filtered to `selectedDate`
 * (see eventsOnDate in utils/calendarEvents) and be CalendarEventResource
 * rows, which is exactly what the calendar EventCard renders.
 *
 * The panel renders below the month grid, so on selection (especially on
 * mobile) it scrolls itself into view and moves focus to its heading —
 * otherwise tapping a day appears to do nothing.
 */
const CalendarDayDetailModal = ({ selectedDate, events, onClose, onSelectEvent }) => {
  const sectionRef = useRef(null);
  const headingRef = useRef(null);

  useEffect(() => {
    if (!selectedDate) return;
    sectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    headingRef.current?.focus?.({ preventScroll: true });
  }, [selectedDate]);

  if (!selectedDate) {
    return null;
  }
  const dateEvents = events || [];
  return (
    <section
      ref={sectionRef}
      aria-label={`Events on ${formatEventDate(selectedDate)}`}
      className="mb-6 scroll-mt-4"
    >
      <div className="mb-3 flex items-center justify-between gap-4">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="text-xl font-bold text-slate-900 outline-none"
        >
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

import React, { useEffect, useRef } from 'react';
import EventCard from '../components/events/EventCard';
import DateHeader from '../components/calendar/DateHeader';
import { formatEventDate } from '../types';
import { useDayInventoryPolling } from '../hooks/useRealTimeInventory';

/**
 * Step 200: day detail as a real modal (was an inline panel below the
 * grid): overlay + dialog with sticky date header, scrollable event
 * list, close on X / backdrop click / Escape, focus moved into the
 * dialog on open and restored on close. `events` must already be
 * filtered to `selectedDate` (see eventsOnDate in utils/calendarEvents).
 * On mobile it anchors to the bottom as a sheet.
 */
const CalendarDayDetailModal = ({ selectedDate, events, onClose, onSelectEvent, error, onRetry, onInventoryUpdate }) => {
  // Step 227: opening the modal starts 30s inventory polling for
  // this day; closing/unmounting stops it (hook cleanup).
  useDayInventoryPolling(selectedDate, {
    enabled: Boolean(selectedDate),
    onUpdate: onInventoryUpdate,
  });
  const headingRef = useRef(null);
  const previousActiveElement = useRef(null);

  useEffect(() => {
    if (!selectedDate) return undefined;
    previousActiveElement.current = document.activeElement;
    headingRef.current?.focus?.({ preventScroll: true });
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      previousActiveElement.current?.focus?.();
    };
  }, [selectedDate, onClose]);

  if (!selectedDate) {
    return null;
  }
  const dateEvents = events || [];
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={`Events on ${formatEventDate(selectedDate)}`}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl sm:rounded-2xl"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-slate-100 bg-white px-5 py-4">
          <DateHeader ref={headingRef} date={selectedDate} eventCount={dateEvents.length} />
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded border px-3 py-1 text-sm font-medium"
              aria-label="Close day details"
            >
              ✕ Close
            </button>
          )}
        </div>
        <div className="overflow-y-auto px-5 py-4">
          {error ? (
            <div role="alert" className="rounded border border-red-200 bg-red-50 p-4 text-red-800">
              <p>Unable to load events for this date. Please try again.</p>
              {onRetry && (
                <button type="button" onClick={onRetry} className="mt-2 rounded border border-red-300 px-3 py-1 text-sm font-medium">
                  Retry
                </button>
              )}
            </div>
          ) : dateEvents.length > 0 ? (
            <div className="grid gap-4 sm:grid-cols-2">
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
        </div>
      </section>
    </div>
  );
};

export default CalendarDayDetailModal;

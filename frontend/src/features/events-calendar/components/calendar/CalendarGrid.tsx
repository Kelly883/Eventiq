import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { Calendar } from 'react-big-calendar';
import 'react-big-calendar/lib/css/react-big-calendar.css';
import { calendarLocalizer } from '../../utils/calendarLocalizer';
import { CALENDAR_VIEWS, CalendarView } from '../../utils/dateConstants';
import {
  localDateKey,
  type CalendarGridEvent,
} from '../../utils/calendarEvents';
import type { CalendarAvailabilityStatus } from '../../types';
import ViewToggle from '../filters/ViewToggle';

/**
 * react-big-calendar event shape; built from CalendarEventResource rows
 * by toCalendarGridEvent() in utils/calendarEvents.
 */
export type CalendarEvent = CalendarGridEvent;
export type { CalendarGridEvent };

const AVAILABILITY_COLORS: Record<CalendarAvailabilityStatus, string> = {
  available: '#10b981', // emerald-500
  low_stock: '#f59e0b', // amber-500
  sold_out: '#ef4444', // red-500
  unavailable: '#94a3b8', // slate-400 (no inventory configured)
};

/**
 * A day's headline availability: the best state among that day's events
 * (one bookable event makes the day bookable).
 */
function dayAvailability(
  dayEvents: readonly CalendarGridEvent[],
): CalendarAvailabilityStatus | null {
  if (dayEvents.length === 0) return null;
  if (dayEvents.some((e) => e.availability_status === 'available')) return 'available';
  if (dayEvents.some((e) => e.availability_status === 'low_stock')) return 'low_stock';
  if (dayEvents.some((e) => e.availability_status === 'sold_out')) return 'sold_out';
  return 'unavailable';
}

type CalendarGridProps = {
  events?: CalendarGridEvent[];
  isLoading?: boolean;
  /** Controlled visible date; pair with onNavigate to refetch per month. */
  date?: Date;
  onNavigate?: (date: Date) => void;
  onDateSelect?: (date: string) => void;
  onSelectEvent?: (event: CalendarGridEvent) => void;
  view?: CalendarView;
  onViewChange?: (view: CalendarView) => void;
  filters?: Record<string, unknown>;
};

const CalendarGrid = ({
  events = [],
  isLoading = false,
  date,
  onNavigate,
  onDateSelect,
  onSelectEvent,
  view = CALENDAR_VIEWS.MONTH,
  onViewChange,
}: CalendarGridProps) => {
  const [currentView, setCurrentView] = useState(view);
  const [internalDate, setInternalDate] = useState(() => date ?? new Date());

  // Keep internal state in step when the parent drives view/date.
  useEffect(() => setCurrentView(view), [view]);
  useEffect(() => {
    if (date) setInternalDate(date);
  }, [date]);

  const handleDateSelect = useCallback(
    (selected: Date) => {
      onDateSelect?.(localDateKey(selected));
    },
    [onDateSelect],
  );

  const handleViewChange = useCallback(
    (newView: CalendarView) => {
      setCurrentView(newView);
      onViewChange?.(newView);
    },
    [onViewChange],
  );

  const handleNavigate = useCallback(
    (newDate: Date) => {
      setInternalDate(newDate);
      onNavigate?.(newDate);
    },
    [onNavigate],
  );

  const handleSlotSelect = useCallback(
    (slotInfo: { start: Date; end: Date; action: string }) => {
      if (slotInfo?.start) handleDateSelect(slotInfo.start);
    },
    [handleDateSelect],
  );

  const handleSelectEvent = useCallback(
    (event: CalendarGridEvent) => {
      if (onSelectEvent) onSelectEvent(event);
      else handleDateSelect(event.start);
    },
    [onSelectEvent, handleDateSelect],
  );

  // Group by every local day an event spans, for O(1) dayPropGetter lookup.
  const eventsByDate = useMemo(() => {
    const map: Record<string, CalendarGridEvent[]> = {};
    events.forEach((event) => {
      const cursor = new Date(
        event.start.getFullYear(),
        event.start.getMonth(),
        event.start.getDate(),
      );
      const lastDay = new Date(
        event.end.getFullYear(),
        event.end.getMonth(),
        event.end.getDate(),
      );
      // Cap the span walk so a pathological end date cannot hang render.
      for (let i = 0; i < 366 && cursor.getTime() <= lastDay.getTime(); i += 1) {
        const dateKey = localDateKey(cursor);
        if (!map[dateKey]) map[dateKey] = [];
        map[dateKey].push(event);
        cursor.setDate(cursor.getDate() + 1);
      }
    });
    return map;
  }, [events]);

  // Month cells show the day number plus an event-count badge.
  const MonthDateHeader = useCallback(
    ({ label, date: cellDate }: { label: string; date: Date }) => {
      const count = (eventsByDate[localDateKey(cellDate)] ?? []).length;
      return (
        <span className="flex items-center justify-between px-1">
          <span>{label}</span>
          {count > 0 && (
            <span
              className="rounded-full bg-indigo-100 px-1.5 text-[10px] font-semibold text-indigo-700"
              aria-label={`${count} event${count === 1 ? '' : 's'}`}
              title={`${count} event${count === 1 ? '' : 's'}`}
            >
              {count}
            </span>
          )}
        </span>
      );
    },
    [eventsByDate],
  );

  // react-big-calendar only honours { className, style } from
  // dayPropGetter — aria/role/keyboard props returned here are dropped
  // by the library, so none are faked.
  const dayPropGetter = useCallback(
    (day: Date) => {
      const availability = dayAvailability(eventsByDate[localDateKey(day)] ?? []);
      if (!availability) return {};
      return {
        className: `calendar-day--${availability}`,
        style: { borderLeft: `3px solid ${AVAILABILITY_COLORS[availability]}` },
      };
    },
    [eventsByDate],
  );

  const eventPropGetter = useCallback((event: CalendarGridEvent) => {
    switch (event.availability_status) {
      case 'sold_out':
        return { style: { color: '#dc2626', textDecoration: 'line-through' } };
      case 'unavailable':
        return { style: { color: '#64748b', textDecoration: 'line-through' } };
      case 'low_stock':
        return { style: { color: '#d97706' } };
      default:
        return {};
    }
  }, []);

  return (
    <div className="min-w-0 max-w-full overflow-x-clip">
      {isLoading && (
        <div
          className="skeleton-grid h-24 animate-pulse rounded bg-slate-100"
          role="status"
          aria-label="Loading events"
        />
      )}
      {!isLoading && events.length === 0 && (
        <p className="empty-state py-4 text-center text-gray-600" role="status">
          No published events in this period.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ViewToggle currentView={currentView} onViewChange={handleViewChange} />
        <ul className="mb-4 flex flex-wrap gap-3 text-xs text-slate-600" aria-label="Availability legend">
          {([['available', 'Available'], ['low_stock', 'Low stock'], ['sold_out', 'Sold out']] as const).map(
            ([status, label]) => (
              <li key={status} className="flex items-center gap-1.5">
                <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: AVAILABILITY_COLORS[status] }} />
                {label}
              </li>
            ),
          )}
        </ul>
      </div>
      <div
        style={{ height: 600, marginTop: '16px' }}
        role="region"
        aria-label="Event calendar"
      >
        <Calendar
          localizer={calendarLocalizer}
          events={events}
          titleAccessor="title"
          startAccessor="start"
          endAccessor="end"
          date={internalDate}
          onNavigate={handleNavigate}
          view={currentView}
          onView={(newView) => handleViewChange(newView as CalendarView)}
          views={[CALENDAR_VIEWS.MONTH, CALENDAR_VIEWS.WEEK, CALENDAR_VIEWS.DAY]}
          selectable
          onSelectEvent={handleSelectEvent}
          onSelectSlot={handleSlotSelect}
          dayPropGetter={dayPropGetter}
          eventPropGetter={eventPropGetter}
          components={{ month: { dateHeader: MonthDateHeader } }}
          style={{ height: '100%' }}
        />
      </div>
    </div>
  );
};

export default CalendarGrid;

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

  // Month cells show the day number plus an event-count badge; today
  // gets a filled number and a Today pill so it is unmistakable.
  const MonthDateHeader = useCallback(
    ({ label, date: cellDate }: { label: string; date: Date }) => {
      const count = (eventsByDate[localDateKey(cellDate)] ?? []).length;
      const isToday = localDateKey(cellDate) === localDateKey(new Date());
      return (
        <span className="flex items-center justify-between gap-1 px-1">
          <span className="flex min-w-0 items-center gap-1">
            <span
              className={
                isToday
                  ? 'inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-indigo-600 px-1 font-bold text-white ring-2 ring-indigo-200'
                  : undefined
              }
            >
              {label}
            </span>
            {isToday && (
              <span className="hidden rounded-full bg-indigo-100 px-1.5 text-[10px] font-bold uppercase tracking-wide text-indigo-700 min-[480px]:inline">
                Today
              </span>
            )}
          </span>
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
      const isToday = localDateKey(day) === localDateKey(new Date());
      if (!availability && !isToday) return {};
      const classes = [
        availability ? `calendar-day--${availability}` : null,
        isToday ? 'calendar-day--today' : null,
      ].filter(Boolean);
      return {
        className: classes.join(' '),
        style: {
          ...(availability
            ? { borderLeft: `3px solid ${AVAILABILITY_COLORS[availability]}` }
            : {}),
          ...(isToday ? { backgroundColor: '#eef2ff' } : {}),
        },
      };
    },
    [eventsByDate],
  );

  const eventPropGetter = useCallback((event: CalendarGridEvent) => {
    const chip = { border: 'none', borderRadius: '8px', padding: '2px 6px', fontSize: '12px', fontWeight: 600 };
    switch (event.availability_status) {
      case 'sold_out':
        return { style: { ...chip, backgroundColor: '#fef2f2', color: '#dc2626', textDecoration: 'line-through' } };
      case 'unavailable':
        return { style: { ...chip, backgroundColor: '#f1f5f9', color: '#64748b', textDecoration: 'line-through' } };
      case 'low_stock':
        return { style: { ...chip, backgroundColor: '#fffbeb', color: '#d97706' } };
      default:
        return { style: { ...chip, backgroundColor: '#4f46e5', color: '#ffffff' } };
    }
  }, []);

  // Single toolbar: Today/Back/Next + period label + the one view
  // switcher. Replaces react-big-calendar's built-in toolbar, which
  // duplicated Month/Week/Day next to our ViewToggle.
  const CalendarToolbar = useCallback(
    (toolbar: {
      label: string;
      view: CalendarView;
      onNavigate: (action: 'TODAY' | 'PREV' | 'NEXT') => void;
      onView: (view: CalendarView) => void;
    }) => (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5" role="group" aria-label="Calendar navigation">
            <button
              type="button"
              onClick={() => toolbar.onNavigate('TODAY')}
              className="min-h-[44px] rounded-xl border border-indigo-100 bg-indigo-50 px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              Today
            </button>
            <button
              type="button"
              aria-label="Previous period"
              onClick={() => toolbar.onNavigate('PREV')}
              className="min-h-[44px] min-w-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              ← <span className="hidden sm:inline">Back</span>
            </button>
            <button
              type="button"
              aria-label="Next period"
              onClick={() => toolbar.onNavigate('NEXT')}
              className="min-h-[44px] min-w-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              <span className="hidden sm:inline">Next</span> →
            </button>
          </div>
          <p className="min-w-0 truncate text-base font-extrabold tracking-tight text-slate-900 sm:text-lg">
            {toolbar.label}
          </p>
        </div>
        <ViewToggle currentView={toolbar.view} onViewChange={toolbar.onView} />
      </div>
    ),
    [],
  );

  return (
    <div className="min-w-0 max-w-full overflow-x-clip">
      {isLoading && (
        <div
          className="skeleton-grid h-24 animate-pulse rounded bg-slate-100"
          role="status"
          aria-label="Loading events"
        />
      )}
      {/* No empty note here: the page owns the single empty state.
          Legend only when there are events to explain. */}
      {events.length > 0 && (
        <ul className="mb-2 flex flex-wrap justify-end gap-3 text-xs text-slate-600" aria-label="Availability legend">
          {([['available', 'Available'], ['low_stock', 'Low stock'], ['sold_out', 'Sold out']] as const).map(
            ([status, label]) => (
              <li key={status} className="flex items-center gap-1.5">
                <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: AVAILABILITY_COLORS[status] }} />
                {label}
              </li>
            ),
          )}
        </ul>
      )}
      <div
        className="mt-2 h-[480px] min-w-0 sm:h-[600px]"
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
          components={{ toolbar: CalendarToolbar, month: { dateHeader: MonthDateHeader } }}
          style={{ height: '100%' }}
        />
      </div>
    </div>
  );
};

export default CalendarGrid;

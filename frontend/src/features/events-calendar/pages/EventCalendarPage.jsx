import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { api } from '../../../lib/api';
import { getUserRoles } from '../../../lib/authRoles';
import CalendarGrid from '../components/calendar/CalendarGrid';
import CalendarDayDetailModal from './CalendarDayDetailModal';
import {
  calendarMonthParams,
  eventsOnDate,
  parseCalendarResponse,
  parseLocalDateKey,
  toCalendarGridEvents,
} from '../utils/calendarEvents';

const EventCalendarPage = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuthContext();

  // Selected date lives in ?selectedDate=YYYY-MM-DD (single source of truth,
  // so no state<->URL sync effects).
  const selectedDateParam = searchParams.get('selectedDate');
  const selectedDate =
    selectedDateParam && parseLocalDateKey(selectedDateParam)
      ? selectedDateParam
      : null;

  const [visibleDate, setVisibleDate] = useState(
    () => (selectedDate && parseLocalDateKey(selectedDate)) || new Date(),
  );
  const [events, setEvents] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [retryCount, setRetryCount] = useState(0);

  const setSelectedDate = useCallback(
    (dateKey) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (dateKey) next.set('selectedDate', dateKey);
          else next.delete('selectedDate');
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Refetch when the visible month changes (week/day navigation inside the
  // same month is already covered by the month-grid range).
  const visibleMonthKey = `${visibleDate.getFullYear()}-${visibleDate.getMonth()}`;

  useEffect(() => {
    let cancelled = false;
    const [year, month] = visibleMonthKey.split('-').map(Number);
    const params = calendarMonthParams(new Date(year, month, 1));

    async function fetchEvents() {
      setIsLoading(true);
      setError(null);
      try {
        // Real endpoint: GET /api/events/public/calendar
        // { success, data: { events: { data: [CalendarEventResource], last_page } } }
        // Page through the whole month (backend caps per_page at 200).
        const collected = [];
        let page = 1;
        let lastPage = 1;
        do {
          const res = await api.get('/events/public/calendar', {
            params: { ...params, page },
          });
          if (cancelled) return;
          const parsed = parseCalendarResponse(res.data);
          collected.push(...parsed.events);
          lastPage = parsed.lastPage;
          page += 1;
          // Stop on an empty page even if last_page disagrees (defensive).
          if (parsed.events.length === 0) break;
        } while (page <= lastPage);
        if (!cancelled) setEvents(collected);
      } catch (err) {
        if (!cancelled) {
          console.error('Failed to fetch calendar events', err);
          setEvents([]);
          setError('Could not load events. Please try again.');
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    fetchEvents();
    return () => {
      cancelled = true;
    };
  }, [visibleMonthKey, retryCount]);

  const gridEvents = useMemo(() => toCalendarGridEvents(events), [events]);
  const dayEvents = useMemo(
    () => (selectedDate ? eventsOnDate(events, selectedDate) : []),
    [events, selectedDate],
  );

  const canCreateEvent = getUserRoles(user).some(
    (role) => role === 'organizer' || role === 'admin',
  );

  const handleSelectEvent = useCallback(
    (event) => navigate(`/events/${event.id}`),
    [navigate],
  );

  return (
    <div className="p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-6">
          <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">Event Calendar</h1>
        </div>

        {error && (
          <div role="alert" className="mb-4 rounded border border-red-200 bg-red-50 p-4 text-red-800">
            <p>{error}</p>
            <button
              type="button"
              className="mt-2 rounded border border-red-300 px-3 py-1 text-sm font-medium"
              onClick={() => setRetryCount((count) => count + 1)}
            >
              Retry
            </button>
          </div>
        )}

        <div style={{ marginBottom: '24px' }}>
          <CalendarGrid
            events={gridEvents}
            isLoading={isLoading}
            date={visibleDate}
            onNavigate={setVisibleDate}
            onDateSelect={setSelectedDate}
            onSelectEvent={handleSelectEvent}
            view="month"
          />
        </div>

        {selectedDate && (
          <CalendarDayDetailModal
            selectedDate={selectedDate}
            events={dayEvents}
            onClose={() => setSelectedDate(null)}
            onSelectEvent={handleSelectEvent}
          />
        )}

        {canCreateEvent && (
          <div style={{ marginTop: '24px' }}>
            <Link to="/organizer/events/create" className="btn-primary">
              ✨ Create Event
            </Link>
          </div>
        )}
      </div>
    </div>
  );
};

export default EventCalendarPage;

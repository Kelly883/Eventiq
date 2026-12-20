import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { api } from '../../../lib/api';
import { getUserRoles } from '../../../lib/authRoles';
import CalendarGrid from '../components/calendar/CalendarGrid';
import FilterSidebar from '../../events/components/FilterSidebar';
import SearchBar from '../../events/components/SearchBar';
import CalendarDayDetailModal from './CalendarDayDetailModal';
import {
  calendarMonthParams,
  eventsOnDate,
  localDateKey,
  parseCalendarResponse,
  parseLocalDateKey,
  toCalendarGridEvents,
} from '../utils/calendarEvents';

const VALID_VIEWS = ['month', 'week', 'day'];

/** Parse a YYYY-MM month param; null when malformed/impossible. */
function parseMonthParam(value) {
  const match = /^(\d{4})-(\d{2})$/.exec(value || '');
  if (!match) return null;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return new Date(Number(match[1]), month - 1, 1);
}

const monthKeyOf = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

const EventCalendarPage = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuthContext();

  // URL is the source of truth for month/view/selectedDate so calendar
  // views are shareable and survive the back button.
  const selectedDateParam = searchParams.get('selectedDate');
  const monthParam = searchParams.get('month');
  const viewParam = searchParams.get('view');
  const category = searchParams.get('category') || '';
  const locationFilter = searchParams.get('location') || '';
  const minPriceParam = searchParams.get('min_price');
  const maxPriceParam = searchParams.get('max_price');

  const selectedDate =
    selectedDateParam && parseLocalDateKey(selectedDateParam) ? selectedDateParam : null;
  const view = VALID_VIEWS.includes(viewParam) ? viewParam : 'month';
  const monthDate = parseMonthParam(monthParam);

  const invalidParams = [];
  if (selectedDateParam && !selectedDate) {
    invalidParams.push(`“${selectedDateParam}” is not a valid date`);
  }
  if (monthParam && !monthDate) invalidParams.push(`“${monthParam}” is not a valid month`);
  if (viewParam && !VALID_VIEWS.includes(viewParam)) {
    invalidParams.push(`“${viewParam}” is not a valid calendar view`);
  }

  const [visibleDate, setVisibleDate] = useState(
    () => monthDate || (selectedDate && parseLocalDateKey(selectedDate)) || new Date(),
  );
  const [events, setEvents] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [retryCount, setRetryCount] = useState(0);
  const [categories, setCategories] = useState([]);
  const lastFetchRef = useRef(null);

  // Step 200: a selectedDate outside the visible month (pasted link
  // with mismatched ?month=, or clicking an adjacent-month day) must
  // move the visible month, else the day panel reads empty because
  // only the visible month is loaded. Only reacts to selectedDate
  // changes, so navigating months away afterwards still works.
  const prevSelectedDateRef = useRef(undefined);
  useEffect(() => {
    if (prevSelectedDateRef.current === selectedDateParam) return;
    prevSelectedDateRef.current = selectedDateParam;
    if (!selectedDate) return;
    const parsed = parseLocalDateKey(selectedDate);
    if (parsed && monthKeyOf(parsed) !== monthKeyOf(visibleDate)) {
      setVisibleDate(parsed);
      updateParams({ month: monthKeyOf(parsed) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDateParam]);

  // Back/forward navigation or a pasted link changes ?month= — follow it.
  useEffect(() => {
    if (monthDate && monthKeyOf(monthDate) !== monthKeyOf(visibleDate)) {
      setVisibleDate(monthDate);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthParam]);

  useEffect(() => {
    let active = true;
    api.get('/categories')
      .then((res) => {
        if (!active) return;
        const rows = res.data?.data ?? res.data ?? [];
        setCategories(Array.isArray(rows) ? rows : []);
      })
      .catch(() => { if (active) setCategories([]); });
    return () => { active = false; };
  }, []);

  const updateParams = useCallback(
    (updates) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          Object.entries(updates).forEach(([key, value]) => {
            if (value == null || value === '') next.delete(key);
            else next.set(key, String(value));
          });
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const setSelectedDate = useCallback(
    (dateKey) => updateParams({ selectedDate: dateKey }),
    [updateParams],
  );

  const handleNavigate = useCallback(
    (date) => {
      setVisibleDate(date);
      updateParams({ month: monthKeyOf(date) });
    },
    [updateParams],
  );

  const handleViewChange = useCallback(
    (nextView) => updateParams({ view: nextView === 'month' ? null : nextView }),
    [updateParams],
  );

  const clearInvalidParams = useCallback(() => {
    updateParams({
      selectedDate: selectedDateParam && !selectedDate ? null : selectedDateParam,
      month: monthParam && !monthDate ? null : monthParam,
      view: viewParam && !VALID_VIEWS.includes(viewParam) ? null : viewParam,
    });
  }, [updateParams, selectedDateParam, selectedDate, monthParam, monthDate, viewParam]);

  // Refetch when the visible month changes (week/day navigation inside the
  // same month is already covered by the month-grid range).
  const visibleMonthKey = `${visibleDate.getFullYear()}-${visibleDate.getMonth()}`;

  useEffect(() => {
    let cancelled = false;
    const [year, month] = visibleMonthKey.split('-').map(Number);
    const params = calendarMonthParams(new Date(year, month, 1));
    if (category) params.category = category;
    if (locationFilter) params.location = locationFilter;
    if (minPriceParam) params.min_price = Number(minPriceParam);
    if (maxPriceParam) params.max_price = Number(maxPriceParam);
    lastFetchRef.current = params;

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
  }, [visibleMonthKey, retryCount, category, locationFilter, minPriceParam, maxPriceParam]);

  // Step 200: silent availability refresh every 30s; transient
  // failures keep the last good month instead of flashing empty/error.
  useEffect(() => {
    const timer = setInterval(async () => {
      if (document.hidden || !lastFetchRef.current) return;
      try {
        const collected = [];
        let page = 1;
        let lastPage = 1;
        do {
          const res = await api.get('/events/public/calendar', {
            params: { ...lastFetchRef.current, page },
          });
          const parsed = parseCalendarResponse(res.data);
          collected.push(...parsed.events);
          lastPage = parsed.lastPage;
          page += 1;
          if (parsed.events.length === 0) break;
        } while (page <= lastPage);
        setEvents(collected);
      } catch {
        /* keep last good results */
      }
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  const gridEvents = useMemo(() => toCalendarGridEvents(events), [events]);
  const dayEvents = useMemo(
    () => (selectedDate ? eventsOnDate(events, selectedDate) : []),
    [events, selectedDate],
  );

  // /organizer/events/create is organizer-only, so the button follows the
  // route exactly: organizers go straight there, guests are offered the
  // button and routed through login with the create page as the return
  // target, and other signed-in roles (incl. admin) don't get a button
  // that would land them on Access Denied.
  const isOrganizer = getUserRoles(user).includes('organizer');

  const handleSelectEvent = useCallback(
    (event) => navigate(`/events/${event.id}`),
    [navigate],
  );

  const hasFilters = Boolean(category || locationFilter || minPriceParam || maxPriceParam);
  const handleFiltersChange = useCallback(
    (next) => updateParams({
      category: next.category || null,
      location: next.location || null,
      min_price: next.minPrice != null && next.minPrice > 0 ? next.minPrice : null,
      max_price: next.maxPrice != null && next.maxPrice < 100000 ? next.maxPrice : null,
    }),
    [updateParams],
  );

  const todayKey = localDateKey(new Date());

  return (
    <div className="p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">
            Event Calendar
          </h1>
          {isOrganizer ? (
            <Link to="/organizer/events/create" className="btn-primary">
              ✨ Create Event
            </Link>
          ) : !user ? (
            <button
              type="button"
              className="btn-primary"
              onClick={() =>
                navigate('/login', { state: { from: '/organizer/events/create' } })
              }
            >
              ✨ Create Event
            </button>
          ) : null}
        </div>

        {invalidParams.length > 0 && (
          <div
            role="alert"
            className="mb-4 rounded border border-amber-200 bg-amber-50 p-4 text-amber-900"
          >
            <p>
              Some link parameters were ignored: {invalidParams.join('; ')}. Showing the
              current calendar instead.
            </p>
            <button
              type="button"
              className="mt-2 rounded border border-amber-300 px-3 py-1 text-sm font-medium"
              onClick={clearInvalidParams}
            >
              Clear invalid parameters
            </button>
          </div>
        )}

        <div className="mb-6 max-w-xl">
          <SearchBar label="Search events" placeholder="Search by title or keyword" />
        </div>

        {/* Error, empty and content are mutually exclusive: a failed fetch
            must not also render an empty grid/day panel. */}
        {error ? (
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
        ) : (
          <>
            {!isLoading && events.length === 0 && (
              <p className="mb-4 rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">
                {hasFilters
                  ? 'No events match these filters this month. Clear filters or try another month, or '
                  : 'No events scheduled this month. Try another month or '}{' '}
                <Link to="/events" className="font-medium text-indigo-600 underline">
                  browse all events
                </Link>
                .
              </p>
            )}

            <div className="mb-6 flex flex-col gap-6 lg:flex-row lg:items-start">
              <div className="shrink-0 lg:w-72">
                <FilterSidebar
                  showDateRange={false}
                  availableCategories={categories}
                  currentFilters={{
                    category: category || undefined,
                    location: locationFilter || undefined,
                    minPrice: minPriceParam ? Number(minPriceParam) : undefined,
                    maxPrice: maxPriceParam ? Number(maxPriceParam) : undefined,
                  }}
                  onChange={handleFiltersChange}
                />
              </div>
              <div className="min-w-0 flex-1">
              <CalendarGrid
                events={gridEvents}
                isLoading={isLoading}
                date={visibleDate}
                onNavigate={handleNavigate}
                onDateSelect={setSelectedDate}
                onSelectEvent={handleSelectEvent}
                view={view}
                onViewChange={handleViewChange}
                filters={{ category, location: locationFilter, minPrice: minPriceParam, maxPrice: maxPriceParam }}
              />
              </div>
            </div>

            {selectedDate && (
              <CalendarDayDetailModal
                selectedDate={selectedDate}
                events={dayEvents}
                onClose={() => setSelectedDate(null)}
                onSelectEvent={handleSelectEvent}
                isToday={selectedDate === todayKey}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default EventCalendarPage;

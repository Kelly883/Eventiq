import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { api } from '../../../lib/api';
import { getUserRoles } from '../../../lib/authRoles';
import { toast } from '../../../lib/toast';
import CalendarGrid from '../components/calendar/CalendarGrid';
import FilterSidebar from '../../events/components/FilterSidebar';
import SearchBar from '../../events/components/SearchBar';
import CalendarDayDetailModal from './CalendarDayDetailModal';
import { useEventFilters } from '../hooks/useEventFilters';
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
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuthContext();

  // URL is the source of truth for month/view/selectedDate so calendar
  // views are shareable and survive the back button.
  const selectedDateParam = searchParams.get('selectedDate');
  const monthParam = searchParams.get('month');
  const viewParam = searchParams.get('view');
  const sortByParam = searchParams.get('sort_by') || '';
  const sortOrderParam = searchParams.get('sort') || '';
  const sortBy = ['date', 'price', 'popularity'].includes(sortByParam) ? sortByParam : '';
  const sortOrder = ['asc', 'desc'].includes(sortOrderParam) ? sortOrderParam : '';
  const category = searchParams.get('category') || '';
  const locationFilter = searchParams.get('location') || '';
  // PRD 256 deep links use priceMin/priceMax; canonical min_price/
  // max_price (what FilterSidebar writes) wins when both are present,
  // mirroring CalendarFilterRequest's alias handling on the backend.
  const minPriceParam = searchParams.get('min_price') ?? searchParams.get('priceMin');
  const maxPriceParam = searchParams.get('max_price') ?? searchParams.get('priceMax');
  const parsePrice = (value) => {
    if (value == null || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  };
  const minPrice = parsePrice(minPriceParam);
  const maxPrice = parsePrice(maxPriceParam);
  const priceRangeInvalid =
    Number.isNaN(minPrice) || Number.isNaN(maxPrice) ||
    (minPrice != null && maxPrice != null && maxPrice < minPrice);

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
  if (priceRangeInvalid) {
    invalidParams.push('the price range is not valid');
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
  const hasLoadedRef = useRef(false);
  const eventsRef = useRef([]);
  const pendingFilterRef = useRef(null);
  const [modalError, setModalError] = useState(null);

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

  // Step 227 filter state: persisted to localStorage via
  // useEventFilters; URL stays the shareable source of truth, so a
  // bare visit restores persisted filters into the URL once, and
  // every URL filter change is mirrored back to storage.
  const { filters: persistedFilters, setFilters: setPersistedFilters } = useEventFilters();
  const restoredFiltersRef = useRef(false);
  useEffect(() => {
    if (restoredFiltersRef.current) return;
    restoredFiltersRef.current = true;
    const hasUrlFilters = category || locationFilter || minPriceParam != null
      || maxPriceParam != null || sortByParam;
    if (!hasUrlFilters && Object.keys(persistedFilters).length) {
      updateParams({
        category: persistedFilters.category || null,
        location: persistedFilters.location || null,
        min_price: persistedFilters.min_price ?? null,
        max_price: persistedFilters.max_price ?? null,
        sort_by: persistedFilters.sort_by || null,
        sort: persistedFilters.sort || null,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!restoredFiltersRef.current) return;
    setPersistedFilters({
      category: category || undefined,
      location: locationFilter || undefined,
      min_price: !priceRangeInvalid && minPrice != null ? minPrice : undefined,
      max_price: !priceRangeInvalid && maxPrice != null ? maxPrice : undefined,
      sort_by: sortBy || undefined,
      sort: sortOrder || undefined,
    });
  }, [category, locationFilter, minPrice, maxPrice, priceRangeInvalid, sortBy, sortOrder, setPersistedFilters]);

  const handleInventoryUpdate = useCallback((freshDayEvents) => {
    // Merge fresh availability into the loaded month by id; rows not
    // in the month are not invented into it.
    setEvents((prev) => {
      const freshById = new Map(freshDayEvents.map((e) => [String(e.id), e]));
      return prev.map((event) => {
        const fresh = freshById.get(String(event.id));
        return fresh ? { ...event, ...fresh } : event;
      });
    });
  }, []);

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
      ...(priceRangeInvalid
        ? { min_price: null, max_price: null, priceMin: null, priceMax: null }
        : {}),
    });
  }, [updateParams, selectedDateParam, selectedDate, monthParam, monthDate, viewParam, priceRangeInvalid]);

  // Refetch when the visible month changes (week/day navigation inside the
  // same month is already covered by the month-grid range).
  const visibleMonthKey = `${visibleDate.getFullYear()}-${visibleDate.getMonth()}`;

  useEffect(() => {
    let cancelled = false;
    const [year, month] = visibleMonthKey.split('-').map(Number);
    const params = calendarMonthParams(new Date(year, month, 1));
    if (category) params.category = category;
    if (locationFilter) params.location = locationFilter;
    if (!priceRangeInvalid && minPrice != null) params.min_price = minPrice;
    if (!priceRangeInvalid && maxPrice != null) params.max_price = maxPrice;
    if (sortBy) params.sort_by = sortBy;
    if (sortBy && sortOrder) params.sort = sortOrder;
    lastFetchRef.current = params;

    async function fetchEvents() {
      setIsLoading(true);
      setError(null);
      const collected = [];
      try {
        // Real endpoint: GET /api/events/public/calendar
        // { success, data: { events: { data: [CalendarEventResource], last_page } } }
        // Page through the whole month (backend caps per_page at 200).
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
        if (!cancelled) {
          hasLoadedRef.current = true;
          pendingFilterRef.current = null;
          setModalError(null);
          eventsRef.current = collected;
          setEvents(collected);
        }
      } catch (err) {
        if (!cancelled) {
          const status = err?.response?.status;
          if (status === 401) {
            navigate('/login');
            return;
          }
          setModalError('load-failed');
          if (collected.length > 0) {
            // PRD 311: a later page failed; keep what already loaded.
            hasLoadedRef.current = true;
            eventsRef.current = collected;
            setEvents(collected);
            toast.error('Failed to load more events. Showing the events already loaded.');
          } else if (pendingFilterRef.current) {
            // PRD 311: filter change failed; keep events, revert filter.
            const previous = pendingFilterRef.current;
            pendingFilterRef.current = null;
            toast.error('Failed to apply filter. Showing your previous events.');
            updateParams(previous);
          } else if (hasLoadedRef.current && eventsRef.current.length > 0) {
            toast.error('Failed to load events. Showing your previous events.');
          } else {
            setEvents([]);
            setError(
              status === 403
                ? 'Something went wrong. You do not have access to these events.'
                : 'Something went wrong. Could not load events. Please try again.',
            );
          }
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    fetchEvents();
    return () => {
      cancelled = true;
    };
  }, [visibleMonthKey, retryCount, category, locationFilter, minPrice, maxPrice, priceRangeInvalid, sortBy, sortOrder, navigate, updateParams]);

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

  // Step 200: Create Event only for logged-in organizers (the route is
  // organizer-only); guests and other roles don't see the button.
  const isOrganizer = getUserRoles(user).includes('organizer');

  // Carry the exact calendar URL (filters + selectedDate + month) so
  // the detail page's Back to Calendar returns to this filtered view;
  // browser back already does via history.
  const handleSelectEvent = useCallback(
    (event) =>
      navigate(`/events/${event.id}`, {
        state: { fromCalendar: `/events/calendar${location.search}` },
      }),
    [navigate, location.search],
  );

  const hasFilters = Boolean(category || locationFilter || (!priceRangeInvalid && (minPrice != null || maxPrice != null)));
  const handleFiltersChange = useCallback(
    (next) => {
      if (!pendingFilterRef.current) {
        pendingFilterRef.current = {
          category: category || null,
          location: locationFilter || null,
          min_price: !priceRangeInvalid && minPrice != null ? minPrice : null,
          max_price: !priceRangeInvalid && maxPrice != null ? maxPrice : null,
          priceMin: null,
          priceMax: null,
        };
      }
      updateParams({
      category: next.category || null,
      location: next.location || null,
      min_price: next.minPrice != null && next.minPrice > 0 ? next.minPrice : null,
      max_price: next.maxPrice != null && next.maxPrice < 100000 ? next.maxPrice : null,
      // Drop PRD aliases so Clear filters / edits can't be undone by a
      // stale priceMin/priceMax left in a deep link.
        priceMin: null,
        priceMax: null,
      });
    },
    [updateParams, category, locationFilter, minPrice, maxPrice, priceRangeInvalid],
  );

  const todayKey = localDateKey(new Date());

  return (
    <div className="p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">
            {t('calendar.title', { defaultValue: 'Event Calendar' })}
          </h1>
          {isOrganizer && (
            <Link to="/organizer/events/create" className="btn-primary">
              ✨ Create Event
            </Link>
          )}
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

        <div className="mb-6 flex max-w-3xl flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 basis-full sm:basis-auto sm:min-w-56">
            <SearchBar label="Search events" placeholder="Search by title or keyword" />
          </div>
          <div>
            <label htmlFor="calendar-sort" className="mb-1 block text-sm font-medium text-slate-700">{t('calendar.sortBy', { defaultValue: 'Sort events by' })}</label>
            <select id="calendar-sort" className="min-h-[44px] max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              value={sortBy ? `${sortBy}:${sortOrder || (sortBy === 'popularity' ? 'desc' : 'asc')}` : ''}
              onChange={(e) => {
                const [nextSortBy, nextSort] = e.target.value.split(':');
                updateParams({ sort_by: nextSortBy || null, sort: nextSort || null });
              }}>
              <option value="">Date (default)</option>
              <option value="date:asc">Date, soonest first</option>
              <option value="date:desc">Date, latest first</option>
              <option value="price:asc">Price, low to high</option>
              <option value="price:desc">Price, high to low</option>
              <option value="popularity:desc">Popularity, most popular</option>
              <option value="popularity:asc">Popularity, least popular</option>
            </select>
          </div>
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
            </button>{' '}
            <Link to="/help" className="mt-2 inline-block text-sm font-medium underline">
              Contact support
            </Link>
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
              <div className="w-full shrink-0 lg:w-72">
                <FilterSidebar
                  showDateRange={false}
                  availableCategories={categories}
                  currentFilters={{
                    category: category || undefined,
                    location: locationFilter || undefined,
                    minPrice: !priceRangeInvalid && minPrice != null ? minPrice : undefined,
                    maxPrice: !priceRangeInvalid && maxPrice != null ? maxPrice : undefined,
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
                filters={{ category, location: locationFilter, minPrice: priceRangeInvalid ? null : minPrice, maxPrice: priceRangeInvalid ? null : maxPrice }}
              />
              </div>
            </div>

            {selectedDate && (
              <CalendarDayDetailModal
                selectedDate={selectedDate}
                events={dayEvents}
                onClose={() => setSelectedDate(null)}
                onSelectEvent={handleSelectEvent}
                error={modalError}
                onRetry={() => setRetryCount((count) => count + 1)}
                isToday={selectedDate === todayKey}
                onInventoryUpdate={handleInventoryUpdate}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default EventCalendarPage;

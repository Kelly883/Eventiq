import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { getUserRoles } from '../../../lib/authRoles';
import SearchBar from '../components/SearchBar';
import FilterSidebar from '../components/FilterSidebar';
import EventGrid from '../components/EventGrid';
import {
  DEFAULT_SORT,
  SORT_OPTIONS,
  extractRows,
  isValidSort,
  parsePaginationMeta,
} from '../utils/publicEvent';

const PER_PAGE = 12;

/**
 * Public browse. Canonical category addressing is /events?category=<slug>
 * (homepage, footer, detail chips all link here; the legacy
 * /events/category/:categoryId route redirects to this form).
 * Search, category, sort and page all live in the URL so views are
 * shareable and back-button safe. The API defaults to published +
 * upcoming; sort=date_asc is that same upcoming order made explicit.
 */
const EventBrowsePage = () => {
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const [searchParams, setSearchParams] = useSearchParams();

  const q = searchParams.get('q') || '';
  const category = searchParams.get('category') || '';
  const filter = searchParams.get('filter') || '';
  const dateRange = searchParams.get('date_range') || '';
  const startDate = searchParams.get('start_date') || '';
  const endDate = searchParams.get('end_date') || '';
  const minPriceParam = searchParams.get('min_price');
  const maxPriceParam = searchParams.get('max_price');
  const location = searchParams.get('location') || '';
  const sortParam = searchParams.get('sort') || '';
  const sort = isValidSort(sortParam) ? sortParam : DEFAULT_SORT;
  const pageParam = Number(searchParams.get('page'));
  const page = Number.isInteger(pageParam) && pageParam > 0 ? pageParam : 1;

  const [events, setEvents] = useState([]);
  const [categories, setCategories] = useState([]);
  const [meta, setMeta] = useState({ currentPage: 1, lastPage: 1, total: 0, perPage: PER_PAGE });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const [favoriteIds, setFavoriteIds] = useState(null); // null = unknown / guest
  const [searchDraft, setSearchDraft] = useState(q);
  const searchTimer = useRef(null);
  const lastParamsRef = useRef(null);
  const isOrganizer = getUserRoles(user).includes('organizer');

  // Keep the input in step when the URL changes elsewhere (clear filters,
  // homepage hero search, back button).
  useEffect(() => {
    setSearchDraft(q);
  }, [q]);

  const updateParams = useCallback(
    (updates, { replace = false } = {}) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          Object.entries(updates).forEach(([key, value]) => {
            if (value == null || value === '') next.delete(key);
            else next.set(key, String(value));
          });
          return next;
        },
        { replace },
      );
    },
    [setSearchParams],
  );

  const handleSearchChange = (value) => {
    setSearchDraft(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      updateParams({ q: value.trim() || null, page: null }, { replace: true });
    }, 400);
  };

  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    },
    [],
  );

  useEffect(() => {
    let isActive = true;
    setLoading(true);
    setError(false);

    const params = { sort, page, per_page: PER_PAGE };
    if (category) params.category = category;
    if (filter) params.filter = filter;
    // Custom range without dates would 422; only send it once bounded.
    if (dateRange && (dateRange !== 'custom' || startDate || endDate)) {
      params.date_range = dateRange;
      if (startDate) params.start_date = startDate;
      if (endDate) params.end_date = endDate;
    }
    // Garbage price params (?min_price=abc) must not reach the API as NaN.
    const minPrice = Number(minPriceParam);
    const maxPrice = Number(maxPriceParam);
    if (minPriceParam != null && minPriceParam !== '' && Number.isFinite(minPrice) && minPrice >= 0) params.min_price = minPrice;
    if (maxPriceParam != null && maxPriceParam !== '' && Number.isFinite(maxPrice) && maxPrice >= 0) params.max_price = maxPrice;
    if (location) params.location = location;
    // The API rejects 1-character searches; don't send one.
    if (q.trim().length >= 2) params.search = q.trim();
    lastParamsRef.current = params;

    api.get('/events', { params })
      .then((eventsRes) => {
        if (!isActive) return;
        const rows = extractRows(eventsRes.data);
        setEvents(rows);
        setMeta(parsePaginationMeta(eventsRes.data, rows.length));
      })
      .catch(() => {
        if (!isActive) return;
        setError(true);
        setEvents([]);
      })
      .finally(() => {
        if (isActive) setLoading(false);
      });

    return () => {
      isActive = false;
    };
  }, [q, category, filter, sort, page, reloadCount, dateRange, startDate, endDate, minPriceParam, maxPriceParam, location]);

  // Categories are static filter data: fetch once, independently — a
  // categories failure must not blank the event list, and filter changes
  // must not refetch them.
  useEffect(() => {
    let isActive = true;
    api.get('/categories')
      .then((res) => {
        // GET /categories returns {id, slug, name, events_count} objects.
        if (isActive) setCategories(extractRows(res.data));
      })
      .catch(() => { /* filter sidebar degrades to no category options */ });
    return () => { isActive = false; };
  }, []);

  // Step 199: silent availability refresh every 30s. Keeps current
  // results on transient failure and never shows the skeleton; skips
  // hidden tabs.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.hidden || !lastParamsRef.current) return;
      const paramsAtDispatch = lastParamsRef.current;
      api.get('/events', { params: paramsAtDispatch })
        .then((res) => {
          // Filters changed while this poll was in flight: its results
          // belong to the old view and must not overwrite the new one.
          if (lastParamsRef.current !== paramsAtDispatch) return;
          const rows = extractRows(res.data);
          setEvents(rows);
          setMeta(parsePaginationMeta(res.data, rows.length));
          setError(false);
        })
        .catch(() => { /* keep showing last good results */ });
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  // Favorite hearts only for signed-in users (the endpoint requires auth).
  useEffect(() => {
    if (!user) {
      setFavoriteIds(null);
      return undefined;
    }
    let isActive = true;
    // ids endpoint returns every favorite, so hearts stay correct
    // beyond the first page of GET /favorites.
    api
      .get('/favorites/ids')
      .then((res) => {
        if (!isActive) return;
        const ids = res.data?.data?.ids ?? res.data?.ids ?? [];
        setFavoriteIds(new Set((Array.isArray(ids) ? ids : []).map(Number)));
      })
      .catch(() => {
        if (isActive) setFavoriteIds(new Set());
      });
    return () => {
      isActive = false;
    };
  }, [user]);

  const handleFavoriteToggle = useCallback((eventId) => {
    setFavoriteIds((prev) => {
      if (!prev) return prev;
      const next = new Set(prev);
      if (next.has(Number(eventId))) next.delete(Number(eventId));
      else next.add(Number(eventId));
      return next;
    });
  }, []);

  const handleFiltersChange = useCallback(
    (next) => {
      updateParams({
        category: next.category || null,
        date_range: next.dateRange || null,
        start_date: next.dateRange === 'custom' ? next.startDate || null : null,
        end_date: next.dateRange === 'custom' ? next.endDate || null : null,
        // Slider defaults mean "no bound"; don't send them.
        min_price: next.minPrice != null && next.minPrice > 0 ? next.minPrice : null,
        max_price: next.maxPrice != null && next.maxPrice < 100000 ? next.maxPrice : null,
        location: next.location || null,
        page: null,
      });
    },
    [updateParams],
  );

  const activeCategory = categories.find((cat) => cat.slug === category);
  const hasFilters = Boolean(q || category || filter || dateRange || location || minPriceParam || maxPriceParam || sort !== DEFAULT_SORT);
  const pageNumbers = [];
  for (
    let p = Math.max(1, meta.currentPage - 2);
    p <= Math.min(meta.lastPage, meta.currentPage + 2);
    p += 1
  ) {
    pageNumbers.push(p);
  }

  return (
    <div className="p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
            {activeCategory ? `${activeCategory.name} events` : 'Discover events'}
          </h1>
          {isOrganizer && (
            <Link to="/organizer/events/create"
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
              Create event
            </Link>
          )}
        </div>

        {/* Breadcrumb Navigation */}
        <nav className="bg-white rounded-xl border border-slate-200 p-4 mb-6 shadow-sm">
          <ol className="flex flex-wrap items-center gap-2">
            <li className="flex items-center gap-1.5 text-sm text-slate-500">
              <Link to="/events" className="underline cursor-pointer text-indigo-600">
                Events
              </Link>
            </li>
            {category && (
              <>
                <li className="text-slate-400">/</li>
                <li className="flex items-center gap-1.5 text-sm text-slate-900">
                  {activeCategory?.name || category}
                </li>
              </>
            )}
          </ol>
        </nav>

        {/* Search + sort */}
        <div className="mb-6 flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <SearchBar
              id="event-search"
              label="Search events"
              value={searchDraft}
              onQueryChange={handleSearchChange}
              placeholder="Search by title, venue or keyword"
            />
          </div>
          <div>
            <label htmlFor="event-sort" className="mb-1 block text-sm font-medium text-slate-600">
              Sort by
            </label>
            <select
              id="event-sort"
              value={sort}
              onChange={(e) => updateParams({ sort: e.target.value, page: null })}
              className="rounded-md border border-slate-300 px-3 py-2 text-sm"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
          <div className="shrink-0 lg:w-72">
            <FilterSidebar
              availableCategories={categories}
              currentFilters={{
                category: category || undefined,
                dateRange: dateRange || undefined,
                startDate: startDate || undefined,
                endDate: endDate || undefined,
                minPrice: minPriceParam != null && minPriceParam !== '' && Number.isFinite(Number(minPriceParam)) ? Number(minPriceParam) : undefined,
                maxPrice: maxPriceParam != null && maxPriceParam !== '' && Number.isFinite(Number(maxPriceParam)) ? Number(maxPriceParam) : undefined,
                location: location || undefined,
              }}
              onChange={handleFiltersChange}
            />
          </div>
          <div className="min-w-0 flex-1">
        {/* Result summary + clear filters */}
        {!loading && !error && (
          <div className="mb-4 flex flex-wrap items-center gap-3 text-sm text-slate-600">
            <span>
              {meta.total} result{meta.total === 1 ? '' : 's'}
              {q ? ` for “${q}”` : ''}
              {meta.lastPage > 1 ? ` · Page ${meta.currentPage} of ${meta.lastPage}` : ''}
            </span>
            {hasFilters && (
              <Link to="/events" className="text-indigo-600 underline hover:text-indigo-800">
                Clear all filters
              </Link>
            )}
          </div>
        )}

        <EventGrid
          events={events}
          isLoading={loading}
          error={error ? 'We couldn’t load events right now. Please try again in a moment.' : null}
          onRetry={() => setReloadCount((count) => count + 1)}
          onEventClick={(e) => navigate(`/events/${e.id}`)}
          favoriteIds={favoriteIds}
          onFavoriteToggle={handleFavoriteToggle}
        />
        {!loading && !error && events.length === 0 && (
          <p className="mt-4 text-center">
            <Link to="/events" className="font-medium text-indigo-600 hover:text-indigo-800">
              Browse all events
            </Link>
          </p>
        )}
        {!loading && !error && events.length > 0 && meta.lastPage > 1 && (
          <nav aria-label="Events pagination" className="mt-8 flex items-center justify-center gap-2">
            <button type="button" disabled={meta.currentPage <= 1}
              onClick={() => updateParams({ page: meta.currentPage - 1 })}
              className="rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40">Previous</button>
            {pageNumbers.map((p) => (
              <button key={p} type="button" aria-current={p === meta.currentPage ? 'page' : undefined}
                onClick={() => updateParams({ page: p === 1 ? null : p })}
                className={`rounded border px-3 py-1.5 text-sm ${p === meta.currentPage ? 'border-indigo-600 bg-indigo-50 font-semibold text-indigo-700' : 'border-slate-300'}`}>{p}</button>
            ))}
            <button type="button" disabled={meta.currentPage >= meta.lastPage}
              onClick={() => updateParams({ page: meta.currentPage + 1 })}
              className="rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40">Next</button>
          </nav>
        )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default EventBrowsePage;

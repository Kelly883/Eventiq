import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import EventCard from '../components/EventCard';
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
    // The API rejects 1-character searches; don't send one.
    if (q.trim().length >= 2) params.search = q.trim();

    Promise.all([api.get('/events', { params }), api.get('/categories')])
      .then(([eventsRes, categoriesRes]) => {
        if (!isActive) return;
        const rows = extractRows(eventsRes.data);
        setEvents(rows);
        setMeta(parsePaginationMeta(eventsRes.data, rows.length));
        // GET /categories returns {id, slug, name, events_count} objects.
        setCategories(extractRows(categoriesRes.data));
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
  }, [q, category, filter, sort, page, reloadCount]);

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

  const activeCategory = categories.find((cat) => cat.slug === category);
  const hasFilters = Boolean(q || category || filter || sort !== DEFAULT_SORT);
  const pageNumbers = [];
  for (
    let p = Math.max(1, meta.currentPage - 2);
    p <= Math.min(meta.lastPage, meta.currentPage + 2);
    p += 1
  ) {
    pageNumbers.push(p);
  }

  const chipClass = (selected) =>
    `inline-flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-medium transition-colors ${
      selected
        ? 'border-indigo-600 text-indigo-600 bg-indigo-50'
        : 'border-slate-200 text-slate-500 hover:border-slate-400 hover:text-slate-700'
    }`;

  return (
    <div className="p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <h1 className="mb-4 text-3xl font-extrabold tracking-tight text-slate-900">
          {activeCategory ? `${activeCategory.name} events` : 'Discover events'}
        </h1>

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
            <label htmlFor="event-search" className="mb-1 block text-sm font-medium text-slate-600">
              Search events
            </label>
            <input
              id="event-search"
              type="search"
              value={searchDraft}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="Search by title, venue or keyword"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
            {searchDraft.trim().length === 1 && (
              <p className="mt-1 text-xs text-slate-500">
                Type at least 2 characters to search.
              </p>
            )}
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

        {/* Category Filters (canonical ?category=<slug>) */}
        <div className="mb-6">
          <h2 className="text-sm font-medium text-slate-500 mb-2">Filter by Category</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => updateParams({ category: null, page: null })}
              aria-pressed={!category}
              className={chipClass(!category)}
            >
              All Events
            </button>
            {categories.map((cat) => {
              const isSelected = category === cat.slug;
              return (
                <button
                  type="button"
                  key={cat.id ?? cat.slug}
                  onClick={() =>
                    updateParams({ category: isSelected ? null : cat.slug, page: null })
                  }
                  aria-pressed={isSelected}
                  className={chipClass(isSelected)}
                >
                  {cat.name}
                  {cat.events_count != null ? ` (${cat.events_count})` : ''}
                </button>
              );
            })}
          </div>
        </div>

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

        {/* Event Cards: loading / error / empty are mutually exclusive */}
        {loading ? (
          <div
            className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6"
            aria-busy="true"
            role="status"
            aria-label="Loading events"
          >
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="event-card skeleton">
                <div className="skeleton-image" />
                <div className="skeleton-content">
                  <div className="skeleton-title" />
                  <div className="skeleton-text" />
                  <div className="skeleton-text short" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div
            role="alert"
            className="col-span-full rounded-xl border border-red-200 bg-red-50 p-8 text-center text-sm text-red-600"
          >
            <p>We couldn’t load events right now. Please try again in a moment.</p>
            <button
              type="button"
              onClick={() => setReloadCount((count) => count + 1)}
              className="mt-3 rounded border border-red-300 px-3 py-1 font-medium"
            >
              Retry
            </button>
          </div>
        ) : events.length > 0 ? (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {events.map((event) => (
                <EventCard
                  key={event.id}
                  event={event}
                  onClick={(e) => navigate(`/events/${e.id}`)}
                  {...(favoriteIds
                    ? {
                        isFavorite: favoriteIds.has(Number(event.id)),
                        onFavoriteToggle: handleFavoriteToggle,
                      }
                    : {})}
                />
              ))}
            </div>

            {meta.lastPage > 1 && (
              <nav aria-label="Events pagination" className="mt-8 flex items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={meta.currentPage <= 1}
                  onClick={() => updateParams({ page: meta.currentPage - 1 })}
                  className="rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40"
                >
                  Previous
                </button>
                {pageNumbers.map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-current={p === meta.currentPage ? 'page' : undefined}
                    onClick={() => updateParams({ page: p === 1 ? null : p })}
                    className={`rounded border px-3 py-1.5 text-sm ${
                      p === meta.currentPage
                        ? 'border-indigo-600 bg-indigo-50 font-semibold text-indigo-700'
                        : 'border-slate-300'
                    }`}
                  >
                    {p}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={meta.currentPage >= meta.lastPage}
                  onClick={() => updateParams({ page: meta.currentPage + 1 })}
                  className="rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40"
                >
                  Next
                </button>
              </nav>
            )}
          </>
        ) : (
          <div className="col-span-full p-10 text-center text-slate-500 rounded-xl border border-slate-200 bg-white">
            <p className="mb-1 font-medium text-slate-700">No events found.</p>
            <p className="mb-4">Try adjusting your search or filters.</p>
            <Link to="/events" className="font-medium text-indigo-600 hover:text-indigo-800">
              Browse all events
            </Link>
          </div>
        )}
      </div>
    </div>
  );
};

export default EventBrowsePage;

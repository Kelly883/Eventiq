import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, showToast } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { getUserRoles } from '../../../lib/authRoles';
import SearchBar from '../components/SearchBar';
import FilterSidebar from '../components/FilterSidebar';
import { useEventStore } from '../store/useEventStore';
import { useEventFilters, MAX_DISCOVERY_PAGES } from '../hooks/useDiscovery';
import EventGrid from '../components/EventGrid';
import WishlistSignInModal from '../components/WishlistSignInModal';
import {
  savePendingWishlist, consumePendingWishlist, clearPendingWishlist,
} from '../utils/pendingWishlist';
import { eventPath } from '../utils/eventUrl';
import { buildBrowseItemListJsonLd, useJsonLd } from '../utils/structuredData';
import {
  DEFAULT_SORT,
  SORT_OPTIONS,
  extractRows,
  isValidSort,
  parsePaginationMeta,
} from '../utils/publicEvent';

const PER_PAGE = 12;
// Audit 2026-12-30 #25: hard cap for the ?page= parameter. An
// unbounded page (e.g. a shared /events?page=100000 link) turned
// the 30s silent refresh into page-many API requests per victim
// tab. 100 pages x 12 = 1200 events is far beyond real browsing;
// once pagination meta loads, page is also clamped to lastPage.
const MAX_BROWSE_PAGE = 100;
// Audit #89 residual: this page bypassed the fixed useDiscovery
// append list -- it retained up to MAX_BROWSE_PAGE pages and its
// 30s poll re-fetched every loaded page. Retained pages now cap at
// the same bound as the hook, and the poll refreshes only the
// first loaded page (see below).
const MAX_RETAINED_PAGES = MAX_DISCOVERY_PAGES;
// Backend contract (Public EventController): filter in today|week|month|popular.
const VALID_FILTERS = ['today', 'week', 'month', 'popular'];
const RATE_LIMIT_COOLDOWN_MS = 60000; // PRD step 301: 60s 429 cooldown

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
  const { user, loading: authLoading } = useAuthContext();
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
  const page = Number.isInteger(pageParam) && pageParam > 0
    ? Math.min(pageParam, MAX_BROWSE_PAGE)
    : 1;

  const [events, setEvents] = useState([]);
  const [categories, setCategories] = useState([]);
  const [meta, setMeta] = useState({ currentPage: 1, lastPage: 1, total: 0, perPage: PER_PAGE });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [errorStatus, setErrorStatus] = useState(null);
  const [retryDisabled, setRetryDisabled] = useState(false);
  const [categoriesLoaded, setCategoriesLoaded] = useState(false);
  const [categoriesError, setCategoriesError] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const [favoriteIds, setFavoriteIds] = useState(null); // null = unknown / guest
  const [wishlistModalEvent, setWishlistModalEvent] = useState(null);
  const [searchDraft, setSearchDraft] = useState(q);
  const searchTimer = useRef(null);
  const lastParamsRef = useRef(null);
  // PRD 301: last view that loaded successfully, so a failed sort/filter
  // change can keep its results on screen and revert to it.
  const lastGoodSearchRef = useRef(null);
  const invalidFilterNotifiedRef = useRef(null);
  const cooldownTimerRef = useRef(null);
  const loadedFilterKeyRef = useRef(null);
  // Pages actually fetched for the current filter set — the 30s
  // refresh refetches only these, never every page up to ?page=.
  const loadedPagesRef = useRef(new Set([1]));
  const [retainedPages, setRetainedPages] = useState(1);
  const refreshInFlightRef = useRef(false);
  const refreshCooldownUntilRef = useRef(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const isOrganizer = getUserRoles(user).includes('organizer');
  // PRD 217: Zustand discovery store is the cross-page copy of filters
  // (URL stays shareable source of truth) and owns wishlist state.
  const syncFilters = useEventStore((s) => s.syncFilters);
  const wishlistIds = useEventStore((s) => s.wishlistIds);
  const setWishlistIds = useEventStore((s) => s.setWishlistIds);
  const toggleWishlist = useEventStore((s) => s.toggleWishlist);
  const clearAllFilters = useEventStore((s) => s.clearAllFilters);
  useEffect(() => {
    syncFilters({
      searchQuery: q, selectedCategory: category || null, dateRange,
      startDate, endDate,
      priceMin: minPriceParam != null && minPriceParam !== '' ? Number(minPriceParam) : null,
      priceMax: maxPriceParam != null && maxPriceParam !== '' ? Number(maxPriceParam) : null,
      locationSearch: location, sortBy: sort,
    });
  }, [q, category, dateRange, startDate, endDate, minPriceParam, maxPriceParam, location, sort, syncFilters]);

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
    }, 200);
  };

  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
    },
    [],
  );

  // PRD 301: an invalid filter value never reaches the API; it is reset
  // to the default (no filter) with a notification.
  const validFilter = VALID_FILTERS.includes(filter) ? filter : '';
  useEffect(() => {
    if (filter && !validFilter && invalidFilterNotifiedRef.current !== filter) {
      invalidFilterNotifiedRef.current = filter;
      showToast('Invalid filter', 'That filter is not available, so it was reset. Please choose another filter.', 'error');
      updateParams({ filter: null, page: null }, { replace: true });
    }
  }, [filter, validFilter, updateParams]);

  useEffect(() => {
    let isActive = true;
    setLoading(true);
    setError(false);
    setErrorStatus(null);

    const params = { sort, page, per_page: PER_PAGE };
    if (category) params.category = category;
    if (validFilter) params.filter = validFilter;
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
        // PRD 217: Load-more appends (deduped); a filter change replaces.
        const filterKey = JSON.stringify({ ...params, page: undefined });
        const sameFilters = loadedFilterKeyRef.current === filterKey;
        // Retained-page cap (#89): past the cap a further page
        // replaces the retained set instead of growing it without
        // bound (deep-link ?page= still works as a single page).
        const atRetainedCap = sameFilters
          && !loadedPagesRef.current.has(page)
          && loadedPagesRef.current.size >= MAX_RETAINED_PAGES;
        if (page > 1 && sameFilters && !atRetainedCap) {
          setEvents((prev) => {
            const seen = new Set(prev.map((e) => e.id));
            return [...prev, ...rows.filter((r) => !seen.has(r.id))];
          });
        } else {
          setEvents(rows);
        }
        if (!sameFilters || atRetainedCap) {
          loadedPagesRef.current = new Set([page]);
        } else {
          loadedPagesRef.current.add(page);
        }
        setRetainedPages(loadedPagesRef.current.size);
        loadedFilterKeyRef.current = filterKey;
        const nextMeta = parsePaginationMeta(eventsRes.data, rows.length);
        setMeta(nextMeta);
        // Clamp an out-of-range ?page= to the real last page once
        // meta is known (replace, so Back does not return to it).
        if (nextMeta.lastPage >= 1 && page > nextMeta.lastPage) {
          updateParams(
            { page: nextMeta.lastPage > 1 ? nextMeta.lastPage : null },
            { replace: true },
          );
        }
        lastGoodSearchRef.current = searchParams.toString();
      })
      .catch((err) => {
        if (!isActive) return;
        const status = err?.response?.status ?? null;
        // PRD 301: a failed sort/filter/page change keeps the previously
        // loaded events, notifies, and reverts to the previous view.
        if (lastGoodSearchRef.current !== null
          && lastGoodSearchRef.current !== searchParams.toString()) {
          showToast(
            'Could not update events',
            'Showing your previous results. Please try again in a moment.',
            'error',
          );
          setSearchParams(new URLSearchParams(lastGoodSearchRef.current), { replace: true });
          return;
        }
        setError(true);
        setErrorStatus(status);
        setEvents([]);
        if (status === 429) {
          // Cooldown: Retry stays disabled so users cannot hammer a
          // rate-limited endpoint.
          setRetryDisabled(true);
          if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
          cooldownTimerRef.current = setTimeout(() => setRetryDisabled(false), RATE_LIMIT_COOLDOWN_MS);
        }
      })
      .finally(() => {
        if (isActive) { setLoading(false); setLoadingMore(false); }
      });

    return () => {
      isActive = false;
    };
    }, [q, category, validFilter, sort, page, reloadCount, dateRange, startDate, endDate, minPriceParam, maxPriceParam, location, searchParams, setSearchParams, updateParams]);

  // Categories are static filter data: useEventFilters caches them for
  // the session (fetched once); a failure degrades to no options and
  // must not blank the event list. The /categories payload carries
  // events_count, so it remains the sidebar source when available.
  const { categories: filterCategories } = useEventFilters();
  useEffect(() => {
    if (Array.isArray(filterCategories) && filterCategories.length) {
      setCategories((prev) => (prev.length ? prev : filterCategories));
      setCategoriesLoaded(true);
    }
  }, [filterCategories]);
  useEffect(() => {
    let isActive = true;
    api.get('/categories')
      .then((res) => {
        if (isActive) {
          setCategories(extractRows(res.data));
          setCategoriesLoaded(true);
        }
      })
      .catch(() => { if (isActive) setCategoriesError(true); /* sidebar shows unavailable; event list unaffected */ });
    return () => { isActive = false; };
  }, []);

  // Step 199/217 + audit #89: silent availability refresh every
  // 30s. Refreshes ONLY the first loaded page and merges it over
  // the retained rows -- re-fetching every loaded page made
  // request volume proportional to pages loaded x open tabs (up to
  // 100 pages here). Later pages keep last-good rows; a tick is
  // skipped while a refresh is in flight or the tab is hidden;
  // transient failure keeps current results.
  useEffect(() => {
    const timer = setInterval(async () => {
      if (document.hidden || !lastParamsRef.current || refreshInFlightRef.current) return;
      if (Date.now() < refreshCooldownUntilRef.current) return;
      const paramsAtDispatch = lastParamsRef.current;
      const firstLoadedPage = Math.min(
        ...[...loadedPagesRef.current].filter(
          (p) => Number.isInteger(p) && p >= 1 && p <= MAX_BROWSE_PAGE,
        ),
      );
      if (!Number.isFinite(firstLoadedPage)) return;
      refreshInFlightRef.current = true;
      try {
        const res = await api.get('/events', {
          params: { ...paramsAtDispatch, page: firstLoadedPage },
        });
        if (lastParamsRef.current !== paramsAtDispatch) return;
        const fresh = extractRows(res.data);
        setEvents((prev) => {
          if (loadedPagesRef.current.size <= 1) return fresh;
          const freshIds = new Set(fresh.map((r) => r.id));
          return [...fresh, ...prev.filter((r) => !freshIds.has(r.id))];
        });
        const freshMeta = parsePaginationMeta(res.data, fresh.length);
        setMeta((prev) => ({
          ...prev,
          total: freshMeta.total,
          lastPage: freshMeta.lastPage,
          perPage: freshMeta.perPage,
        }));
        setError(false);
      } catch (err) {
        // Stop refreshing into a rate limit; keep last good results.
        if (err?.response?.status === 429) {
          refreshCooldownUntilRef.current = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        }
      } finally {
        refreshInFlightRef.current = false;
      }
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  // Favorite hearts: signed-in users get their real state; guests get
  // empty hearts whose click opens the sign-in modal (PRD 301).
  useEffect(() => {
    if (!user) {
      setFavoriteIds(null);
      return undefined;
    }
    let isActive = true;
    (async () => {
      // PRD 301 retry-after-login: a wishlist add persisted before the
      // sign-in redirect fires exactly once, before the ids fetch so
      // the fetched state already includes it.
      const pending = consumePendingWishlist();
      if (pending) {
        try {
          await api.post('/favorites', { event_id: pending.eventId },
            { skipSessionExpired: true });
          if (isActive) {
            showToast('Added to your wishlist', 'Welcome back — the event you saved is in your wishlist.', 'success');
          }
        } catch {
          if (isActive) {
            showToast('Could not add to your wishlist', 'Please tap the heart again to retry.', 'error');
          }
        }
      }
      try {
        // ids endpoint returns every favorite, so hearts stay correct
        // beyond the first page of GET /favorites.
        const res = await api.get('/favorites/ids');
        if (!isActive) return;
        const ids = res.data?.data?.ids ?? res.data?.ids ?? [];
        const idList = (Array.isArray(ids) ? ids : []).map(Number);
        setFavoriteIds(new Set(idList));
        setWishlistIds(idList);
      } catch {
        if (isActive) setFavoriteIds(new Set());
      }
    })();
    return () => {
      isActive = false;
    };
  }, [user, setWishlistIds]);

  // PRD 301: guest/expired wishlist click -> persist intent + modal.
  const handleWishlistAuthRequired = useCallback((event) => {
    savePendingWishlist(event.id, '/events');
    setWishlistModalEvent(event);
  }, []);

  const handleFavoriteToggle = useCallback((eventId) => {
    toggleWishlist(eventId);
    setFavoriteIds((prev) => {
      if (!prev) return prev;
      const next = new Set(prev);
      if (next.has(Number(eventId))) next.delete(Number(eventId));
      else next.add(Number(eventId));
      return next;
    });
  }, [toggleWishlist]);
  // Wishlist store is authoritative once loaded (survives navigation).
  // Guests (auth settled, no user) see empty hearts that open the
  // sign-in modal; while auth is still loading hearts stay hidden.
  const effectiveFavoriteIds = favoriteIds !== null
    ? new Set(wishlistIds)
    : (!user && !authLoading ? new Set() : null);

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

  // ItemList structured data over the loaded public results only;
  // removed on unmount / when the list empties (builder returns null).
  useJsonLd(
    'browse-item-list',
    !loading && !error
      ? buildBrowseItemListJsonLd(
          events,
          typeof window !== 'undefined' ? window.location.origin : '',
          category
            ? `${categories.find((cat) => cat.slug === category)?.name || category} events on EventIQ`
            : 'Events on EventIQ',
        )
      : null,
  );

  const activeCategory = categories.find((cat) => cat.slug === category);
  const hasFilters = Boolean(q || category || filter || dateRange || location || minPriceParam || maxPriceParam || sort !== DEFAULT_SORT);
  const isFilteredEmpty = hasFilters;
  return (
    <div className="min-w-0 p-3 sm:p-6 md:p-10">
      <div className="mx-auto w-full min-w-0 max-w-7xl">
        <section className="relative mb-4 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-rose-500 p-5 text-white shadow-lg shadow-indigo-200 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="break-words text-2xl font-extrabold tracking-tight sm:text-3xl">
                {activeCategory ? `${activeCategory.name} events` : 'Discover events'}
              </h1>
              <p className="mt-1 max-w-md text-sm text-indigo-100">
                Find your next night out — search, filter by date, price and place, and grab tickets before they sell out.
              </p>
            </div>
            <Link
              to={isOrganizer ? '/organizer/events/create' : '/dashboard/become-organizer'}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-full bg-white/15 px-4 text-sm font-semibold text-white hover:bg-white/25"
            >
              {isOrganizer ? 'Create event' : 'Become an organizer'}
            </Link>
          </div>
          <dl className="mt-5 grid grid-cols-3 gap-2 sm:gap-3" aria-label="Event summary">
            {[
              ['Events found', loading && events.length === 0 ? '…' : meta.total],
              ['Showing', events.length],
              ['Categories', categoriesLoaded ? categories.length : '—'],
            ].map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
                <dd className="truncate text-xl font-extrabold sm:text-2xl">{value}</dd>
                <dt className="truncate text-xs font-medium text-indigo-100">{label}</dt>
              </div>
            ))}
          </dl>
        </section>

        {/* Breadcrumb — only with a category; a lone "Events" card
            above the search was empty chrome on the default view. */}
        {category && (
          <nav aria-label="Breadcrumb" className="bg-white rounded-xl border border-slate-200 p-4 mb-6 shadow-sm">
            <ol className="flex flex-wrap items-center gap-2">
              <li className="flex items-center gap-1.5 text-sm text-slate-500">
                <Link to="/events" className="underline cursor-pointer text-indigo-600">
                  Events
                </Link>
              </li>
              <li className="text-slate-400">/</li>
              <li className="flex min-w-0 items-center gap-1.5 break-words text-sm text-slate-900">
                {activeCategory?.name || category}
              </li>
            </ol>
          </nav>
        )}

        {/* Search + sort stay visible even when inventory/results are
            empty, so users can always adjust or clear filters. */}
        <div className="mb-4 flex flex-col gap-3 sm:mb-6 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <SearchBar
              id="event-search"
              label="Search events"
              value={searchDraft}
              onQueryChange={handleSearchChange}
              placeholder="Search by title, venue or keyword"
            />
          </div>
          <div className="w-full shrink-0 sm:w-56">
            <label htmlFor="event-sort" className="mb-1 block text-sm font-medium text-slate-600">
              Sort by
            </label>
            <select
              id="event-sort"
              value={sort}
              onChange={(e) => updateParams({ sort: e.target.value, page: null })}
              className="min-h-[48px] w-full max-w-full rounded-2xl border border-slate-300 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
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
          <div className="w-full shrink-0 lg:w-72">
            <FilterSidebar
              availableCategories={categories}
              categoriesState={categoriesLoaded ? 'ready' : categoriesError ? 'error' : 'loading'}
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
              <Link to="/events" onClick={() => clearAllFilters()} className="inline-flex min-h-[44px] items-center rounded-xl border border-indigo-100 bg-indigo-50 px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-100">
                Clear all filters
              </Link>
            )}
          </div>
        )}

        {categoriesLoaded && category && !activeCategory && !loading && (
          <div role="alert" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <p className="font-medium">Category not found</p>
            <p>That category does not exist or is no longer available.</p>
            <Link to="/events" className="mt-1 inline-block font-medium text-indigo-600 underline hover:text-indigo-800">
              Browse all events
            </Link>
          </div>
        )}
        {error && !loading ? (
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-8 text-center text-sm text-red-600">
            <p>{errorStatus === 429
              ? 'Too many requests, please wait a moment and try again.'
              : 'We couldn’t load events right now. Please try again in a moment.'}</p>
            <button
              type="button"
              disabled={retryDisabled}
              onClick={() => setReloadCount((count) => count + 1)}
              className="mt-3 rounded border border-red-300 px-3 py-1 font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              Retry
            </button>
          </div>
        ) : (
          <EventGrid
            events={events}
            isLoading={loading && events.length === 0}
            error={null}
            onRetry={() => setReloadCount((count) => count + 1)}
            onEventClick={(e) => navigate(eventPath(e))}
            favoriteIds={effectiveFavoriteIds}
            onFavoriteToggle={handleFavoriteToggle}
            onWishlistAuthRequired={handleWishlistAuthRequired}
            emptyTitle={isFilteredEmpty ? 'No matching events' : 'No events yet'}
            emptyDescription={isFilteredEmpty
              ? 'No events match your search or filters. Try a different search, or clear them to see everything.'
              : 'There are no upcoming events right now. Check the calendar, or check back soon — new events land here first.'}
            emptyAction={isFilteredEmpty ? (
              <Link to="/events" onClick={() => clearAllFilters()}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90">
                Clear search &amp; filters
              </Link>
            ) : (
              <Link to="/events/calendar"
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90">
                View event calendar
              </Link>
            )}
          />
        )}
        {!error && events.length > 0 && meta.currentPage < meta.lastPage && retainedPages < MAX_RETAINED_PAGES && (
          <div className="mt-8 text-center">
            <button type="button" disabled={loadingMore || loading}
              onClick={() => { setLoadingMore(true); updateParams({ page: meta.currentPage + 1 }); }}
              className="rounded-lg border border-indigo-600 px-5 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50">
              {loadingMore ? 'Loading…' : `Load more events (${events.length} of ${meta.total})`}
            </button>
          </div>
        )}
        {!error && events.length > 0 && meta.currentPage < meta.lastPage && retainedPages >= MAX_RETAINED_PAGES && (
          <p className="mt-8 text-center text-sm text-slate-500">
            Showing {events.length} of {meta.total} events — refine your search or filters to see more.
          </p>
        )}
          </div>
        </div>
      </div>
      <WishlistSignInModal
        open={wishlistModalEvent !== null}
        eventTitle={wishlistModalEvent?.title}
        onClose={() => { clearPendingWishlist(); setWishlistModalEvent(null); }}
      />
    </div>
  );
};

export default EventBrowsePage;

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useDashboardPreferences } from '../hooks/useDashboardPreferences';
// @ts-expect-error plain JS hook
import { useServerDashboardPreferences } from '../hooks/useServerDashboardPreferences';
import { useEvents, useEventDetail, EventData } from '../hooks/useEvents';
import { DashboardEventCard, DashboardEventCardSkeleton } from '../components/DashboardEventCard';
import { MetricCardRow } from '../components/MetricCard';
import { DashboardHeader } from '../components/dashboard/DashboardHeader';
import { SalesActivityFeed } from '../components/SalesActivityFeed';
import { toEventStatusFilter, toMetricDateRange } from '../utils/dashboardFilters';
import { useAuthContext } from '../../auth/context/AuthContext';
import { showToast } from '../../../lib/api';
// @ts-expect-error plain JSX component
import VerificationBanner from '../../organizer-onboarding/components/VerificationBanner';

/** Event ids are numeric (bigint primary keys). */
const isValidEventId = (value: unknown): boolean =>
  value != null && /^[1-9]\d*$/.test(String(value));

const STATUS_OPTIONS = [
  { value: 'all', label: 'All Statuses' },
  { value: 'active', label: 'Published' },
  { value: 'draft', label: 'Draft' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
] as const;

/** Pause after the last keystroke before firing a server-side search. */
export const SEARCH_DEBOUNCE_MS = 300;

// Persisted vocabulary; 'today'/'this-week' both mean last 7 days in
// toMetricDateRange, 'this-month' last 30, '90d' last 90.
const DATE_RANGE_VALUES = ['all', 'today', 'this-week', 'this-month', '90d'];

const OrganizerDashboardPage = () => {
  const {
    expandedEventId,
    filters,
    isActivityFeedVisible,
    autoRefreshEnabled,
    setExpandedEventId,
    setFilters,
    toggleActivityFeed,
    toggleAutoRefresh,
  } = useDashboardPreferences();
  // Step 226: load cross-device preferences and save changes back.
  useServerDashboardPreferences();

  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const [deepLinkNotice, setDeepLinkNotice] = useState<string | null>(null);
  const handledDeepLinkRef = useRef<string | null>(null);
  const handledDetailErrorRef = useRef<string | null>(null);
  const [isOnline, setIsOnline] = useState(
    () => typeof navigator === 'undefined' || navigator.onLine !== false,
  );
  // PRD 310: snapshot of filters before a change, so a failed filter
  // query can revert the selection instead of stranding the user.
  const pendingFilterRef = useRef<{ previous: typeof filters; sawFetching: boolean } | null>(null);
  const handled401Ref = useRef<unknown>(null);

  useEffect(() => {
    const goOffline = () => setIsOnline(false);
    const goOnline = () => setIsOnline(true);
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  // Persisted filters from older builds may hold values the UI no longer
  // offers; fall back to 'all' rather than sending an unknown status.
  const effectiveStatus = STATUS_OPTIONS.some((o) => o.value === filters.status)
    ? filters.status
    : 'all';
  const effectiveDateRange = DATE_RANGE_VALUES.includes(filters.dateRange)
    ? filters.dateRange
    : 'all';

  const deepEventId = useMemo(
    () => new URLSearchParams(location.search).get('eventId'),
    [location.search],
  );

  const stripDeepLinkParam = () => {
    const params = new URLSearchParams(location.search);
    if (!params.has('eventId')) return;
    params.delete('eventId');
    const search = params.toString();
    navigate(
      { pathname: location.pathname, search: search ? `?${search}` : '' },
      { replace: true },
    );
  };

  // Deep linking: ?eventId=xyz expands that event, even when the current
  // filters / loaded page would not include it (fetched separately below).
  useEffect(() => {
    if (!deepEventId || handledDeepLinkRef.current === deepEventId) return;
    handledDeepLinkRef.current = deepEventId;
    if (!isValidEventId(deepEventId)) {
      setDeepLinkNotice(
        'That event link is invalid — the event could not be found. Showing your events instead.',
      );
      setExpandedEventId(null);
      stripDeepLinkParam();
      return;
    }
    setDeepLinkNotice(null);
    if (String(expandedEventId) !== deepEventId) {
      setExpandedEventId(deepEventId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepEventId]);

  // A persisted expanded id that is not even a valid id can never resolve.
  useEffect(() => {
    if (expandedEventId != null && !isValidEventId(expandedEventId) && !deepEventId) {
      setExpandedEventId(null);
    }
  }, [expandedEventId, deepEventId, setExpandedEventId]);

  // Server-side title search, debounced so each keystroke is not a
  // request. A new term changes the infinite-query key, restarting
  // pagination at page 1. Clearing the box applies immediately.
  const rawSearch = filters.search ?? '';
  const [debouncedSearch, setDebouncedSearch] = useState(rawSearch);
  useEffect(() => {
    if (rawSearch.trim() === '') {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(rawSearch), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [rawSearch]);
  const searchPending = rawSearch.trim() !== debouncedSearch.trim();

  const {
    events,
    pagination,
    isLoading: eventsLoading,
    isFetching: eventsFetching,
    error: eventsError,
    refetch: refetchEvents,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useEvents({
    status: toEventStatusFilter(effectiveStatus),
    category: filters.category,
    search: debouncedSearch,
  });

  const eventsErrorStatus = (eventsError as { response?: { status?: number } } | null)
    ?.response?.status;
  const eventsErrorIsTimeout = Boolean(eventsError) && (
    (eventsError as { code?: string }).code === 'ECONNABORTED'
    || /timeout/i.test((eventsError as { message?: string }).message ?? '')
  );

  // PRD 310: expired session -> toast + login.
  useEffect(() => {
    if (!eventsError || eventsErrorStatus !== 401 || handled401Ref.current === eventsError) return;
    handled401Ref.current = eventsError;
    showToast?.('Session expired', 'Please log in again.', 'error');
    navigate('/login');
  }, [eventsError, eventsErrorStatus, navigate]);

  // PRD 310: failed filter change reverts to the previous selection.
  useEffect(() => {
    const pending = pendingFilterRef.current;
    if (!pending) return;
    if (eventsFetching) {
      pending.sawFetching = true;
      return;
    }
    if (eventsError) {
      pendingFilterRef.current = null;
      showToast?.('Failed to apply filter', 'Showing your previous events.', 'error');
      setFilters(pending.previous);
    } else if (pending.sawFetching) {
      pendingFilterRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventsError, eventsFetching]);

  const applyFilters = (patch: Partial<typeof filters>) => {
    if (!pendingFilterRef.current) {
      pendingFilterRef.current = { previous: { ...filters }, sawFetching: false };
    }
    setFilters(patch);
  };

  const handleLoadMore = async () => {
    try {
      const result = await fetchNextPage() as { isError?: boolean } | undefined;
      if (result?.isError) throw new Error('load more failed');
    } catch {
      showToast?.('Failed to load more events', 'Your loaded events are still shown.', 'error');
    }
  };

  const metricDateRange = toMetricDateRange(effectiveDateRange);

  const selectedId = isValidEventId(expandedEventId) ? String(expandedEventId) : null;
  const selectedInList = selectedId
    ? events.find((ev) => String(ev.id) === selectedId)
    : undefined;

  // Selected event outside the loaded list (deep link, filters, later
  // page): fetch it directly so it can still expand. A 404/403 means the
  // id is bogus, deleted, or not owned — clear it instead of persisting
  // a dead id forever.
  const detail = useEventDetail(
    selectedId,
    Boolean(selectedId && !selectedInList && !eventsLoading),
  );
  const detailEvent = !selectedInList && detail.data ? detail.data : undefined;
  const selectedEvent = selectedInList ?? detailEvent;

  useEffect(() => {
    if (!selectedId || selectedInList || !detail.isError) return;
    if (handledDetailErrorRef.current === selectedId) return;
    const status = (detail.error as { response?: { status?: number } } | null)?.response
      ?.status;
    if (status === 404 || status === 403) {
      handledDetailErrorRef.current = selectedId;
      setDeepLinkNotice(
        'That event could not be found, or you do not have access to it. Showing your events instead.',
      );
      setExpandedEventId(null);
      stripDeepLinkParam();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selectedInList, detail.isError, detail.error]);

  // Category options come from the `category` on list rows. Accumulate
  // every category seen this session: deriving options only from the
  // currently filtered page would collapse the dropdown to the selected
  // category (and shrink it under search/status filters), leaving no way
  // to switch straight to another category.
  const [seenCategories, setSeenCategories] = useState<string[]>([]);
  useEffect(() => {
    const fresh = events
      .map((event) => event.category)
      .filter((category): category is string => Boolean(category));
    if (!fresh.length) return;
    setSeenCategories((prev) => {
      const merged = Array.from(new Set([...prev, ...fresh]));
      return merged.length === prev.length ? prev : merged;
    });
  }, [events]);

  const categoryOptions = useMemo(() => {
    const categories = new Set(seenCategories);
    // A persisted/selected category must stay selectable even before any
    // row carrying it has loaded.
    if (filters.category && filters.category !== 'all') {
      categories.add(filters.category);
    }
    const options = Array.from(categories)
      .sort((a, b) => a.localeCompare(b))
      .map((category) => ({ value: category, label: category }));
    return [{ value: 'all', label: 'All Events' }, ...options];
  }, [seenCategories, filters.category]);

  // Search runs server-side over all pages; `events` is already the
  // matching set for the debounced term.
  const searchQuery = rawSearch.trim();
  const visibleEvents = events;

  const handleFilterChange = (filter: string) => {
    applyFilters({ category: filter });
  };

  const handleDateRangeChange = (range: { from: Date; to: Date }) => {
    const days = Math.ceil((range.to.getTime() - range.from.getTime()) / (1000 * 60 * 60 * 24));
    let dateRange = 'all';
    if (days <= 7) dateRange = 'today';
    else if (days <= 30) dateRange = 'this-month';
    else if (days <= 90) dateRange = '90d';
    applyFilters({ dateRange });
  };

  const handleCreateEvent = () => {
    navigate('/organizer/events/create');
  };

  const renderEventCard = (event: EventData) => {
    const isExpanded = selectedId === String(event.id);
    return (
      <DashboardEventCard
        key={event.id}
        event={event}
        isExpanded={isExpanded}
        onToggle={() => setExpandedEventId(isExpanded ? null : event.id)}
        onViewAnalytics={() => navigate(`/organizer/events/${event.id}/analytics`)}
        onManageInventory={() => navigate(`/organizer/events/${event.id}/inventory`)}
        onEditEvent={() => navigate(`/organizer/events/${event.id}/edit`)}
      />
    );
  };

  const showEmptyState =
    !eventsLoading &&
    !eventsFetching &&
    !searchPending &&
    !eventsError &&
    visibleEvents.length === 0 &&
    !detailEvent;
  const hasActiveFilters =
    searchQuery !== '' || effectiveStatus !== 'all' || filters.category !== 'all';

  // PRD 310: initial load failure is a full-screen state, no partial data.
  if (eventsError && events.length === 0 && !eventsLoading && eventsErrorStatus !== 401) {
    const heading = eventsErrorStatus === 403
      ? 'Access Denied — only organizers can view dashboard'
      : eventsErrorIsTimeout
        ? 'Request timed out'
        : 'Unable to load dashboard';
    return (
      <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
        <div className="mx-auto max-w-xl rounded-xl border border-rose-200 bg-rose-50 p-6 sm:p-10 text-center shadow-sm" role="alert">
          <h1 className="text-2xl font-bold text-slate-900">{heading}</h1>
          <p className="mt-2 text-sm text-slate-600">
            {eventsErrorStatus !== undefined && eventsErrorStatus >= 500
              ? 'Something went wrong. Please try again.'
              : 'Please check your connection and try again.'}
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link to="/" className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700">
              Back to home
            </Link>
            <button
              type="button"
              onClick={() => refetchEvents()}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <DashboardHeader
          user={user}
          onFilterChange={handleFilterChange}
          onDateRangeChange={handleDateRangeChange}
          onCreateEvent={handleCreateEvent}
          filterOptions={categoryOptions}
          filterValue={filters.category}
        />

        <VerificationBanner />

        {!isOnline && (
          <div role="alert" className="mt-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            No internet connection. Auto-refresh is paused until you are back online.
          </div>
        )}
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              aria-label="Auto-refresh"
              checked={Boolean(autoRefreshEnabled)}
              disabled={!isOnline}
              onChange={toggleAutoRefresh}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Auto-refresh (30s)
          </label>
          {autoRefreshEnabled && (
            <span role="status" className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-500" aria-hidden="true" />
              Live
            </span>
          )}
        </div>

        <div className="mt-6">
          <MetricCardRow dateRange={metricDateRange} category={filters.category} autoRefreshEnabled={Boolean(autoRefreshEnabled) && isOnline} />
        </div>

        {deepLinkNotice && (
          <div
            role="alert"
            className="mt-6 flex items-start justify-between gap-4 p-4 bg-amber-50 border border-amber-200 rounded-lg"
          >
            <p className="text-sm text-amber-800">{deepLinkNotice}</p>
            <button
              type="button"
              onClick={() => setDeepLinkNotice(null)}
              className="text-sm font-semibold text-amber-700 underline"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 mt-8">
          <div className="lg:col-span-2 min-w-0 space-y-6">
            <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-100 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h2 className="text-lg font-bold text-slate-800">Your Events</h2>
                {pagination && (
                  <span className="text-xs text-slate-400">
                    Showing {events.length} of {pagination.total} events
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
                <div className="sm:col-span-1">
                  <label
                    htmlFor="dashboard-event-search"
                    className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-1"
                  >
                    Search Events
                  </label>
                  <input
                    id="dashboard-event-search"
                    type="search"
                    placeholder="Search events by title…"
                    maxLength={255}
                    value={rawSearch}
                    onChange={(e) => setFilters({ search: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 text-slate-700 text-sm p-2.5 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  {(searchPending || (eventsFetching && !eventsLoading && !isFetchingNextPage)) && (
                    <p role="status" className="mt-1 text-xs text-slate-400">
                      Searching…
                    </p>
                  )}
                </div>
                <div>
                  <label
                    htmlFor="dashboard-event-status"
                    className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-1"
                  >
                    Event Status
                  </label>
                  <select
                    id="dashboard-event-status"
                    value={effectiveStatus}
                    onChange={(e) => applyFilters({ status: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 text-slate-700 text-sm p-2.5 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {STATUS_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="dashboard-date-range"
                    className="block text-xs font-bold text-slate-400 uppercase tracking-wider mb-1"
                  >
                    Metrics Date Range
                  </label>
                  <select
                    id="dashboard-date-range"
                    value={effectiveDateRange === 'this-week' ? 'today' : effectiveDateRange}
                    onChange={(e) => applyFilters({ dateRange: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-200 text-slate-700 text-sm p-2.5 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="all">All Dates</option>
                    <option value="today">Last 7 Days</option>
                    <option value="this-month">Last 30 Days</option>
                    <option value="90d">Last 90 Days</option>
                  </select>
                </div>
              </div>

              <div className="space-y-3">
                <Link
                  to="/organizer/events/create"
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium shadow-sm hover:bg-indigo-700 transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                  </svg>
                  Create New Event
                </Link>
                <Link
                  to="/organizer/analytics/compare"
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 text-sm font-medium shadow-sm hover:text-indigo-700 transition-colors"
                >
                  Compare Event Analytics
                </Link>

                {detailEvent && renderEventCard(detailEvent)}

                {eventsLoading ? (
                  Array.from({ length: 3 }).map((_, i) => (
                    <DashboardEventCardSkeleton key={`skeleton-${i}`} />
                  ))
                ) : (
                  visibleEvents.map(renderEventCard)
                )}
              </div>

              {eventsError && (
                <div role="alert" className="mt-4 p-4 bg-rose-50 border border-rose-200 rounded-lg">
                  <p className="text-sm text-rose-600">
                    {eventsErrorStatus !== undefined && eventsErrorStatus >= 500
                      ? 'Something went wrong. Your loaded events are still shown.'
                      : eventsErrorStatus === 403
                        ? 'Access Denied — only organizers can view dashboard'
                        : eventsErrorIsTimeout
                          ? 'Request timed out. Your loaded events are still shown.'
                          : 'Failed to load events.'}{' '}
                    <button
                      type="button"
                      onClick={() => refetchEvents()}
                      className="text-rose-700 underline ml-1"
                    >
                      Retry
                    </button>
                  </p>
                </div>
              )}

              {showEmptyState && (
                <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-200 mt-6">
                  <h2 className="text-center text-sm text-slate-500 mb-4">No Events</h2>
                  {hasActiveFilters ? (
                    <p className="text-center text-slate-400">
                      No events match your current search or filters.{' '}
                      <button
                        type="button"
                        onClick={() =>
                          setFilters({ search: '', status: 'all', category: 'all' })
                        }
                        className="font-medium text-indigo-600 hover:text-indigo-800 underline"
                      >
                        Clear filters
                      </button>
                    </p>
                  ) : (
                    <p className="text-center text-slate-400">
                      You don&apos;t have any events yet.{' '}
                      <Link
                        to="/organizer/events/create"
                        className="font-medium text-indigo-600 hover:text-indigo-800"
                      >
                        Create your first event
                      </Link>{' '}
                      to get started.
                    </p>
                  )}
                </div>
              )}

              {hasNextPage && !eventsLoading && (
                <button
                  type="button"
                  onClick={handleLoadMore}
                  disabled={isFetchingNextPage}
                  className="mt-6 w-full inline-flex items-center justify-center px-4 py-2.5 rounded-lg bg-white border border-slate-200 text-slate-700 text-sm font-medium shadow-sm hover:text-indigo-700 disabled:opacity-60 transition-colors"
                >
                  {isFetchingNextPage
                    ? 'Loading more events…'
                    : `Load more events${pagination ? ` (${events.length} of ${pagination.total} shown)` : ''}`}
                </button>
              )}
            </div>
          </div>

          <div className="min-w-0 space-y-6">
            <div className="bg-white p-4 sm:p-6 rounded-xl border border-slate-100 shadow-sm">
              <h2 className="text-lg font-bold text-slate-800 mb-2">Ticket Inventory</h2>
              <p className="text-xs text-slate-500 mb-4">
                {selectedEvent
                  ? `Manage ticket allocations and stock levels for ${selectedEvent.title}.`
                  : 'Select an event to manage its ticket allocations and stock levels.'}
              </p>
              <Link
                to={
                  selectedEvent
                    ? `/organizer/events/${selectedEvent.id}/inventory`
                    : '/organizer/events'
                }
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-bold shadow-sm hover:bg-indigo-700 transition-colors"
              >
                Manage Inventory
              </Link>
            </div>

            <div>
              <button
                type="button"
                onClick={toggleActivityFeed}
                aria-expanded={isActivityFeedVisible}
                className="mb-3 text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline"
              >
                {isActivityFeedVisible ? 'Hide sales activity' : 'Show sales activity'}
              </button>
              {isActivityFeedVisible && <SalesActivityFeed autoRefreshEnabled={Boolean(autoRefreshEnabled) && isOnline} />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default OrganizerDashboardPage;

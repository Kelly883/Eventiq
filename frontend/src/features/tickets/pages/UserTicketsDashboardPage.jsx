import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ticketKeys } from '../../../lib/queryKeys';
import { api } from '../../../lib/api';
import { toast } from '../../../lib/toast';
import { pageErrorMessage } from '../../../lib/pageError';
import { normalizeTicket } from '../../checkout/utils/checkoutFlow';
import EventSection from '../components/EventSection';
import MyTicketCard from '../components/MyTicketCard';
import { OfflineTicketsPanel } from '../../offline/components/OfflineTicketsPanel';

const PER_PAGE = 20; // PRD 231 limit=20
const DATE_RANGES = [
  { value: '7days', label: 'Next 7 days' },
  { value: '30days', label: '30 days' },
  { value: '90days', label: '90 days' },
  { value: 'all', label: 'All dates' },
];
const FILTERS = [
  { value: 'all', label: 'All tickets' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'past', label: 'Past' },
];

/**
 * My tickets — server-paginated, searchable, upcoming/past filtered.
 * Backend contract: GET /my-tickets?page&per_page&search&filter
 * (filter=upcoming|past, omitted for all), Laravel-style paginator
 * ({ data: [...], meta: { current_page, last_page, total } }); a bare
 * array is tolerated defensively.
 */
const UserTicketsDashboardPage = () => {
  const navigate = useNavigate();
  const [filter, setFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [dateRange, setDateRange] = useState('all');
  const pendingFilterRef = useRef(null);
  const handled401Ref = useRef(null);

  // PRD 204: initial filter/date-range come from dashboard preferences
  // (once; user changes after that win). Prefs failure keeps defaults.
  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => api.get('/users/me/dashboard-preferences'))
      .then((res) => {
        if (cancelled) return;
        const prefs = res.data?.data ?? res.data ?? {};
        const defaultFilter = prefs.defaultTicketFilter ?? prefs.default_ticket_filter;
        const defaultRange = prefs.defaultDateRange ?? prefs.default_date_range;
        if (['all', 'upcoming', 'past'].includes(defaultFilter)) setFilter(defaultFilter);
        if (DATE_RANGES.some((r) => r.value === defaultRange)) setDateRange(defaultRange);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Hero stats from the same overview contract as the dashboard
  // (total/upcoming/past ticket counts). Failure falls back to the
  // loaded list below; stats are never invented.
  const overviewQuery = useQuery({
    queryKey: ['users', 'me', 'dashboard-overview'],
    queryFn: async () => {
      const res = await api.get('/users/me/dashboard-overview');
      return res.data?.data ?? res.data ?? {};
    },
    staleTime: 30 * 1000,
    retry: false,
  });

  // Debounce search; any search/filter change returns to page 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
    }, 400);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // PRD 231: infinite list — filter/search/dateRange are in the query
  // key, so changing any of them resets to page 1; load-more appends.
  const {
    data, isLoading, isFetching, isFetchingNextPage, hasNextPage,
    fetchNextPage, isError, error, refetch,
  } = useInfiniteQuery({
    queryKey: ticketKeys.list({ perPage: PER_PAGE, search, filter, dateRange }),
    queryFn: async ({ pageParam }) => {
      const params = { page: pageParam, per_page: PER_PAGE };
      if (search) params.search = search;
      if (filter !== 'all') params.filter = filter;
      if (dateRange !== 'all') params.date_range = dateRange;
      const response = await api.get('/my-tickets', { params });
      return response.data;
    },
    initialPageParam: 1,
    getNextPageParam: (lastPageData) => {
      const meta = lastPageData?.meta || {};
      const current = meta.current_page ?? lastPageData?.current_page ?? 1;
      const last = meta.last_page ?? lastPageData?.last_page ?? current;
      return current < last ? current + 1 : undefined;
    },
    placeholderData: (previousData) => previousData, // PRD 314: keep tickets while filtering
    staleTime: 60 * 1000, // PRD 231: tickets list 1 minute
    gcTime: 10 * 60 * 1000,
  });

  const pages = data?.pages ?? [];
  const rawTickets = pages.flatMap((pg) => (Array.isArray(pg) ? pg : pg?.data || []));
  const tickets = rawTickets.map((t) => normalizeTicket(t));
  const firstMeta = pages[0]?.meta || {};
  const total = firstMeta.total ?? pages[0]?.total ?? tickets.length;
  const isFiltered = Boolean(search) || filter !== 'all' || dateRange !== 'all';
  // PRD 176: group the returned page by event for EventSection.
  const groups = useMemo(() => {
    const map = new Map();
    for (const ticket of tickets) {
      const key = String(ticket.eventId ?? ticket.eventTitle ?? ticket.id);
      if (!map.has(key)) map.set(key, { event: { id: ticket.eventId, title: ticket.eventTitle || 'Event', date: ticket.eventStart, venue: ticket.eventVenue, timezone: ticket.eventTimezone }, tickets: [] });
      map.get(key).tickets.push(ticket);
    }
    return [...map.values()];
  }, [tickets]);
  const overview = overviewQuery.data ?? {};
  const now = Date.now();
  const loadedUpcoming = tickets.filter((tk) => {
    const end = new Date(tk.eventEnd || tk.eventStart || 0).getTime();
    return Number.isFinite(end) && end > now;
  });
  // True-empty vs filtered-empty: overview total counts every ticket
  // the account owns, while list total is search/filter/date-scoped.
  // A 0-ticket account must get Browse/Check even when a default
  // date-range preference (e.g. 30 days) makes isFiltered true.
  // Only an overview-confirmed zero counts; if overview failed, the
  // filtered variant stays (list total alone cannot prove true-empty).
  const overviewTotal = overview.totalTickets ?? overview.total_tickets;
  const showFilteredEmpty = isFiltered && overviewTotal !== 0;
  const stats = {
    total: overviewTotal ?? total,
    upcoming: overview.upcomingTickets ?? overview.upcoming_tickets ?? loadedUpcoming.length,
    past: overview.pastTickets ?? overview.past_tickets
      ?? Math.max(tickets.length - loadedUpcoming.length, 0),
  };
  // Next up: earliest upcoming ticket in the loaded list (the list
  // is already upcoming-first from the backend). It is featured
  // once and removed from the grouped grid below.
  const nextUp = [...loadedUpcoming].sort((a, b) =>
    new Date(a.eventStart || 0) - new Date(b.eventStart || 0))[0] ?? null;
  const gridGroups = groups
    .map((g) => ({ ...g, tickets: g.tickets.filter((tk) => !nextUp || tk.id !== nextUp.id) }))
    .filter((g) => g.tickets.length > 0);

  const hero = (
    <section className="relative mb-4 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-rose-500 p-5 text-white shadow-lg shadow-indigo-200 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-extrabold tracking-tight sm:text-3xl">My Tickets</h1>
          <p className="mt-1 max-w-md text-sm text-indigo-100">
            Your tickets, QR-ready for the door — and available offline once synced.
          </p>
        </div>
        <Link to="/dashboard" className="inline-flex min-h-[44px] shrink-0 items-center rounded-full bg-white/15 px-3 py-1.5 text-sm font-semibold text-white hover:bg-white/25">
          ← Dashboard
        </Link>
      </div>
      <dl className="mt-5 grid grid-cols-3 gap-2 sm:gap-3" aria-label="Ticket summary">
        {[
          ['Total', stats.total],
          ['Upcoming', stats.upcoming],
          ['Past', stats.past],
        ].map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
            <dd className="truncate text-xl font-extrabold sm:text-2xl">{value}</dd>
            <dt className="truncate text-xs font-medium text-indigo-100">{label}</dt>
          </div>
        ))}
      </dl>
    </section>
  );

  // PRD 314: expired session -> toast + login.
  useEffect(() => {
    if (!isError || error?.response?.status !== 401 || handled401Ref.current === error) return;
    handled401Ref.current = error;
    toast.error('Please sign in to view your tickets.');
    navigate('/login');
  }, [isError, error, navigate]);

  // PRD 314: a failed filter change reverts and keeps previous tickets.
  useEffect(() => {
    if (!isError || !pendingFilterRef.current) return;
    const previous = pendingFilterRef.current;
    pendingFilterRef.current = null;
    if (error?.response?.status === 401) return;
    toast.error(pageErrorMessage(error, 'Failed to apply filter. Showing your previous tickets.'));
    setFilter(previous.filter);
    setDateRange(previous.dateRange);
  }, [isError, error]);

  const applyFilter = (value) => {
    if (!pendingFilterRef.current) pendingFilterRef.current = { filter, dateRange };
    setFilter(value);
  };
  const applyDateRange = (value) => {
    if (!pendingFilterRef.current) pendingFilterRef.current = { filter, dateRange };
    setDateRange(value);
  };
  const handleLoadMore = async () => {
    try {
      const result = await fetchNextPage();
      if (result?.isError) throw result.error;
    } catch (err) {
      if (err?.response?.status !== 401) {
        toast.error(pageErrorMessage(err, 'Failed to load more tickets. Your loaded tickets are still shown.'));
      }
    }
  };
  const handleRefresh = async () => {
    const result = await refetch();
    if (result.isError && result.error?.response?.status !== 401) {
      toast.error(pageErrorMessage(result.error, 'Failed to refresh tickets. Showing your last loaded tickets.'));
    }
  };

  const resendTicket = async (ticket) => {
    const ref = ticket.code ?? ticket.id;
    const response = await api.post(`/tickets/${encodeURIComponent(ref)}/resend-delivery`, {});
    return response.data?.message || 'Ticket resend queued.';
  };

  const controls = (
    <div className="mb-4 space-y-2.5 sm:space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        <label className="sr-only" htmlFor="my-tickets-search">Search tickets</label>
        <input
          id="my-tickets-search"
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search by event, code or attendee…"
          className="min-h-[48px] min-w-0 flex-1 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0 sm:items-center sm:gap-3">
          <Link to="/my-tickets/status" className="inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-xl border border-indigo-100 bg-indigo-50 px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-100 sm:border-transparent sm:bg-transparent sm:px-1 sm:font-medium sm:text-indigo-600 sm:hover:bg-transparent sm:hover:text-indigo-800">
            Look up by code
          </Link>
          <button type="button" onClick={handleRefresh} disabled={isFetching}
            className="inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-xl border border-indigo-100 bg-indigo-50 px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 sm:border-transparent sm:bg-transparent sm:px-1 sm:font-medium sm:text-indigo-600 sm:hover:bg-transparent sm:hover:text-indigo-800">
            {isFetching && !isFetchingNextPage ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 sm:justify-start sm:gap-2">
        <label className="shrink-0 text-sm font-medium text-slate-600 sm:font-normal" htmlFor="my-tickets-date-range">Date range</label>
        <select
          id="my-tickets-date-range"
          value={dateRange}
          onChange={(e) => applyDateRange(e.target.value)}
          className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:min-h-0 sm:flex-none sm:rounded-lg sm:py-1.5"
        >
          {DATE_RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
      </div>
      <div className="grid w-full grid-cols-3 gap-1 rounded-2xl bg-slate-100 p-1 sm:inline-grid sm:w-auto" role="tablist" aria-label="Ticket filter">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            role="tab"
            aria-selected={filter === f.value}
            onClick={() => applyFilter(f.value)}
            className={`min-h-[44px] min-w-0 truncate rounded-xl px-2 text-sm font-semibold transition-colors sm:px-3 ${
              filter === f.value
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>
    </div>
  );

  if (isLoading) {
    return (
      <div className="min-w-0">
        {hero}
        {controls}
        <div className="space-y-4" aria-busy="true" aria-label="Loading tickets">
          {[1, 2, 3].map((i) => (
            <div key={i} className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <div className="flex items-start gap-4">
                <div className="h-12 w-12 shrink-0 rounded-lg bg-slate-200 animate-pulse" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="h-5 w-32 bg-slate-200 rounded animate-pulse" />
                  <div className="h-4 w-48 max-w-full bg-slate-200 rounded animate-pulse" />
                  <div className="h-4 w-24 bg-slate-200 rounded animate-pulse" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (isError && tickets.length === 0) {
    return (
      <div className="min-w-0">
        {hero}
        {controls}
        <div className="text-center py-12 px-4 bg-white rounded-2xl border border-slate-200" role="alert">
          <div aria-hidden="true" className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-amber-50 text-2xl font-bold text-amber-600">!</div>
          <h2 className="text-xl font-bold text-slate-900 mb-2">Unable to Load Tickets</h2>
          <p className="text-slate-500 mb-6 max-w-sm mx-auto">
            {pageErrorMessage(error, 'Something went wrong while loading your tickets. Please try again.')}
          </p>
          <button
            onClick={() => refetch()}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  if (tickets.length === 0) {
    return (
      <div className="min-w-0">
        {hero}
        {controls}
        <div className="rounded-3xl border border-slate-200 bg-white px-4 py-12 text-center shadow-sm">
          <div className="mx-auto max-w-md">
            <div aria-hidden="true" className="mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-indigo-600 via-violet-600 to-rose-500 text-4xl shadow-lg shadow-indigo-200">
              <svg aria-hidden="true" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6Z" /><path d="M13 5v2M13 11v2M13 17v2" /></svg>
            </div>
            <h2 className="mb-2 break-words text-xl font-bold text-slate-900">
              {showFilteredEmpty ? 'No matching tickets' : 'You have no tickets yet'}
            </h2>
            <p className="mb-6 text-slate-500">
              {showFilteredEmpty
                ? 'No tickets match your search or filter. Try a different search, or clear them to see all your tickets.'
                : 'Purchase tickets for events to see them here — QR-ready and available offline at the door once synced.'}
            </p>
            <div className="flex flex-col justify-center gap-3 sm:flex-row">
              {showFilteredEmpty ? (
                <button
                  type="button"
                  onClick={() => { setSearchInput(''); setSearch(''); setFilter('all'); setDateRange('all'); }}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
                >
                  Clear search &amp; filter
                </button>
              ) : (
                <>
                  <Link
                    to="/events"
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
                  >
                    Browse Events
                  </Link>
                  <Link
                    to="/my-tickets/status"
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                  >
                    Check Existing Ticket
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
        <OfflineTicketsPanel compact />
      </div>
    );
  }

  return (
    <div className="min-w-0">
      {hero}
      {controls}
      <div className="space-y-4" aria-busy={isFetching}>
        <p className="text-sm text-slate-500">
          Showing {tickets.length} of {total} ticket{total !== 1 ? 's' : ''}
          {isFiltered ? ' matching your search/filter' : ''}
        </p>
        {isFetching && !isFetchingNextPage && (
          <p role="status" className="rounded-xl border border-indigo-100 bg-indigo-50 px-3 py-2 text-sm font-medium text-indigo-700">
            Updating tickets — showing your previous results until the new ones load.
          </p>
        )}
        {nextUp && (
          <section aria-label="Next up">
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-slate-500">Next up</h2>
            <MyTicketCard
              ticket={nextUp}
              featured
              onResend={() => resendTicket(nextUp)}
              onViewDetails={() => navigate(`/my-tickets/${nextUp.id}`)}
            />
          </section>
        )}
        {gridGroups.map((group) => (
          <EventSection key={String(group.event.id ?? group.event.title)} event={group.event} tickets={group.tickets}>
            <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
              {group.tickets.map((ticket) => (
                <MyTicketCard
                  key={ticket.id}
                  ticket={ticket}
                  onResend={() => resendTicket(ticket)}
                  onViewDetails={() => navigate(`/my-tickets/${ticket.id}`)}
                />
              ))}
            </div>
          </EventSection>
        ))}

        {hasNextPage && (
          <div className="flex items-center justify-center pt-2">
            <button
              type="button"
              disabled={isFetchingNextPage}
              onClick={handleLoadMore}
              className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {isFetchingNextPage ? 'Loading more…' : 'Load more tickets'}
            </button>
          </div>
        )}
        <OfflineTicketsPanel compact />
      </div>
    </div>
  );
};

export default UserTicketsDashboardPage;

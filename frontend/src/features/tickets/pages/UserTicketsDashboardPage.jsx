import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ticketKeys } from '../../../lib/queryKeys';
import { api } from '../../../lib/api';
import { normalizeTicket, formatEventDate } from '../../checkout/utils/checkoutFlow';

const PER_PAGE = 10;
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
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');

  // Debounce search; any search/filter change returns to page 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 400);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const { data, isLoading, isFetching, isError, error, refetch } = useQuery({
    queryKey: ticketKeys.list({ page, perPage: PER_PAGE, search, filter }),
    queryFn: async () => {
      const params = { page, per_page: PER_PAGE };
      if (search) params.search = search;
      if (filter !== 'all') params.filter = filter;
      const response = await api.get('/my-tickets', { params });
      return response.data;
    },
    placeholderData: (previous) => previous,
    staleTime: 2 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const rawTickets = Array.isArray(data) ? data : data?.data || [];
  const tickets = (Array.isArray(rawTickets) ? rawTickets : []).map((t) => normalizeTicket(t));
  const meta = data?.meta || {};
  const total = meta.total ?? data?.total ?? tickets.length;
  const lastPage = meta.last_page ?? data?.last_page ?? 1;
  const currentPage = meta.current_page ?? data?.current_page ?? page;
  const isFiltered = Boolean(search) || filter !== 'all';

  const controls = (
    <div className="space-y-3 mb-4">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
        <label className="sr-only" htmlFor="my-tickets-search">Search tickets</label>
        <input
          id="my-tickets-search"
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search by event, code or attendee…"
          className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <Link to="/my-tickets/status" className="text-sm text-indigo-600 hover:text-indigo-800 font-medium whitespace-nowrap">
          🔍 Look up by code
        </Link>
      </div>
      <div className="flex gap-2" role="tablist" aria-label="Ticket filter">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            role="tab"
            aria-selected={filter === f.value}
            onClick={() => { setFilter(f.value); setPage(1); }}
            className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors ${
              filter === f.value
                ? 'bg-indigo-600 text-white border-indigo-600'
                : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'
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
      <div>
        {controls}
        <div className="space-y-4" aria-busy="true" aria-label="Loading tickets">
          {[1, 2, 3].map((i) => (
            <div key={i} className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
              <div className="flex items-start gap-4">
                <div className="h-12 w-12 rounded-lg bg-slate-200 animate-pulse" />
                <div className="flex-1 space-y-2">
                  <div className="h-5 w-32 bg-slate-200 rounded animate-pulse" />
                  <div className="h-4 w-48 bg-slate-200 rounded animate-pulse" />
                  <div className="h-4 w-24 bg-slate-200 rounded animate-pulse" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div>
        {controls}
        <div className="text-center py-12 px-4 bg-white rounded-xl border border-slate-200" role="alert">
          <div className="text-5xl mb-4">⚠️</div>
          <h2 className="text-xl font-bold text-slate-900 mb-2">Unable to Load Tickets</h2>
          <p className="text-slate-500 mb-6 max-w-sm mx-auto">
            {error?.response?.data?.message || 'Something went wrong while loading your tickets. Please try again.'}
          </p>
          <button
            onClick={() => refetch()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors"
          >
            🔄 Try Again
          </button>
        </div>
      </div>
    );
  }

  if (tickets.length === 0) {
    return (
      <div>
        {controls}
        <div className="text-center py-12 px-4">
          <div className="mx-auto max-w-md">
            <div className="text-6xl mb-4">🎫</div>
            <h2 className="text-xl font-bold text-slate-900 mb-2">
              {isFiltered ? 'No matching tickets' : 'No tickets yet'}
            </h2>
            <p className="text-slate-500 mb-4">
              {isFiltered
                ? 'No tickets match your search or filter. Try a different search, or clear them to see all your tickets.'
                : 'Purchase tickets for events to see them here.'}
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              {isFiltered ? (
                <button
                  type="button"
                  onClick={() => { setSearchInput(''); setSearch(''); setFilter('all'); setPage(1); }}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors"
                >
                  Clear search &amp; filter
                </button>
              ) : (
                <>
                  <Link
                    to="/events"
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors"
                  >
                    📋 Browse Events
                  </Link>
                  <Link
                    to="/my-tickets/status"
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-white border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
                  >
                    🔍 Check Existing Ticket
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {controls}
      <div className="space-y-4" aria-busy={isFetching}>
        <p className="text-sm text-slate-500">
          {total} ticket{total !== 1 ? 's' : ''}
          {isFetching ? ' · updating…' : ''}
        </p>
        {tickets.map((ticket) => (
          <Link
            key={ticket.id}
            to={`/my-tickets/${ticket.id}`}
            className="block bg-white rounded-xl border border-slate-200 p-5 shadow-sm hover:border-indigo-300 hover:shadow-md transition-all group"
          >
            <div className="flex items-start gap-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-indigo-50 text-2xl group-hover:bg-indigo-100 transition-colors">
                🎫
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-slate-900 group-hover:text-indigo-700 transition-colors truncate">
                    {ticket.eventTitle || 'Event'}
                  </h3>
                  <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                    ticket.fraudHeld ? 'bg-amber-100 text-amber-800' :
                    ticket.checkedIn ? 'bg-slate-100 text-slate-800' :
                    ticket.status === 'active' || ticket.status === 'valid' || ticket.status === 'confirmed' ? 'bg-green-100 text-green-800' :
                    ticket.status === 'used' ? 'bg-slate-100 text-slate-800' :
                    ticket.status === 'cancelled' || ticket.status === 'refunded' || ticket.status === 'void' ? 'bg-red-100 text-red-800' :
                    'bg-blue-100 text-blue-800'
                  }`}>
                    {ticket.fraudHeld ? 'Held' : ticket.checkedIn ? 'Checked in' : ticket.status || 'Unknown'}
                  </span>
                </div>
                <p className="text-sm text-slate-500 mt-1 truncate">
                  {[ticket.tierName, formatEventDate(ticket.eventStart), ticket.eventVenue]
                    .filter(Boolean)
                    .join(' · ') || 'Ticket details'}
                </p>
                <div className="flex items-center gap-4 mt-2 text-xs text-slate-400">
                  {ticket.code && <span>Code: {ticket.code}</span>}
                  {ticket.attendeeName && <span>{ticket.attendeeName}</span>}
                  {ticket.fraudHeld && <span className="text-amber-600">Held for review — QR disabled</span>}
                  {!ticket.fraudHeld && ticket.refundEligible && <span>Refund available</span>}
                  {ticket.refundStatus && <span>Refund: {ticket.refundStatus}</span>}
                </div>
              </div>
              <div className="text-slate-300 group-hover:text-indigo-500 transition-colors">
                →
              </div>
            </div>
          </Link>
        ))}

        {lastPage > 1 && (
          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              disabled={currentPage <= 1 || isFetching}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              ← Previous
            </button>
            <p className="text-sm text-slate-500">Page {currentPage} of {lastPage}</p>
            <button
              type="button"
              disabled={currentPage >= lastPage || isFetching}
              onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
              className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Next →
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default UserTicketsDashboardPage;

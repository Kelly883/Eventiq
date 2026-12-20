import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ticketKeys } from '../../../lib/queryKeys';
import { api } from '../../../lib/api';
import { normalizeTicket } from '../../checkout/utils/checkoutFlow';
import TicketCard from '../../checkout/components/TicketCard';
import EventSection from '../components/EventSection';
import { OfflineTicketsPanel } from '../../offline/components/OfflineTicketsPanel';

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
  const navigate = useNavigate();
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
  // PRD 176: group the returned page by event for EventSection.
  const groups = useMemo(() => {
    const map = new Map();
    for (const ticket of tickets) {
      const key = String(ticket.eventId ?? ticket.eventTitle ?? ticket.id);
      if (!map.has(key)) map.set(key, { event: { id: ticket.eventId, title: ticket.eventTitle || 'Event', date: ticket.eventStart, venue: ticket.eventVenue }, tickets: [] });
      map.get(key).tickets.push(ticket);
    }
    return [...map.values()];
  }, [tickets]);
  const resendTicket = async (ticket) => {
    const ref = ticket.code ?? ticket.id;
    const response = await api.post(`/tickets/${encodeURIComponent(ref)}/resend-delivery`, {});
    return response.data?.message || 'Ticket resend queued.';
  };

  const controls = (
    <div className="space-y-3 mb-4">
      <OfflineTicketsPanel />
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
        {groups.map((group) => (
          <EventSection key={String(group.event.id ?? group.event.title)} event={group.event} tickets={group.tickets}>
            {group.tickets.map((ticket) => (
              <div key={ticket.id}>
                <TicketCard
                  ticket={{ id: String(ticket.id), eventId: String(ticket.eventId ?? ''), eventTitle: ticket.eventTitle || 'Event', eventDate: ticket.eventStart || '', eventVenue: ticket.eventVenue || '', qrCodeData: ticket.qrValue || '', status: ticket.fraudHeld ? 'Held' : ticket.checkedIn ? 'Checked in' : ticket.status || 'unknown', fraudHeld: ticket.fraudHeld, code: ticket.code, deliveryStatus: ticket.deliveryStatus }}
                  ticketTier={{ id: 0, name: ticket.tierName || 'Ticket', price: Number(ticket.tierPrice) || 0, currency: ticket.tierCurrency || 'NGN' }}
                  onResend={() => resendTicket(ticket)}
                  onViewDetails={() => navigate(`/my-tickets/${ticket.id}`)}
                />
                <p className="mt-1 text-xs text-slate-500">
                  {[ticket.attendeeName, ticket.fraudHeld ? 'Held for review — QR disabled' : null, !ticket.fraudHeld && ticket.refundEligible ? 'Refund available' : null, ticket.refundStatus ? `Refund: ${ticket.refundStatus}` : null].filter(Boolean).join(' · ')}
                </p>
              </div>
            ))}
          </EventSection>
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

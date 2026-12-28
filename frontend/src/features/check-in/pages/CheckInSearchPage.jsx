import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';
import { api } from '../../../lib/api';
import Skeleton from '../../../components/Skeleton';
import { CheckInNavigation, VenueDeskHeader, EventContextBanner } from '../components';
import { useVenueEvent } from '../hooks/useVenueEvent';
import EventSelector from '../../analytics/components/EventSelector';
import { offlineTicketStore } from '../../offline/services/offlineTicketStore';

const toTicketResult = (ticket) => ({
  id: ticket.id,
  eventId: ticket.event_id ?? ticket.eventId ?? null,
  attendeeName: ticket.attendeeName ?? 'Unknown attendee',
  attendeeEmail: ticket.attendeeEmail ?? '',
  qrCodeData: ticket.ticket_code ?? ticket.qrCodeData ?? null,
  status: ticket.status ?? 'valid',
  checkedInAt: ticket.checkedInAt ?? null,
  checkedIn: Boolean(ticket.checkedInAt),
});

async function searchLocalTickets(search, eventId) {
  const normalized = search.trim().toLowerCase();
  const exactByCode = await offlineTicketStore.getTicketByCode(search.trim());

  const candidates = exactByCode
    ? [exactByCode]
    : eventId
      ? await offlineTicketStore.getTicketsByEventId(eventId)
      : await offlineTicketStore.getTickets();

  return candidates
    .filter((ticket) => {
      const code = String(ticket.ticket_code ?? '').toLowerCase();
      const name = String(ticket.attendeeName ?? '').toLowerCase();
      const email = String(ticket.attendeeEmail ?? '').toLowerCase();
      return code.includes(normalized) || name.includes(normalized) || email.includes(normalized);
    })
    .map(toTicketResult);
}

const CheckInSearchPage = () => {
  const { user } = useAuthContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const eventId = searchParams.get('eventId');
  const venue = useVenueEvent(eventId);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [recentSearches, setRecentSearches] = useState(() => {
    try { return JSON.parse(localStorage.getItem('eventiq-checkin-recent-searches') || '[]').slice(0, 10); }
    catch { return []; }
  });
  const requestSeq = useRef(0);

  useEffect(() => {
    if (!user) return;
  }, [user]);

  const runSearch = useCallback(async (rawQuery) => {
    const q = String(rawQuery || '').trim();
    if (!q || venue.notFound) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError('');
    try {
      let found;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        found = await searchLocalTickets(q, eventId);
      } else {
        const response = await api.get(`/venue/check-ins/search`, {
          params: { q, event_id: eventId },
        });
        found = response.data?.results || [];
      }
      if (requestSeq.current !== seq) return; // stale response
      setResults(found);
      setRecentSearches((prev) => {
        const next = [q, ...prev.filter((r) => r.toLowerCase() !== q.toLowerCase())].slice(0, 10);
        try { localStorage.setItem('eventiq-checkin-recent-searches', JSON.stringify(next)); } catch { /* private mode */ }
        return next;
      });
    } catch (err) {
      if (requestSeq.current !== seq) return;
      setError(err?.response?.status === 429
        ? 'Too many searches — please wait a few seconds and try again.'
        : err?.response?.data?.message || 'Search failed. Please try again.');
    } finally {
      if (requestSeq.current === seq) setLoading(false);
    }
  }, [eventId, venue.notFound]);

  // PRD 233: 300ms debounce so typing doesn't fire per keystroke.
  useEffect(() => {
    if (query.trim().length < 2) return undefined;
    const timer = setTimeout(() => runSearch(query), 300);
    return () => clearTimeout(timer);
  }, [query, runSearch]);

  const handleSearch = async (e) => {
    e.preventDefault();
    runSearch(query);
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-4xl space-y-6">
        <VenueDeskHeader eventId={eventId} />
        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <Link
            to={eventId ? `/check-in?eventId=${eventId}` : '/check-in'}
            className="inline-flex min-h-[44px] items-center text-slate-500 hover:text-slate-700 text-sm font-medium shrink-0"
          >
            ← Back to check-in
          </Link>
          <div className="w-full min-w-0 max-w-xs flex-1">
            <EventSelector
              compact
              selectedEventId={eventId}
              onSelect={(id) => {
                if (id) setSearchParams({ eventId: id });
                else setSearchParams({});
              }}
            />
          </div>
        </div>

        <EventContextBanner
          eventId={eventId}
          venue={venue}
          actionLabel="Searching attendees for"
          noEventLabel="searching attendees across all your events."
        />

        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Search attendees</h1>
          <p className="text-sm text-slate-500 mt-1">
            Find attendees by ticket code, email, or name.
          </p>
        </div>
        <CheckInNavigation eventId={eventId} />

        <form onSubmit={handleSearch} className="flex flex-wrap gap-3">
          <input
            type="text"
            aria-label="Search attendees by ticket code, email, or name"
            disabled={venue.notFound}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Enter ticket code, email, or name…"
            className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-300 px-4 py-2 text-base focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
          />
          <button
            type="submit"
            disabled={loading || venue.notFound}
            className="min-h-[44px] px-6 py-2 bg-indigo-600 text-white font-semibold rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors"
          >
            {loading ? 'Searching…' : 'Search'}
          </button>
        </form>

        {recentSearches.length > 0 && (
          <div className="flex flex-wrap items-center gap-2" aria-label="Recent searches">
            <span className="text-sm text-slate-500">Recent:</span>
            {recentSearches.map((r) => (
              <button key={r} type="button" onClick={() => setQuery(r)}
                className="min-h-[44px] rounded-full border border-slate-200 bg-white px-3 py-1 text-sm text-slate-700 hover:border-indigo-300">
                {r}
              </button>
            ))}
          </div>
        )}

        {error && (
          <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
            {error}
          </div>
        )}

        {loading && (
          <div className="space-y-3" role="status" aria-label="Loading search results">
            <Skeleton variant="card" className="h-16" />
            <Skeleton variant="card" className="h-16" />
          </div>
        )}

        {results.length > 0 && (
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-700">
              {results.length} result{results.length !== 1 ? 's' : ''} found
            </h2>
            {results.map((item) => (
              <div key={item.id} className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words font-semibold text-slate-900 [overflow-wrap:anywhere]">{item.attendeeName || item.name || item.email || 'Unknown attendee'}</p>
                    <p className="break-all text-sm text-slate-500">Ticket: {item.qrCodeData ?? item.ticket_code ?? item.ticketId}</p>
                  </div>
                  <span className={`px-3 py-1 rounded-full text-xs font-medium ${
                    (item.checkedInAt || item.checked_in) ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-800'
                  }`}>
                    {(item.checkedInAt || item.checked_in) ? 'Checked In' : 'Not Checked In'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {!loading && !error && query.trim().length >= 2 && results.length === 0 && (
          <div role="status" className="text-center py-12 text-slate-500">
            No attendees found matching "{query}"
          </div>
        )}
      </div>
    </div>
  );
};

export default CheckInSearchPage;

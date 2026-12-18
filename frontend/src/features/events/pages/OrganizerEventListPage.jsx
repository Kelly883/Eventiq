import React, { useState, useEffect, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Skeleton from '../../../components/Skeleton';
import EmptyState from '../../../components/EmptyState';
import { api, showToast } from '../../../lib/api';
import { eventStatusLabel } from '../utils/eventFormErrors';

const PER_PAGE = 15;
const TABS = [
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'past', label: 'Past' },
  { value: 'draft', label: 'Drafts' },
];

/**
 * Organizer Event List Page — dashboard for managing events.
 * Tabs map to backend ?status=upcoming|past|draft (upcoming includes
 * currently-live published events; past includes ended/archived/cancelled).
 * Search matches title; pagination is server-side via meta.
 */
const OrganizerEventListPage = () => {
  const navigate = useNavigate();
  const [events, setEvents] = useState([]);
  const [statusFilter, setStatusFilter] = useState('upcoming');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ current_page: 1, last_page: 1, total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Debounce search; a new search always returns to page 1.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    async function fetchEvents() {
      setLoading(true);
      setError(null);
      try {
        const res = await api.get('/organizer/events', {
          params: {
            status: statusFilter,
            page,
            per_page: PER_PAGE,
            ...(search ? { search } : {}),
          },
        });
        if (cancelled) return;
        setEvents(res.data.data || []);
        setMeta({
          current_page: res.data.meta?.current_page ?? page,
          last_page: res.data.meta?.last_page ?? 1,
          total: res.data.meta?.total ?? (res.data.data || []).length,
        });
      } catch (err) {
        if (cancelled) return;
        // Never render a failed load as an empty list — that reads as
        // "your events are gone".
        setEvents([]);
        setError(err?.response?.data?.message || 'Failed to load your events. Please try again.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchEvents();
    return () => { cancelled = true; };
  }, [statusFilter, search, page, reloadKey]);

  const handleCreate = useCallback(() => navigate('/organizer/events/create'), [navigate]);

  const selectTab = (value) => {
    setStatusFilter(value);
    setPage(1);
  };

  const handleDelete = async (eventId) => {
    if (!window.confirm('Delete this event?')) return;
    try {
      await api.delete(`/organizer/events/${eventId}`);
      showToast('Event deleted', 'The event has been deleted.', 'success');
      // Refetch so pagination/total stay truthful; step back a page if
      // this was the last item on a page beyond the first.
      if (events.length === 1 && page > 1) setPage(page - 1);
      else setReloadKey((k) => k + 1);
    } catch (err) {
      showToast('Delete failed', err?.response?.data?.message || 'Could not delete event.', 'error');
    }
  };

  const rangeStart = meta.total === 0 ? 0 : (meta.current_page - 1) * PER_PAGE + 1;
  const rangeEnd = Math.min(meta.total, meta.current_page * PER_PAGE);

  return (
    <div className="min-h-screen bg-[#F7F8FA] p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-[#333333] tracking-tight" style={{ fontFamily: 'Inter, system-ui, sans-serif', lineHeight: '1.2' }}>
            My Events
          </h1>
          <p className="mt-2 text-sm text-[#999999]">Manage your upcoming, past, and draft events.</p>
        </div>

        {/* Create CTA + search */}
        <div className="bg-white rounded-xl p-4 md:p-6 shadow-sm mb-6 border border-[#E3E4E6] flex flex-col md:flex-row md:items-center gap-3">
          <Link
            to="/organizer/events/create"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold hover:bg-[#D94545] transition-colors shrink-0"
          >
            + Create New Event
          </Link>
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search events by title…"
            aria-label="Search events by title"
            className="w-full md:max-w-sm rounded-lg border border-[#D1D2D4] bg-white py-2 px-3 text-sm text-[#333333] placeholder:text-[#B3B3B3] focus:outline-none focus:ring-2 focus:ring-[#FF6B6B]/20 focus:border-[#FF6B6B]"
          />
        </div>

        {/* Tabs for status filtering */}
        <div className="flex gap-1 bg-white rounded-xl p-1 mb-6 shadow-sm border border-[#E3E4E6]">
          {TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${statusFilter === tab.value ? 'bg-[#FF6B6B] text-white' : 'text-[#333333] hover:bg-[#F7F8FA]'}`}
              onClick={() => selectTab(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Events list */}
        <div className="bg-white rounded-xl border border-[#E3E4E6] shadow-sm p-6 md:p-8">
          {loading ? (
            <Skeleton variant="table" count={5} />
          ) : error ? (
            <div className="text-center py-10">
              <p className="text-sm font-medium text-[#CC3838]">{error}</p>
              <button
                type="button"
                onClick={() => setReloadKey((k) => k + 1)}
                className="mt-4 inline-flex px-4 py-2 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold hover:bg-[#D94545]"
              >
                Retry
              </button>
            </div>
          ) : events.length === 0 ? (
            search ? (
              <EmptyState
                icon="🔍"
                title={`No events match “${search}”`}
                description="Try a different search, or clear it to see all events in this tab."
                actionLabel="Clear search"
                onAction={() => setSearchInput('')}
              />
            ) : statusFilter === 'upcoming' ? (
              <EmptyState
                icon="📅"
                title="No upcoming events"
                description="Get started by creating your first event. It's quick and easy."
                actionLabel="Create New Event"
                onAction={handleCreate}
              />
            ) : (
              <EmptyState
                icon="📅"
                title="No events found"
                description="Try adjusting the filters above or create a new event."
              />
            )
          ) : (
            <div className="space-y-4">
              {events.map((event) => {
                const label = eventStatusLabel(event);
                const start = event.start_datetime ? new Date(event.start_datetime) : null;
                return (
                  <div
                    key={event.id}
                    className="border border-[#E3E4E6] rounded-lg p-4 md:p-6 hover:bg-[#F7F8FA] transition-colors"
                  >
                    <div className="flex justify-between items-start">
                      <Link to={`/organizer/events/${event.id}`} className="text-lg font-semibold text-[#333333] hover:text-[#FF6B6B] hover:underline">
                        {event.title}
                      </Link>
                      <span
                        className={`inline-flex items-center gap-2 px-2 py-1 rounded text-xs font-medium ${
                          label === 'Past' || label === 'Cancelled'
                            ? 'bg-[#F7F8FA] text-[#999999] border border-[#E3E4E6]'
                            : 'bg-[#FF9E9E] text-[#CC3838] border border-[#FF6B6B]/20'
                        }`}
                      >
                        {label}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-[#999999]">
                      {start && !Number.isNaN(start.getTime())
                        ? start.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
                        : '—'}
                    </p>
                    <p className="mt-1 text-sm text-[#B3B3B3]">
                      Tickets sold: {event.tickets_sold ?? 0} / {event.capacity ?? 0}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Link
                        to={`/organizer/events/${event.id}/edit`}
                        className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium text-[#FF6B6B] border border-[#FF6B6B] hover:bg-[#FF6B6B] hover:text-white transition-colors"
                      >
                        Edit
                      </Link>
                      <Link
                        to={`/organizer/events/${event.id}/ticketing`}
                        className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium bg-[#FF6B6B] text-white hover:bg-[#D94545] transition-colors"
                      >
                        🎟️ Ticket Tiers
                      </Link>
                      <Link
                        to={`/organizer/events/${event.id}/pricing`}
                        className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium text-[#333333] bg-white border border-[#E3E4E6] hover:bg-[#F7F8FA] transition-colors"
                      >
                        💰 Pricing
                      </Link>
                      <Link
                        to={`/organizer/events/${event.id}/analytics`}
                        className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium text-[#333333] bg-white border border-[#E3E4E6] hover:bg-[#F7F8FA] transition-colors"
                      >
                        📈 Analytics
                      </Link>
                      <button
                        type="button"
                        onClick={() => handleDelete(event.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium text-[#999999] hover:bg-[#F7F8FA] border border-transparent hover:border-[#E3E4E6] transition-colors"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination */}
          {!loading && !error && meta.total > 0 && (
            <div className="mt-6 flex flex-col sm:flex-row items-center justify-between gap-3">
              <p className="text-sm text-[#999999]">
                Showing {rangeStart}–{rangeEnd} of {meta.total} event{meta.total === 1 ? '' : 's'}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={meta.current_page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-md text-sm font-medium border border-[#D1D2D4] bg-white text-[#333333] hover:bg-[#F7F8FA] disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  ← Previous
                </button>
                <span className="text-sm text-[#999999]">
                  Page {meta.current_page} of {meta.last_page}
                </span>
                <button
                  type="button"
                  disabled={meta.current_page >= meta.last_page}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1.5 rounded-md text-sm font-medium border border-[#D1D2D4] bg-white text-[#333333] hover:bg-[#F7F8FA] disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next →
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default OrganizerEventListPage;

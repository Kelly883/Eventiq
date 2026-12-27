import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Skeleton from '../../../components/Skeleton';
import EmptyState from '../../../components/EmptyState';
import { api, showToast, showToastWithAction } from '../../../lib/api';
import { friendlyErrorMessage, errorStatus } from '../../../lib/friendlyError';
import { eventStatusLabel } from '../utils/eventFormErrors';
import { useOrganizerEventListInfinite } from '../hooks/useEventList';
import DeleteConfirmationModal from '../components/DeleteConfirmationModal.jsx';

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
  const [statusFilter, setStatusFilter] = useState('upcoming');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');

  // Debounce search; a new search always returns to page 1.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Step 221: list state (cache per tab/search/page, loading vs
  // refetching, error distinct from empty) lives in useEventList.
  const {
    events,
    meta: rawMeta,
    loading,
    isFetching,
    error: listError,
    refetch,
    loadMore,
    hasMore,
    loadingMore,
  } = useOrganizerEventListInfinite({
    status: statusFilter,
    per_page: PER_PAGE,
    ...(search ? { search } : {}),
  });
  const meta = {
    current_page: rawMeta?.currentPage ?? 1,
    last_page: rawMeta?.lastPage ?? 1,
    total: rawMeta?.total ?? events.length,
  };
  // Never render a failed load as an empty list — that reads as
  // "your events are gone".
  const error = listError
    ? friendlyErrorMessage(listError, 'Failed to load your events. Please try again.')
    : null;
  const errorCode = errorStatus(listError);

  // PRD 299: tab/search/page failures keep already-loaded events on
  // screen (toast + banner) and revert to the last tab that loaded.
  // TanStack placeholderData drops the previous page once the new
  // query errors, so retain the last successful list ourselves.
  const lastEventsRef = useRef([]);
  useEffect(() => {
    if (events.length > 0 && !listError) lastEventsRef.current = events;
  }, [events, listError]);
  const shownEvents = events.length > 0 ? events : (listError ? lastEventsRef.current : events);
  const lastGoodTabRef = useRef(statusFilter);
  const toastedErrorRef = useRef(null);
  useEffect(() => {
    if (!listError && !isFetching) lastGoodTabRef.current = statusFilter;
  }, [listError, isFetching, statusFilter]);
  useEffect(() => {
    if (!listError || shownEvents.length === 0) return;
    if (toastedErrorRef.current !== listError) {
      toastedErrorRef.current = listError;
      showToast('Could not load events', error, 'error');
    }
    if (statusFilter !== lastGoodTabRef.current) {
      setStatusFilter(lastGoodTabRef.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listError]);

  const handleCreate = useCallback(() => navigate('/organizer/events/create'), [navigate]);

  const selectTab = (value) => {
    setStatusFilter(value);
  };

  // Step 193: confirmation modal instead of window.confirm.
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async (eventId) => {
    setDeleting(true);
    try {
      await api.delete(`/organizer/events/${eventId}`);
      setDeleteTarget(null);
      showToast('Event deleted', 'The event has been deleted.', 'success');
      // Refetch first page so total stays truthful after deletion.
      refetch();
    } catch (err) {
      showToastWithAction('Delete failed',
        errorStatus(err) === 429
          ? 'Too many requests, try again in a minute'
          : 'Failed to delete event. Please try again.',
        'error', 'Retry', () => { void handleDelete(eventId); });
    } finally {
      setDeleting(false);
    }
  };

  const rangeStart = meta.total === 0 ? 0 : 1;
  const rangeEnd = Math.min(meta.total, shownEvents.length);

  return (
    <div className="min-h-screen bg-[#F7F8FA] p-4 sm:p-6 md:p-10">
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
        <div className="flex flex-wrap gap-1 bg-white rounded-xl p-1 mb-6 shadow-sm border border-[#E3E4E6]">
          {TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              className={`px-3 sm:px-4 py-2 rounded-md text-sm font-medium transition-colors ${statusFilter === tab.value ? 'bg-[#FF6B6B] text-white' : 'text-[#333333] hover:bg-[#F7F8FA]'}`}
              onClick={() => selectTab(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Events list */}
        <div className="bg-white rounded-xl border border-[#E3E4E6] shadow-sm p-4 sm:p-6 md:p-8">
          {error && shownEvents.length > 0 && (
            <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}{' '}
              <button type="button" onClick={() => refetch()} className="font-semibold underline">Retry</button>
            </div>
          )}
          {loading ? (
            <Skeleton variant="table" count={5} />
          ) : error && shownEvents.length === 0 ? (
            <div className="text-center py-10" role="alert">
              <p className="text-sm font-medium text-[#CC3838]">
                {errorCode === 403 ? 'Access Denied — only organizers can manage events.' : error}
              </p>
              {errorCode === 403 ? (
                <Link to="/" className="mt-4 inline-flex px-4 py-2 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold hover:bg-[#D94545]">
                  Go home
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => refetch()}
                  className="mt-4 inline-flex px-4 py-2 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold hover:bg-[#D94545]"
                >
                  Retry
                </button>
              )}
            </div>
          ) : shownEvents.length === 0 ? (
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
              {shownEvents.map((event) => {
                const label = eventStatusLabel(event);
                const start = event.start_datetime ? new Date(event.start_datetime) : null;
                return (
                  <div
                    key={event.id}
                    className="border border-[#E3E4E6] rounded-lg p-4 md:p-6 hover:bg-[#F7F8FA] transition-colors"
                  >
                    <div className="flex justify-between items-start gap-3">
                      <Link to={`/organizer/events/${event.id}`} className="text-lg font-semibold text-[#333333] hover:text-[#FF6B6B] hover:underline min-w-0 break-words">
                        {event.title}
                      </Link>
                      <span
                        className={`inline-flex shrink-0 items-center gap-2 px-2 py-1 rounded text-xs font-medium ${
                          label === 'Past' || label === 'Cancelled'
                            ? 'bg-[#F7F8FA] text-[#999999] border border-[#E3E4E6]'
                            : label === 'Pending admin review'
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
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
                    {label === 'Pending admin review' && (
                      <p className="mt-1 text-sm text-amber-700">
                        Submitted for admin review — not on sale yet. We will
                        update this status once it is approved.
                      </p>
                    )}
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
                        onClick={() => setDeleteTarget(event)}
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

          {/* PRD 221: append pagination */}
          {!loading && (!error || shownEvents.length > 0) && meta.total > 0 && (
            <div className="mt-6 flex flex-col sm:flex-row items-center justify-between gap-3">
              <p className="text-sm text-[#999999]">
                Showing {rangeStart}–{rangeEnd} of {meta.total} event{meta.total === 1 ? '' : 's'}
              </p>
              {hasMore && (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                  className="px-4 py-2 rounded-md text-sm font-semibold border border-[#D1D2D4] bg-white text-[#333333] hover:bg-[#F7F8FA] disabled:opacity-40"
                >
                  {loadingMore ? 'Loading…' : 'Load more events'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <DeleteConfirmationModal
        isOpen={Boolean(deleteTarget)}
        eventTitle={deleteTarget?.title}
        isDeleting={deleting}
        onCancel={() => { if (!deleting) setDeleteTarget(null); }}
        onConfirm={() => { if (deleteTarget) void handleDelete(deleteTarget.id); }}
      />
    </div>
  );
};

export default OrganizerEventListPage;

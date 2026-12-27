import React, { useState, useEffect, useCallback } from 'react';
import { Link, Navigate, useParams, useOutletContext, Outlet, useLocation } from 'react-router-dom';
import { api, showToast } from '../../../lib/api';
import { publishToggleStatus, rawEventStatus, isPendingReview, eventStatusDisplayLabel } from '../utils/eventStatus';

export const useEventContext = () => useOutletContext();

/**
 * Unknown subpaths under /organizer/events/:eventId (typos, stale links)
 * redirect to the event overview instead of rendering an empty outlet
 * inside the layout.
 */
export const OrganizerEventCatchAllRedirect = () => {
  const { eventId } = useParams();
  return <Navigate to={`/organizer/events/${eventId}`} replace />;
};

const OrganizerEventLayout = () => {
  const { eventId } = useParams();
  const location = useLocation();
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [errorStatus, setErrorStatus] = useState(null);
  const [togglingStatus, setTogglingStatus] = useState(false);

  const fetchEvent = useCallback(async () => {
    if (!eventId) {
      setError('Missing event ID');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setErrorStatus(null);
    try {
      const res = await api.get(`/organizer/events/${eventId}`);
      const data = res.data?.event || res.data?.data || res.data;
      if (!data || !data.id) {
        setErrorStatus(404);
        setError('Event not found');
        return;
      }
      setEvent(data);
    } catch (err) {
      const status = err?.response?.status;
      setErrorStatus(status || null);
      if (status === 403) {
        setError(err?.response?.data?.message || 'You do not own this event.');
      } else if (status === 404) {
        setError('Event not found — it may have been deleted or the ID is invalid.');
      } else {
        setError(err?.response?.data?.message || 'Failed to load event');
      }
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    fetchEvent();
  }, [fetchEvent]);

  // Publish a draft / unpublish a published event. Sends only the stored
  // status value ('draft' | 'published') — the API's display value for a
  // published event is 'live', which the update endpoint rejects.
  const togglePublish = useCallback(async () => {
    const nextStatus = publishToggleStatus(event);
    if (!nextStatus || togglingStatus) return;
    if (nextStatus === 'draft'
      && !window.confirm('Unpublish this event? It will be hidden from listings and stop selling.')) {
      return;
    }
    setTogglingStatus(true);
    try {
      const res = await api.patch(`/organizer/events/${eventId}`, { status: nextStatus });
      const updated = res.data?.data || res.data;
      // The server decides the resulting state: a Tier 0 organizer's
      // first publish lands in pending_review, not live. Never force
      // 'live' over what the API returned.
      const returnedRaw = updated?.raw_status || updated?.status;
      const pendingReview = returnedRaw === 'pending_review';
      setEvent((prev) => ({
        ...prev,
        ...(updated && updated.id ? updated : {}),
        ...(returnedRaw
          ? { status: updated.status ?? returnedRaw, raw_status: returnedRaw }
          : { status: nextStatus === 'published' ? 'live' : 'draft', raw_status: nextStatus }),
      }));
      if (pendingReview) {
        showToast(
          'Submitted for admin review',
          'Your first event is pending admin review and is not on sale yet.',
          'success',
        );
      } else {
        showToast(
          nextStatus === 'published' ? 'Event published' : 'Event unpublished',
          nextStatus === 'published'
            ? 'Your event is now visible and on sale.'
            : 'Your event is back to draft and hidden from listings.',
          'success',
        );
      }
    } catch (err) {
      showToast(
        nextStatus === 'published' ? 'Publish failed' : 'Unpublish failed',
        err?.response?.data?.message || 'Could not update event status.',
        'error',
      );
    } finally {
      setTogglingStatus(false);
    }
  }, [event, eventId, togglingStatus]);

  const eventTiers = event?.ticket_tiers || event?.ticketTiers || event?.tiers || [];
  const tierCount = eventTiers.length;
  // Backend low-stock rule (InventoryController): 0 < available <= threshold (default 10).
  const lowStockCount = eventTiers.filter((t) => {
    const available = t.available_count ?? (t.quantity != null ? t.quantity - (t.sold_count ?? 0) : null);
    return available != null && available > 0 && available <= 10;
  }).length;
  const tabs = [
    { to: `/organizer/events/${eventId}`, label: 'Overview', icon: '📋', end: true },
    { to: `/organizer/events/${eventId}/ticketing`, label: 'Ticket Tiers', icon: '🎟️', badge: tierCount, badgeLabel: `${tierCount} ticket tier${tierCount === 1 ? '' : 's'} configured` },
    { to: `/organizer/events/${eventId}/inventory`, label: 'Inventory', icon: '📦', ...(lowStockCount > 0 ? { badge: lowStockCount, badgeLabel: `${lowStockCount} tier${lowStockCount === 1 ? '' : 's'} low on stock`, badgeTone: 'alert' } : {}) },
    { to: `/organizer/events/${eventId}/pricing`, label: 'Pricing', icon: '💰' },
    { to: `/organizer/events/${eventId}/analytics`, label: 'Analytics', icon: '📈' },
    { to: `/organizer/events/${eventId}/edit`, label: 'Edit', icon: '✎' },
  ];

  const isActiveTab = (tab) => {
    if (tab.end) {
      return location.pathname === tab.to;
    }
    return location.pathname.startsWith(tab.to);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] p-4 sm:p-6 md:p-10">
        <div className="mx-auto max-w-4xl">
          <div className="animate-pulse">
            <div className="h-8 bg-slate-200 rounded w-48 mb-4"></div>
            <div className="h-4 bg-slate-200 rounded w-64 max-w-full mb-8"></div>
            <div className="h-64 bg-slate-200 rounded-xl"></div>
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    // Distinguish ownership (403), missing event (404) and transient
    // failures — a non-owner must see Access Denied, not a generic
    // "Unable to load event" with a pointless Retry.
    const is403 = errorStatus === 403;
    const is404 = errorStatus === 404;
    return (
      <div className="min-h-screen bg-[#F7F8FA] p-4 sm:p-6 md:p-10">
        <div className="mx-auto max-w-xl text-center bg-white rounded-xl border border-[#E3E4E6] p-6 sm:p-10 shadow-sm">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#F7F8FA] border border-[#E3E4E6] text-2xl">
            {is403 ? '🚫' : is404 ? '🔍' : '⚠️'}
          </div>
          <h2 className="text-2xl font-bold text-[#333333]">
            {is403 ? 'Access Denied' : is404 ? 'Event Not Found' : 'Unable to load event'}
          </h2>
          <p className="mt-2 text-sm text-[#999999]">
            {is403
              ? error || 'You do not own this event, so you cannot manage it.'
              : error}
          </p>
          <p className="mt-1 text-xs text-[#B3B3B3] break-all">Event ID: {eventId}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link
              to="/organizer/events"
              className="inline-flex px-4 py-2 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold"
            >
              ← Back to Events
            </Link>
            {!is403 && (
              <button
                onClick={fetchEvent}
                className="px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm"
              >
                Retry
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F8FA] p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-4xl">
        <Link
          to="/organizer/events"
          className="inline-flex items-center gap-2 text-sm font-medium text-[#999999] hover:text-[#333333] mb-3"
        >
          ← Back to Events
        </Link>

        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-2">
          <div className="min-w-0">
            <h1 className="text-3xl font-bold text-[#333333] tracking-tight break-words" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>
              {event?.title || 'Event'}
            </h1>
            <p className="mt-1 text-sm text-[#999999] break-all">
              ID: {eventId} • {eventStatusDisplayLabel(event)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start">
            <span
              className={`px-2 py-1 rounded text-xs font-medium border ${
                isPendingReview(event)
                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                  : rawEventStatus(event) === 'draft'
                    ? 'bg-[#FFDA6B]/30 border-[#FFDA6B]'
                    : 'bg-[#4ECDC4]/10 border-[#4ECDC4]/20'
              }`}
            >
              {eventStatusDisplayLabel(event)}
            </span>
            {publishToggleStatus(event) && (
              <button
                type="button"
                onClick={togglePublish}
                disabled={togglingStatus}
                className="inline-flex items-center justify-center px-4 py-2 rounded-lg text-sm font-semibold bg-[#FF6B6B] text-white hover:bg-[#D94545] disabled:opacity-50 shadow-sm"
              >
                {togglingStatus
                  ? 'Updating...'
                  : publishToggleStatus(event) === 'published'
                    ? 'Publish event'
                    : 'Unpublish'}
              </button>
            )}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-[#E3E4E6] p-1.5 mb-6 shadow-sm flex flex-wrap gap-1">
          {tabs.map((tab) => (
            <Link
              key={tab.to}
              to={tab.to}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                isActiveTab(tab)
                  ? 'bg-[#FF6B6B] text-white shadow-sm'
                  : 'text-[#333333] hover:bg-[#F7F8FA] border border-transparent'
              }`}
            >
              {tab.icon} {tab.label}
              {tab.badge != null && (
                <span
                  aria-label={tab.badgeLabel}
                  className={`ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full px-1 text-xs font-semibold ${tab.badgeTone === 'alert' ? 'bg-[#FFDA6B] text-[#7A5C00] border border-[#E6C34D]' : isActiveTab(tab) ? 'bg-white/25 text-white' : 'bg-[#F7F8FA] text-[#333333] border border-[#E3E4E6]'}`}
                >
                  {tab.badge}
                </span>
              )}
            </Link>
          ))}
        </div>

        <Outlet context={{ event, eventId, refreshEvent: fetchEvent, togglePublish, togglingStatus }} />
      </div>
    </div>
  );
};

export default OrganizerEventLayout;

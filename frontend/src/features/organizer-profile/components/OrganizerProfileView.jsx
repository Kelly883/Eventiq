import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';
import { api, showToast } from '../../../lib/api';
import { LoadingSpinner } from '../../common';
import { organizerService } from '../services/organizerService';
import { eventPath } from '../../events/utils/eventUrl';

const SOCIAL_LABELS = {
  twitter: 'Twitter / X', instagram: 'Instagram',
  linkedin: 'LinkedIn', youtube: 'YouTube',
};
const safeHttpUrl = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null);
const safeColor = (c) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : null);

/**
 * Shared organizer profile renderer.
 *
 * Handles the full state map: loading, not-found/deleted, "created but never
 * set up" (no display name, bio, or avatar), and the populated view. An
 * optional `actions` node is rendered above the profile for owners.
 */
const hasAnyProfileContent = (organizer) =>
  Boolean(organizer?.displayName || organizer?.bio || organizer?.avatarUrl);

const OrganizerProfileView = ({ organizerId, actions = null, isOwner = false }) => {
  const { user } = useAuthContext();
  const navigate = useNavigate();
  const [followBusy, setFollowBusy] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [contactSubject, setContactSubject] = useState('');
  const [contactMessage, setContactMessage] = useState('');
  const [contactBusy, setContactBusy] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [fromFilter, setFromFilter] = useState('');
  const [toFilter, setToFilter] = useState('');
  const [categories, setCategories] = useState([]);
  const [organizer, setOrganizer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [profileReload, setProfileReload] = useState(0);
  const [eventStatus, setEventStatus] = useState('upcoming');
  const [events, setEvents] = useState(null);
  const [eventsTotal, setEventsTotal] = useState(0);
  const [eventsError, setEventsError] = useState(null);
  const [loadingMoreEvents, setLoadingMoreEvents] = useState(false);
  const [eventsReload, setEventsReload] = useState(0);

  useEffect(() => {
    // Clear the previous organizer immediately: navigating /o/1 -> /o/2
    // (or organizerId clearing on logout) must never keep showing the
    // previous profile/events under the new identity.
    setOrganizer(null);
    setEvents(null);
    setEventsTotal(0);
    setEventsError(null);
    if (!organizerId) {
      setFailed(false);
      setNotFound(false);
      setLoading(false);
      return undefined;
    }

    // organizerId may arrive after first render (auth restore resolves it
    // via /organizers/me); reset so a late id doesn't flash "Not Found".
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setNotFound(false);
    api.get(`/organizers/${encodeURIComponent(String(organizerId))}`)
      .then((res) => { if (!cancelled) setOrganizer(res.data.data); })
      .catch((err) => {
        if (cancelled) return;
        // PRD 306: only a real 404 is "not found"; network/server
        // failures are a retryable load error, not a missing organizer.
        if (err?.response?.status === 404) setNotFound(true);
        else setFailed(true);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [organizerId, profileReload]);

  // Step 192: public event cards from GET /organizers/:id/events.
  useEffect(() => {
    if (!organizerId || !organizer || organizer.isPublic === false) return undefined;
    let cancelled = false;
    setEvents(null);
    setEventsError(null);
    organizerService.getPublicEvents(organizerId, eventStatus, 0, 20, {
      category: categoryFilter, from: fromFilter, to: toFilter,
    })
      .then(({ events: rows, total }) => {
        if (cancelled) return;
        setEvents(rows);
        setEventsTotal(total);
      })
      .catch(() => {
        if (cancelled) return;
        setEventsError('Could not load this organizer’s events.');
        showToast('Events not loaded', 'Could not load this organizer’s events. Please try again later.', 'error');
      });
    return () => { cancelled = true; };
  }, [organizerId, organizer, eventStatus, eventsReload, categoryFilter, fromFilter, toFilter]);

  const loadMoreEvents = async () => {
    if (loadingMoreEvents || !events) return;
    setLoadingMoreEvents(true);
    try {
      const { events: rows, total } = await organizerService.getPublicEvents(
        organizerId, eventStatus, events.length, 20,
        { category: categoryFilter, from: fromFilter, to: toFilter },
      );
      setEvents((prev) => [...(prev ?? []), ...rows]);
      setEventsTotal(total);
      setEventsError(null);
    } catch {
      setEventsError('Could not load more events.');
    } finally {
      setLoadingMoreEvents(false);
    }
  };

  const shareProfile = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title: organizer?.displayName || 'Organizer', url });
      } else {
        await navigator.clipboard.writeText(url);
        showToast('Link copied', 'Profile link copied to clipboard.', 'success');
      }
    } catch {
      // Share sheet dismissed.
    }
  };

  useEffect(() => {
    let cancelled = false;
    api.get('/categories')
      .then((res) => {
        if (cancelled) return;
        const rows = res.data?.data ?? res.data ?? [];
        setCategories(Array.isArray(rows) ? rows : []);
      })
      .catch(() => { if (!cancelled) setCategories([]); });
    return () => { cancelled = true; };
  }, []);

  const toggleFollow = async () => {
    if (!user) {
      navigate('/login', { state: { from: window.location.pathname } });
      return;
    }
    if (followBusy || !organizer) return;
    setFollowBusy(true);
    try {
      const result = organizer.isFollowing
        ? await organizerService.unfollowOrganizer(organizerId)
        : await organizerService.followOrganizer(organizerId);
      setOrganizer((prev) => (prev ? {
        ...prev,
        isFollowing: result.isFollowing,
        followerCount: result.followerCount,
      } : prev));
    } catch {
      showToast('Follow failed', 'Could not update your follow. Please try again.', 'error');
    } finally {
      setFollowBusy(false);
    }
  };

  const submitContact = async (e) => {
    e.preventDefault();
    if (contactBusy) return;
    setContactBusy(true);
    try {
      await organizerService.contactOrganizer(organizerId, {
        subject: contactSubject.trim(),
        message: contactMessage.trim(),
      });
      setContactOpen(false);
      setContactSubject('');
      setContactMessage('');
      showToast('Message sent', 'Your message was sent to the organizer.', 'success');
    } catch (err) {
      showToast('Message not sent',
        err?.response?.data?.message || 'Could not send your message. Please try again.', 'error');
    } finally {
      setContactBusy(false);
    }
  };

  if (loading) {
    return <LoadingSpinner message="Loading profile…" />;
  }

  if (failed) {
    return (
      <div role="alert" className="bg-white rounded-xl border border-red-200 p-6 sm:p-12 text-center shadow-sm">
        <h1 className="text-xl font-bold text-slate-900 mb-2">Could not load this profile</h1>
        <p className="text-sm text-slate-500">
          Something went wrong while loading this organizer. Please check your connection and try again.
        </p>
        <button
          type="button"
          onClick={() => setProfileReload((n) => n + 1)}
          className="mt-4 min-h-[44px] px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
        >
          Retry
        </button>
      </div>
    );
  }

  if (notFound || !organizer) {
    // Owner with organizer role but no profile row: setup state, not a
    // dead-end "not found" about their own profile.
    if (isOwner) {
      return (
        <div className="bg-white rounded-xl border border-slate-200 p-6 sm:p-12 text-center shadow-sm">
          <svg aria-hidden="true" className="mx-auto mb-4 h-10 w-10 text-indigo-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21v-8" /><path d="M12 13c0-3.3-2.7-6-6-6H4v2c0 3.3 2.7 6 6 6h2Z" /><path d="M12 11c0-3.3 2.7-6 6-6h2v2c0 3.3-2.7 6-6 6h-2Z" /></svg>
          <h1 className="text-xl font-bold text-slate-900 mb-2">Profile Not Set Up Yet</h1>
          <p className="text-sm text-slate-500 max-w-md mx-auto">
            Your organizer profile doesn&apos;t exist yet. Finish organizer
            setup, then add your display name and bio.
          </p>
          <Link
            to="/dashboard/become-organizer"
            className="mt-4 inline-block px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
          >
            Finish organizer setup
          </Link>
          {actions}
        </div>
      );
    }
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-6 sm:p-12 text-center shadow-sm">
        <svg aria-hidden="true" className="mx-auto mb-4 h-10 w-10 text-indigo-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" /></svg>
        <h1 className="text-xl font-bold text-slate-900 mb-2">Organizer not found</h1>
        <p className="text-sm text-slate-500">
          This organizer profile doesn&apos;t exist or is no longer available.
        </p>
        <Link
          to="/events"
          className="mt-4 inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
        >
          Back to browse events
        </Link>
      </div>
    );
  }

  if (!hasAnyProfileContent(organizer)) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-6 sm:p-12 text-center shadow-sm">
        <svg aria-hidden="true" className="mx-auto mb-4 h-10 w-10 text-indigo-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21v-8" /><path d="M12 13c0-4 3-7 8-7 0 5-3 8-8 7Z" /><path d="M12 13c0-4-3-7-8-7 0 5 3 8 8 7Z" /></svg>
        <h1 className="text-xl font-bold text-slate-900 mb-2">Profile not set up yet</h1>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          {actions
            ? 'Your public profile is still empty. Add a display name and bio so attendees know who you are.'
            : 'This organizer hasn\u2019t set up their public profile yet. Check back soon.'}
        </p>
        {actions}
      </div>
    );
  }

  return (
    <div>
      {actions && <div className="mb-6">{actions}</div>}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 sm:p-6 md:p-8"
        style={safeColor(organizer.brandingColors?.primaryColor)
          ? { borderTop: `6px solid ${safeColor(organizer.brandingColors.primaryColor)}` }
          : undefined}>
        <div className="flex items-start gap-4 sm:gap-5">
          {organizer.avatarUrl ? (
            <img
              src={organizer.avatarUrl}
              alt={`${organizer.displayName || 'Organizer'} avatar`}
              className="w-20 h-20 shrink-0 rounded-full object-cover border border-slate-200"
            />
          ) : (
            <div
              aria-hidden="true"
              className="w-20 h-20 shrink-0 rounded-full bg-indigo-50 border border-indigo-100 flex items-center justify-center text-2xl"
            >
              {(organizer.displayName || 'O').charAt(0).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight break-words">
              {organizer.displayName || 'Organizer'}
            </h1>
            {organizer.bio && (
              <p className="mt-2 text-sm text-slate-600 leading-relaxed break-words">{organizer.bio}</p>
            )}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4">
          <div className="bg-slate-50 border border-slate-100 rounded-lg p-4">
            <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Events created
            </span>
            <span className="block mt-1 text-2xl font-extrabold text-slate-900">
              {organizer.totalEventsCreated ?? 0}
            </span>
          </div>
          <div className="bg-slate-50 border border-slate-100 rounded-lg p-4">
            <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Tickets sold
            </span>
            <span className="block mt-1 text-2xl font-extrabold text-slate-900">
              {organizer.totalTicketsSold ?? 0}
            </span>
          </div>
        </div>

        {(organizer.email || organizer.phone || safeHttpUrl(organizer.website)) && (
          <div className="mt-6 text-sm text-slate-600 space-y-1">
            {organizer.email && (
              <p>Email: <a className="inline-flex min-h-[44px] items-center font-medium text-indigo-600 hover:underline break-all"
                href={`mailto:${organizer.email}`}>{organizer.email}</a></p>
            )}
            {organizer.phone && <p>Phone: {organizer.phone}</p>}
            {safeHttpUrl(organizer.website) && (
              <p>Website: <a className="inline-flex min-h-[44px] items-center font-medium text-indigo-600 hover:underline break-all"
                href={safeHttpUrl(organizer.website)} target="_blank" rel="noreferrer">
                {organizer.website}</a></p>
            )}
          </div>
        )}

        {organizer.socialLinks && (
          <div className="mt-4 flex flex-wrap gap-2">
            {Object.entries(SOCIAL_LABELS).map(([key, label]) => {
              const url = safeHttpUrl(organizer.socialLinks[key]);
              return url ? (
                <a key={key} href={url} target="_blank" rel="noreferrer"
                  aria-label={`${label} profile`}
                  className="inline-flex min-h-[44px] items-center px-3 py-1.5 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50">
                  {label}
                </a>
              ) : null;
            })}
          </div>
        )}

        <div className="mt-6 flex flex-wrap gap-2">
          <button type="button" onClick={shareProfile}
            className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-semibold text-white"
            style={{ background: safeColor(organizer.brandingColors?.accentColor) || '#4f46e5' }}>
            Share profile
          </button>
          {!organizer.isOwner && (
            <button type="button" onClick={() => void toggleFollow()} disabled={followBusy}
              aria-pressed={Boolean(organizer.isFollowing)}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {organizer.isFollowing ? 'Following' : 'Follow'}
              {typeof organizer.followerCount === 'number' ? ` (${organizer.followerCount})` : ''}
            </button>
          )}
          {!organizer.isOwner && (
            <button type="button"
              onClick={() => (user
                ? setContactOpen(true)
                : navigate('/login', { state: { from: window.location.pathname } }))}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Contact organizer
            </button>
          )}
        </div>
      </div>

      {contactOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog" aria-modal="true" aria-labelledby="contact-organizer-title"
          onMouseDown={(e) => { if (e.target === e.currentTarget && !contactBusy) setContactOpen(false); }}>
          <form onSubmit={submitContact}
            className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
            <h2 id="contact-organizer-title" className="text-lg font-bold text-slate-900">
              Contact {organizer.displayName || 'organizer'}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Your message is emailed to the organizer; they can reply to your account email.
            </p>
            <label className="mt-4 block text-sm font-medium text-slate-700" htmlFor="contact-subject">
              Subject
            </label>
            <input id="contact-subject" required minLength={3} maxLength={150}
              value={contactSubject} onChange={(e) => setContactSubject(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 py-2 text-base" />
            <label className="mt-3 block text-sm font-medium text-slate-700" htmlFor="contact-message">
              Message
            </label>
            <textarea id="contact-message" required minLength={10} maxLength={2000} rows={5}
              value={contactMessage} onChange={(e) => setContactMessage(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-300 px-3 py-2 text-base" />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" disabled={contactBusy} onClick={() => setContactOpen(false)}
                className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700">
                Cancel
              </button>
              <button type="submit" disabled={contactBusy}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-indigo-600 text-sm font-semibold text-white disabled:opacity-50">
                {contactBusy ? 'Sending…' : 'Send message'}
              </button>
            </div>
          </form>
        </div>
      )}

      {organizer.isPublic !== false && (
        <section className="mt-6" aria-label="Organizer events">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h2 className="text-lg font-bold text-slate-900">Events</h2>
            <div className="flex gap-1" role="group" aria-label="Event timeframe">
              {['upcoming', 'past'].map((status) => (
                <button key={status} type="button" aria-pressed={eventStatus === status}
                  onClick={() => setEventStatus(status)}
                  className={`min-h-[44px] px-3 py-1.5 rounded-lg text-sm font-medium capitalize ${
                    eventStatus === status
                      ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-slate-700'}`}>
                  {status}
                </button>
              ))}
            </div>
          </div>
          <div className="mb-3 flex flex-wrap items-end gap-2">
            <label className="text-sm text-slate-600">
              Category
              <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}
                className="ml-2 min-h-[44px] max-w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-base">
                <option value="">All categories</option>
                {categories.map((cat) => {
                  const name = typeof cat === 'string' ? cat : (cat.name ?? cat.slug);
                  return name ? <option key={name} value={name}>{name}</option> : null;
                })}
              </select>
            </label>
            <label className="text-sm text-slate-600">
              From
              <input type="date" value={fromFilter} onChange={(e) => setFromFilter(e.target.value)}
                className="ml-2 min-h-[44px] max-w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-base" />
            </label>
            <label className="text-sm text-slate-600">
              To
              <input type="date" value={toFilter} min={fromFilter || undefined}
                onChange={(e) => setToFilter(e.target.value)}
                className="ml-2 min-h-[44px] max-w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-base" />
            </label>
            {(categoryFilter || fromFilter || toFilter) && (
              <button type="button"
                onClick={() => { setCategoryFilter(''); setFromFilter(''); setToFilter(''); }}
                className="min-h-[44px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700">
                Clear filters
              </button>
            )}
          </div>
          {eventsError && events === null ? (
            <p role="alert" className="text-sm text-red-600">
              {eventsError}{' '}
              <button type="button" className="inline-flex min-h-[44px] items-center font-semibold underline"
                onClick={() => setEventsReload((n) => n + 1)}>
                Retry
              </button>
            </p>
          ) : events === null ? (
            <p className="text-sm text-slate-500" role="status">Loading events…</p>
          ) : events.length === 0 ? (
            <p role="status" className="text-sm text-slate-500">
              {eventStatus === 'past'
                ? 'No past events yet.'
                : 'No events yet. Check back soon.'}
            </p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {events.map((event) => (
                <Link key={event.id} to={eventPath(event)}
                  className="block bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden hover:border-indigo-300">
                  {event.thumbnailUrl && (
                    <img src={event.thumbnailUrl} alt="" className="h-32 w-full object-cover" />
                  )}
                  <div className="p-4">
                    <h3 className="font-semibold text-slate-900 break-words">{event.title}</h3>
                    <p className="mt-1 text-sm text-slate-500">
                      {event.date ? new Date(event.date).toLocaleString(undefined,
                        { dateStyle: 'medium', timeStyle: 'short' }) : ''}
                    </p>
                    <p className="mt-1 text-sm font-medium text-slate-700">
                      {event.ticketsAvailable > 0
                        ? `${event.ticketsAvailable} tickets available`
                        : 'Sold out'}
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          )}
          {events && events.length < eventsTotal && (
            <button type="button" disabled={loadingMoreEvents}
              onClick={() => void loadMoreEvents()}
              className="mt-4 min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {loadingMoreEvents ? 'Loading…' : `Load more events (${events.length} of ${eventsTotal})`}
            </button>
          )}
          {eventsError && events && (
            <p role="alert" className="mt-2 text-sm text-red-600">{eventsError}</p>
          )}
        </section>
      )}
    </div>
  );
};

export default OrganizerProfileView;

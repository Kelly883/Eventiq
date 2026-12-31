import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuthContext } from '../../auth/context/AuthContext';
import { getUserRoles } from '../../../lib/authRoles';
import { api } from '../../../lib/api';
import { toast } from '../../../lib/toast';
import { pageErrorMessage } from '../../../lib/pageError';
import DashboardHeader from '../components/dashboard/DashboardHeader';
import QuickActions from '../components/dashboard/QuickActions';
import UpcomingEvents from '../components/dashboard/UpcomingEvents';
import SummaryCards from '../components/SummaryCards';
import ActivityFeed from '../components/ActivityFeed';
import RecommendationsCarousel from '../components/RecommendationsCarousel';
import GettingStarted from '../components/dashboard/GettingStarted';
import Icon from '../components/dashboard/Icon';
import { formatUserDate } from '../../../lib/userPreferences';
import '../dashboard.css';
import '../user-dashboard.css';

/**
 * Attendee dashboard. All numbers and lists come from
 * GET /users/me/dashboard-overview (counts + upcoming_events +
 * recentActivity). This page used to fetch an unrelated /tickets
 * endpoint, hardcode UpcomingEvents to [], render the organizer
 * header (sales copy + Create Event → Access Denied for attendees),
 * and show "0 tickets" when the request failed.
 */
export function normalizeOverview(raw) {
  const data = raw?.data ?? raw ?? {};
  const upcomingSource = Array.isArray(data.upcoming_events)
    ? data.upcoming_events
    : Array.isArray(data.upcomingEvents)
      ? data.upcomingEvents
      : data.nextUpcomingEvent
        ? [data.nextUpcomingEvent]
        : [];
  // One standard, matching the backend counts: "upcoming" means
  // not yet ended, so a happening-now event lists first (earliest
  // start) and is labelled, never counted-but-hidden.
  const nowMs = Date.now();
  const upcomingEvents = upcomingSource.map((item) => {
    const event = item?.event ?? item ?? {};
    const start = event.start_datetime ?? event.startDatetime ?? event.starts_at ?? null;
    const end = event.end_datetime ?? event.endDatetime ?? event.ends_at ?? null;
    const startMs = start ? new Date(start).getTime() : NaN;
    const endMs = end ? new Date(end).getTime() : startMs;
    return {
      id: event.id ?? item?.event_id ?? item?.id,
      title: event.title ?? event.name ?? 'Event',
      start_datetime: start,
      end_datetime: end,
      isHappeningNow: item?.is_happening_now ?? event.is_happening_now
        ?? (Number.isFinite(startMs) && startMs <= nowMs && endMs > nowMs),
      timezone: event.timezone ?? item?.timezone ?? null,
      location: event.venue_name ?? event.venue ?? event.location ?? null,
      ticketCount: item?.ticket_count ?? event.ticket_count ?? null,
      image: event.image ?? event.image_url ?? event.banner_url ?? null,
    };
  }).sort((a, b) => {
    if (a.isHappeningNow !== b.isHappeningNow) return a.isHappeningNow ? -1 : 1;
    const aStart = a.start_datetime ? new Date(a.start_datetime).getTime() : Infinity;
    const bStart = b.start_datetime ? new Date(b.start_datetime).getTime() : Infinity;
    return aStart - bStart;
  });
  const recent = Array.isArray(data.recentActivity)
    ? data.recentActivity
    : Array.isArray(data.recent_activity)
      ? data.recent_activity
      : [];
  return {
    totalTickets: data.totalTickets ?? data.total_tickets ?? 0,
    upcomingTickets: data.upcomingTickets ?? data.upcoming_tickets ?? upcomingEvents.length,
    pastTickets: data.pastTickets ?? data.past_tickets ?? 0,
    checkedIn: data.checkedIn ?? data.checked_in ?? 0,
    upcomingEventsCount: data.upcomingEventsCount ?? data.upcoming_events_count ?? upcomingEvents.length,
    pastEventsCount: data.pastEventsCount ?? data.past_events_count ?? (data.pastTickets ?? data.past_tickets ?? 0),
    totalSpent: data.totalSpent ?? data.total_spent ?? 0,
    currency: data.currency ?? 'NGN',
    // Never sum across currencies: when spend spans currencies the
    // card lists each total separately.
    totalSpentLabel: Array.isArray(data.totalSpentByCurrency) && data.totalSpentByCurrency.length > 1
      ? data.totalSpentByCurrency.map((row) => {
          try {
            return new Intl.NumberFormat(undefined, { style: 'currency', currency: String(row.currency).toUpperCase(), minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(row.total);
          } catch {
            return `${row.currency} ${Number(row.total).toFixed(2)}`;
          }
        }).join(' · ')
      : null,
    recommendations: (Array.isArray(data.recommendations) ? data.recommendations : []).map((e) => ({
      id: e.id, title: e.title ?? e.name ?? 'Event',
      // Backend emits start_datetime (ISO); accept every alias the
      // other event payloads use so a real date never reads 'Date TBA'.
      startDatetime: e.start_datetime ?? e.startDatetime ?? e.starts_at ?? e.startsAt ?? e.event_start ?? e.start_date ?? null,
      endDatetime: e.end_datetime ?? e.endDatetime ?? e.ends_at ?? e.endsAt ?? e.event_end ?? e.end_date ?? null,
      isHappeningNow: Boolean(e.is_happening_now),
      timezone: e.timezone ?? null,
      venue: e.venue_name ?? e.venue ?? null, image: e.image ?? e.banner_image_url ?? null,
    })),
    upcomingEvents,
    recentTickets: recent.map((ticket) => ({
      id: ticket.id,
      eventTitle: ticket.event_name ?? ticket.event?.title ?? 'Event',
      eventDate: ticket.event?.start_datetime ?? ticket.purchased_at ?? null,
      status: ticket.status ?? 'confirmed',
      tierName: ticket.tier_name ?? ticket.tierName ?? null,
      purchasedAt: ticket.purchased_at ?? ticket.created_at ?? null,
      deliveryStatus: ticket.delivery_status ?? ticket.deliveryStatus ?? null,
      reference: ticket.ticket_id ?? ticket.reference ?? ticket.id,
    })),
  };
}

const UserDashboardPage = () => {
  const { t } = useTranslation();
  const { user } = useAuthContext();
  // Dismissals persist per user: a banner dismissed once must not
  // reappear on the next visit/reload (it was plain useState).
  const dismissKey = (name) => `eventiq:dashboard:${name}-dismissed:${user?.id ?? 'anon'}`;
  const wasDismissed = (name) => {
    try { return localStorage.getItem(dismissKey(name)) === '1'; } catch { return false; }
  };
  const [welcomeDismissed, setWelcomeDismissed] = useState(() => wasDismissed('welcome'));
  const [gettingStartedDismissed, setGettingStartedDismissed] = useState(() => wasDismissed('getting-started'));
  const showWelcome = !welcomeDismissed;
  const showGettingStarted = !gettingStartedDismissed;
  // Auth may resolve after first render: re-check under the real id.
  useEffect(() => {
    if (wasDismissed('welcome')) setWelcomeDismissed(true);
    if (wasDismissed('getting-started')) setGettingStartedDismissed(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);
  const dismiss = (name, setter) => () => {
    setter(true);
    try { localStorage.setItem(dismissKey(name), '1'); } catch { /* private mode: session-only */ }
  };
  const isOrganizer = getUserRoles(user).includes('organizer');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const handled401Ref = useRef(null);
  const [prefsError, setPrefsError] = useState('');

  // PRD 204: dashboard preferences drive recommendations/activity
  // visibility and 30s auto-refresh. Defaults (shown, no auto-refresh)
  // apply until the real preferences load; a prefs failure never
  // hides the dashboard.
  const preferencesQuery = useQuery({
    queryKey: ['users', 'me', 'dashboard-preferences'],
    queryFn: async () => {
      const response = await api.get('/users/me/dashboard-preferences');
      const prefs = response.data?.data ?? response.data ?? {};
      return {
        showRecommendations: prefs.showRecommendations ?? prefs.show_recommendations ?? true,
        showActivityFeed: prefs.showActivityFeed ?? prefs.show_activity_feed ?? true,
        autoRefreshEnabled: prefs.autoRefreshEnabled ?? prefs.auto_refresh_enabled ?? false,
      };
    },
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const preferences = preferencesQuery.data ?? {
    showRecommendations: true, showActivityFeed: true, autoRefreshEnabled: false,
  };

  const overviewQuery = useQuery({
    queryKey: ['users', 'me', 'dashboard-overview'],
    queryFn: async () => {
      const response = await api.get('/users/me/dashboard-overview');
      return normalizeOverview(response.data);
    },
    staleTime: 30 * 1000, // PRD 231
    refetchInterval: preferences.autoRefreshEnabled ? 30000 : false,
  });

  // PRD 231: updating autoRefreshEnabled PATCHes preferences and
  // immediately re-applies (refetchInterval above reads this cache);
  // optimistic, reverted with an error if the PATCH fails.
  const prefsMutation = useMutation({
    mutationFn: async (autoRefreshEnabled) => {
      const response = await api.patch('/users/me/dashboard-preferences', { auto_refresh_enabled: autoRefreshEnabled });
      return response.data?.data ?? response.data ?? {};
    },
    onMutate: async (autoRefreshEnabled) => {
      setPrefsError('');
      const previous = queryClient.getQueryData(['users', 'me', 'dashboard-preferences']);
      queryClient.setQueryData(['users', 'me', 'dashboard-preferences'], (old) => ({ ...(old ?? preferences), autoRefreshEnabled }));
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous !== undefined) queryClient.setQueryData(['users', 'me', 'dashboard-preferences'], context.previous);
      setPrefsError('Could not save auto-refresh preference. Please try again.');
    },
  });

  const overview = overviewQuery.data;
  const overviewErrorStatus = overviewQuery.error?.response?.status;

  // PRD 314: expired session toasts, then returns to login after a delay.
  useEffect(() => {
    if (!overviewQuery.isError || overviewErrorStatus !== 401) return;
    if (handled401Ref.current === overviewQuery.error) return;
    handled401Ref.current = overviewQuery.error;
    toast.error('Session expired. Please log in again.');
    const timer = setTimeout(() => navigate('/login'), 1500);
    return () => clearTimeout(timer);
  }, [overviewQuery.isError, overviewQuery.error, overviewErrorStatus, navigate]);

  // PRD 314: refresh failure keeps metrics on screen and notifies.
  const handleRefresh = async () => {
    const result = await overviewQuery.refetch();
    if (result.isError && result.error?.response?.status !== 401) {
      toast.error(pageErrorMessage(result.error, 'Failed to refresh your dashboard. Showing your last loaded data.'));
    }
  };
  const hasTickets = (overview?.totalTickets ?? 0) > 0;

  // Calendar days until the next event, shown on the ticket.
  const nextEvent = overview?.upcomingEvents?.[0];
  const daysAway = nextEvent?.start_datetime
    ? Math.round((new Date(nextEvent.start_datetime).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000)
    : null;
  const countdown = nextEvent?.isHappeningNow
    ? 'Happening now'
    : daysAway === null || !(daysAway >= 0)
      ? null
      : daysAway === 0 ? 'Today' : daysAway === 1 ? 'Tomorrow' : `In ${daysAway} days`;

  const quickActions = [
    {
      to: '/events',
      icon: 'browse',
      title: t('nav.browseEvents', { defaultValue: 'Browse Events' }),
      description: 'Discover upcoming events and book tickets',
    },
    {
      to: '/my-tickets',
      icon: 'ticket',
      title: t('nav.myTickets', { defaultValue: 'My Tickets' }),
      description: 'View and manage your purchased tickets',
    },
    {
      to: '/settings/account',
      icon: 'user',
      title: t('settings.account', { defaultValue: 'Account' }),
      description: 'Profile, password, sessions, orders and data',
    },
    {
      to: '/events/calendar',
      icon: 'calendar',
      title: t('nav.calendar', { defaultValue: 'Calendar' }),
      description: 'View events by date',
    },
    {
      to: '/settings/delivery-settings',
      icon: 'settings',
      title: 'Ticket Delivery',
      description: 'How tickets and updates are delivered to you',
    },
    {
      to: '/help',
      icon: 'browse',
      title: 'Help',
      description: 'Support, refunds and frequently asked questions',
    },
  ];

  // Honest completion only: holding a ticket proves the purchase
  // step, nothing else. There is no browsing or ticket-viewing
  // signal, so those steps stay actionable links, never marked
  // done on the user's behalf. (The card only renders pre-ticket,
  // so in practice this reads 0 of 3 with three live actions.)
  const gettingStartedSteps = [
    {
      title: 'Browse Events',
      description: 'Find events that interest you',
      to: '/events',
      completed: false,
    },
    {
      title: 'Purchase Your First Ticket',
      description: 'Book your spot at an event',
      to: '/events',
      completed: hasTickets,
    },
    {
      title: 'View Your Tickets',
      description: 'Access your tickets anytime',
      to: '/my-tickets',
      completed: false,
    },
  ];

  return (
    <div className="ud mx-auto w-full min-w-0 max-w-7xl p-3 sm:p-6 md:p-10">
      <DashboardHeader user={user} variant="attendee" isLive={Boolean(preferences.autoRefreshEnabled)} lastUpdatedAt={overviewQuery.dataUpdatedAt || undefined} />

      {isOrganizer ? (
        <div className="dashboard-section">
          <p className="text-sm text-slate-600">
            You also organize events.{' '}
            <Link to="/dashboard/organizer" className="font-semibold text-indigo-600 hover:underline">
              Open the organizer dashboard
            </Link>{' '}
            to manage events and track sales, or{' '}
            <Link to="/organizer/events/create" className="font-semibold text-indigo-600 hover:underline">
              create a new event
            </Link>
            .
          </p>
        </div>
      ) : (
        <section className="dashboard-section" aria-label="Become an organizer">
          <h2 className="text-base font-bold text-slate-900">Sell tickets on EventIQ</h2>
          <p className="mt-1 text-sm text-slate-600">
            Become an organizer to create events and sell tickets. Your
            first event is admin-reviewed, Tier 0 sales are capped at
            ₦500,000, and payouts unlock after phone and bank verification.
          </p>
          <Link
            to="/dashboard/become-organizer"
            className="mt-3 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700"
          >
            Become an organizer
          </Link>
        </section>
      )}

      {overviewQuery.isError && !overview ? (
        <section className="dashboard-section" aria-label="Dashboard">
          <div className="empty-state" role="alert">
            <Icon name="ticket" size={48} className="empty-state-icon" />
            <h2 className="empty-state-title">
              {overviewErrorStatus === 403
                ? 'Access Denied'
                : t('dashboard.loadErrorTitle', { defaultValue: "Couldn't load your dashboard" })}
            </h2>
            <p className="empty-state-text">
              {overviewErrorStatus === 403 ? "You don't have permission to view this dashboard." : pageErrorMessage(overviewQuery.error, 'Something went wrong loading your tickets and upcoming events. Your tickets are safe — try again.')}
            </p>
            <p>
              <Link to="/events" className="btn-ghost">Back to events</Link>
            </p>
            <button
              type="button"
              className="btn-primary"
              onClick={() => overviewQuery.refetch()}
              disabled={overviewQuery.isFetching}
            >
              {overviewQuery.isFetching ? 'Retrying…' : 'Try again'}
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* Upgrade: welcome hero for all users, beside the next-event
              card on desktop, stacked on mobile. */}
          {!overviewQuery.isLoading && (showWelcome || overview?.upcomingEvents?.length > 0) && (
            <div
              data-testid="dashboard-hero"
              className={`mb-6 grid min-w-0 grid-cols-1 gap-4 ${showWelcome && overview?.upcomingEvents?.length > 0 ? 'lg:grid-cols-2' : ''}`}
            >
              {showWelcome && (
                <div className="welcome-banner !mb-0 min-w-0">
                  <div className="welcome-banner-content">
                    <h2 className="welcome-title">
                      {hasTickets
                        ? `Welcome back${user?.name ? `, ${user.name.split(' ')[0]}` : ''}!`
                        : `Welcome to EventIQ${user?.name ? `, ${user.name.split(' ')[0]}` : ''}!`}
                    </h2>
                    <p className="welcome-text">
                      {hasTickets
                        ? 'Your tickets, upcoming events and recent purchases — all in one place.'
                        : 'Start your event journey — your personal dashboard helps you manage tickets, discover events, and stay organized.'}
                    </p>
                    {/* No CTA set here: the header hero already
                        carries Browse Events / My Tickets directly
                        above; duplicating them in the banner was
                        the flagged redundancy. Dismiss (×) remains. */}
                  </div>
                  <button
                    type="button"
                    className="welcome-dismiss"
                    onClick={dismiss('welcome', setWelcomeDismissed)}
                    aria-label="Dismiss welcome banner"
                  >
                    <Icon name="close" size={20} />
                  </button>
                </div>
              )}

              {overview?.upcomingEvents?.length > 0 && (
                <section className="ud-ticket min-w-0" aria-label="Next upcoming event">
                  {nextEvent.image ? (
                    <img src={nextEvent.image} alt="" className="ud-ticket-art" loading="lazy" />
                  ) : (
                    <div aria-hidden="true" className="ud-ticket-art" />
                  )}
                  <div className="ud-ticket-body">
                    {countdown && <span className="ud-countdown">{countdown}</span>}
                    <p className="mt-3 text-sm text-indigo-200">'Next upcoming event'</p>
                    <h3 className="mt-1 break-words text-2xl font-extrabold text-white">{nextEvent.title}</h3>
                    <p className="mt-1 break-words text-sm text-indigo-100">
                      {nextEvent.start_datetime ? formatUserDate(nextEvent.start_datetime, { withTime: true, timeZone: nextEvent.timezone }) : ''}
                      {nextEvent.location ? ` · ${nextEvent.location}` : ''}
                      {nextEvent.ticketCount != null
                        ? ` · ${nextEvent.ticketCount} ticket${nextEvent.ticketCount === 1 ? '' : 's'}`
                        : ''}
                    </p>
                  </div>
                  <div className="ud-ticket-stub">
                    <Link to="/my-tickets" className="ud-ticket-btn">View Tickets</Link>
                  </div>
                </section>
              )}
            </div>
          )}

          <div className="dashboard-controls mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-600">
            <button type="button" className="btn-ghost" onClick={handleRefresh} disabled={overviewQuery.isFetching}>
              {overviewQuery.isFetching && !overviewQuery.isLoading ? 'Refreshing…' : 'Refresh'}
            </button>
            <label className="flex min-h-[44px] items-center gap-2">
              <input
                className="h-5 w-5 shrink-0"
                type="checkbox"
                checked={Boolean(preferences.autoRefreshEnabled)}
                disabled={prefsMutation.isPending}
                onChange={(e) => prefsMutation.mutate(e.target.checked)}
              />
              Auto-refresh every 30 seconds
            </label>
            {prefsError && <span role="alert">{prefsError}</span>}
          </div>

          <div className="ud-stats" aria-busy={overviewQuery.isFetching}>
            <SummaryCards
              totalTickets={overview?.totalTickets ?? 0}
              upcomingTickets={overview?.upcomingTickets ?? 0}
              upcomingEventsCount={overview?.upcomingEventsCount ?? 0}
              totalSpent={overview?.totalSpent ?? 0}
              currency={overview?.currency ?? 'NGN'}
              totalSpentLabel={overview?.totalSpentLabel ?? undefined}
              loading={overviewQuery.isLoading}
            />
          </div>

          <QuickActions actions={quickActions} />

          {/* Upgrade: upcoming + recent activity side by side on
              desktop, stacked on mobile. */}
          <div
            data-testid="dashboard-split"
            className={`grid min-w-0 grid-cols-1 gap-6 ${preferences.showActivityFeed ? 'lg:grid-cols-2' : ''}`}
          >
            <div className="min-w-0">
              <UpcomingEvents
                events={overview?.upcomingEvents ?? []}
                totalCount={overview?.upcomingEventsCount}
                loading={overviewQuery.isLoading}
              />
            </div>
            {preferences.showActivityFeed && (
              <div className="min-w-0">
                <ActivityFeed items={overview?.recentTickets ?? []} totalCount={overview?.totalTickets} loading={overviewQuery.isLoading} />
              </div>
            )}
          </div>
          {preferences.showRecommendations && (
            <RecommendationsCarousel events={overview?.recommendations ?? []} loading={overviewQuery.isLoading} />
          )}

          {showGettingStarted && !hasTickets && !overviewQuery.isLoading && (
            <GettingStarted
              steps={gettingStartedSteps}
              onDismiss={dismiss('getting-started', setGettingStartedDismissed)}
            />
          )}
        </>
      )}
    </div>
  );
};

export default UserDashboardPage;

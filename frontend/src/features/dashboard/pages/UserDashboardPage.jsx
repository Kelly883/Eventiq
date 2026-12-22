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
import '../dashboard.css';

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
  const upcomingEvents = upcomingSource.map((item) => {
    const event = item?.event ?? item ?? {};
    return {
      id: event.id ?? item?.event_id ?? item?.id,
      title: event.title ?? event.name ?? 'Event',
      start_datetime: event.start_datetime ?? event.startDatetime ?? event.starts_at ?? null,
      location: event.venue_name ?? event.venue ?? event.location ?? null,
      ticketCount: item?.ticket_count ?? event.ticket_count ?? null,
      image: event.image ?? event.image_url ?? event.banner_url ?? null,
    };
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
    recommendations: (Array.isArray(data.recommendations) ? data.recommendations : []).map((e) => ({
      id: e.id, title: e.title ?? e.name ?? 'Event',
      startDatetime: e.start_datetime ?? e.starts_at ?? null,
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
  const [showWelcome, setShowWelcome] = useState(true);
  const [showGettingStarted, setShowGettingStarted] = useState(true);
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
      to: '/settings/delivery-preferences',
      icon: 'settings',
      title: 'Delivery Preferences',
      description: 'How tickets and updates are delivered to you',
    },
    {
      to: '/help',
      icon: 'browse',
      title: 'Help',
      description: 'Support, refunds and frequently asked questions',
    },
  ];

  const gettingStartedSteps = [
    {
      title: 'Browse Events',
      description: 'Find events that interest you',
      completed: hasTickets,
    },
    {
      title: 'Purchase Your First Ticket',
      description: 'Book your spot at an event',
      completed: hasTickets,
    },
    {
      title: 'View Your Tickets',
      description: 'Access your tickets anytime',
      completed: hasTickets,
    },
  ];

  return (
    <div className="mx-auto w-full min-w-0 max-w-7xl p-4 sm:p-6 md:p-10">
      <DashboardHeader user={user} variant="attendee" />

      {isOrganizer && (
        <div className="dashboard-section">
          <p className="text-sm text-slate-600">
            You also organize events.{' '}
            <Link to="/dashboard/organizer" className="font-semibold text-indigo-600 hover:underline">
              Open the organizer dashboard
            </Link>{' '}
            to manage events and track sales.
          </p>
        </div>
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
                    <div className="welcome-actions">
                      <Link to="/events" className="btn-primary">
                        <Icon name="browse" size={18} />
                        Explore Events
                      </Link>
                      {hasTickets ? (
                        <Link to="/my-tickets" className="btn-ghost">My Tickets</Link>
                      ) : (
                        <button type="button" className="btn-ghost" onClick={() => setShowWelcome(false)}>
                          Maybe Later
                        </button>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="welcome-dismiss"
                    onClick={() => setShowWelcome(false)}
                    aria-label="Dismiss welcome banner"
                  >
                    <Icon name="close" size={20} />
                  </button>
                </div>
              )}

              {overview?.upcomingEvents?.length > 0 && (
                <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" aria-label="Next upcoming event">
                  {overview.upcomingEvents[0].image ? (
                    <img
                      src={overview.upcomingEvents[0].image}
                      alt=""
                      className="h-36 w-full object-cover sm:h-44"
                      loading="lazy"
                    />
                  ) : (
                    <div aria-hidden="true" className="h-24 w-full bg-gradient-to-r from-indigo-600 to-rose-500 sm:h-28" />
                  )}
                  <div className="p-4 sm:p-5">
                    <p className="text-xs font-bold uppercase tracking-wider text-indigo-600">Next upcoming event</p>
                    <h3 className="mt-1 break-words text-lg font-bold text-slate-900">{overview.upcomingEvents[0].title}</h3>
                    <p className="mt-1 break-words text-sm text-slate-500">
                      {overview.upcomingEvents[0].start_datetime
                        ? new Date(overview.upcomingEvents[0].start_datetime).toLocaleString()
                        : ''}
                      {overview.upcomingEvents[0].location ? ` · ${overview.upcomingEvents[0].location}` : ''}
                      {overview.upcomingEvents[0].ticketCount != null
                        ? ` · ${overview.upcomingEvents[0].ticketCount} ticket${overview.upcomingEvents[0].ticketCount === 1 ? '' : 's'}`
                        : ''}
                    </p>
                    <Link to="/my-tickets" className="btn-primary mt-4">View Tickets</Link>
                  </div>
                </section>
              )}
            </div>
          )}

          <div className="dashboard-controls" style={{ display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn-ghost" onClick={handleRefresh} disabled={overviewQuery.isFetching}>
              {overviewQuery.isFetching && !overviewQuery.isLoading ? 'Refreshing…' : 'Refresh'}
            </button>
            <label style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={Boolean(preferences.autoRefreshEnabled)}
                disabled={prefsMutation.isPending}
                onChange={(e) => prefsMutation.mutate(e.target.checked)}
              />
              Auto-refresh every 30 seconds
            </label>
            {prefsError && <span role="alert">{prefsError}</span>}
          </div>

          <SummaryCards
            totalTickets={overview?.totalTickets ?? 0}
            upcomingTickets={overview?.upcomingTickets ?? 0}
            upcomingEventsCount={overview?.upcomingEventsCount ?? 0}
            totalSpent={overview?.totalSpent ?? 0}
            currency={overview?.currency ?? 'NGN'}
            loading={overviewQuery.isLoading}
          />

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
                loading={overviewQuery.isLoading}
              />
            </div>
            {preferences.showActivityFeed && (
              <div className="min-w-0">
                <ActivityFeed items={overview?.recentTickets ?? []} loading={overviewQuery.isLoading} />
              </div>
            )}
          </div>
          {preferences.showRecommendations && (
            <RecommendationsCarousel events={overview?.recommendations ?? []} loading={overviewQuery.isLoading} />
          )}

          {showGettingStarted && !hasTickets && !overviewQuery.isLoading && (
            <GettingStarted
              steps={gettingStartedSteps}
              onDismiss={() => setShowGettingStarted(false)}
            />
          )}
        </>
      )}
    </div>
  );
};

export default UserDashboardPage;

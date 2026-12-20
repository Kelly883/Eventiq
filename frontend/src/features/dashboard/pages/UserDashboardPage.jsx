import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuthContext } from '../../auth/context/AuthContext';
import { getUserRoles } from '../../../lib/authRoles';
import { api } from '../../../lib/api';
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

  const overviewQuery = useQuery({
    queryKey: ['users', 'me', 'dashboard-overview'],
    queryFn: async () => {
      const response = await api.get('/users/me/dashboard-overview');
      return normalizeOverview(response.data);
    },
    staleTime: 60 * 1000,
  });

  const overview = overviewQuery.data;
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
      to: '/settings',
      icon: 'settings',
      title: t('settings.title', { defaultValue: 'Settings' }),
      description: 'Manage your account and preferences',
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
    <>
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

      {overviewQuery.isError ? (
        <section className="dashboard-section" aria-label="Dashboard">
          <div className="empty-state" role="alert">
            <Icon name="ticket" size={48} className="empty-state-icon" />
            <h2 className="empty-state-title">
              {t('dashboard.loadErrorTitle', { defaultValue: "Couldn't load your dashboard" })}
            </h2>
            <p className="empty-state-text">
              {overviewQuery.error?.response?.data?.message ||
                'Something went wrong loading your tickets and upcoming events. Your tickets are safe — try again.'}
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
          {showWelcome && !overviewQuery.isLoading && !hasTickets && (
            <div className="welcome-banner">
              <div className="welcome-banner-content">
                <h2 className="welcome-title">
                  Welcome to EventIQ{user?.name ? `, ${user.name.split(' ')[0]}` : ''}!
                </h2>
                <p className="welcome-text">
                  Your personal dashboard is here to help you manage tickets, discover events, and stay organized.
                </p>
                <div className="welcome-actions">
                  <Link to="/events" className="btn-primary">
                    <Icon name="browse" size={18} />
                    Explore Events
                  </Link>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => setShowWelcome(false)}
                  >
                    Maybe Later
                  </button>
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

          <SummaryCards
            totalTickets={overview?.totalTickets ?? 0}
            upcomingEventsCount={overview?.upcomingEventsCount ?? 0}
            pastEventsCount={overview?.pastEventsCount ?? 0}
            totalSpent={overview?.totalSpent ?? 0}
            currency={overview?.currency ?? 'NGN'}
            loading={overviewQuery.isLoading}
          />

          <QuickActions actions={quickActions} />

          <UpcomingEvents
            events={overview?.upcomingEvents ?? []}
            loading={overviewQuery.isLoading}
          />

          <ActivityFeed items={overview?.recentTickets ?? []} loading={overviewQuery.isLoading} />
          <RecommendationsCarousel events={overview?.recommendations ?? []} loading={overviewQuery.isLoading} />

          {showGettingStarted && !hasTickets && !overviewQuery.isLoading && (
            <GettingStarted
              steps={gettingStartedSteps}
              onDismiss={() => setShowGettingStarted(false)}
            />
          )}
        </>
      )}
    </>
  );
};

export default UserDashboardPage;

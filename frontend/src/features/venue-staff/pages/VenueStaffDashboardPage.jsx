import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Skeleton from '../../../components/Skeleton';
import EmptyState from '../../../components/EmptyState';
import { useVenueStaffDashboard } from '../hooks/useVenueStaffDashboard';
import VenueEventCard from '../components/VenueEventCard';
import VenueDeskHeader from '../../check-in/components/VenueDeskHeader';

/**
 * Venue door-staff dashboard: scoped events and summary counts from
 * GET /venue/events (own + assigned, private/draft included).
 */
const VenueStaffDashboardPage = () => {
  const navigate = useNavigate();
  const { events, summary, loading, error, refetch } = useVenueStaffDashboard();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
        <div className="mx-auto max-w-7xl">
        <VenueDeskHeader />
          <Skeleton lines={6} />
        </div>
      </div>
    );
  }

  const cards = [
    { label: 'Total events', value: summary?.total_events ?? events.length },
    { label: 'Upcoming events', value: summary?.upcoming_events ?? 0 },
    { label: 'Events today', value: summary?.today_events ?? 0 },
    { label: 'Checked In', value: summary?.total_checked_in ?? 0 },
    { label: 'Expected', value: summary?.total_expected ?? 0 },
  ];

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <VenueDeskHeader />
        <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
              Venue staff dashboard
            </h1>
            <p className="mt-2 text-slate-600">
              Door check-in for events you own or are assigned to.
            </p>
          </div>
          <Link
            to="/venue/events"
            className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            All check-in events
          </Link>
        </div>

        {error ? (
          <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
            {error}{' '}
            <button type="button" className="inline-flex min-h-[44px] items-center font-semibold underline" onClick={refetch}>
              Try again
            </button>
          </div>
        ) : (
          <>
            <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {cards.map((card) => (
                <div
                  key={card.label}
                  className="min-w-0 rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
                >
                  <p className="text-sm font-medium text-slate-600">{card.label}</p>
                  <p className="mt-2 break-words text-3xl font-bold text-slate-900">{card.value}</p>
                </div>
              ))}
            </div>

            {events.length === 0 ? (
              <EmptyState
                title="No events assigned"
                description="You have no events to check in yet. An organizer can assign you as door staff by your account email."
                actionLabel="View my tickets"
                onAction={() => navigate('/my-tickets')}
              />
            ) : (
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {events.map((event) => (
                  <VenueEventCard key={event.id} event={event} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default VenueStaffDashboardPage;

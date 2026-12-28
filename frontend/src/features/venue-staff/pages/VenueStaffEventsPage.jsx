import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Skeleton from '../../../components/Skeleton';
import EmptyState from '../../../components/EmptyState';
import { useVenueStaffDashboard } from '../hooks/useVenueStaffDashboard';
import VenueEventCard from '../components/VenueEventCard';
import VenueDeskHeader from '../../check-in/components/VenueDeskHeader';

/**
 * Scoped check-in event list from GET /venue/events — assigned events
 * are shown with their status and visibility, private/draft included.
 */
const VenueStaffEventsPage = () => {
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const { events, lastPage, loading, error, refetch } = useVenueStaffDashboard({ page });

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
        <div className="mx-auto max-w-7xl">
        <VenueDeskHeader />
          <Skeleton lines={5} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <VenueDeskHeader />
        <div className="mb-8">
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
            Event check-in
          </h1>
          <p className="mt-2 text-slate-600">
            Select an event to start scanning tickets and attendee check-ins.
          </p>
        </div>

        {error ? (
          <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
            {error}{' '}
            <button type="button" className="inline-flex min-h-[44px] items-center font-semibold underline" onClick={refetch}>
              Try again
            </button>
          </div>
        ) : events.length === 0 ? (
          <EmptyState
            title="No events available"
            description="There are currently no events available for check-in. An organizer can assign you as door staff by your account email."
            actionLabel="View my tickets"
            onAction={() => navigate('/my-tickets')}
          />
        ) : (
          <>
            <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {events.map((event) => (
                <VenueEventCard key={event.id} event={event} />
              ))}
            </div>
            {lastPage > 1 && (
              <nav className="mt-6 flex flex-wrap items-center justify-between gap-2" aria-label="Venue events pages">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Previous
                </button>
                <span className="text-sm text-slate-500">
                  Page {page} of {lastPage}
                </span>
                <button
                  type="button"
                  disabled={page >= lastPage}
                  onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
                  className="min-h-[44px] rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Next
                </button>
              </nav>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default VenueStaffEventsPage;

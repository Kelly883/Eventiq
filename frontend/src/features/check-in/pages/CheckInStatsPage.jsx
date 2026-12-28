import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import EventSelector from '../../analytics/components/EventSelector';
import { useAuthContext } from '../../auth/context/AuthContext';
import Skeleton from '../../../components/Skeleton';
import { CheckInNavigation, VenueDeskHeader, EventContextBanner } from '../components';
import { useVenueEvent } from '../hooks/useVenueEvent';
import { useCheckInStats } from '../hooks/useCheckInStats';

const CheckInStatsPage = () => {
  const { user } = useAuthContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const eventId = searchParams.get('eventId');
  const venue = useVenueEvent(eventId);
  // Step 233: delta-polling stats state (since=lastUpdateAt).
  const { stats, loading, error } = useCheckInStats(eventId, {
    enabled: Boolean(user) && !venue.notFound,
  });

  const handleEventChange = (newEventId) => {
    if (newEventId) {
      setSearchParams({ eventId: newEventId });
    } else {
      setSearchParams({});
    }
  };

  /*
   * The page shell (back link, event context, heading, tab navigation)
   * renders unconditionally — only the content area swaps between the
   * skeleton, error and data states. Navigation that blinks out during a
   * fetch reads as a bug to staff standing at a gate.
   */
  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-4xl space-y-6">
        <VenueDeskHeader eventId={eventId} />
        <div className="flex flex-col sm:flex-row sm:items-center gap-4 mb-6">
          <Link
            to={eventId ? `/check-in?eventId=${eventId}` : '/check-in'}
            className="inline-flex min-h-[44px] items-center text-slate-500 hover:text-slate-700 text-sm font-medium shrink-0"
          >
            ← Back to check-in
          </Link>
          <div className="w-full min-w-0 max-w-xs flex-1">
            <EventSelector
              compact
              onSelect={handleEventChange}
              selectedEventId={eventId}
            />
          </div>
        </div>
        <EventContextBanner
          eventId={eventId}
          venue={venue}
          actionLabel="Showing stats for"
          noEventLabel="showing stats across all your events."
        />

        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Check-in statistics</h1>
          <p className="text-sm text-slate-500 mt-1">
            Real-time check-in metrics for your event.
          </p>
        </div>
        <CheckInNavigation eventId={eventId} />

        {!venue.notFound && loading && (
          <div className="space-y-6" role="status" aria-label="Loading statistics">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
              <Skeleton variant="card" className="h-24" />
              <Skeleton variant="card" className="h-24" />
              <Skeleton variant="card" className="h-24" />
            </div>
            <Skeleton variant="card" className="h-32" />
          </div>
        )}

        {!venue.notFound && !loading && error && (
          <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
            {error}
          </div>
        )}

        {!venue.notFound && !loading && !error && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-5">
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block">
                  Total Tickets
                </span>
                <span className="text-3xl font-black block mt-1">{stats?.total ?? 0}</span>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block">
                  Checked In
                </span>
                <span className="text-3xl font-black block mt-1 text-green-600">{stats?.checked_in ?? 0}</span>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block">
                  Remaining
                </span>
                <span className="text-3xl font-black block mt-1 text-amber-600">
                  {stats?.totalRemaining ?? (stats?.total ? stats.total - (stats?.checked_in ?? 0) : 0)}
                </span>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block">
                  Void
                </span>
                <span className="text-3xl font-black block mt-1 text-rose-600">{stats?.totalVoid ?? stats?.void ?? 0}</span>
              </div>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
              <h2 className="font-bold text-slate-800 text-sm mb-4">Check-in rate</h2>
              <div role="progressbar" aria-label="Check-in rate" aria-valuemin={0} aria-valuemax={100} aria-valuenow={stats?.total ? Math.round(((stats?.checked_in ?? 0) / stats.total) * 100) : 0} className="w-full bg-slate-100 rounded-full h-4 overflow-hidden">
                <div
                  className="bg-indigo-600 h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${stats?.total ? ((stats?.checked_in ?? 0) / stats.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <p className="text-sm text-slate-500 mt-2">
                {stats?.total ? Math.round(((stats?.checked_in ?? 0) / stats.total) * 100) : 0}% of attendees checked in
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default CheckInStatsPage;

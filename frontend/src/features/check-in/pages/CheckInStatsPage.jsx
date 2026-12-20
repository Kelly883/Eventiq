import React, { useState, useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import EventSelector from '../../analytics/components/EventSelector';
import { useAuthContext } from '../../auth/context/AuthContext';
import { api } from '../../../lib/api';
import Skeleton from '../../../components/Skeleton';
import { CheckInNavigation, VenueDeskHeader, EventContextBanner } from '../components';
import { useVenueEvent } from '../hooks/useVenueEvent';

const CheckInStatsPage = () => {
  const { user } = useAuthContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const eventId = searchParams.get('eventId');
  const venue = useVenueEvent(eventId);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const isAuthed = Boolean(user);
  const requestSeq = useRef(0);
  const hasStatsRef = useRef(false);
  useEffect(() => {
    if (!isAuthed || venue.notFound) return undefined;
    // PRD 233: 5s auto-refresh, silent after first load (no skeleton
    // flicker), race-guarded, last good stats kept on poll failure;
    // 429 gets a friendly back-off message. 401 is handled globally
    // by the api interceptor (session-expired redirect).
    const fetchStats = async (silent = false) => {
      const seq = ++requestSeq.current;
      if (!silent) setLoading(true);
      try {
        const response = await api.get(`/venue/check-ins/stats`, {
          params: { event_id: eventId },
        });
        if (requestSeq.current !== seq) return;
        setStats(response.data?.data || response.data);
        hasStatsRef.current = true;
        setError('');
      } catch (err) {
        if (requestSeq.current !== seq) return;
        if (!hasStatsRef.current || !silent) {
          setError(err?.response?.status === 429
            ? 'Too many requests — stats will refresh automatically in a few seconds.'
            : err?.response?.data?.message || 'Failed to load statistics.');
        }
      } finally {
        if (requestSeq.current === seq && !silent) setLoading(false);
      }
    };
    hasStatsRef.current = false;
    fetchStats();
    const timer = setInterval(() => fetchStats(true), 5000);
    return () => { clearInterval(timer); requestSeq.current += 1; };
  }, [isAuthed, eventId, venue.notFound]); // stable deps: user object identity must not restart polling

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
    <div className="min-h-screen bg-slate-50 p-6 md:p-10">
      <div className="mx-auto max-w-4xl space-y-6">
        <VenueDeskHeader eventId={eventId} />
        <div className="flex flex-col sm:flex-row sm:items-center gap-4 mb-6">
          <Link
            to={eventId ? `/check-in?eventId=${eventId}` : '/check-in'}
            className="text-slate-500 hover:text-slate-700 text-sm font-medium shrink-0"
          >
            ← Back to Check-In
          </Link>
          <div className="flex-1 max-w-xs">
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
          <h1 className="text-2xl font-extrabold text-slate-900">Check-In Statistics</h1>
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
          <div className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
            {error}
          </div>
        )}

        {!venue.notFound && !loading && !error && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-5">
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider block">
                  Total Tickets
                </span>
                <span className="text-3xl font-black block mt-1">{stats?.total ?? 0}</span>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider block">
                  Checked In
                </span>
                <span className="text-3xl font-black block mt-1 text-green-600">{stats?.checked_in ?? 0}</span>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider block">
                  Remaining
                </span>
                <span className="text-3xl font-black block mt-1 text-amber-600">
                  {stats?.totalRemaining ?? (stats?.total ? stats.total - (stats?.checked_in ?? 0) : 0)}
                </span>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider block">
                  Void
                </span>
                <span className="text-3xl font-black block mt-1 text-rose-600">{stats?.totalVoid ?? stats?.void ?? 0}</span>
              </div>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
              <h2 className="font-bold text-slate-800 text-sm mb-4">Check-In Rate</h2>
              <div className="w-full bg-slate-100 rounded-full h-4 overflow-hidden">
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

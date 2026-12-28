import React, { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import EventSelector from '../../analytics/components/EventSelector';
import { useAuthContext } from '../../auth/context/AuthContext';
import { api } from '../../../lib/api';
import Skeleton from '../../../components/Skeleton';
import EmptyState from '../../../components/EmptyState';
import { CheckInNavigation, VenueDeskHeader, EventContextBanner } from '../components';
import { useVenueEvent } from '../hooks/useVenueEvent';

const CheckInHistoryPage = () => {
  const { user } = useAuthContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const eventId = searchParams.get('eventId');
  const venue = useVenueEvent(eventId);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user || venue.notFound) return;

    const fetchHistory = async () => {
      setLoading(true);
      try {
        const response = await api.get(`/venue/check-ins/history`, {
          params: { event_id: eventId },
        });
        setHistory(response.data?.data || []);
        setError('');
      } catch (err) {
        setError(err?.response?.data?.message || 'Failed to load history.');
      } finally {
        setLoading(false);
      }
    };

    fetchHistory();
  }, [user, eventId, venue.notFound]);

  /*
   * Same shell-first layout as the statistics page: back link, event
   * context and tab navigation stay mounted while data loads, so the
   * check-in navigation never blinks out mid-session.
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
              selectedEventId={eventId}
              onSelect={(id) => {
                if (id) setSearchParams({ eventId: id });
                else setSearchParams({});
              }}
            />
          </div>
        </div>
        <EventContextBanner
          eventId={eventId}
          venue={venue}
          actionLabel="Showing history for"
          noEventLabel="showing history across all your events."
        />

        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Check-in history</h1>
          <p className="text-sm text-slate-500 mt-1">
            Audit log of all check-in actions for compliance.
          </p>
        </div>
        <CheckInNavigation eventId={eventId} />

        {!venue.notFound && loading && (
          <div className="space-y-3" role="status" aria-label="Loading history">
            <Skeleton variant="card" className="h-16" />
            <Skeleton variant="card" className="h-16" />
            <Skeleton variant="card" className="h-16" />
          </div>
        )}

        {!venue.notFound && !loading && error && (
          <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
            {error}
          </div>
        )}

        {!venue.notFound && !loading && !error && history.length === 0 && (
          <EmptyState
            icon={<svg aria-hidden="true" className="h-8 w-8 text-indigo-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4a3 3 0 0 1 6 0M9 11h6M9 15h4" /></svg>}
            title="No check-in history"
            description="Check-in actions will appear here as they occur."
          />
        )}

        {!venue.notFound && !loading && !error && history.length > 0 && (
          <div className="space-y-3">
            {history.map((item) => (
              <div key={item.id} className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 break-words">
                    <p className="font-semibold text-slate-900">
                      {item.ticket_code || item.attendee_name || 'Unknown'}
                    </p>
                    <p className="text-sm text-slate-500">
                      By {item.staff_name || 'Staff'} • {new Date(item.created_at).toLocaleString()}
                    </p>
                  </div>
                  <span className={`px-3 py-1 rounded-full text-xs font-medium ${
                    item.action === 'check_in' ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-800'
                  }`}>
                    {item.action === 'check_in' ? 'Check In' : item.action}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default CheckInHistoryPage;

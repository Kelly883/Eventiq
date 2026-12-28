import React, { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import EventSelector from '../../analytics/components/EventSelector';
import { useAuthContext } from '../../auth/context/AuthContext';
import { api } from '../../../lib/api';
import Skeleton from '../../../components/Skeleton';
import { CheckInNavigation, VenueDeskHeader, EventContextBanner } from '../components';
import { useVenueEvent } from '../hooks/useVenueEvent';

const CheckInExportPage = () => {
  const { user } = useAuthContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const eventId = searchParams.get('eventId');
  const venue = useVenueEvent(eventId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Exporting with no event dumps every event's records — that needs
  // an explicit confirmation, never a single stray click.
  const [pendingFormat, setPendingFormat] = useState(null);

  const requestExport = (format) => {
    if (venue.notFound) return;
    if (!eventId) {
      setPendingFormat(format);
      return;
    }
    handleExport(format);
  };

  const handleExport = async (format) => {
    setPendingFormat(null);
    setLoading(true);
    setError('');
    try {
      const response = await api.get(`/venue/check-ins/export`, {
        params: { event_id: eventId, format },
        responseType: 'blob',
      });

      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `check-in-export-${eventId || 'all'}.${format}`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(err?.response?.data?.message || 'Export failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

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
          actionLabel="Exporting data for"
          noEventLabel="select an event above, or confirm below to export all your check-in records across events."
        />

        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Export check-in data</h1>
          <p className="text-sm text-slate-500 mt-1">
            Download check-in records for compliance and reporting.
          </p>
        </div>
        <CheckInNavigation eventId={eventId} />

        {error && (
          <div role="alert" className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
            {error}
          </div>
        )}

        {pendingFormat && !eventId && (
          <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-900" role="alertdialog" aria-label="Confirm export of all events">
            <p className="font-semibold">Export check-ins for ALL your events?</p>
            <p className="mt-1">
              No event is selected, so this {pendingFormat.toUpperCase()} file will contain
              check-in records across every event you can access. Select an event above if
              you only want one event.
            </p>
            <div className="mt-3 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => handleExport(pendingFormat)}
                disabled={loading}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-amber-600 text-white text-sm font-semibold hover:bg-amber-700 disabled:opacity-50"
              >
                Yes, export all events
              </button>
              <button
                type="button"
                onClick={() => setPendingFormat(null)}
                className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <button
            onClick={() => requestExport('csv')}
            disabled={loading || venue.notFound}
            className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm hover:border-indigo-300 sm:p-6 hover:shadow-md transition-all text-left disabled:opacity-50"
          >
            <svg aria-hidden="true" className="mb-3 h-8 w-8 text-indigo-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 2.5h8L19 7v14.5H6v-19Z" /><path d="M14 2.5V7h5M9 13h6M9 17h6" /></svg>
            <h3 className="font-bold text-slate-900">Export as CSV</h3>
            <p className="text-sm text-slate-500 mt-1">
              Spreadsheet format compatible with Excel and Google Sheets.
            </p>
            <p className="text-sm text-indigo-600 mt-1">Best for: Excel, Google Sheets, data analysis</p>
          </button>
          <button
            onClick={() => requestExport('json')}
            disabled={loading || venue.notFound}
            className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm hover:border-indigo-300 sm:p-6 hover:shadow-md transition-all text-left disabled:opacity-50"
          >
            <svg aria-hidden="true" className="mb-3 h-8 w-8 text-indigo-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4a3 3 0 0 1 6 0M9 11h6M9 15h4" /></svg>
            <h3 className="font-bold text-slate-900">Export as JSON</h3>
            <p className="text-sm text-slate-500 mt-1">
              Machine-readable format for integrations and analysis.
            </p>
            <p className="text-sm text-indigo-600 mt-1">Best for: APIs, databases, automated processing</p>
          </button>
        </div>
      </div>
    </div>
  );
};

export default CheckInExportPage;

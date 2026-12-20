import React, { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AnalyticsEmpty,
  AnalyticsError,
  AnalyticsLoading,
  AnalyticsRangeControls,
  CurrencyTotalsCards,
} from '../components/AnalyticsShared';
import { useAnalyticsRangeParams } from '../hooks/useAnalyticsRangeParams';
import { useEventComparison, useOrganizerEventOptions } from '../hooks/useEventComparison';
import { parseEventIds } from '../utils/analyticsParams';
import { track } from '../../../lib/analytics';

/**
 * Cross-event comparison for the organizer's own events. Selected events
 * and the date range both live in the URL (?event_ids=1,2&startDate=…),
 * so a comparison link is shareable and reload-safe.
 */
const AnalyticsComparisonPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const { params, invalid, setRange } = useAnalyticsRangeParams();
  const { ids: selectedIds, invalid: invalidIds } = parseEventIds(searchParams.get('event_ids'));

  useEffect(() => {
    track('Analytics Comparison Viewed', {});
  }, []);

  const handleRangeChange = (patch: Partial<typeof params>) => {
    track('Analytics Filtered', { ...params, ...patch });
    setRange(patch);
  };

  const options = useOrganizerEventOptions();
  const comparison = useEventComparison(selectedIds, params);

  const toggleEvent = (eventId: number, checked: boolean) => {
    const nextIds = checked
      ? [...selectedIds, eventId]
      : selectedIds.filter((id) => id !== eventId);
    const next = new URLSearchParams(searchParams);
    if (nextIds.length > 0) next.set('event_ids', nextIds.join(','));
    else next.delete('event_ids');
    setSearchParams(next, { replace: true });
  };

  const notices = [
    ...invalid,
    ...(invalidIds ? ['event_ids contained values that are not event IDs'] : []),
  ];

  return (
    <div className="min-h-screen bg-slate-50 p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <Link to="/dashboard/organizer" className="text-sm font-semibold text-indigo-600 hover:text-indigo-800">
          ← Back to dashboard
        </Link>
        <div className="mb-6 mt-4">
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Compare Events</h1>
          <p className="mt-2 text-sm text-slate-500">
            Sales totals for your events from {params.startDate} to {params.endDate}, grouped by
            currency. Select at least two events to compare them side by side.
          </p>
        </div>

        <AnalyticsRangeControls params={params} invalid={notices} onChange={handleRangeChange} />

        <section className="mb-8 rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
          <h2 className="mb-3 text-sm font-bold uppercase tracking-wider text-slate-500">
            Your events
          </h2>
          {options.isLoading ? (
            <p className="text-sm text-slate-500" role="status">Loading your events…</p>
          ) : options.isError ? (
            <p className="text-sm text-rose-600">
              Failed to load events.{' '}
              <button type="button" onClick={() => options.refetch()} className="font-semibold underline">
                Retry
              </button>
            </p>
          ) : (options.data ?? []).length === 0 ? (
            <p className="text-sm text-slate-500">
              No events found. You have no events yet.{' '}
              <Link to="/organizer/events/create" className="font-semibold text-indigo-600 hover:text-indigo-800">
                Create an event
              </Link>{' '}
              to start comparing sales.
            </p>
          ) : (
            <>
            {(options.data ?? []).length === 1 && (
              <p className="mb-3 text-sm text-slate-500">
                Create more events to compare performance.
              </p>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {(options.data ?? []).map((event) => (
                <label
                  key={event.id}
                  className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(event.id)}
                    onChange={(e) => toggleEvent(event.id, e.target.checked)}
                  />
                  <span className="font-medium">{event.title}</span>
                </label>
              ))}
            </div>
            </>
          )}
        </section>

        {selectedIds.length === 0 ? (
          <AnalyticsEmpty message="Select events above to compare their sales." />
        ) : comparison.isLoading && !comparison.data ? (
          <AnalyticsLoading />
        ) : comparison.isError && !comparison.data ? (
          <AnalyticsError error={comparison.error} onRetry={() => comparison.refetch()} message="Failed to load comparison" />
        ) : comparison.data ? (
          comparison.data.events.length === 0 ? (
            <AnalyticsEmpty message="No comparison data returned for the selected events." />
          ) : (
            <div className="space-y-8">
              {comparison.data.events.map((event) => (
                <section key={String(event.event_id)} aria-label={`Totals for ${event.title}`}>
                  <h2 className="mb-3 text-lg font-bold text-slate-800">{event.title}</h2>
                  <CurrencyTotalsCards totals={event.totals_by_currency} />
                </section>
              ))}
            </div>
          )
        ) : null}
      </div>
    </div>
  );
};

export default AnalyticsComparisonPage;

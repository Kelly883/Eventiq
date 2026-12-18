import React from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AnalyticsEmpty,
  AnalyticsError,
  AnalyticsLoading,
  AnalyticsRangeControls,
  CurrencyTotalsCards,
  ExportCsvButton,
  TiersSection,
  TimelineSection,
  analyticsButtonClass,
} from '../components/AnalyticsShared';
import { useAnalyticsRangeParams } from '../hooks/useAnalyticsRangeParams';
import { useAnalyticsSummary } from '../hooks/useAnalyticsSummary';
import { analyticsSearch } from '../utils/analyticsParams';

/**
 * Canonical per-event analytics dashboard:
 * /organizer/events/:eventId/analytics (the standalone /analytics/:eventId
 * route redirects here). All figures come from the summary endpoint and
 * are grouped per currency.
 */
const SalesAnalyticsDashboardPage = () => {
  const { eventId } = useParams();
  const { params, invalid, search, setRange } = useAnalyticsRangeParams();
  const { data, isLoading, isError, error, refetch } = useAnalyticsSummary(eventId, params);

  const hasSales = (data?.totals_by_currency ?? []).some(
    (total) => total.orders > 0 || total.tickets_sold > 0,
  );

  return (
    <div className="min-h-screen bg-slate-50 p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
              {data?.event.title ? `${data.event.title} — Analytics` : 'Analytics Dashboard'}
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              Ticket sales for {params.startDate} to {params.endDate}, grouped by currency.
            </p>
          </div>
          {eventId && (
            <div className="flex flex-wrap items-start gap-3">
              <Link
                to={`/organizer/events/${eventId}/analytics/detailed${search}`}
                className={analyticsButtonClass}
              >
                View detailed analytics
              </Link>
              <Link
                to={`/organizer/analytics/compare${analyticsSearch(params, { event_ids: eventId })}`}
                className={analyticsButtonClass}
              >
                Compare events
              </Link>
              <ExportCsvButton eventId={eventId} params={params} />
            </div>
          )}
        </div>

        <AnalyticsRangeControls params={params} invalid={invalid} onChange={setRange} />

        {!eventId ? (
          <AnalyticsEmpty message="Choose an event from your events list to view its analytics." />
        ) : isLoading ? (
          <AnalyticsLoading />
        ) : isError ? (
          <AnalyticsError error={error} onRetry={() => refetch()} />
        ) : data ? (
          <>
            {!hasSales && (
              <div className="mb-6">
                <AnalyticsEmpty message="No sales yet in this date range." />
              </div>
            )}
            {data.totals_by_currency.length > 0 && (
              <CurrencyTotalsCards totals={data.totals_by_currency} />
            )}
            <TimelineSection timeline={data.timeline} />
            <TiersSection tiers={data.tiers} />
          </>
        ) : null}
      </div>
    </div>
  );
};

export default SalesAnalyticsDashboardPage;

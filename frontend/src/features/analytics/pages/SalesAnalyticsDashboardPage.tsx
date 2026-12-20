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
import { RevenueBreakdownChart, SalesVelocityChart } from '../components/AnalyticsCharts';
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
              <button type="button" onClick={() => refetch()} className={analyticsButtonClass}>
                Refresh
              </button>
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
            <p className="mb-4 flex items-center gap-2 text-xs text-slate-500" role="status">
              <span className="inline-block h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
              Live — refreshes every 30 seconds
              {data.lastUpdatedAt
                ? ` · last updated ${new Date(data.lastUpdatedAt).toLocaleTimeString()}`
                : ''}
              {' · '}Conversion rate unavailable: page views are not tracked.
            </p>
            {data.totals_by_currency.length > 0 && (
              <CurrencyTotalsCards
                totals={data.totals_by_currency}
                trends={data.trends_by_currency}
              />
            )}
            <TimelineSection timeline={data.timeline} />
            {[...new Set(data.timeline.map((row) => row.currency))].map((currency) => (
              <div key={currency} className="mt-8">
                <SalesVelocityChart
                  granularity={params.interval}
                  dataPoints={data.timeline
                    .filter((row) => row.currency === currency)
                    .map((row) => ({ bucket: `${row.bucket} (${currency})`, tickets_sold: row.net_tickets }))}
                />
              </div>
            ))}
            {data.tiers.length > 0 && (
              <div className="mt-8">
                <RevenueBreakdownChart tierData={data.tiers} />
              </div>
            )}
            <TiersSection tiers={data.tiers} />
          </>
        ) : null}
      </div>
    </div>
  );
};

export default SalesAnalyticsDashboardPage;

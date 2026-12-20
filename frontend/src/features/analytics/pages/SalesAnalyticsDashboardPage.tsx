import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AnalyticsEmpty,
  AnalyticsError,
  AnalyticsLoading,
  AnalyticsRangeControls,
  CurrencyTotalsCards,
  ExportReportButton,
  TiersSection,
  TimelineSection,
  analyticsButtonClass,
} from '../components/AnalyticsShared';
import { RevenueBreakdownChart, SalesVelocityChart } from '../components/AnalyticsCharts';
import { useAnalyticsRangeParams } from '../hooks/useAnalyticsRangeParams';
import { useAnalyticsSummary } from '../hooks/useAnalyticsSummary';
import { analyticsSearch } from '../utils/analyticsParams';
import { track } from '../../../lib/analytics';
import { showToast } from '../../../lib/api';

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
  const navigate = useNavigate();
  const [refreshCoolingDown, setRefreshCoolingDown] = useState(false);
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // PRD 309: an expired session toasts, then returns to login after 2s
  // (long enough to read the toast).
  useEffect(() => {
    const status = (error as { response?: { status?: number } } | null)?.response?.status;
    if (!isError || status !== 401) return;
    showToast?.('Session expired', 'Please log in again.', 'error');
    const timer = setTimeout(() => navigate('/login'), 2000);
    return () => clearTimeout(timer);
  }, [isError, error, navigate]);

  useEffect(() => () => {
    if (cooldownTimer.current) clearTimeout(cooldownTimer.current);
  }, []);

  // PRD 309: a failed refresh keeps the metrics on screen (React Query
  // retains data) and toasts; 429 also disables Refresh briefly.
  const handleRefresh = async () => {
    const result = await refetch();
    if (!result.isError) return;
    const status = (result.error as { response?: { status?: number } } | null)?.response?.status;
    if (status === 429) {
      showToast?.('Too many requests, please wait a moment', 'Refresh is paused briefly.', 'error');
      setRefreshCoolingDown(true);
      if (cooldownTimer.current) clearTimeout(cooldownTimer.current);
      cooldownTimer.current = setTimeout(() => setRefreshCoolingDown(false), 30000);
    } else if (status !== 401) {
      showToast?.('Data refresh failed', 'Showing the last loaded analytics.', 'error');
    }
  };

  useEffect(() => {
    track('Analytics Dashboard Viewed', { event_id: eventId });
  }, [eventId]);

  const handleRangeChange = (patch: Partial<typeof params>) => {
    track('Analytics Filtered', { event_id: eventId, ...params, ...patch });
    setRange(patch);
  };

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
              <button type="button" onClick={handleRefresh} disabled={refreshCoolingDown} className={analyticsButtonClass}>
                Refresh
              </button>
              <ExportReportButton eventId={eventId} params={params} />
            </div>
          )}
        </div>

        <AnalyticsRangeControls params={params} invalid={invalid} onChange={handleRangeChange} />

        {!eventId ? (
          <AnalyticsEmpty message="Choose an event from your events list to view its analytics." />
        ) : isLoading && !data ? (
          <AnalyticsLoading />
        ) : isError && !data ? (
          <AnalyticsError error={error} onRetry={() => refetch()} />
        ) : data ? (
          params.startDate > new Date().toISOString().slice(0, 10) ? (
            <AnalyticsEmpty message="No data available for future dates." />
          ) : (
          <>
            {!hasSales && (
              <div className="mb-6">
                <AnalyticsEmpty message="No sales yet in this date range." />
              </div>
            )}
            <p className="mb-4 flex items-center gap-2 text-xs text-slate-500" role="status">
              <span
                key={data.lastUpdatedAt ?? 'live'}
                className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-500"
                aria-hidden="true"
              />
              <span className="font-semibold text-emerald-600">Live</span>
              — refreshes every 30 seconds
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
          )
        ) : null}
      </div>
    </div>
  );
};

export default SalesAnalyticsDashboardPage;

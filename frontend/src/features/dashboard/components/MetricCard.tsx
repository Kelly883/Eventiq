import React from 'react';
import { useDashboardMetrics, MetricDateRange, Trend } from '../hooks/useDashboardMetrics';
import BaseMetricCard from '@/features/analytics/components/MetricCard';
import { formatCurrency } from '../../../lib/currencyUtils';

const formatNumber = (value: number): string => new Intl.NumberFormat('en-US').format(value);

const TrendBadge = ({ trend }: { trend?: Trend | null }) => {
  // Null trend (all_time / untracked): hide the badge, never show 0%.
  if (!trend) return null;
  const arrow = trend.direction === 'up' ? '↑' : trend.direction === 'down' ? '↓' : '→';
  const classes =
    trend.direction === 'up'
      ? 'text-emerald-700 bg-emerald-50 border-emerald-100'
      : trend.direction === 'down'
        ? 'text-rose-700 bg-rose-50 border-rose-100'
        : 'text-slate-500 bg-slate-100 border-slate-200';
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${classes}`}
      aria-label={`Trending ${trend.direction} by ${trend.percentage}`}
    >
      <span aria-hidden="true">{arrow}</span> {trend.percentage}
    </span>
  );
};

const Card = ({
  label,
  children,
  trend,
  loading,
  error,
}: {
  label: string;
  children?: React.ReactNode;
  trend?: Trend | null;
  loading?: boolean;
  error?: boolean;
}) => (
  <div
    className="bg-white border border-slate-100 rounded-xl p-6 shadow-sm flex flex-col items-start gap-3 min-w-0"
    role="group"
    aria-label={label}
    aria-busy={loading ? 'true' : 'false'}
  >
    {loading ? (
      <div className="w-full space-y-3" aria-hidden="true">
        <div className="h-3 w-1/2 rounded bg-slate-100 animate-pulse" />
        <div className="h-7 w-3/4 rounded bg-slate-100 animate-pulse" />
      </div>
    ) : (
      <>
        <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider truncate w-full">
          {label}
        </p>
        {error ? (
          <>
            <p className="text-2xl font-bold text-slate-500">N/A</p>
            <p className="text-xs text-slate-500">Metric unavailable right now</p>
          </>
        ) : (
          <>
            <div className="w-full text-2xl font-bold text-slate-800">{children}</div>
            <TrendBadge trend={trend} />
          </>
        )}
      </>
    )}
  </div>
);

export function MetricCardRow({
  dateRange = 'last_30_days',
  category,
  autoRefreshEnabled = false,
}: {
  dateRange?: MetricDateRange;
  category?: string;
  autoRefreshEnabled?: boolean;
}) {
  const { data: metrics, isLoading, error } = useDashboardMetrics(dateRange, category, autoRefreshEnabled);
  const revenue = metrics?.revenueByCurrency ?? [];
  // The backend revenue trend sums across currencies, so it is only
  // meaningful when there is at most one currency in play.
  const showRevenueTrend = revenue.length <= 1;

  return (
    <div
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
      aria-label="Dashboard metrics"
      {...(error && !metrics ? { role: 'alert' } : {})}
    >
      <Card
        label="Total Revenue"
        loading={isLoading}
        error={Boolean(error && !metrics)}
        trend={showRevenueTrend ? metrics?.revenueTrend : undefined}
      >
        {revenue.length === 0 ? (
          <span className="text-lg font-semibold text-slate-500">No sales yet</span>
        ) : (
          <span className="flex flex-col gap-1">
            {revenue.map((row) => (
              <span key={row.currency} className={revenue.length > 1 ? 'text-xl' : undefined}>
                {formatCurrency(row.net, row.currency)}
              </span>
            ))}
          </span>
        )}
      </Card>
      <Card label="Active Events" loading={isLoading} error={Boolean(error && !metrics)}>
        {formatNumber(metrics?.eventsPublished ?? 0)}
        {metrics && metrics.totalEvents !== metrics.eventsPublished && (
          <span className="block text-xs font-medium text-slate-400">
            of {formatNumber(metrics.totalEvents)} total
          </span>
        )}
      </Card>
      <Card
        label="Tickets Sold"
        loading={isLoading}
        error={Boolean(error && !metrics)}
        trend={metrics?.ticketsTrend}
      >
        {formatNumber(metrics?.totalTicketsSold ?? 0)}
        {metrics && metrics.ticketsRefunded > 0 && (
          <span className="block text-xs font-medium text-slate-400">
            {formatNumber(metrics.ticketsRefunded)} refunded
          </span>
        )}
      </Card>
      <Card
        label="Page Views"
        loading={isLoading}
        error={Boolean(error && !metrics)}
        trend={metrics?.pageViewsAvailable ? metrics?.pageViewsTrend : undefined}
      >
        {metrics?.pageViewsAvailable && metrics.totalPageViews != null ? (
          formatNumber(metrics.totalPageViews)
        ) : (
          <span className="text-lg font-semibold text-slate-500">Not tracked</span>
        )}
      </Card>
    </div>
  );
}

export { BaseMetricCard as MetricCard };

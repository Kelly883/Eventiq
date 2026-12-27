import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../../../lib/api';
import {
  AnalyticsError,
  AnalyticsLoading,
  CurrencyTotalsCards,
} from '../components/AnalyticsShared';
import { downloadCsvFile, type CurrencyTotals } from '../services/analyticsService';
// @ts-ignore plain JSX shared admin header
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';

/**
 * Platform-wide admin analytics, wired to the real admin dashboard metrics
 * endpoint. Revenue is shown per currency (gross/refunds/net from orders);
 * currencies are never summed together. Active/pending/flagged counts are
 * current-state ("right now"); failed payouts and sales follow the period.
 */
const PERIODS = [
  { value: '24h', label: 'Last 24 hours', short: '24h' },
  { value: '7d', label: 'Last 7 days', short: '7 days' },
  { value: '30d', label: 'Last 30 days', short: '30 days' },
  { value: 'all_time', label: 'All time', short: 'All time' },
] as const;
type Period = (typeof PERIODS)[number]['value'];
type Trend = 'up' | 'down' | 'flat';

interface AdminMetrics {
  revenue_by_currency: CurrencyTotals[];
  revenueCurrency: string;
  activeEvents: number;
  pendingApprovals: number;
  flaggedTransactions: number;
  failedPayouts: number;
  revenueTrend: Trend;
  eventsTrend: Trend;
  transactionsTrend: Trend;
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : 0;
};

const trend = (v: unknown): Trend => (v === 'up' || v === 'down' ? v : 'flat');

const ChartIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-6 w-6" aria-hidden="true">
    <path d="M4 20V10" /><path d="M10 20V4" /><path d="M16 20v-7" /><path d="M22 20H2" />
  </svg>
);

const tileIcon = (paths: React.ReactNode) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true">
    {paths}
  </svg>
);

function TrendChip({ label, direction }: { label: string; direction: Trend }) {
  const styles = {
    up: 'bg-emerald-50 text-emerald-700',
    down: 'bg-rose-50 text-rose-700',
    flat: 'bg-slate-100 text-slate-600',
  }[direction];
  const arrow = direction === 'up' ? '↑' : direction === 'down' ? '↓' : '→';
  return (
    <span className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ${styles}`}>
      <span aria-hidden="true">{arrow}</span>
      {label}: {direction}
    </span>
  );
}

const csvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const AdminAnalyticsPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawPeriod = searchParams.get('period');
  const period: Period = PERIODS.some((p) => p.value === rawPeriod)
    ? (rawPeriod as Period)
    : '30d';
  const periodLabel = PERIODS.find((p) => p.value === period)?.label ?? 'Last 30 days';

  const query = useQuery({
    queryKey: ['admin-analytics', period],
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<AdminMetrics> => {
      const response = await api.get('/admin/dashboard/metrics', { params: { period } });
      const data = response.data?.data ?? {};
      return {
        revenue_by_currency: (Array.isArray(data.revenue_by_currency)
          ? data.revenue_by_currency
          : []
        ).map((t: Record<string, unknown>) => ({
          currency: String(t.currency ?? 'NGN'),
          gross: num(t.gross),
          refunds: num(t.refunds),
          net: num(t.net),
          orders: num(t.orders),
          tickets_sold: num(t.tickets_sold),
          tickets_refunded: num(t.tickets_refunded),
          net_tickets: num(t.net_tickets),
        })),
        revenueCurrency: String(data.revenueCurrency ?? 'NGN'),
        activeEvents: num(data.activeEvents),
        pendingApprovals: num(data.pendingApprovals),
        flaggedTransactions: num(data.flaggedTransactions),
        failedPayouts: num(data.failedPayouts),
        revenueTrend: trend(data.revenueTrend),
        eventsTrend: trend(data.eventsTrend),
        transactionsTrend: trend(data.transactionsTrend),
      };
    },
  });

  const setPeriod = (next: Period) => {
    const params = new URLSearchParams(searchParams);
    params.set('period', next);
    setSearchParams(params);
  };

  const exportCsv = () => {
    if (!query.data) return;
    const rows: Array<Array<string | number>> = [
      ['Admin analytics export', periodLabel],
      [],
      ['Currency', 'Gross', 'Refunds', 'Net', 'Orders', 'Tickets sold', 'Tickets refunded', 'Net tickets'],
      ...query.data.revenue_by_currency.map((t) => [
        t.currency, t.gross, t.refunds, t.net, t.orders, t.tickets_sold, t.tickets_refunded, t.net_tickets,
      ]),
      [],
      ['Metric', 'Value'],
      ['Active events (right now)', query.data.activeEvents],
      ['Pending approvals (right now)', query.data.pendingApprovals],
      ['Flagged transactions (right now)', query.data.flaggedTransactions],
      [`Failed payouts (${periodLabel.toLowerCase()})`, query.data.failedPayouts],
    ];
    const csv = rows.map((row) => row.map(csvCell).join(',')).join('\n');
    downloadCsvFile(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      `admin-analytics-${period}.csv`,
    );
  };

  const data = query.data;
  const tiles = data
    ? [
        {
          label: 'Active events',
          value: data.activeEvents,
          context: 'Published, not yet ended · right now',
          href: '/admin/events',
          icon: tileIcon(<><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>),
          badge: data.activeEvents === 0 ? 'No live events yet' : null,
          attention: false,
        },
        {
          label: 'Pending approvals',
          value: data.pendingApprovals,
          context: 'Draft events + pending payouts · right now',
          href: '/admin/approvals',
          icon: tileIcon(<><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>),
          badge: data.pendingApprovals === 0 ? 'All caught up' : 'Needs review',
          attention: data.pendingApprovals > 0,
        },
        {
          label: 'Flagged transactions',
          value: data.flaggedTransactions,
          context: 'Flagged events + fraud blocks · right now',
          href: '/admin/fraud/dashboard',
          icon: tileIcon(<><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></>),
          badge: data.flaggedTransactions === 0 ? 'Nothing flagged' : 'Needs review',
          attention: data.flaggedTransactions > 0,
        },
        {
          label: 'Failed payouts',
          value: data.failedPayouts,
          context: 'In selected period',
          href: '/admin/payments?status=failed',
          icon: tileIcon(<><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></>),
          badge: data.failedPayouts === 0 ? 'No failures' : 'Needs review',
          attention: data.failedPayouts > 0,
        },
      ]
    : [];

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <AdminPageHeader
          icon={ChartIcon}
          title="Analytics"
          subtitle="Platform-wide sales across all events, per currency."
          actions={(
            <>
              <button
                type="button"
                onClick={() => query.refetch()}
                disabled={query.isFetching}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm transition-colors hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {query.isFetching && !query.isLoading ? 'Refreshing…' : 'Refresh'}
              </button>
              <button
                type="button"
                onClick={exportCsv}
                disabled={!data}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Export CSV
              </button>
            </>
          )}
        />

        <div className="mb-6 flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Period"
            className="flex max-w-full flex-wrap gap-1 rounded-2xl border border-slate-200 bg-white p-1 shadow-sm"
          >
            {PERIODS.map((p) => (
              <button
                key={p.value}
                type="button"
                aria-label={p.label}
                aria-pressed={period === p.value}
                onClick={() => setPeriod(p.value)}
                className={`min-h-[44px] flex-1 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-semibold transition-colors sm:flex-none sm:px-4 ${
                  period === p.value
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-indigo-50 hover:text-indigo-700'
                }`}
              >
                {p.short}
              </button>
            ))}
          </div>
          {data && query.dataUpdatedAt > 0 ? (
            <p className="text-xs text-slate-500" role="status">
              Updated {new Date(query.dataUpdatedAt).toLocaleTimeString()}
              {query.isFetching ? ' · updating…' : ''}
            </p>
          ) : null}
        </div>

        {query.isLoading ? (
          <AnalyticsLoading />
        ) : query.isError ? (
          <AnalyticsError
            error={query.error}
            onRetry={() => query.refetch()}
            backTo="/admin"
            backLabel="Back to admin dashboard"
          />
        ) : data ? (
          <>
            <section aria-label="Sales by currency">
              <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="text-lg font-bold text-slate-900">Sales by currency</h2>
                <p className="text-xs text-slate-500">
                  {periodLabel} · currencies are shown separately and never added together.
                </p>
              </div>

              {period !== 'all_time' ? (
                <div className="mb-4 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    vs previous period
                  </span>
                  <TrendChip label={`Net revenue (${data.revenueCurrency})`} direction={data.revenueTrend} />
                  <TrendChip label="Events created" direction={data.eventsTrend} />
                  <TrendChip label="Transactions" direction={data.transactionsTrend} />
                </div>
              ) : null}

              {data.revenue_by_currency.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center shadow-sm">
                  <span
                    aria-hidden="true"
                    className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600"
                  >
                    {ChartIcon}
                  </span>
                  <p className="text-base font-semibold text-slate-800">
                    No sales in the {period === 'all_time' ? 'platform yet' : periodLabel.toLowerCase()}
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                    When tickets sell, gross, refunds and net revenue will appear here,
                    split by currency.
                  </p>
                  <div className="mt-5 flex flex-wrap justify-center gap-3">
                    {period !== 'all_time' ? (
                      <button
                        type="button"
                        onClick={() => setPeriod('all_time')}
                        className="inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                      >
                        View all time
                      </button>
                    ) : null}
                    <Link
                      to="/admin/events"
                      className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:text-indigo-700"
                    >
                      Browse events
                    </Link>
                  </div>
                </div>
              ) : (
                <CurrencyTotalsCards totals={data.revenue_by_currency} />
              )}
            </section>

            <section aria-label="Platform health" className="mt-8">
              <h2 className="mb-3 text-lg font-bold text-slate-900">Platform health</h2>
              <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 md:grid-cols-4">
                {tiles.map((tile) => (
                  <Link
                    key={tile.label}
                    to={tile.href}
                    aria-label={`${tile.label}: ${tile.value.toLocaleString()}. ${tile.context}`}
                    className={`group min-w-0 rounded-3xl border bg-white p-5 shadow-sm transition-shadow hover:shadow-md ${
                      tile.attention ? 'border-amber-300' : 'border-slate-200'
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span
                        aria-hidden="true"
                        className={`flex h-10 w-10 items-center justify-center rounded-2xl ${
                          tile.attention
                            ? 'bg-amber-50 text-amber-600'
                            : 'bg-indigo-50 text-indigo-600'
                        }`}
                      >
                        {tile.icon}
                      </span>
                      {tile.badge ? (
                        <span
                          className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                            tile.attention
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {tile.badge}
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-3 block text-sm font-medium text-slate-500">{tile.label}</span>
                    <span className="mt-0.5 block break-words text-3xl font-extrabold tracking-tight text-slate-900">
                      {tile.value.toLocaleString()}
                    </span>
                    <span className="mt-1 block text-xs text-slate-500">{tile.context}</span>
                  </Link>
                ))}
              </div>
            </section>
          </>
        ) : null}

      </div>
    </div>
  );
};

export default AdminAnalyticsPage;

import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../../lib/api';
import {
  AnalyticsEmpty,
  AnalyticsError,
  AnalyticsLoading,
  CurrencyTotalsCards,
} from '../components/AnalyticsShared';
import type { CurrencyTotals } from '../services/analyticsService';

/**
 * Platform-wide admin analytics, wired to the real admin dashboard metrics
 * endpoint. Revenue is shown per currency (gross/refunds/net from orders);
 * the legacy cross-currency scalar is deliberately not displayed.
 */
const PERIODS = ['24h', '7d', '30d', 'all_time'] as const;
type Period = (typeof PERIODS)[number];

interface AdminMetrics {
  revenue_by_currency: CurrencyTotals[];
  activeEvents: number;
  pendingApprovals: number;
  flaggedTransactions: number;
  failedPayouts: number;
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : 0;
};

const AdminAnalyticsPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawPeriod = searchParams.get('period');
  const period: Period = PERIODS.includes(rawPeriod as Period) ? (rawPeriod as Period) : '30d';

  const query = useQuery({
    queryKey: ['admin-analytics', period],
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
        activeEvents: num(data.activeEvents),
        pendingApprovals: num(data.pendingApprovals),
        flaggedTransactions: num(data.flaggedTransactions),
        failedPayouts: num(data.failedPayouts),
      };
    },
  });

  const setPeriod = (next: Period) => {
    const params = new URLSearchParams(searchParams);
    params.set('period', next);
    setSearchParams(params);
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Admin Analytics</h1>
            <p className="mt-2 text-sm text-slate-500">
              Platform-wide sales across all events, per currency.
            </p>
          </div>
          <label className="text-sm text-slate-600">
            Period{' '}
            <select
              aria-label="Period"
              value={period}
              onChange={(e) => setPeriod(e.target.value as Period)}
              className="max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="all_time">All time</option>
            </select>
          </label>
        </div>

        {query.isLoading ? (
          <AnalyticsLoading />
        ) : query.isError ? (
          <AnalyticsError error={query.error} onRetry={() => query.refetch()} />
        ) : query.data ? (
          <>
            {query.data.revenue_by_currency.length === 0 ? (
              <AnalyticsEmpty message="No sales yet in this period." />
            ) : (
              <CurrencyTotalsCards totals={query.data.revenue_by_currency} />
            )}
            <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
              {(
                [
                  ['Active events', query.data.activeEvents],
                  ['Pending approvals', query.data.pendingApprovals],
                  ['Flagged transactions', query.data.flaggedTransactions],
                  ['Failed payouts', query.data.failedPayouts],
                ] as [string, number][]
              ).map(([label, value]) => (
                <div key={label} className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
                  <p className="text-sm text-slate-500">{label}</p>
                  <p className="mt-1 break-words text-2xl font-bold text-slate-900">{value}</p>
                </div>
              ))}
            </div>
          </>
        ) : null}

        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            to="/admin/events"
            className="inline-flex rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Browse events
          </Link>
          <Link
            to="/admin"
            className="inline-flex rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:text-indigo-700"
          >
            Back to admin dashboard
          </Link>
        </div>
      </div>
    </div>
  );
};

export default AdminAnalyticsPage;

import React, { useEffect, useState } from 'react';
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
  money,
} from '../components/AnalyticsShared';
import { useAnalyticsRangeParams } from '../hooks/useAnalyticsRangeParams';
import { useDetailedAnalytics } from '../hooks/useDetailedAnalytics';
import { analyticsService, downloadCsvFile, type BreakdownRow } from '../services/analyticsService';
import { track } from '../../../lib/analytics';

const DETAILED_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'transactions', label: 'Transactions' },
  { id: 'funnel', label: 'Funnel' },
  { id: 'cohorts', label: 'Cohorts' },
  { id: 'pricing', label: 'Pricing Performance' },
  { id: 'channels', label: 'Channels' },
  { id: 'status', label: 'Orders by status' },
  { id: 'payment', label: 'Orders by payment method' },
] as const;
type DetailedTab = (typeof DETAILED_TABS)[number]['id'];

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function BreakdownSection({
  title,
  labelHeader,
  rows,
}: {
  title: string;
  labelHeader: string;
  rows: Array<BreakdownRow & { label: string }>;
}) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-lg font-bold text-slate-800">{title}</h2>
      {rows.length === 0 ? (
        <AnalyticsEmpty message="No transaction data available for this breakdown." />
      ) : (
        <div className="max-w-full overflow-x-auto rounded-xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-xs uppercase tracking-wider text-slate-400">
                <th className="py-2 pr-4 font-semibold">{labelHeader}</th>
                <th className="py-2 pr-4 font-semibold">Currency</th>
                <th className="py-2 pr-4 font-semibold">Orders</th>
                <th className="py-2 font-semibold">Gross</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.label}-${row.currency}-${index}`} className="border-b border-slate-50 text-slate-700">
                  <td className="py-2 pr-4 font-medium">{row.label}</td>
                  <td className="py-2 pr-4">{row.currency}</td>
                  <td className="py-2 pr-4">{row.orders}</td>
                  <td className="py-2 font-semibold">{money(row.gross, row.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Detailed analytics: summary figures plus status / payment breakdowns. */
const DetailedAnalyticsPage = () => {
  const { eventId } = useParams();
  const { params, invalid, rangeError, search, setRange } = useAnalyticsRangeParams();
  const [tierId, setTierId] = useState<string>('');
  const [transactionsPage, setTransactionsPage] = useState(1);
  const { data, isLoading, isError, error, refetch, isFetching } = useDetailedAnalytics(
    eventId, params,
    { tierId: tierId || null, transactionsPage, transactionsPerPage: 50 },
  );
  const [tab, setTab] = useState<DetailedTab>('overview');
  const [txSort, setTxSort] = useState<{ key: 'created_at' | 'total' | 'tickets'; dir: 1 | -1 }>(
    { key: 'created_at', dir: -1 },
  );

  useEffect(() => {
    track('Analytics Detailed Viewed', { event_id: eventId });
  }, [eventId]);

  const handleRangeChange = (patch: Partial<typeof params>) => {
    track('Analytics Filtered', { event_id: eventId, ...params, ...patch });
    setTransactionsPage(1);
    setRange(patch);
  };

  const switchTab = (next: DetailedTab) => {
    setTab(next);
    track('Analytics Tab Switched', { event_id: eventId, tab: next });
  };

  // Export the current tab: breakdown tabs export their loaded rows as
  // CSV client-side; overview uses the server export (timeline + tiers).
  const exportCurrentTab = async () => {
    if (tab === 'overview' || !data) {
      const { blob, filename } = await analyticsService.exportCsv(eventId!, params);
      downloadCsvFile(blob, filename);
      return;
    }
    if (tab !== 'status' && tab !== 'payment') {
      const { blob, filename } = await analyticsService.exportCsv(eventId!, params);
      downloadCsvFile(blob, filename);
      return;
    }
    const rows = tab === 'status'
      ? data.breakdowns.by_status.map((r) => [r.status, r.currency, r.orders, r.gross])
      : data.breakdowns.by_payment_method.map((r) => [r.method, r.currency, r.orders, r.gross]);
    const header = tab === 'status' ? 'status' : 'payment_method';
    const csv = [[header, 'currency', 'orders', 'gross'], ...rows]
      .map((row) => row.map(csvCell).join(','))
      .join('\n');
    downloadCsvFile(
      new Blob([csv], { type: 'text/csv' }),
      `event-analytics-detailed-${tab}-${params.startDate}.csv`,
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 px-0 py-2 sm:p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        {eventId && (
          <Link
            to={`/organizer/events/${eventId}/analytics${search}`}
            className="text-sm font-semibold text-indigo-600 hover:text-indigo-800"
          >
            ← Back to analytics dashboard
          </Link>
        )}
        <div className="mb-6 mt-4 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
              {data?.event.title ? `${data.event.title} — Detailed Analytics` : 'Detailed Analytics'}
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              Breakdowns for {params.startDate} to {params.endDate}, grouped by currency.
            </p>
          </div>
          {eventId && (
            <div className="flex flex-wrap items-start gap-3">
              <Link to={`/organizer/analytics/compare${search}${search ? '&' : '?'}event_ids=${encodeURIComponent(eventId)}`} className={analyticsButtonClass}>
                Compare events
              </Link>
              <ExportCsvButton eventId={eventId} params={params} label="Export Detailed Report" onExport={exportCurrentTab} />
            </div>
          )}
        </div>

        <AnalyticsRangeControls params={params} invalid={invalid} rangeError={rangeError} onChange={handleRangeChange} />
        {(data?.available_tiers?.length ?? 0) > 0 && (
          <div className="mb-6">
            <label htmlFor="detailed-tier-filter" className="mb-1 block text-sm font-medium text-slate-600">
              Ticket tier
            </label>
            <select
              id="detailed-tier-filter"
              value={tierId}
              onChange={(e) => { setTierId(e.target.value); setTransactionsPage(1); }}
              className="max-w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">All tiers</option>
              {data!.available_tiers.map((tier) => (
                <option key={String(tier.tier_id)} value={String(tier.tier_id)}>{tier.name}</option>
              ))}
            </select>
          </div>
        )}

        <div className="mb-6 flex flex-wrap gap-1" role="tablist" aria-label="Detailed analytics tabs">
          {DETAILED_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => switchTab(t.id)}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${tab === t.id ? 'bg-indigo-600 text-white shadow-sm' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'}`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {!eventId ? (
          <AnalyticsEmpty message="Choose an event from your events list to view its analytics." />
        ) : isLoading && !data ? (
          <AnalyticsLoading />
        ) : isError && !data ? (
          <AnalyticsError error={error} onRetry={() => refetch()} />
        ) : data ? (
          <>
            {tab === 'overview' && (
              <>
                {data.totals_by_currency.length > 0 ? (
                  <CurrencyTotalsCards totals={data.totals_by_currency} />
                ) : (
                  <AnalyticsEmpty message="No sales yet in this date range." />
                )}
                <TimelineSection timeline={data.timeline} />
                <TiersSection tiers={data.tiers} />
              </>
            )}
            {tab === 'transactions' && (
              <section className="mt-8">
                <h2 className="mb-3 text-lg font-bold text-slate-800">Transactions</h2>
                {data.tabs.transactions.length === 0 ? (
                  <AnalyticsEmpty message="No transactions in this date range." />
                ) : (
                  <>
                    <p className="mb-2 text-sm text-slate-500">
                      Showing {data.tabs.transactions.length} of {data.tabs.transactions_total} orders
                      (most recent first). Click a column to sort.
                    </p>
                    <div className="max-h-[32rem] max-w-full overflow-auto rounded-xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-100 text-xs uppercase tracking-wider text-slate-400">
                            <th className="py-2 pr-4 font-semibold">Order</th>
                            {(['created_at', 'total', 'tickets'] as const).map((key) => (
                              <th key={key} className="py-2 pr-4 font-semibold">
                                <button type="button" className="uppercase tracking-wider"
                                  onClick={() => setTxSort((prev) => ({
                                    key, dir: prev.key === key ? (prev.dir === 1 ? -1 : 1) : -1,
                                  }))}>
                                  {key === 'created_at' ? 'Date' : key === 'total' ? 'Total' : 'Tickets'}
                                  {txSort.key === key ? (txSort.dir === 1 ? ' ↑' : ' ↓') : ''}
                                </button>
                              </th>
                            ))}
                            <th className="py-2 pr-4 font-semibold">Status</th>
                            <th className="py-2 font-semibold">Gateway</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[...data.tabs.transactions]
                            .sort((a, b) => {
                              const av = txSort.key === 'created_at' ? a.created_at : a[txSort.key];
                              const bv = txSort.key === 'created_at' ? b.created_at : b[txSort.key];
                              return (av < bv ? -1 : av > bv ? 1 : 0) * txSort.dir;
                            })
                            .map((tx) => (
                              <tr key={String(tx.id)} className="border-b border-slate-50 text-slate-700">
                                <td className="py-2 pr-4 font-medium">#{tx.id}</td>
                                <td className="py-2 pr-4">{new Date(tx.created_at).toLocaleString()}</td>
                                <td className="py-2 pr-4 font-semibold">{money(tx.total, tx.currency)}</td>
                                <td className="py-2 pr-4">{tx.tickets}</td>
                                <td className="py-2 pr-4">{tx.status}</td>
                                <td className="py-2">{tx.gateway}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
                      <span>
                        Page {data.tabs.transactions_page} of {data.tabs.transactions_last_page}
                        {' · '}{data.tabs.transactions_total} orders
                      </span>
                      <span className="flex gap-2">
                        <button type="button"
                          disabled={isFetching || data.tabs.transactions_page <= 1}
                          onClick={() => setTransactionsPage((page) => Math.max(1, page - 1))}
                          className="rounded border border-slate-300 bg-white px-3 py-1.5 disabled:opacity-40">
                          Previous
                        </button>
                        <button type="button"
                          disabled={isFetching || data.tabs.transactions_page >= data.tabs.transactions_last_page}
                          onClick={() => setTransactionsPage((page) => page + 1)}
                          className="rounded border border-slate-300 bg-white px-3 py-1.5 disabled:opacity-40">
                          Next
                        </button>
                      </span>
                    </div>
                  </>
                )}
              </section>
            )}
            {tab === 'funnel' && (
              <section className="mt-8">
                <h2 className="mb-3 text-lg font-bold text-slate-800">Conversion funnel</h2>
                {data.tabs.funnel.every((stage) => stage.count === 0) ? (
                  <AnalyticsEmpty message="No orders yet in this date range." />
                ) : (
                  <div className="space-y-2 rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
                    {data.tabs.funnel.map((stage, i) => {
                      const first = data.tabs.funnel[0]?.count || 0;
                      const prev = i > 0 ? data.tabs.funnel[i - 1].count : null;
                      const pct = first > 0 ? Math.round((stage.count / first) * 1000) / 10 : 0;
                      const drop = prev !== null && prev > 0
                        ? Math.round((1 - stage.count / prev) * 1000) / 10 : null;
                      return (
                        <div key={stage.stage}>
                          <div className="flex justify-between text-sm text-slate-700">
                            <span className="font-medium">{stage.stage}</span>
                            <span>
                              {stage.count} ({pct}%)
                              {drop !== null && drop > 0 ? ` · ${drop}% drop-off` : ''}
                            </span>
                          </div>
                          <div className="mt-1 h-3 rounded bg-slate-100">
                            <div className="h-3 rounded bg-indigo-500"
                              style={{ width: `${Math.min(100, pct)}%` }} />
                          </div>
                        </div>
                      );
                    })}
                    <p className="pt-2 text-xs text-slate-400">
                      Page-view stages are not shown: nothing in the system records event page views.
                    </p>
                  </div>
                )}
              </section>
            )}
            {tab === 'cohorts' && (
              <section className="mt-8">
                <h2 className="mb-3 text-lg font-bold text-slate-800">Buyer cohorts</h2>
                {data.tabs.cohorts.buyers === 0 ? (
                  <AnalyticsEmpty message="No paid buyers in this date range." />
                ) : (
                  <div className="grid gap-4 sm:grid-cols-3">
                    {[
                      ['Paid buyers', data.tabs.cohorts.buyers],
                      ['Repeat buyers', data.tabs.cohorts.repeat_buyers],
                      ['First-time buyers', data.tabs.cohorts.first_time_buyers],
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
                        <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</p>
                        <p className="mt-1 text-2xl font-extrabold text-slate-900">{value}</p>
                        <p className="text-sm text-slate-500">
                          {Math.round((Number(value) / data.tabs.cohorts.buyers) * 1000) / 10}% of buyers
                        </p>
                      </div>
                    ))}
                    <p className="text-xs text-slate-400 sm:col-span-3">
                      Repeat = bought from any of your events before this date range.
                    </p>
                  </div>
                )}
              </section>
            )}
            {tab === 'pricing' && (
              <section className="mt-8">
                <h2 className="mb-3 text-lg font-bold text-slate-800">Pricing performance</h2>
                {data.tabs.pricing.length === 0 ? (
                  <AnalyticsEmpty message="No ticket tiers for this event." />
                ) : (
                  <div className="max-w-full overflow-x-auto rounded-xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 text-xs uppercase tracking-wider text-slate-400">
                          <th className="py-2 pr-4 font-semibold">Tier</th>
                          <th className="py-2 pr-4 font-semibold">Price</th>
                          <th className="py-2 pr-4 font-semibold">Sold (range)</th>
                          <th className="py-2 pr-4 font-semibold">Capacity</th>
                          <th className="py-2 pr-4 font-semibold">Sell-through</th>
                          <th className="py-2 font-semibold">Revenue (range)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.tabs.pricing.map((tier) => (
                          <tr key={String(tier.tier_id)} className="border-b border-slate-50 text-slate-700">
                            <td className="py-2 pr-4 font-medium">{tier.name}</td>
                            <td className="py-2 pr-4">{tier.price.toLocaleString()}</td>
                            <td className="py-2 pr-4">{tier.tickets_sold}</td>
                            <td className="py-2 pr-4">{tier.capacity ?? 'Unlimited'}</td>
                            <td className="py-2 pr-4">
                              {tier.sell_through === null ? '—' : `${Math.round(tier.sell_through * 1000) / 10}%`}
                            </td>
                            <td className="py-2 font-semibold">{tier.revenue.toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}
            {tab === 'channels' && (
              <>
                <BreakdownSection
                  title="Sales by payment channel"
                  labelHeader="Channel (gateway)"
                  rows={data.tabs.channels.map((row) => ({ ...row, label: row.channel }))}
                />
                <p className="mt-2 text-xs text-slate-400">
                  Marketing attribution (UTM/referrer) is not captured at checkout, so channels
                  show the payment gateway each sale completed through.
                </p>
              </>
            )}
            {tab === 'status' && (
              <BreakdownSection
                title="Orders by status"
                labelHeader="Status"
                rows={data.breakdowns.by_status.map((row) => ({ ...row, label: row.status }))}
              />
            )}
            {tab === 'payment' && (
              <BreakdownSection
                title="Orders by payment method"
                labelHeader="Payment method"
                rows={data.breakdowns.by_payment_method.map((row) => ({ ...row, label: row.method }))}
              />
            )}
          </>
        ) : null}
      </div>
    </div>
  );
};

export default DetailedAnalyticsPage;

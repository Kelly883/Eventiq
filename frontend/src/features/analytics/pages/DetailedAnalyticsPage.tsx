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
        <div className="overflow-x-auto rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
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
  const { params, invalid, search, setRange } = useAnalyticsRangeParams();
  const { data, isLoading, isError, error, refetch } = useDetailedAnalytics(eventId, params);
  const [tab, setTab] = useState<DetailedTab>('overview');

  useEffect(() => {
    track('Analytics Detailed Viewed', { event_id: eventId });
  }, [eventId]);

  const handleRangeChange = (patch: Partial<typeof params>) => {
    track('Analytics Filtered', { event_id: eventId, ...params, ...patch });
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
    <div className="min-h-screen bg-slate-50 p-6 md:p-10">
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
              <Link to={`/organizer/analytics/compare${search}`} className={analyticsButtonClass}>
                Compare events
              </Link>
              <ExportCsvButton eventId={eventId} params={params} label="Export Detailed Report" onExport={exportCurrentTab} />
            </div>
          )}
        </div>

        <AnalyticsRangeControls params={params} invalid={invalid} onChange={handleRangeChange} />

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

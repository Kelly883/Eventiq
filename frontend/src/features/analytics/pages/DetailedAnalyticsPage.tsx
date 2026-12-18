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
  money,
} from '../components/AnalyticsShared';
import { useAnalyticsRangeParams } from '../hooks/useAnalyticsRangeParams';
import { useDetailedAnalytics } from '../hooks/useDetailedAnalytics';
import type { BreakdownRow } from '../services/analyticsService';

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
        <AnalyticsEmpty message="No orders in this date range." />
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
            {data.totals_by_currency.length > 0 ? (
              <CurrencyTotalsCards totals={data.totals_by_currency} />
            ) : (
              <AnalyticsEmpty message="No sales yet in this date range." />
            )}
            <TimelineSection timeline={data.timeline} />
            <TiersSection tiers={data.tiers} />
            <BreakdownSection
              title="Orders by status"
              labelHeader="Status"
              rows={data.breakdowns.by_status.map((row) => ({ ...row, label: row.status }))}
            />
            <BreakdownSection
              title="Orders by payment method"
              labelHeader="Payment method"
              rows={data.breakdowns.by_payment_method.map((row) => ({ ...row, label: row.method }))}
            />
          </>
        ) : null}
      </div>
    </div>
  );
};

export default DetailedAnalyticsPage;

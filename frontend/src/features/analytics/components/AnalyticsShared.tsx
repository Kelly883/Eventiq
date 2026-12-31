import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatCurrency } from '../../../lib/currencyUtils';
import { track } from '../../../lib/analytics';
import { showToast } from '../../../lib/api';
import { captureUnexpected } from '../../../lib/monitoring';
import {
  analyticsService,
  downloadCsvFile,
  type CurrencyTotals,
  type TierTotals,
  type TimelineBucket,
} from '../services/analyticsService';
import {
  ANALYTICS_INTERVALS,
  analyticsRangeDays,
  isValidAnalyticsRange,
  type AnalyticsInterval,
  type AnalyticsRangeParams,
} from '../utils/analyticsParams';

/** Ranges longer than this warn before exporting (PRD 309 large export). */
export const LARGE_EXPORT_DAYS = 90;

export function money(amount: number, currency: string): string {
  return formatCurrency(amount, currency);
}

const inputClass =
  'min-h-[44px] rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500';
const buttonClass =
  'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm transition-colors hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60';

/** Date-range + interval controls; every change is written to the URL. */
export function AnalyticsRangeControls({
  params,
  invalid,
  rangeError = null,
  onChange,
}: {
  params: AnalyticsRangeParams;
  invalid: string[];
  /** PRD 309 end-before-start validation error; API stays uncalled. */
  rangeError?: string | null;
  onChange: (patch: Partial<AnalyticsRangeParams>) => void;
}) {
  return (
    <div className="mb-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wider text-slate-500">
          Start date
          <input
            type="date"
            aria-label="Start date"
            className={inputClass}
            value={params.startDate}
            aria-invalid={rangeError ? true : undefined}
            aria-describedby={rangeError ? 'analytics-range-error' : undefined}
            onChange={(event) => event.target.value && onChange({ startDate: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wider text-slate-500">
          End date
          <input
            type="date"
            aria-label="End date"
            className={inputClass}
            value={params.endDate}
            aria-invalid={rangeError ? true : undefined}
            aria-describedby={rangeError ? 'analytics-range-error' : undefined}
            onChange={(event) => event.target.value && onChange({ endDate: event.target.value })}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wider text-slate-500">
          Interval
          <select
            aria-label="Interval"
            className={inputClass}
            value={params.interval}
            onChange={(event) => onChange({ interval: event.target.value as AnalyticsInterval })}
          >
            {ANALYTICS_INTERVALS.map((interval) => (
              <option key={interval} value={interval}>
                {interval[0].toUpperCase() + interval.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <span className="pb-2 text-xs text-slate-400">Timezone: {params.timezone}</span>
      </div>
      {rangeError ? (
        <p id="analytics-range-error" role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {rangeError} Analytics are paused until the dates are fixed.
        </p>
      ) : invalid.length > 0 && (
        <p role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Some link parameters were ignored ({invalid.join('; ')}). Showing{' '}
          {params.startDate} to {params.endDate} by {params.interval} instead.
        </p>
      )}
    </div>
  );
}

export function AnalyticsLoading() {
  return (
    <div role="status" aria-label="Loading analytics">
      <span className="sr-only">Loading analytics…</span>
      <div aria-hidden="true" className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="animate-pulse rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="h-3 w-24 rounded bg-slate-200" />
            <div className="mt-3 h-8 w-40 rounded bg-slate-200" />
            <div className="mt-5 space-y-2">
              <div className="h-3 w-full rounded bg-slate-100" />
              <div className="h-3 w-5/6 rounded bg-slate-100" />
              <div className="h-3 w-4/6 rounded bg-slate-100" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** PRD 309: friendly analytics errors; raw server/axios text never shows. */
export function analyticsErrorMessage(error: unknown): string {
  const status = (error as { response?: { status?: number } })?.response?.status;
  if (status === 401) return 'Session expired. Please log in again.';
  if (status === 403) return 'Access Denied — only event organizers can view analytics';
  if (status === 404) return 'Event not found';
  if (status === 429) return 'Too many requests, please wait a moment';
  if (status !== undefined && status >= 500) return 'Something went wrong. Please try again.';
  return 'Failed to load analytics. Please try again.';
}

export function AnalyticsError({
  error,
  onRetry,
  message,
  backTo = '/organizer/events',
  backLabel = 'Back to events',
}: {
  error: unknown;
  onRetry: () => void;
  /** Override for contexts like comparison ("Failed to load comparison"). */
  message?: string;
  /** Where the escape link goes; admin pages must stay in admin chrome. */
  backTo?: string;
  backLabel?: string;
}) {
  const status = (error as { response?: { status?: number } })?.response?.status;
  const text = message ?? analyticsErrorMessage(error);
  // PRD 309: unexpected analytics failures go to monitoring (once per
  // error object; no-op when unconfigured).
  const reportedRef = useRef<unknown>(null);
  useEffect(() => {
    if (error && reportedRef.current !== error) {
      reportedRef.current = error;
      captureUnexpected(error, { area: 'analytics' });
    }
  }, [error]);
  return (
    <div className="rounded-xl border border-rose-200 bg-rose-50 p-10 text-center shadow-sm" role="alert">
      <h2 className="text-xl font-bold text-slate-900">{text}</h2>
      {status === 403 && !message ? null : (
        <p className="mt-2 text-sm text-slate-600">
          {status === 403 ? analyticsErrorMessage(error) : 'Please try again, or go back to your events.'}
        </p>
      )}
      <div className="mt-6 flex justify-center gap-3">
        <Link to={backTo} className={buttonClass}>
          {backLabel}
        </Link>
        <button type="button" onClick={onRetry} className={buttonClass}>
          Retry
        </button>
      </div>
    </div>
  );
}

export function AnalyticsEmpty({ message = 'No sales yet in this date range.' }: { message?: string }) {
  return (
    <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center shadow-sm">
      <span
        aria-hidden="true"
        className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="h-6 w-6">
          <path d="M4 20V10" /><path d="M10 20V4" /><path d="M16 20v-7" /><path d="M22 20H2" />
        </svg>
      </span>
      <p className="text-sm font-medium text-slate-600">{message}</p>
    </div>
  );
}

/** One card per currency. Currencies are never summed together. */
export function CurrencyTotalsCards({
  totals,
  trends = [],
}: {
  totals: CurrencyTotals[];
  trends?: Array<{
    currency: string;
    revenueTrend: 'up' | 'down' | 'flat';
    ticketsTrend: 'up' | 'down' | 'flat';
    previousNet: number;
    previousNetTickets: number;
  }>;
}) {
  if (totals.length === 0) return <AnalyticsEmpty />;
  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
      {totals.map((total) => (
        <section
          key={total.currency}
          aria-label={`Totals in ${total.currency}`}
          className="min-w-0 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6"
        >
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Net revenue
            </h3>
            <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-700">
              {total.currency}
            </span>
          </div>
          <p className="mt-1 break-words text-3xl font-extrabold tracking-tight text-slate-900">
            {money(total.net, total.currency)}
          </p>
          <dl className="mt-4 space-y-2 border-t border-slate-100 pt-3 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Gross</dt>
              <dd className="font-semibold text-slate-800">{money(total.gross, total.currency)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Refunds</dt>
              <dd className={`font-semibold ${total.refunds > 0 ? 'text-rose-600' : 'text-slate-800'}`}>
                {money(total.refunds, total.currency)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Orders</dt>
              <dd className="font-semibold text-slate-800">{total.orders.toLocaleString()}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Tickets sold</dt>
              <dd className="font-semibold text-slate-800">{total.tickets_sold.toLocaleString()}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Tickets refunded</dt>
              <dd className="font-semibold text-slate-800">{total.tickets_refunded.toLocaleString()}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Net tickets</dt>
              <dd className="font-semibold text-slate-800">{total.net_tickets.toLocaleString()}</dd>
            </div>
          </dl>
          {(() => {
            const trend = trends.find((t) => t.currency === total.currency);
            if (!trend) return null;
            const arrow = (dir: string) => (dir === 'up' ? '▲' : dir === 'down' ? '▼' : '■');
            const cls = (dir: string) =>
              dir === 'up' ? 'text-emerald-600' : dir === 'down' ? 'text-rose-600' : 'text-slate-500';
            return (
              <div className="mt-4 space-y-1 border-t border-slate-100 pt-3 text-xs">
                <p className={cls(trend.revenueTrend)}>
                  {arrow(trend.revenueTrend)} Revenue {trend.revenueTrend} vs previous period
                  {' '}(was {money(trend.previousNet, total.currency)})
                </p>
                <p className={cls(trend.ticketsTrend)}>
                  {arrow(trend.ticketsTrend)} Tickets {trend.ticketsTrend} vs previous period
                  {' '}(was {trend.previousNetTickets})
                </p>
              </div>
            );
          })()}
        </section>
      ))}
    </div>
  );
}

function groupByCurrency<T extends { currency: string }>(rows: T[]): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.currency) ?? [];
    group.push(row);
    groups.set(row.currency, group);
  }
  return [...groups.entries()];
}

/** Timeline as per-currency bars over an exact table (correctness first). */
export function TimelineSection({ timeline }: { timeline: TimelineBucket[] }) {
  if (timeline.length === 0) {
    return (
      <section className="mt-8">
        <h2 className="mb-3 text-lg font-bold text-slate-800">Sales over time</h2>
        <AnalyticsEmpty message="No sales recorded in this date range." />
      </section>
    );
  }
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-lg font-bold text-slate-800">Sales over time</h2>
      {groupByCurrency(timeline).map(([currency, rows]) => {
        const maxNet = Math.max(...rows.map((row) => Math.abs(row.net)), 0);
        return (
          <div key={currency} className="mb-6 max-w-full overflow-x-auto rounded-xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
            <h3 className="mb-4 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Net revenue ({currency})
            </h3>
            <div className="mb-5 flex h-28 items-end gap-1" aria-hidden="true">
              {rows.map((row, index) => (
                <div
                  key={`${row.bucket}-${index}`}
                  title={`${row.bucket}: ${money(row.net, currency)}`}
                  className={`min-w-[4px] flex-1 rounded-t ${row.net < 0 ? 'bg-rose-400' : 'bg-indigo-500'}`}
                  style={{ height: `${maxNet === 0 ? 2 : Math.max(2, (Math.abs(row.net) / maxNet) * 100)}%` }}
                />
              ))}
            </div>
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-xs uppercase tracking-wider text-slate-400">
                  <th className="py-2 pr-4 font-semibold">Period</th>
                  <th className="py-2 pr-4 font-semibold">Gross</th>
                  <th className="py-2 pr-4 font-semibold">Refunds</th>
                  <th className="py-2 pr-4 font-semibold">Net</th>
                  <th className="py-2 pr-4 font-semibold">Tickets sold</th>
                  <th className="py-2 font-semibold">Net tickets</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={`${row.bucket}-${index}`} className="border-b border-slate-50 text-slate-700">
                    <td className="py-2 pr-4">{row.bucket}</td>
                    <td className="py-2 pr-4">{money(row.gross, currency)}</td>
                    <td className="py-2 pr-4">{money(row.refunds, currency)}</td>
                    <td className="py-2 pr-4 font-semibold">{money(row.net, currency)}</td>
                    <td className="py-2 pr-4">{row.tickets_sold}</td>
                    <td className="py-2">{row.net_tickets}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </section>
  );
}

export function TiersSection({ tiers }: { tiers: TierTotals[] }) {
  const [tierFilter, setTierFilter] = useState('');
  if (tiers.length === 0) return null;
  const visible = tiers.filter((tier) =>
    !tierFilter || tier.name.toLowerCase().includes(tierFilter.toLowerCase()));
  return (
    <section className="mt-8">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-bold text-slate-800">Ticket tiers</h2>
        <input type="search" aria-label="Filter tiers by name" placeholder="Filter tiers…"
          value={tierFilter} onChange={(e) => setTierFilter(e.target.value)}
          className="min-h-[44px] max-w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm" />
        <span className="text-xs text-slate-400">
          Filters this table only; headline totals cover all tiers.
        </span>
      </div>
      {visible.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-sm">
          <p className="text-sm text-slate-500">Tier not found. No tiers match this filter.</p>
          <button type="button" onClick={() => setTierFilter('')} className={`${buttonClass} mt-4`}>
            Reset filter
          </button>
        </div>
      ) : (
      <div className="max-w-full overflow-x-auto rounded-xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-100 text-xs uppercase tracking-wider text-slate-400">
              <th className="py-2 pr-4 font-semibold">Tier</th>
              <th className="py-2 pr-4 font-semibold">Currency</th>
              <th className="py-2 pr-4 font-semibold">Gross</th>
              <th className="py-2 pr-4 font-semibold">Refunds</th>
              <th className="py-2 pr-4 font-semibold">Net</th>
              <th className="py-2 pr-4 font-semibold">Sold</th>
              <th className="py-2 pr-4 font-semibold">Refunded</th>
              <th className="py-2 font-semibold">Net tickets</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((tier, index) => (
              <tr key={`${tier.tier_id}-${tier.currency}-${index}`} className="border-b border-slate-50 text-slate-700">
                <td className="py-2 pr-4 font-medium">{tier.name}</td>
                <td className="py-2 pr-4">{tier.currency}</td>
                <td className="py-2 pr-4">{money(tier.gross, tier.currency)}</td>
                <td className="py-2 pr-4">{money(tier.refunds, tier.currency)}</td>
                <td className="py-2 pr-4 font-semibold">{money(tier.net, tier.currency)}</td>
                <td className="py-2 pr-4">{tier.tickets_sold}</td>
                <td className="py-2 pr-4">{tier.tickets_refunded}</td>
                <td className="py-2">{tier.net_tickets}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
    </section>
  );
}

function ExportProgress({ percent }: { percent: number | null }) {
  return (
    <span className="flex w-44 flex-col gap-1" role="status" aria-live="polite">
      <span className="text-xs text-slate-500">
        {percent === null ? 'Preparing export…' : `Downloading export… ${percent}%`}
      </span>
      <span
        role="progressbar"
        aria-label="Export progress"
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent === null ? {} : { 'aria-valuenow': percent })}
        className="h-1.5 overflow-hidden rounded-full bg-slate-200"
      >
        <span
          className={`block h-full bg-indigo-600 transition-all ${percent === null ? 'w-1/3 animate-pulse' : ''}`}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </span>
    </span>
  );
}

/**
 * PRD 309: a range over LARGE_EXPORT_DAYS may produce a large file, so
 * confirm before starting. Returns false when the user cancels (or the
 * range is invalid — the range error already explains why).
 */
function confirmLargeExport(params: AnalyticsRangeParams): boolean {
  if (!isValidAnalyticsRange(params)) return false;
  const days = analyticsRangeDays(params);
  if (days <= LARGE_EXPORT_DAYS) return true;
  return window.confirm(
    `This export covers ${days} days and may be a large file that takes a while to download. Continue?`,
  );
}

/** CSV export via the authenticated api client (blob download). */
export function ExportCsvButton({
  eventId,
  params,
  label = 'Export CSV',
  onExport,
}: {
  eventId: string;
  params: AnalyticsRangeParams;
  label?: string;
  /** Custom export (e.g. detailed current-tab CSV); defaults to server CSV. */
  onExport?: () => Promise<void>;
}) {
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleExport = async () => {
    if (!confirmLargeExport(params)) {
      if (!isValidAnalyticsRange(params)) setError('End date must be on or after start date.');
      return;
    }
    setExporting(true);
    setProgress(null);
    setError(null);
    try {
      let filename: string | null = null;
      if (onExport) {
        await onExport();
      } else {
        const exported = await analyticsService.exportCsv(eventId, params, setProgress);
        filename = exported.filename;
        downloadCsvFile(exported.blob, exported.filename);
      }
      track('Analytics Report Exported', { event_id: eventId, format: 'csv' });
      showToast?.('Report exported successfully', filename ?? 'Your report has downloaded.', 'success');
    } catch (err) {
      captureUnexpected(err, { area: 'analytics', action: 'export-csv' });
      setError('Failed to export report, please try again');
      showToast?.('Failed to export report, please try again', analyticsErrorMessage(err), 'error');
    } finally {
      setExporting(false);
      setProgress(null);
    }
  };

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" onClick={handleExport} disabled={exporting} className={buttonClass}>
        {exporting ? 'Exporting…' : label}
      </button>
      {exporting && <ExportProgress percent={progress} />}
      {error && (
        <span role="alert" className="text-xs text-rose-600">
          {error}
        </span>
      )}
    </span>
  );
}

/** Step 254: Export Report with CSV / JSON format choice. */
export function ExportReportButton({
  eventId,
  params,
}: {
  eventId: string;
  params: AnalyticsRangeParams;
}) {
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleExport = async (format: 'csv' | 'json') => {
    if (!confirmLargeExport(params)) {
      if (!isValidAnalyticsRange(params)) setError('End date must be on or after start date.');
      return;
    }
    setExporting(format);
    setProgress(null);
    setError(null);
    try {
      const { blob, filename } = await analyticsService.exportReport(eventId, params, format, setProgress);
      downloadCsvFile(blob, filename);
      track('Analytics Report Exported', { event_id: eventId, format });
      showToast?.('Report exported successfully', filename, 'success');
    } catch (err) {
      captureUnexpected(err, { area: 'analytics', action: 'export-report' });
      setError('Failed to export report, please try again');
      showToast?.('Failed to export report, please try again', analyticsErrorMessage(err), 'error');
    } finally {
      setExporting(null);
      setProgress(null);
    }
  };

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <span className="inline-flex items-center gap-1" role="group" aria-label="Export Report">
        <span className="text-xs font-semibold text-slate-500">Export Report</span>
        <button type="button" onClick={() => handleExport('csv')} disabled={exporting !== null} className={buttonClass}>
          {exporting === 'csv' ? 'Exporting…' : 'CSV'}
        </button>
        <button type="button" onClick={() => handleExport('json')} disabled={exporting !== null} className={buttonClass}>
          {exporting === 'json' ? 'Exporting…' : 'JSON'}
        </button>
      </span>
      {exporting !== null && <ExportProgress percent={progress} />}
      {error && (
        <span role="alert" className="text-xs text-rose-600">
          {error}
        </span>
      )}
    </span>
  );
}

export { buttonClass as analyticsButtonClass };

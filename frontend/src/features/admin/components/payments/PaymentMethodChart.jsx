import React from 'react';
import { formatMoney, humanStatus, humanMethod } from './paymentFormat';

// SUCCESSFUL gross by payment method (failed/pending excluded
// server-side), grouped per currency so bars are never compared
// across currencies, plus the daily series as a labelled list.
export const PaymentMethodChart = ({ loading, report, chart }) => {
  if (loading && !report && !(chart || []).length) return <div className="animate-pulse h-32 bg-slate-100 rounded-2xl" role="status" aria-label="Loading payment method chart" />;
  const byMethod = report?.byMethod ?? [];
  const fallbackCurrency = report?.currency ?? 'NGN';
  const currencies = [...new Set(byMethod.map((r) => r.currency ?? fallbackCurrency))].sort();
  const daily = (chart ?? []).slice(-14);
  return (
    <div>
      <div className="text-sm font-semibold text-slate-900">Successful Gross by Payment Method</div>
      <p className="text-xs text-slate-500 mt-0.5">Success and refunded payments only — failed and pending attempts are excluded.</p>
      {byMethod.length === 0 ? (
        <div className="mt-2 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500">No successful payments in range for the current filters.</div>
      ) : currencies.map((currency) => {
        const rows = byMethod.filter((r) => (r.currency ?? fallbackCurrency) === currency);
        const maxGross = Math.max(0, ...rows.map((r) => Number(r.gross) || 0));
        return (
          <div key={currency} className="mt-3">
            <div className="w-fit rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-bold tracking-wide text-indigo-800">{currency}</div>
            <div className="mt-2 space-y-2">
              {rows.map((row) => (
                <div key={`${currency}-${row.paymentMethod ?? 'unknown'}`} className="flex items-center gap-3 text-sm">
                  <span className="w-24 min-w-0 shrink truncate text-slate-600 sm:w-32">{humanMethod(row.paymentMethod ?? 'unknown')} ({row.count})</span>
                  <div className="min-w-0 flex-1 h-4 overflow-hidden bg-slate-100 rounded-full" role="img"
                    aria-label={`${humanMethod(row.paymentMethod ?? 'unknown')} successful gross ${formatMoney(row.gross, currency)}`}>
                    <div className="h-4 rounded-full bg-gradient-to-r from-indigo-600 to-violet-500"
                      style={{ width: maxGross > 0 ? `${((Number(row.gross) || 0) / maxGross) * 100}%` : '0%' }} />
                  </div>
                  <span className="shrink-0 text-right font-semibold tabular-nums text-slate-900 sm:w-36">
                    {formatMoney(row.gross, currency)}
                    {Number(row.refunded) > 0 && (
                      <span className="block text-xs text-slate-500">refunded {formatMoney(row.refunded, currency)}</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
      {daily.length > 0 && (
        <div className="mt-4">
          <div className="text-sm font-semibold text-slate-900">Daily volume (successful)</div>
          <ul className="mt-1 text-sm text-slate-600 space-y-1">
            {daily.map((point) => {
              const currency = point.currency ?? fallbackCurrency;
              return (
                <li key={`${point.day}-${point.status}-${currency}`}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 rounded-xl bg-slate-50 px-3 py-1.5">
                  <span>{new Date(`${point.day}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} · {humanStatus(point.status)} ({currency})</span>
                  <span className="font-medium tabular-nums text-slate-900">
                    {point.count} payments · gross {formatMoney(point.gross, currency)}
                    {Number(point.refunded) > 0 ? ` · refunded ${formatMoney(point.refunded, currency)}` : ''}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
};

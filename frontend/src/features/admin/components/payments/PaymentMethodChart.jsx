import React from 'react';
import { formatMoney, humanStatus } from './paymentFormat';

// SUCCESSFUL gross by payment method (failed/pending excluded
// server-side), grouped per currency so bars are never compared
// across currencies, plus the daily series as a labelled list.
export const PaymentMethodChart = ({ loading, report, chart }) => {
  if (loading && !report && !(chart || []).length) return <div className="animate-pulse h-32 bg-gray-100 rounded" />;
  const byMethod = report?.byMethod ?? [];
  const fallbackCurrency = report?.currency ?? 'NGN';
  const currencies = [...new Set(byMethod.map((r) => r.currency ?? fallbackCurrency))].sort();
  const daily = (chart ?? []).slice(-14);
  return (
    <div>
      <div className="text-sm font-semibold text-gray-900">Successful Gross by Payment Method</div>
      <p className="text-xs text-gray-500 mt-0.5">Success and refunded payments only — failed and pending attempts are excluded.</p>
      {byMethod.length === 0 ? (
        <div className="text-sm text-gray-500 mt-1">No successful payments in range</div>
      ) : currencies.map((currency) => {
        const rows = byMethod.filter((r) => (r.currency ?? fallbackCurrency) === currency);
        const maxGross = Math.max(0, ...rows.map((r) => Number(r.gross) || 0));
        return (
          <div key={currency} className="mt-3">
            <div className="text-sm font-medium text-gray-900">{currency}</div>
            <div className="mt-2 space-y-2">
              {rows.map((row) => (
                <div key={`${currency}-${row.paymentMethod ?? 'unknown'}`} className="flex items-center gap-3 text-sm">
                  <span className="w-24 min-w-0 shrink truncate text-gray-600 sm:w-32">{row.paymentMethod ?? 'unknown'} ({row.count})</span>
                  <div className="min-w-0 flex-1 h-4 bg-gray-100 rounded" role="img"
                    aria-label={`${row.paymentMethod ?? 'unknown'} successful gross ${formatMoney(row.gross, currency)}`}>
                    <div className="h-4 bg-gray-900 rounded"
                      style={{ width: maxGross > 0 ? `${((Number(row.gross) || 0) / maxGross) * 100}%` : '0%' }} />
                  </div>
                  <span className="shrink-0 text-right text-gray-900 sm:w-36">
                    {formatMoney(row.gross, currency)}
                    {Number(row.refunded) > 0 && (
                      <span className="block text-xs text-gray-500">refunded {formatMoney(row.refunded, currency)}</span>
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
          <div className="text-sm font-semibold text-gray-900">Daily volume (successful)</div>
          <ul className="mt-1 text-sm text-gray-600 space-y-1">
            {daily.map((point) => {
              const currency = point.currency ?? fallbackCurrency;
              return (
                <li key={`${point.day}-${point.status}-${currency}`}>
                  {point.day} · {humanStatus(point.status)} ({currency}): {point.count} payments, gross {formatMoney(point.gross, currency)}
                  {Number(point.refunded) > 0 ? `, refunded ${formatMoney(point.refunded, currency)}` : ''}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
};

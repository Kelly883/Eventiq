import React from 'react';

// Bar visualization of gross by payment method (from report.byMethod),
// plus the daily chart series as a compact table. No chart lib needed.
export const PaymentMethodChart = ({ loading, report, chart }) => {
  if (loading && !report && !(chart || []).length) return <div className="animate-pulse h-32 bg-gray-100 rounded" />;
  const byMethod = report?.byMethod ?? [];
  const maxGross = Math.max(0, ...byMethod.map((row) => Number(row.gross) || 0));
  return (
    <div>
      <div className="text-sm font-semibold text-gray-900">Gross by Payment Method</div>
      {byMethod.length === 0 ? (
        <div className="text-sm text-gray-500 mt-1">No payments in range</div>
      ) : (
        <div className="mt-2 space-y-2">
          {byMethod.map((row) => (
            <div key={row.paymentMethod ?? 'unknown'} className="flex items-center gap-3 text-sm">
              <span className="w-32 text-gray-600">{row.paymentMethod ?? 'unknown'} ({row.count})</span>
              <div className="flex-1 h-4 bg-gray-100 rounded">
                <div
                  className="h-4 bg-gray-900 rounded"
                  style={{ width: maxGross > 0 ? `${((Number(row.gross) || 0) / maxGross) * 100}%` : '0%' }}
                />
              </div>
              <span className="w-28 text-right text-gray-900">{row.gross}</span>
            </div>
          ))}
        </div>
      )}
      {(chart ?? []).length > 0 && (
        <div className="mt-4">
          <div className="text-sm font-semibold text-gray-900">Daily volume</div>
          <ul className="mt-1 text-sm text-gray-600 space-y-1">
            {chart.slice(-14).map((point) => (
              <li key={`${point.day}-${point.status}`}>
                {point.day} · {point.status}: {point.count} payments, gross {point.gross}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

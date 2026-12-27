import React from 'react';
import { formatMoney, humanStatus, sumMoney, SUCCESS_STATES } from './paymentFormat';

// Per-currency reconciliation: amounts in different currencies are
// never summed or compared together. Falls back to the legacy
// byStatus (default currency) when byCurrency is absent.
export const ReconciliationReport = ({ loading, report }) => {
  if (loading && !report) return <div className="animate-pulse h-20 bg-gray-100 rounded" />;
  const byCurrency = report?.byCurrency && Object.keys(report.byCurrency).length > 0
    ? report.byCurrency
    : (report?.byStatus && Object.keys(report.byStatus).length > 0
      ? { [report.currency ?? 'NGN']: report.byStatus }
      : {});
  const currencies = Object.entries(byCurrency).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div>
      <div className="text-sm font-semibold text-gray-900">Reconciliation Report</div>
      {currencies.length === 0 ? (
        <div className="text-sm text-gray-500 mt-1">No payments in range</div>
      ) : currencies.map(([currency, byStatus]) => {
        const statuses = Object.entries(byStatus);
        const successRows = statuses.filter(([s]) => SUCCESS_STATES.includes(s)).map(([, r]) => r);
        const kpis = [
          ['Payments', String(statuses.reduce((n, [, r]) => n + (r.count ?? 0), 0))],
          ['Successful gross', formatMoney(sumMoney(successRows.map((r) => r.gross)), currency)],
          ['Fees', formatMoney(sumMoney(successRows.map((r) => r.fees)), currency)],
          ['Net', formatMoney(sumMoney(successRows.map((r) => r.net)), currency)],
          ['Refunded', formatMoney(sumMoney(statuses.map(([, r]) => r.refunded)), currency)],
        ];
        return (
          <div key={currency} className="mt-3">
            <div className="text-sm font-medium text-gray-900">{currency}</div>
            <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-2" aria-label={`${currency} totals`}>
              {kpis.map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-gray-500">{label}</dt>
                  <dd className="text-sm font-semibold text-gray-900">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[480px] text-sm" aria-label={`Reconciliation by status in ${currency}`}>
                <thead><tr className="text-left text-gray-500 border-b">
                  <th scope="col" className="py-2 px-2">Status</th>
                  <th scope="col" className="py-2 px-2">Count</th>
                  <th scope="col" className="py-2 px-2">Gross</th>
                  <th scope="col" className="py-2 px-2">Fees</th>
                  <th scope="col" className="py-2 px-2">Net</th>
                  <th scope="col" className="py-2 px-2">Refunded</th>
                </tr></thead>
                <tbody>
                  {statuses.map(([status, row]) => (
                    <tr key={status} className="border-b">
                      <td className="py-2 px-2 font-medium text-gray-900">{humanStatus(status)}</td>
                      <td className="py-2 px-2 text-gray-600">{row.count}</td>
                      <td className="py-2 px-2 text-gray-600">{formatMoney(row.gross, currency)}</td>
                      <td className="py-2 px-2 text-gray-600">{formatMoney(row.fees, currency)}</td>
                      <td className="py-2 px-2 text-gray-600">{formatMoney(row.net, currency)}</td>
                      <td className="py-2 px-2 text-gray-600">{formatMoney(row.refunded ?? '0.00', currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </div>
  );
};

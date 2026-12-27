import React from 'react';
import { formatMoney, humanStatus, sumMoney, SUCCESS_STATES } from './paymentFormat';
import { StatusBadge } from '../common/StatusBadge';

// Per-currency reconciliation: amounts in different currencies are
// never summed or compared together. Falls back to the legacy
// byStatus (default currency) when byCurrency is absent.
export const ReconciliationReport = ({ loading, report }) => {
  if (loading && !report) return <div className="animate-pulse h-20 bg-slate-100 rounded-2xl" role="status" aria-label="Loading reconciliation report" />;
  const byCurrency = report?.byCurrency && Object.keys(report.byCurrency).length > 0
    ? report.byCurrency
    : (report?.byStatus && Object.keys(report.byStatus).length > 0
      ? { [report.currency ?? 'NGN']: report.byStatus }
      : {});
  const currencies = Object.entries(byCurrency).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div>
      <div className="text-sm font-semibold text-slate-900">Reconciliation Report</div>
      <p className="mt-0.5 text-xs text-slate-500">Totals are kept per currency — amounts in different currencies are never added together.</p>
      {currencies.length === 0 ? (
        <div className="mt-2 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500">No payments in range for the current filters.</div>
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
            <div className="w-fit rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-bold tracking-wide text-indigo-800">{currency}</div>
            <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" aria-label={`${currency} totals`}>
              {kpis.map(([label, value]) => (
                <div key={label} className="rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <dt className="text-xs font-medium text-slate-500">{label}</dt>
                  <dd className="mt-0.5 truncate text-base font-extrabold tabular-nums text-slate-900" title={value}>{value}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[480px] text-sm" aria-label={`Reconciliation by status in ${currency}`}>
                <thead><tr className="text-left text-xs uppercase tracking-wide text-slate-500 border-b border-slate-200">
                  <th scope="col" className="py-2 px-2">Status</th>
                  <th scope="col" className="py-2 px-2">Count</th>
                  <th scope="col" className="py-2 px-2">Gross</th>
                  <th scope="col" className="py-2 px-2">Fees</th>
                  <th scope="col" className="py-2 px-2">Net</th>
                  <th scope="col" className="py-2 px-2">Refunded</th>
                </tr></thead>
                <tbody>
                  {statuses.map(([status, row]) => (
                    <tr key={status} className="border-b border-slate-100">
                      <td className="py-2 px-2"><StatusBadge status={status} label={humanStatus(status)} /></td>
                      <td className="py-2 px-2 text-slate-600 tabular-nums">{row.count}</td>
                      <td className="py-2 px-2 text-slate-600 tabular-nums">{formatMoney(row.gross, currency)}</td>
                      <td className="py-2 px-2 text-slate-600 tabular-nums">{formatMoney(row.fees, currency)}</td>
                      <td className="py-2 px-2 text-slate-600 tabular-nums">{formatMoney(row.net, currency)}</td>
                      <td className="py-2 px-2 text-slate-600 tabular-nums">{formatMoney(row.refunded ?? '0.00', currency)}</td>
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

import React from 'react';
import {
  FRAUD_STATUS_BADGE_CLASSES,
  fraudStatusLabel,
  type FraudAlert,
  type FraudAlertStatus,
} from '../types/fraud';
import { formatFraudAmount, formatFraudDate } from '../utils/fraudFormatters';
import { RiskBadge } from './RiskBadge';

interface FraudAlertTableProps {
  alerts: FraudAlert[];
  page: number;
  lastPage: number;
  total: number;
  onPageChange: (page: number) => void;
  /** Receives the row element so the page can restore focus to it. */
  onRowClick: (alert: FraudAlert, rowElement: HTMLElement) => void;
}

export function StatusBadge({ status }: { status: string | null | undefined }) {
  const classes =
    FRAUD_STATUS_BADGE_CLASSES[status as FraudAlertStatus] ??
    'bg-slate-100 text-slate-700 border-slate-200';
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium border ${classes}`}
    >
      {fraudStatusLabel(status)}
    </span>
  );
}

/**
 * Server-paginated fraud alerts table. Loading / error / empty states
 * are owned by the dashboard page; this renders rows + pagination.
 */
const FraudAlertTable: React.FC<FraudAlertTableProps> = ({
  alerts,
  page,
  lastPage,
  total,
  onPageChange,
  onRowClick,
}) => (
  <div>
    <div className="overflow-x-auto" aria-label="Fraud alerts table">
      <table className="w-full rounded border border-slate-200">
        <thead>
          <tr className="border-b border-slate-300 bg-slate-50">
            {['User', 'Amount', 'Risk', 'Status', 'Date', 'Reference'].map((heading) => (
              <th
                key={heading}
                scope="col"
                className="p-3 text-left text-xs font-medium uppercase tracking-wide text-slate-600"
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {alerts.map((alert) => (
            <tr
              key={alert.id}
              data-fraud-alert-id={alert.id}
              tabIndex={0}
              role="button"
              aria-label={`Review fraud alert ${alert.id} for ${
                alert.user?.name || alert.user?.email || 'unknown user'
              }, status ${fraudStatusLabel(alert.status)}`}
              className="cursor-pointer border-b last:border-b-0 transition-colors hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
              onClick={(event) => onRowClick(alert, event.currentTarget)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onRowClick(alert, event.currentTarget);
                }
              }}
            >
              <td className="p-3">
                <span className="block font-medium text-slate-800">
                  {alert.user?.name || 'Unknown user'}
                </span>
                {alert.user?.email && (
                  <span className="block text-xs text-slate-500">{alert.user.email}</span>
                )}
              </td>
              <td className="p-3 font-medium text-slate-800">
                {formatFraudAmount(alert.amount, alert.currency)}
              </td>
              <td className="p-3">
                <RiskBadge riskLevel={alert.risk_level} riskScore={alert.risk_score} />
              </td>
              <td className="p-3">
                <StatusBadge status={alert.status} />
              </td>
              <td className="p-3 text-sm text-slate-500">{formatFraudDate(alert.created_at)}</td>
              <td className="p-3 text-sm text-slate-500">
                {alert.transaction_reference || alert.order?.reference || '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>

    <div className="mt-4 flex items-center justify-between" aria-label="Pagination">
      <p className="text-sm text-slate-500">
        {total} {total === 1 ? 'alert' : 'alerts'} · Page {page} of {Math.max(lastPage, 1)}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          aria-label="Previous page"
          className="rounded border px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:pointer-events-none disabled:opacity-50"
        >
          Previous
        </button>
        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={page >= lastPage}
          aria-label="Next page"
          className="rounded border px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:pointer-events-none disabled:opacity-50"
        >
          Next
        </button>
      </div>
    </div>
  </div>
);

export { FraudAlertTable };

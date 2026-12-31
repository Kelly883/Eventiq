import React, { useState } from 'react';
import {
  FRAUD_STATUS_BADGE_CLASSES,
  fraudStatusLabel,
  type FraudAlert,
  type FraudAlertStatus,
} from '../types/fraud';
import { formatFraudAmount, formatFraudDate } from '../utils/fraudFormatters';
import { RiskBadge } from './RiskBadge';
import { FraudFactorsDisplay } from './FraudFactorsDisplay';
import { VelocityMetricsPanel } from './VelocityMetricsPanel';

export type FraudSortField = 'created_at' | 'amount' | 'risk_score' | 'status' | 'order_id' | 'user_email';
interface FraudAlertTableProps {
  alerts: FraudAlert[];
  page: number;
  lastPage: number;
  total: number;
  onPageChange: (page: number) => void;
  /** Receives the row element so the page can restore focus to it. */
  onRowClick: (alert: FraudAlert, rowElement: HTMLElement) => void;
  isLoading?: boolean;
  /** PRD 202 bulk review selection (reviewable rows only). */
  selectedIds?: ReadonlySet<string | number>;
  onToggleSelect?: (alert: FraudAlert, checked: boolean) => void;
  sortBy?: FraudSortField;
  sortOrder?: 'asc' | 'desc';
  onSort?: (field: FraudSortField) => void;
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
const FraudTransactionTable: React.FC<FraudAlertTableProps> = ({
  alerts,
  page,
  lastPage,
  total,
  onPageChange,
  onRowClick,
  isLoading = false,
  sortBy,
  sortOrder,
  onSort,
  selectedIds,
  onToggleSelect,
}) => {
  const [expandedId, setExpandedId] = useState<string | number | null>(null);
  const sortable = (label: string, field: FraudSortField) => (
    <th key={field} scope="col" aria-sort={sortBy === field ? (sortOrder === 'asc' ? 'ascending' : 'descending') : undefined}
      className="p-3 text-left text-xs font-medium uppercase tracking-wide text-slate-600">
      {onSort ? (
        <button type="button" onClick={() => onSort(field)} className="inline-flex min-h-[44px] items-center font-medium uppercase tracking-wide hover:text-indigo-700"
          aria-label={`Sort by ${label.toLowerCase()}`}>
          {label}{sortBy === field ? (sortOrder === 'asc' ? ' ▲' : ' ▼') : ''}
        </button>
      ) : label}
    </th>
  );
  if (isLoading && alerts.length === 0) {
    return (
      <div role="status" aria-label="Loading fraud alerts" className="space-y-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-12 animate-pulse rounded bg-slate-100" />
        ))}
      </div>
    );
  }
  return (
  <div>
    <div className="overflow-x-auto" aria-label="Fraud alerts table">
      <table className="w-full min-w-[760px] rounded border border-slate-200">
        <thead>
          <tr className="border-b border-slate-300 bg-slate-50">
            {onToggleSelect && <th scope="col" className="p-3"><span className="sr-only">Select for bulk review</span></th>}
            {sortable('Order ID', 'order_id')}
            {sortable('Buyer email', 'user_email')}
            {sortable('Amount', 'amount')}
            {sortable('Risk', 'risk_score')}
            {sortable('Status', 'status')}
            {sortable('Date', 'created_at')}
            <th scope="col" className="p-3 text-left text-xs font-medium uppercase tracking-wide text-slate-600">Reference</th>
            <th scope="col" className="p-3 text-left text-xs font-medium uppercase tracking-wide text-slate-600">
              <span className="sr-only">Details</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {alerts.map((alert) => (
            <React.Fragment key={alert.id}>
            <tr
              className="cursor-pointer border-b last:border-b-0 transition-colors hover:bg-slate-50"
              onClick={() => setExpandedId(expandedId === alert.id ? null : alert.id)}
            >
              {onToggleSelect && (
                <td className="p-3" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={`Select fraud alert ${alert.id} for bulk review`}
                    checked={selectedIds?.has(alert.id) ?? false}
                    disabled={!['pending', 'escalated', 'auto_blocked'].includes(alert.status)}
                    onChange={(e) => onToggleSelect(alert, e.target.checked)}
                  />
                </td>
              )}
              <td className="p-3 font-mono text-xs text-slate-700">
                {(alert.order?.id ?? alert.order_id) ? `#${String(alert.order?.id ?? alert.order_id).slice(0, 8)}` : '—'}
              </td>
              <td className="p-3">
                <span className="block font-medium text-slate-800">
                  {alert.user?.email || alert.user_email || 'Unknown buyer'}
                </span>
                {alert.user?.name && (
                  <span className="block text-xs text-slate-500">{alert.user.name}</span>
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
              <td className="p-3">
                <div className="flex gap-2">
                <button type="button"
                  data-fraud-alert-id={alert.id}
                  aria-label={`Review fraud alert ${alert.id} for ${alert.user?.name || alert.user?.email || 'unknown user'}, status ${fraudStatusLabel(alert.status)}`}
                  onClick={(e) => { e.stopPropagation(); onRowClick(alert, e.currentTarget); }}
                  className="min-h-[44px] inline-flex items-center justify-center rounded bg-indigo-600 px-2 py-1 text-xs font-medium text-white hover:bg-indigo-700">
                  Review
                </button>
                <button type="button"
                  aria-expanded={expandedId === alert.id}
                  aria-label={`${expandedId === alert.id ? 'Hide' : 'Show'} details for fraud alert ${alert.id}`}
                  onClick={(e) => { e.stopPropagation(); setExpandedId(expandedId === alert.id ? null : alert.id); }}
                  className="min-h-[44px] inline-flex items-center justify-center rounded border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-50">
                  {expandedId === alert.id ? 'Hide' : 'Details'}
                </button>
                </div>
              </td>
            </tr>
            {expandedId === alert.id && (
              <tr className="border-b bg-slate-50">
                <td colSpan={onToggleSelect ? 9 : 8} className="p-4">
                  <div className="grid gap-4 md:grid-cols-2">
                    <div>
                      <h3 className="mb-2 text-sm font-bold text-slate-800">Risk factors</h3>
                      <FraudFactorsDisplay factors={alert.factors} />
                    </div>
                    <div>
                      <h3 className="mb-2 text-sm font-bold text-slate-800">Buyer / device / payment</h3>
                      <ul className="space-y-1 text-sm text-slate-600">
                        <li>IP: {alert.ip_address || '—'}</li>
                        <li>Device fingerprint: {alert.device_fingerprint || '—'}</li>
                        <li>Payment: {[alert.gateway, alert.payment_method, alert.card_country].filter(Boolean).join(' · ') || '—'}</li>
                        <li>Order: {alert.order ? `#${alert.order.id}` : '—'}</li>
                      </ul>
                    </div>
                    <div>
                      <h3 className="mb-2 text-sm font-bold text-slate-800">Velocity</h3>
                      <VelocityMetricsPanel velocityMetrics={alert.velocity_metrics} currency={alert.currency || undefined} />
                    </div>
                  </div>
                </td>
              </tr>
            )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>

    <div className="mt-4 flex flex-wrap items-center justify-between gap-2" aria-label="Pagination">
      <p className="text-sm text-slate-500">
        {total} {total === 1 ? 'alert' : 'alerts'} · Page {page} of {Math.max(lastPage, 1)}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          aria-label="Previous page"
          className="min-h-[44px] inline-flex items-center justify-center rounded border px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:pointer-events-none disabled:opacity-50"
        >
          Previous
        </button>
        <button
          type="button"
          onClick={() => onPageChange(page + 1)}
          disabled={page >= lastPage}
          aria-label="Next page"
          className="min-h-[44px] inline-flex items-center justify-center rounded border px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:pointer-events-none disabled:opacity-50"
        >
          Next
        </button>
      </div>
    </div>
  </div>
  );
};

export { FraudTransactionTable };
export { FraudTransactionTable as FraudAlertTable };
export default FraudTransactionTable;

import React, { useState } from 'react';
import {
  FRAUD_ALERT_STATUSES,
  FRAUD_RISK_LEVELS,
  FRAUD_STATUS_LABELS,
  FRAUD_RISK_LABELS,
  FRAUD_REASONS,
  type FraudReason,
  type FraudAlertFilters,
  type FraudAlertStatus,
  type FraudRiskLevel,
} from '../types/fraud';

interface FilterBarProps {
  filters: FraudAlertFilters;
  onFilterChange: (filters: FraudAlertFilters) => void;
}

/**
 * Controlled filter bar for the fraud alerts list: search + status +
 * risk level, exactly the filters the backend contract accepts.
 */
const DATE_RANGE_ERROR = 'End date must be on or after the start date.';

const FilterBar: React.FC<FilterBarProps> = ({ filters, onFilterChange }) => {
  // Step 328: an end-before-start range is rejected locally (alert,
  // nothing emitted) instead of silently querying an empty range the
  // backend now 422s. The attempted value is not in props (controlled
  // component), so the error is local state until a valid date emits.
  const [dateRangeError, setDateRangeError] = useState<string | null>(null);
  const rangeError =
    dateRangeError ??
    (filters.start_date && filters.end_date && filters.end_date < filters.start_date
      ? DATE_RANGE_ERROR
      : null);
  const changeDate = (field: 'start_date' | 'end_date', value: string) => {
    const next = { ...filters, [field]: value || undefined };
    if (next.start_date && next.end_date && next.end_date < next.start_date) {
      setDateRangeError(DATE_RANGE_ERROR);
      return;
    }
    setDateRangeError(null);
    onFilterChange(next);
  };
  const hasActiveFilters = Boolean(filters.search || filters.status || filters.risk_level || filters.start_date || filters.end_date || filters.gateway || filters.reason);
  const selectClass =
    'min-h-[44px] w-full rounded border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500';

  return (
    <div className="bg-white rounded-xl p-4 shadow-sm border mb-6" aria-label="Fraud filters">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="lg:col-span-2">
          <label htmlFor="fraud-search" className="block text-sm font-medium text-slate-600 mb-1">
            Search
          </label>
          <input
            id="fraud-search"
            type="search"
            className={selectClass}
            value={filters.search ?? ''}
            onChange={(e) =>
              onFilterChange({ ...filters, search: e.target.value || undefined })
            }
            placeholder="Search by user, email or reference…"
            aria-label="Search fraud alerts"
          />
        </div>

        <div>
          <label htmlFor="fraud-status" className="block text-sm font-medium text-slate-600 mb-1">
            Status
          </label>
          <select
            id="fraud-status"
            className={selectClass}
            value={filters.status ?? ''}
            onChange={(e) =>
              onFilterChange({
                ...filters,
                status: (e.target.value || undefined) as FraudAlertStatus | undefined,
              })
            }
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            {FRAUD_ALERT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {FRAUD_STATUS_LABELS[status]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="fraud-risk" className="block text-sm font-medium text-slate-600 mb-1">
            Risk Level
          </label>
          <select
            id="fraud-risk"
            className={selectClass}
            value={filters.risk_level ?? ''}
            onChange={(e) =>
              onFilterChange({
                ...filters,
                risk_level: (e.target.value || undefined) as FraudRiskLevel | undefined,
              })
            }
            aria-label="Filter by risk level"
          >
            <option value="">All risk levels</option>
            {FRAUD_RISK_LEVELS.map((level) => (
              <option key={level} value={level}>
                {FRAUD_RISK_LABELS[level]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="fraud-gateway" className="block text-sm font-medium text-slate-600 mb-1">Payment method</label>
          <select id="fraud-gateway" className={selectClass} value={filters.gateway ?? ''}
            onChange={(e) => onFilterChange({ ...filters, gateway: e.target.value || undefined })}
            aria-label="Filter by payment gateway">
            <option value="">All gateways</option>
            <option value="paystack">Paystack</option>
            <option value="flutterwave">Flutterwave</option>
          </select>
        </div>
        <div>
          <label htmlFor="fraud-reason" className="block text-sm font-medium text-slate-600 mb-1">Reason</label>
          <select id="fraud-reason" className={selectClass} value={filters.reason ?? ''}
            onChange={(e) => onFilterChange({ ...filters, reason: (e.target.value || undefined) as FraudReason | undefined })}
            aria-label="Filter by reason">
            <option value="">All reasons</option>
            {FRAUD_REASONS.map((reason) => (
              <option key={reason} value={reason}>{reason.replace(/_/g, ' ')}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="fraud-start-date" className="block text-sm font-medium text-slate-600 mb-1">From date</label>
          <input id="fraud-start-date" type="date" className={selectClass} value={filters.start_date ?? ''}
            max={filters.end_date || undefined}
            aria-invalid={Boolean(rangeError)}
            onChange={(e) => changeDate('start_date', e.target.value)} />
        </div>
        <div>
          <label htmlFor="fraud-end-date" className="block text-sm font-medium text-slate-600 mb-1">To date</label>
          <input id="fraud-end-date" type="date" className={selectClass} value={filters.end_date ?? ''}
            min={filters.start_date || undefined}
            aria-invalid={Boolean(rangeError)}
            onChange={(e) => changeDate('end_date', e.target.value)} />
          {rangeError && (
            <p className="mt-1 text-xs text-red-600" role="alert">{rangeError}</p>
          )}
        </div>
      </div>

      {hasActiveFilters && (
        <button
          type="button"
          onClick={() => { setDateRangeError(null); onFilterChange({}); }}
          className="min-h-[44px] inline-flex items-center justify-center mt-3 text-sm font-medium text-indigo-600 hover:text-indigo-800 transition-colors"
          aria-label="Clear all filters"
        >
          Clear all filters
        </button>
      )}
    </div>
  );
};

export { FilterBar };

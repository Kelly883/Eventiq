import React, { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '../../../lib/api';
import { fraudApi, fraudErrorMessage } from '../services/fraudApi';
import {
  FRAUD_ACTION_LABELS,
  FRAUD_RISK_LABELS,
  FRAUD_RISK_LEVELS,
  fraudStatusLabel,
} from '../types/fraud';
import { formatFlaggedRate, formatRiskScore } from '../utils/fraudFormatters';
import { FilterBar } from '../components/FilterBar';
import { FraudTransactionTable } from '../components/FraudTransactionTable';
import { FraudMetricCard } from '../components/FraudMetricCard';
import FraudAlertReviewModal from './FraudAlertReviewModal';

const PER_PAGE = 15;
const SEARCH_DEBOUNCE_MS = 300;

function StatsSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading fraud statistics"
      className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5"
    >
      {Array.from({ length: 10 }).map((_, i) => (
        <div key={i} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="h-3 w-1/2 animate-pulse rounded bg-slate-200" />
          <div className="mt-2 h-7 w-1/3 animate-pulse rounded bg-slate-200" />
        </div>
      ))}
    </div>
  );
}

const FraudDetectionDashboardPage = () => {
  const [filters, setFilters] = useState({});
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);

  const [alerts, setAlerts] = useState([]);
  const [meta, setMeta] = useState({ current_page: 1, last_page: 1, per_page: PER_PAGE, total: 0 });
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');

  const [stats, setStats] = useState(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState('');

  const [selected, setSelected] = useState(null); // { alert, rowElement }
  const headingRef = useRef(null);
  const listRequestRef = useRef(0);
  const statsRequestRef = useRef(0);

  // Debounce the search box; status/risk apply immediately. Any filter
  // change returns to page 1.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(filters.search ?? ''), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [filters.search]);

  const handleFilterChange = useCallback((next) => {
    setFilters(next);
    setPage(1);
  }, []);

  const fetchAlerts = useCallback(async () => {
    const requestId = ++listRequestRef.current;
    setListLoading(true);
    try {
      const result = await fraudApi.listAlerts({
        search: debouncedSearch || undefined,
        status: filters.status,
        risk_level: filters.risk_level,
        start_date: filters.start_date,
        end_date: filters.end_date,
        gateway: filters.gateway,
        sort_by: filters.sort_by,
        sort_order: filters.sort_order,
        page,
        per_page: PER_PAGE,
      });
      if (requestId !== listRequestRef.current) return; // superseded
      setAlerts(result.data);
      setMeta(result.meta);
      setListError('');
    } catch (err) {
      if (requestId !== listRequestRef.current) return;
      // A failed load is an error state, never an empty "no alerts" list.
      setListError(fraudErrorMessage(err, 'Failed to load fraud alerts. Please try again.'));
    } finally {
      if (requestId === listRequestRef.current) setListLoading(false);
    }
  }, [debouncedSearch, filters.status, filters.risk_level, filters.start_date, filters.end_date, filters.gateway, filters.sort_by, filters.sort_order, page]);

  const fetchStats = useCallback(async () => {
    const requestId = ++statsRequestRef.current;
    setStatsLoading(true);
    try {
      const result = await fraudApi.getStats();
      if (requestId !== statsRequestRef.current) return;
      setStats(result);
      setStatsError('');
    } catch (err) {
      if (requestId !== statsRequestRef.current) return;
      setStatsError(fraudErrorMessage(err, 'Failed to load fraud statistics.'));
    } finally {
      if (requestId === statsRequestRef.current) setStatsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAlerts();
  }, [fetchAlerts]);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  const restoreFocusToRow = useCallback((alertId, rowElement) => {
    requestAnimationFrame(() => {
      // After a refetch the row is a new DOM node — find it by id first,
      // then fall back to the invoking element, then the page heading.
      const freshRow = document.querySelector(`[data-fraud-alert-id="${alertId}"]`);
      const target =
        freshRow ||
        (rowElement && document.contains(rowElement) ? rowElement : null) ||
        headingRef.current;
      target?.focus();
    });
  }, []);

  const handleRowClick = useCallback((alert, rowElement) => {
    setSelected({ alert, rowElement });
  }, []);

  const handleCloseModal = useCallback(() => {
    setSelected((current) => {
      if (current) restoreFocusToRow(current.alert.id, current.rowElement);
      return null;
    });
  }, [restoreFocusToRow]);

  // Throws on failure so the modal stays open with the error; on success
  // closes, refetches list AND stats, toasts, and restores focus.
  const handleReview = useCallback(
    async (action, note) => {
      if (!selected) return;
      const { alert, rowElement } = selected;
      const updated = await fraudApi.reviewAlert(alert.id, action, note);
      await Promise.all([fetchAlerts(), fetchStats()]);
      setSelected(null);
      showToast(
        'Alert reviewed',
        `Alert #${alert.id} ${fraudStatusLabel(updated?.status).toLowerCase()} (${FRAUD_ACTION_LABELS[action].toLowerCase()}).`,
        'success',
      );
      restoreFocusToRow(alert.id, rowElement);
    },
    [selected, fetchAlerts, fetchStats, restoreFocusToRow],
  );

  const hasActiveFilters = Boolean(filters.search || filters.status || filters.risk_level || filters.start_date || filters.end_date || filters.gateway);
  const showListSkeleton = listLoading && alerts.length === 0 && !listError;

  return (
    <div className="min-h-screen bg-slate-50 p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-8 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="text-3xl font-extrabold tracking-tight text-slate-900 focus:outline-none"
            >
              Fraud Detection Dashboard
            </h1>
            <p className="mt-2 text-sm text-slate-500">
              Monitor and review flagged transactions to ensure platform security.
            </p>
          </div>
          <span className="flex items-center gap-1.5 self-start rounded-full border border-indigo-100 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-600">
            <span className="h-2 w-2 rounded-full bg-indigo-500" />
            Admin view
          </span>
        </div>

        {/* Stats */}
        {statsLoading && !stats ? (
          <StatsSkeleton />
        ) : statsError && !stats ? (
          <div
            role="alert"
            className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4"
          >
            <p className="text-sm font-medium text-red-700">{statsError}</p>
            <button
              type="button"
              onClick={fetchStats}
              className="rounded border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-100 focus:outline-none focus:ring-2 focus:ring-red-400"
            >
              Retry statistics
            </button>
          </div>
        ) : stats ? (
          <>
            <div className="mb-4 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5" aria-label="Fraud statistics">
              <FraudMetricCard title="Total checks" value={stats.total_checks} />
              <FraudMetricCard title="Pending" value={stats.pending} color="text-amber-600" />
              <FraudMetricCard title="Approved" value={stats.approved} color="text-green-600" />
              <FraudMetricCard title="Rejected" value={stats.rejected} color="text-red-600" />
              <FraudMetricCard title="Dismissed" value={stats.dismissed} />
              <FraudMetricCard title="Escalated" value={stats.escalated} color="text-purple-600" />
              <FraudMetricCard title="Auto-blocked" value={stats.auto_blocked} color="text-rose-600" />
              <FraudMetricCard title="Flagged rate" value={formatFlaggedRate(stats.flagged_rate)} />
              <FraudMetricCard title="Avg risk score" value={formatRiskScore(stats.avg_risk_score)} />
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  By risk level
                </p>
                <ul className="mt-1 space-y-0.5 text-sm text-slate-700">
                  {FRAUD_RISK_LEVELS.map((level) => (
                    <li key={level} className="flex justify-between">
                      <span>{FRAUD_RISK_LABELS[level]}</span>
                      <span className="font-semibold">{stats.by_risk_level?.[level] ?? 0}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            {statsError && (
              <p role="alert" className="mb-4 text-sm text-red-600">
                {statsError} Showing the last loaded statistics.
              </p>
            )}
          </>
        ) : null}

        <FilterBar filters={filters} onFilterChange={handleFilterChange} />

        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm" aria-busy={listLoading}>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-bold text-slate-800">Fraud Alerts</h2>
            {listLoading && alerts.length > 0 && (
              <span role="status" className="text-sm text-slate-500">
                Updating…
              </span>
            )}
          </div>

          {showListSkeleton ? (
            <div role="status" aria-label="Loading fraud alerts" className="space-y-3">
              <p className="text-sm text-slate-500">Loading fraud alerts…</p>
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-12 animate-pulse rounded bg-slate-100" />
              ))}
            </div>
          ) : listError ? (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-6 text-center">
              <p className="font-medium text-red-700">Couldn’t load fraud alerts</p>
              <p className="mt-1 text-sm text-red-600">{listError}</p>
              <button
                type="button"
                onClick={fetchAlerts}
                className="mt-4 rounded border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-100 focus:outline-none focus:ring-2 focus:ring-red-400"
              >
                Retry
              </button>
            </div>
          ) : alerts.length === 0 ? (
            <div className="p-6 text-center" role="status">
              <p className="font-medium text-slate-700">
                {hasActiveFilters ? 'No fraud alerts match these filters' : 'No fraud alerts'}
              </p>
              <p className="mt-1 text-sm text-slate-500">
                {hasActiveFilters
                  ? 'Try a different search, status or risk level.'
                  : 'Flagged transactions will appear here for review.'}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => handleFilterChange({})}
                  className="mt-4 rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <FraudTransactionTable
              alerts={alerts}
              isLoading={listLoading}
              sortBy={filters.sort_by || 'created_at'}
              sortOrder={filters.sort_order || 'desc'}
              onSort={(field) => handleFilterChange({
                ...filters,
                sort_by: field,
                sort_order: filters.sort_by === field && filters.sort_order !== 'asc' ? 'asc' : 'desc',
              })}
              page={meta.current_page}
              lastPage={meta.last_page}
              total={meta.total}
              onPageChange={setPage}
              onRowClick={handleRowClick}
            />
          )}
        </div>

        {selected && (
          <FraudAlertReviewModal
            alertId={selected.alert.id}
            initialAlert={selected.alert}
            onClose={handleCloseModal}
            onReview={handleReview}
          />
        )}
      </div>
    </div>
  );
};

export default FraudDetectionDashboardPage;

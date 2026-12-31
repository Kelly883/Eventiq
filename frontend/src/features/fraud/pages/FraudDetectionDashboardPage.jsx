import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { showToast, showToastWithAction } from '../../../lib/api';
import { fraudApi, fraudErrorMessage } from '../services/fraudApi';
import {
  FRAUD_ACTION_LABELS,
  FRAUD_RISK_LABELS,
  FRAUD_RISK_LEVELS,
  fraudStatusLabel,
} from '../types/fraud';
import { formatFlaggedRate, formatRiskScore } from '../utils/fraudFormatters';
import { FilterBar } from '../components/FilterBar';
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';
import { FraudTransactionTable } from '../components/FraudTransactionTable';
import { FraudMetricCard } from '../components/FraudMetricCard';
import FraudAlertReviewModal from './FraudAlertReviewModal';
import { ConfirmationDialog } from '../components/ConfirmationDialog';
import { mergeById } from '../../../lib/mergeList';
import { captureUnexpected } from '../../../lib/monitoring';
import { escapeCsvCell } from '../../admin/utils/csv';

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

  const [searchParams, setSearchParams] = useSearchParams();
  const [selected, setSelected] = useState(null); // { alert, rowElement }
  const [deepLinkError, setDeepLinkError] = useState('');
  const deepLinkAttemptRef = useRef(null);
  const [bulkIds, setBulkIds] = useState(() => new Set());
  const [bulkAction, setBulkAction] = useState(null); // 'approve' | 'reject' pending confirm
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState('');
  const [realtime, setRealtime] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  // PRD 302: last filter/page view that loaded, for revert-on-failure.
  const lastGoodListRef = useRef(null);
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

  const fetchAlerts = useCallback(async (options = {}) => {
    const snapshot = {
      filters: {
        search: debouncedSearch,
        status: filters.status,
        risk_level: filters.risk_level,
        start_date: filters.start_date,
        end_date: filters.end_date,
        gateway: filters.gateway,
        reason: filters.reason,
        sort_by: filters.sort_by,
        sort_order: filters.sort_order,
      },
      page,
      search: debouncedSearch,
    };
    const requestId = ++listRequestRef.current;
    setListLoading(true);
    try {
      // Step 229: realtime polls always read page 1 (newest) and
      // merge; paging forward appends. Neither replaces the list.
      const fetchPage = options.realtime ? 1 : page;
      const result = await fraudApi.listAlerts({
        search: debouncedSearch || undefined,
        status: filters.status,
        risk_level: filters.risk_level,
        start_date: filters.start_date,
        end_date: filters.end_date,
        gateway: filters.gateway,
        reason: filters.reason,
        sort_by: filters.sort_by,
        sort_order: filters.sort_order,
        page: fetchPage,
        per_page: PER_PAGE,
      });
      if (requestId !== listRequestRef.current) return; // superseded
      if (options.realtime) {
        setAlerts((prev) => mergeById(prev, result.data, { prependNew: true }));
        setMeta((prev) => ({ ...result.meta, current_page: prev.current_page, last_page: result.meta.last_page }));
      } else if (page > 1) {
        setAlerts((prev) => mergeById(prev, result.data));
        setMeta(result.meta);
      } else {
        setAlerts(result.data);
        setMeta(result.meta);
      }
      setListError('');
      setAccessDenied(false);
      lastGoodListRef.current = snapshot;
    } catch (err) {
      if (requestId !== listRequestRef.current) return;
      // PRD 302: unexpected failures go to monitoring (no-op unconfigured).
      captureUnexpected(err, { area: 'fraud', action: 'list-alerts' });
      const status = err?.response?.status ?? null;
      const lastGood = lastGoodListRef.current;
      if (options.realtime) {
        // PRD 302: real-time failure warns, stops polling, keeps data.
        setRealtime(false);
        showToast('Real-time updates paused', 'Real-time updates paused due to a connection problem. Showing the last loaded transactions.', 'warning');
        return;
      }
      if (lastGood && JSON.stringify(lastGood) !== JSON.stringify(snapshot)) {
        // PRD 302: failed filter/page change keeps loaded transactions,
        // notifies, and reverts to the previous view.
        showToast('Could not update transactions', 'Showing your previous results. Please try again in a moment.', 'error');
        setFilters(lastGood.filters);
        setPage(lastGood.page);
        setDebouncedSearch(lastGood.search);
        return;
      }
      if (status === 403 && !lastGood) {
        setAccessDenied(true);
        return;
      }
      // A failed load is an error state, never an empty "no alerts" list.
      setListError(fraudErrorMessage(err, 'Failed to load fraud alerts. Please try again.'));
    } finally {
      if (requestId === listRequestRef.current) setListLoading(false);
    }
    }, [debouncedSearch, filters.status, filters.risk_level, filters.start_date, filters.end_date, filters.gateway, filters.reason, filters.sort_by, filters.sort_order, page]);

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
      captureUnexpected(err, { area: 'fraud', action: 'stats' });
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

  // PRD 202 real-time updates: opt-in 30s refresh of list + stats.
  useEffect(() => {
    if (!realtime) return undefined;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchAlerts({ realtime: true }); fetchStats();
    }, 30000);
    return () => clearInterval(timer);
  }, [realtime, fetchAlerts, fetchStats]);

  const toggleBulk = useCallback((alert, checked) => {
    setBulkIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(alert.id); else next.delete(alert.id);
      return next;
    });
  }, []);

  // Bulk review runs the real per-alert review endpoint sequentially and
  // reports partial failure honestly instead of claiming all succeeded.
  const runBulk = useCallback(async () => {
    const action = bulkAction;
    const ids = [...bulkIds];
    setBulkAction(null);
    if (!action || ids.length === 0) return;
    setBulkBusy(true);
    setBulkError('');
    const failures = [];
    for (const id of ids) {
      try { await fraudApi.reviewAlert(id, action); } catch (err) { captureUnexpected(err, { area: 'fraud', action: 'bulk-review' }); failures.push(id); }
    }
    setBulkIds(new Set(failures));
    await Promise.all([fetchAlerts(), fetchStats()]);
    window.dispatchEvent(new Event('eventiq:fraud-reviewed'));
    setBulkBusy(false);
    if (failures.length > 0) {
      setBulkError(`${ids.length - failures.length} of ${ids.length} alerts ${action === 'approve' ? 'approved' : 'rejected'}; ${failures.length} failed and remain selected.`);
    } else {
      showToast('Bulk review complete', `${ids.length} alert(s) ${action === 'approve' ? 'approved' : 'rejected'}.`, 'success');
    }
  }, [bulkAction, bulkIds, fetchAlerts, fetchStats]);

  const exportCsv = useCallback(() => {
    try {
    const esc = escapeCsvCell;
    const rows = [
      ['alert_id', 'order_id', 'amount', 'currency', 'buyer_email', 'timestamp', 'risk_score', 'risk_level', 'status', 'reason', 'gateway'],
      ...alerts.map((a) => [a.id, a.order?.id ?? '', a.amount ?? '', a.currency ?? '', a.user?.email ?? '', a.created_at ?? '', a.risk_score ?? '', a.risk_level ?? '', a.status ?? '', a.event_type ?? '', a.gateway ?? '']),
    ];
    const blob = new Blob([rows.map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'flagged-transactions.csv';
    link.click();
    URL.revokeObjectURL(url);
    } catch (err) {
      captureUnexpected(err, { area: 'fraud', action: 'export-csv' });
      // PRD 302: export failure toasts with a retry option.
      showToastWithAction('Export failed', 'Unable to export transactions. Please try again.', 'error', 'Retry', () => exportCsv());
    }
  }, [alerts]);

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
    // Keep the URL shareable: ?fraudEventId= opens this modal (PRD 258).
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('fraudEventId', String(alert.id));
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  const clearDeepLink = useCallback(() => {
    deepLinkAttemptRef.current = null;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('fraudEventId');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  // Deep link: /admin/fraud/dashboard?fraudEventId={id} opens the
  // review modal for that transaction; a deleted/invalid id shows a
  // dismissible notice instead of a blank modal or a crash.
  const fraudEventId = searchParams.get('fraudEventId');
  useEffect(() => {
    if (!fraudEventId) return;
    if (selected && String(selected.alert.id) === fraudEventId) return;
    if (deepLinkAttemptRef.current === fraudEventId) return;
    deepLinkAttemptRef.current = fraudEventId;
    let cancelled = false;
    fraudApi.getAlert(fraudEventId)
      .then((alert) => {
        if (!cancelled && alert) {
          setDeepLinkError('');
          setSelected({ alert, rowElement: null });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDeepLinkError('That flagged transaction could not be found — it may have been deleted or the link is invalid.');
        }
      });
    return () => { cancelled = true; };
  }, [fraudEventId, selected]);

  const handleCloseModal = useCallback(() => {
    setSelected((current) => {
      if (current) restoreFocusToRow(current.alert.id, current.rowElement);
      return null;
    });
    clearDeepLink();
  }, [restoreFocusToRow, clearDeepLink]);

  // Throws on failure so the modal stays open with the error; on success
  // closes, refetches list AND stats, toasts, and restores focus.
  const handleReview = useCallback(
    async (action, note) => {
      if (!selected) return;
      const { alert, rowElement } = selected;
      const updated = await fraudApi.reviewAlert(alert.id, action, note);
      await Promise.all([fetchAlerts(), fetchStats()]);
      setSelected(null);
      clearDeepLink();
      window.dispatchEvent(new Event('eventiq:fraud-reviewed'));
      showToast(
        'Alert reviewed',
        `Alert #${alert.id} ${fraudStatusLabel(updated?.status).toLowerCase()} (${FRAUD_ACTION_LABELS[action].toLowerCase()}).`,
        'success',
      );
      restoreFocusToRow(alert.id, rowElement);
    },
    [selected, fetchAlerts, fetchStats, restoreFocusToRow, clearDeepLink],
  );

  if (accessDenied) {
    return (
      <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
        <div role="alert" className="mx-auto max-w-2xl rounded-xl border border-red-200 bg-red-50 p-8 text-center">
          <h1 className="text-xl font-bold text-slate-900">Access Denied — only admins can view fraud dashboard</h1>
          <p className="mt-2 text-sm text-red-600">You do not have permission to view flagged transactions.</p>
          <Link to="/admin" className="min-h-[44px] mt-4 inline-block rounded border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-100">
            Back to admin dashboard
          </Link>
        </div>
      </div>
    );
  }

  const hasActiveFilters = Boolean(filters.search || filters.status || filters.risk_level || filters.start_date || filters.end_date || filters.gateway || filters.reason);
  const showListSkeleton = listLoading && alerts.length === 0 && !listError;

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <AdminPageHeader
          icon="🕵️"
          title="Fraud Detection Dashboard"
          subtitle="Monitor and review flagged transactions to ensure platform security."
          headingRef={headingRef}
          headingTabIndex={-1}
          actions={(
            <span className="flex items-center gap-1.5 rounded-full border border-indigo-100 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-600">
              <span className="h-2 w-2 rounded-full bg-indigo-500" />
              Admin view
            </span>
          )}
        />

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
              className="min-h-[44px] inline-flex items-center justify-center rounded border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-100 focus:outline-none focus:ring-2 focus:ring-red-400"
            >
              Retry statistics
            </button>
          </div>
        ) : stats ? (
          <>
            <div className="mb-4 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5" aria-label="Fraud statistics">
              <FraudMetricCard title="Flagged (24h)" value={stats.flagged_last_24h ?? '—'} color="text-amber-600" />
              <FraudMetricCard title="Blocked orders" value={stats.blocked_orders ?? stats.auto_blocked} color="text-rose-600" />
              <FraudMetricCard title="Total checks" value={stats.total_checks} />
              <FraudMetricCard title="Pending" value={stats.pending} color="text-amber-600" />
              <FraudMetricCard title="Approved" value={stats.approved} color="text-green-600" />
              <FraudMetricCard title="Rejected" value={stats.rejected} color="text-red-600" />
              <FraudMetricCard title="Dismissed" value={stats.dismissed} />
              <FraudMetricCard title="Escalated" value={stats.escalated} color="text-purple-600" />
              <FraudMetricCard title="Auto-blocked" value={stats.auto_blocked} color="text-rose-600" />
              <FraudMetricCard title="Flagged rate" value={formatFlaggedRate(stats.flagged_rate)} />
              <FraudMetricCard title="Avg risk score" value={formatRiskScore(stats.avg_risk_score)} />
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Risk score distribution">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Risk score distribution
                </p>
                <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
                  {FRAUD_RISK_LEVELS.map((level) => {
                    const count = stats.by_risk_level?.[level] ?? 0;
                    const total = FRAUD_RISK_LEVELS.reduce(
                      (sum, l) => sum + (stats.by_risk_level?.[l] ?? 0), 0);
                    const badge = {
                      low: 'bg-green-100 text-green-800 border-green-200',
                      medium: 'bg-amber-100 text-amber-800 border-amber-200',
                      high: 'bg-red-100 text-red-800 border-red-200',
                      critical: 'bg-red-600 text-white border-red-600',
                    }[level] ?? 'bg-slate-100 text-slate-700 border-slate-200';
                    const bar = {
                      low: 'bg-green-500', medium: 'bg-amber-500',
                      high: 'bg-red-500', critical: 'bg-red-700',
                    }[level] ?? 'bg-slate-400';
                    return (
                      <li key={level}>
                        <span className="flex items-center justify-between gap-2">
                          <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${badge}`}>
                            {FRAUD_RISK_LABELS[level]}
                          </span>
                          <span className="font-semibold tabular-nums">
                            {count}{total ? ` (${Math.round((count / total) * 100)}%)` : ''}
                          </span>
                        </span>
                        <span className="mt-0.5 block h-1.5 overflow-hidden rounded bg-slate-100" aria-hidden="true">
                          <span className={`block h-full rounded ${bar}`}
                            style={{ width: total ? `${(count / total) * 100}%` : '0%' }} />
                        </span>
                      </li>
                    );
                  })}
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
        {deepLinkError && (
          <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm font-medium text-amber-900">{deepLinkError}</p>
            <button type="button" onClick={() => { setDeepLinkError(''); clearDeepLink(); }}
              className="min-h-[44px] inline-flex items-center justify-center rounded border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-amber-900">
              Dismiss
            </button>
          </div>
        )}

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6" aria-busy={listLoading}>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-slate-800">Fraud Alerts</h2>
            {listLoading && alerts.length > 0 && (
              <span role="status" className="text-sm text-slate-500">
                Updating…
              </span>
            )}
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <input type="checkbox" checked={realtime} onChange={(e) => setRealtime(e.target.checked)} />
                Real-time updates
              </label>
              <button type="button" onClick={exportCsv} disabled={alerts.length === 0}
                className="min-h-[44px] inline-flex items-center justify-center rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                Export as CSV
              </button>
            </div>
          </div>
          {bulkIds.size > 0 && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-indigo-200 bg-indigo-50 p-3" role="region" aria-label="Bulk actions">
              <span className="text-sm font-medium text-indigo-900">{bulkIds.size} selected</span>
              <button type="button" disabled={bulkBusy} onClick={() => setBulkAction('approve')}
                className="min-h-[44px] inline-flex items-center justify-center rounded bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50">
                Allow selected
              </button>
              <button type="button" disabled={bulkBusy} onClick={() => setBulkAction('reject')}
                className="min-h-[44px] inline-flex items-center justify-center rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50">
                Keep hold on selected
              </button>
              <button type="button" disabled={bulkBusy} onClick={() => setBulkIds(new Set())}
                className="min-h-[44px] inline-flex items-center justify-center rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700">
                Clear selection
              </button>
              {bulkBusy && <span role="status" className="text-sm text-indigo-700">Reviewing…</span>}
            </div>
          )}
          {bulkError && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{bulkError}</p>}

          {listError && alerts.length > 0 && (
            <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {listError} Showing the last loaded transactions.
            </p>
          )}
          {showListSkeleton ? (
            <div role="status" aria-label="Loading fraud alerts" className="space-y-3">
              <p className="text-sm text-slate-500">Loading fraud alerts…</p>
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-12 animate-pulse rounded bg-slate-100" />
              ))}
            </div>
          ) : listError && alerts.length === 0 ? (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-6 text-center">
              <p className="font-medium text-red-700">Couldn’t load fraud alerts</p>
              <p className="mt-1 text-sm text-red-600">{listError}</p>
              <button
                type="button"
                onClick={fetchAlerts}
                className="min-h-[44px] inline-flex items-center justify-center mt-4 rounded border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-100 focus:outline-none focus:ring-2 focus:ring-red-400"
              >
                Retry
              </button>
            </div>
          ) : alerts.length === 0 ? (
            <div className="p-6 text-center" role="status">
              <p className="font-medium text-slate-700">
                {hasActiveFilters ? 'No fraud alerts match these filters' : 'No suspicious transactions detected'}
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
                  className="min-h-[44px] inline-flex items-center justify-center mt-4 rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500"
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
              selectedIds={bulkIds}
              onToggleSelect={toggleBulk}
            />
          )}
          {alerts.length > 0 && meta.current_page < meta.last_page && (
            <button type="button" disabled={listLoading}
              onClick={() => setPage((p) => p + 1)}
              className="min-h-[44px] inline-flex items-center justify-center mt-4 rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {listLoading ? 'Loading more…' : `Load more (${alerts.length} of ${meta.total})`}
            </button>
          )}
        </div>

        <ConfirmationDialog
          isOpen={bulkAction !== null}
          title={bulkAction === 'approve' ? 'Allow selected transactions?' : 'Keep hold on selected alerts?'}
          message={bulkAction === 'approve'
            ? `Allowing ${bulkIds.size} transaction(s) lifts their fraud holds. This outcome is final.`
            : `Keeping the hold on ${bulkIds.size} alert(s) leaves them blocked. This outcome is final.`}
          confirmText={bulkAction === 'approve' ? 'Allow selected' : 'Keep hold on selected'}
          isDangerous={bulkAction === 'reject'}
          isLoading={bulkBusy}
          onCancel={() => setBulkAction(null)}
          onConfirm={() => void runBulk()}
        />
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

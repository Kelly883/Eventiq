import React, { useMemo, useState } from 'react';
import { showToast } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { LoadingSpinner } from '../../common';
import { useRefunds } from '../hooks/useRefunds';
import { exportAdminRefundsCsv, getAdminRefund, refundApiError, validateAdminRefundFilters } from '../services/refundService';
import { formatRefundReason } from '../utils/statusFormatter';
import RefundStatusBadge from '../components/RefundStatusBadge';
import RefundFilterBar from '../components/RefundFilterBar';
import AdminRefundTable from '../components/AdminRefundTable';
import AdminMetricCard from '../components/AdminMetricCard';
import { ConfirmDialog } from '../../admin/components/common/ConfirmDialog';
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';
import { useUrlListState } from '../../admin/hooks/useUrlListState';
import { BreakdownChart } from '../../../components/BreakdownChart';

const AdminRefundDashboardPage = () => {
  const { loading: authLoading, checkAdminAccess } = useAuthContext();
  const isAdmin = checkAdminAccess();
  const { values: filters, setValues } = useUrlListState({
    page: 1,
    perPage: 20,
    status: '',
    eventId: '',
    search: '',
    reason: '',
    dateFrom: '',
    dateTo: '',
    amountMin: '',
    amountMax: '',
    sortBy: '',
    sortOrder: '',
  });
  const [selected, setSelected] = useState(null);
  const filterErrors = validateAdminRefundFilters(filters);
  const filtersValid = Object.keys(filterErrors).length === 0;
  const [adminNotes, setAdminNotes] = useState('');
  const [pendingAction, setPendingAction] = useState(null); // {kind, refund}
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState('');
  const [exporting, setExporting] = useState(false);

  const { refunds, meta, summary, loading, isRefetching, error, actingId, refetch, approve, reject, retry, loadMore, hasMore, isLoadingMore } = useRefunds({
    status: filters.status,
    eventId: filters.eventId,
    search: filters.search,
    reason: filters.reason,
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    amountMin: filters.amountMin,
    amountMax: filters.amountMax,
    perPage: filters.perPage,
    sortBy: filters.sortBy,
    sortOrder: filters.sortOrder,
    enabled: isAdmin && !authLoading && filtersValid,
  });

  // Detail view: row data first, then GET /admin/refunds/{id} merged in
  // when the backend provides it (404/405 keeps the row-only view).
  const viewRefund = async (refund) => {
    setSelected(refund);
    try {
      const detail = await getAdminRefund(refund.refundRequestId);
      if (detail) setSelected((prev) => (prev?.refundRequestId === refund.refundRequestId ? { ...prev, ...detail } : prev));
    } catch (err) {
      if (![404, 405].includes(err?.response?.status)) {
        showToast('Error', refundApiError(err, 'Failed to load refund detail.'), 'error');
      }
    }
  };

  // Metrics describe the current page only — the list endpoint returns
  // no platform-wide aggregates, so don't present these as totals.
  // Server summary = whole filtered set; page-derived fallback only
  // until it loads, labelled as such (never fake totals).
  const metrics = useMemo(() => {
    const pending = refunds.filter((r) => r.status === 'pending');
    return {
      scope: summary ? '' : ' (this page)',
      pending: summary?.pending_count ?? pending.length,
      pendingAmount: summary ? Number(summary.pending_amount) || 0
        : pending.reduce((sum, r) => sum + (Number(r.refundAmount) || 0), 0),
      currency: refunds[0]?.currency ?? 'NGN',
      failed: summary?.failed_count ?? refunds.filter((r) => r.status === 'failed').length,
      approvalRate: summary?.approval_rate ?? null,
      avgDays: summary?.avg_processing_days ?? null,
      byMethod: summary?.by_method ?? null,
    };
  }, [refunds, summary]);

  const toggleSelect = (refund) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (next.has(refund.refundRequestId)) next.delete(refund.refundRequestId);
    else next.add(refund.refundRequestId);
    return next;
  });

  // Bulk = sequential per-item calls to the existing endpoints, so
  // maker-checker/idempotency apply to every refund individually and
  // partial failures are reported, not hidden.
  const runBulk = async (kind) => {
    const targets = refunds.filter((r) => selectedIds.has(r.refundRequestId) && r.status === 'pending');
    if (!targets.length || bulkBusy) return;
    // Single reject requires a reason; bulk reject must not bypass it.
    if (kind === 'reject' && !adminNotes.trim()) {
      setActionError('Enter admin notes above — a reason is required to reject refunds.');
      return;
    }
    if (!window.confirm(`${kind === 'approve' ? 'Approve' : 'Reject'} ${targets.length} refund(s)? Each is processed individually; money movement cannot be undone.`)) return;
    setBulkBusy(true); setBulkResult(''); setActionError('');
    let ok = 0; const failures = [];
    for (const refund of targets) {
      try {
        if (kind === 'approve') await approve(refund.refundRequestId, { adminNotes });
        else await reject(refund.refundRequestId, { adminNotes });
        ok += 1;
      } catch (err) {
        failures.push(`${refund.referenceNumber || refund.refundRequestId}: ${refundApiError(err, 'failed')}`);
      }
    }
    setBulkResult(`Bulk ${kind}: ${ok} succeeded, ${failures.length} failed${failures.length ? ` — ${failures.join('; ')}` : ''}.`);
    setSelectedIds(new Set());
    setBulkBusy(false);
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try { await exportAdminRefundsCsv(filters); }
    catch (err) { showToast('Export failed', refundApiError(err, 'Export failed.'), 'error'); }
    finally { setExporting(false); }
  };

  const confirmAction = async (reason) => {
    if (!pendingAction || actionBusy) return;
    const { kind, refund } = pendingAction;
    const notes = reason || adminNotes;
    setActionBusy(true);
    setActionError('');
    try {
      if (kind === 'approve') await approve(refund.refundRequestId, { adminNotes: notes });
      else if (kind === 'reject') await reject(refund.refundRequestId, { adminNotes: notes });
      else await retry(refund.refundRequestId);
      showToast(
        'Success',
        kind === 'approve' ? 'Refund approved.' : kind === 'reject' ? 'Refund rejected.' : 'Refund processing retried.',
        'success',
      );
      setAdminNotes('');
      setPendingAction(null);
    } catch (err) {
      setActionError(refundApiError(err, 'Failed to update refund status.'));
    } finally {
      setActionBusy(false);
    }
  };

  const actionCopy = () => {
    if (!pendingAction) return {};
    const { kind, refund } = pendingAction;
    const amount = refund.formattedRefundAmount || `${refund.currency ?? 'NGN'} ${refund.refundAmount}`;
    const who = refund.user?.name ?? refund.userName ?? refund.user?.email ?? refund.guestEmail ?? 'the buyer';
    if (kind === 'approve') {
      return {
        title: `Approve refund of ${amount}?`,
        description: `This approves the refund to ${who} and starts payout processing to the original payment method. Money movement cannot be undone from this console.`,
        confirmLabel: 'Approve refund',
      };
    }
    if (kind === 'reject') {
      return {
        title: `Reject refund of ${amount}?`,
        description: `This rejects ${who}'s refund request. They may appeal. The reason is sent with the decision and recorded in the audit log.`,
        confirmLabel: 'Reject refund',
        destructive: true,
        requireReason: true,
      };
    }
    return {
      title: `Retry refund of ${amount}?`,
      description: `This re-attempts processing the failed refund to ${who} through the payment gateway.`,
      confirmLabel: 'Retry refund',
    };
  };

  if (authLoading) return <LoadingSpinner message="Loading admin refund dashboard..." />;
  if (!isAdmin) {
    return <div className="p-6 text-center"><h3>Access Denied - Only administrators can view the refund dashboard</h3></div>;
  }


  return (
    <div className="mx-auto max-w-7xl p-4 sm:p-6">
      <AdminPageHeader
        icon="💰"
        title="Admin Refund Dashboard"
        subtitle="Oversee all refund requests across the platform. Approve, reject, or retry failed refunds."
      />

      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-6">
        <AdminMetricCard name={`Pending${metrics.scope}`} value={metrics.pending} trend={metrics.pending ? 'up' : 'neutral'} />
        <AdminMetricCard name={`Pending amount${metrics.scope}`} value={`${metrics.currency} ${metrics.pendingAmount.toLocaleString()}`} />
        <AdminMetricCard name="Approval rate" value={metrics.approvalRate != null ? `${metrics.approvalRate}%` : '—'} />
        <AdminMetricCard name="Avg processing (days)" value={metrics.avgDays != null ? metrics.avgDays : '—'} />
        <AdminMetricCard name={`Failed${metrics.scope}`} value={metrics.failed} trend={metrics.failed ? 'down' : 'neutral'} />
        <AdminMetricCard name="Total matching" value={meta?.total ?? refunds.length} />
      </div>

      <RefundFilterBar
        filters={filters}
        errors={filterErrors}
        setFilters={(next) => {
          const { page: _page, perPage: _perPage, ...rest } = next;
          setValues(rest, { replace: rest.search !== filters.search });
        }}
      />
      {!filtersValid && (
        <p className="mb-4 text-sm text-red-600" role="alert">
          Fix the highlighted filter before results reload.
        </p>
      )}

      <div className="mb-4">
        <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="refund-admin-notes">
          Admin notes (sent with the next approve/reject)
        </label>
        <input id="refund-admin-notes" type="text" maxLength={1000} value={adminNotes}
          onChange={(e) => setAdminNotes(e.target.value)}
          placeholder="Optional note for the buyer / audit trail"
          className="min-h-[44px] w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
      </div>

      {loading && refunds.length === 0 ? (
        <LoadingSpinner message="Loading refund requests..." />
      ) : error && refunds.length === 0 ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-5" role="alert">
          <p className="text-sm font-medium text-red-800">{error}</p>
          <button type="button" onClick={refetch}
            className="min-h-[44px] inline-flex items-center justify-center mt-3 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">
            Try again
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">
              Couldn't refresh refunds ({error}). Showing the last loaded page.
            </div>
          )}
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <button type="button" onClick={handleExport} disabled={exporting}
              className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {exporting ? 'Exporting…' : 'Export as CSV'}
            </button>
            <span className="text-xs text-slate-500">{selectedIds.size} selected (pending only)</span>
            <button type="button" disabled={!selectedIds.size || bulkBusy} onClick={() => runBulk('approve')}
              className="min-h-[44px] inline-flex items-center justify-center rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700 disabled:opacity-50">
              {bulkBusy ? 'Working…' : 'Bulk approve'}
            </button>
            <button type="button" disabled={!selectedIds.size || bulkBusy} onClick={() => runBulk('reject')}
              className="min-h-[44px] inline-flex items-center justify-center rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50">
              Bulk reject
            </button>
            {metrics.byMethod && Object.keys(metrics.byMethod).length > 0 && (
              <BreakdownChart
                title="Refund method breakdown"
                entries={Object.entries(metrics.byMethod)}
                formatLabel={formatRefundReason}
              />
            )}
          </div>
          {bulkResult && <p role="status" className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{bulkResult}</p>}
          {actionError && <p role="alert" className="mb-4 text-sm text-red-600">{actionError}</p>}
          <AdminRefundTable
            refunds={refunds}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
            actingId={actingId}
            onView={viewRefund}
            onApprove={(r) => { setActionError(''); setPendingAction({ kind: 'approve', refund: r }); }}
            onReject={(r) => { setActionError(''); setPendingAction({ kind: 'reject', refund: r }); }}
            onRetry={(r) => { setActionError(''); setPendingAction({ kind: 'retry', refund: r }); }}
            sortBy={filters.sortBy}
            sortOrder={filters.sortOrder}
            onSort={(sortBy, sortOrder) => setValues({ sortBy, sortOrder })}
          />
          {selected && (
            <section aria-label="Refund detail" className="mt-4 rounded-lg border border-slate-200 p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="min-w-0 break-words text-lg font-semibold text-slate-900">
                  Refund {selected.referenceNumber || selected.refundRequestId}
                </h2>
                <button type="button" onClick={() => setSelected(null)}
                  className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">
                  Close
                </button>
              </div>
              <div className="mb-3"><RefundStatusBadge status={selected.status} label={selected.statusLabel} /></div>
              <dl className="grid grid-cols-2 gap-3 break-words text-sm md:grid-cols-3">
                <div><dt className="font-medium text-slate-600">User</dt>
                  <dd>{selected.user?.name ?? selected.userName ?? '—'}{(selected.user?.email ?? selected.guestEmail) ? ` (${selected.user?.email ?? selected.guestEmail})` : ''}</dd></div>
                <div><dt className="font-medium text-slate-600">Ticket</dt><dd>{selected.ticketId ?? selected.ticket?.id ?? '—'}</dd></div>
                <div><dt className="font-medium text-slate-600">Event</dt>
                  <dd>{selected.ticket?.event?.title ?? (selected.eventId != null ? `#${selected.eventId}` : '—')}</dd></div>
                <div><dt className="font-medium text-slate-600">Amount</dt>
                  <dd>{selected.formattedRefundAmount || `${selected.currency ?? 'NGN'} ${selected.refundAmount}`}</dd></div>
                <div><dt className="font-medium text-slate-600">Reason</dt><dd>{formatRefundReason(selected.reason)}</dd></div>
                <div><dt className="font-medium text-slate-600">Method</dt><dd>{formatRefundReason(selected.refundMethod)}</dd></div>
                <div><dt className="font-medium text-slate-600">Submitted</dt>
                  <dd>{selected.createdAt ? new Date(selected.createdAt).toLocaleString() : '—'}</dd></div>
                <div><dt className="font-medium text-slate-600">Appeals</dt><dd>{selected.appealCount ?? selected.appeals?.length ?? 0}</dd></div>
                {selected.explanation && (
                  <div className="col-span-2 md:col-span-3"><dt className="font-medium text-slate-600">Explanation</dt><dd>{selected.explanation}</dd></div>
                )}
                {selected.adminNotes && (
                  <div className="col-span-2 md:col-span-3"><dt className="font-medium text-slate-600">Admin notes</dt><dd>{selected.adminNotes}</dd></div>
                )}
                {selected.rejectionReason && (
                  <div className="col-span-2 md:col-span-3"><dt className="font-medium text-slate-600">Rejection reason</dt><dd>{selected.rejectionReason}</dd></div>
                )}
              </dl>
            </section>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <span className="text-xs text-slate-500">
              Showing {refunds.length} of {meta?.total ?? refunds.length} refund requests
            </span>
            {hasMore && (
              <button type="button" disabled={isLoadingMore || isRefetching} onClick={loadMore}
                className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                {isLoadingMore ? 'Loading more…' : 'Load more'}
              </button>
            )}
          </div>
        </>
      )}
      <ConfirmDialog
        open={Boolean(pendingAction)}
        {...actionCopy()}
        reasonLabel="Admin notes / reason (sent with the decision, recorded in the audit log)"
        initialReason={adminNotes}
        busy={actionBusy}
        error={actionError}
        onConfirm={confirmAction}
        onCancel={() => setPendingAction(null)}
      />
    </div>
  );
};

export default AdminRefundDashboardPage;

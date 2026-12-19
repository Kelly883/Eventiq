import React, { useMemo, useState } from 'react';
import { showToast } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { LoadingSpinner } from '../../common';
import { useRefunds } from '../hooks/useRefunds';
import { getAdminRefund, refundApiError, validateAdminRefundFilters } from '../services/refundService';
import { formatRefundReason } from '../utils/statusFormatter';
import RefundStatusBadge from '../components/RefundStatusBadge';
import RefundFilterBar from '../components/RefundFilterBar';
import RefundTable from '../components/RefundTable';
import { ConfirmDialog } from '../../admin/components/common/ConfirmDialog';
import { PaginationControls } from '../../admin/components/common/PaginationControls';
import { useUrlListState } from '../../admin/hooks/useUrlListState';
import { normalizePagination } from '../../admin/utils/pagination';

const AdminRefundDashboardPage = () => {
  const { loading: authLoading, checkAdminAccess } = useAuthContext();
  const isAdmin = checkAdminAccess();
  const { values: filters, setValues, setPage, setPerPage } = useUrlListState({
    page: 1,
    perPage: 20,
    status: '',
    eventId: '',
    search: '',
  });
  const [selected, setSelected] = useState(null);
  const filterErrors = validateAdminRefundFilters(filters);
  const filtersValid = Object.keys(filterErrors).length === 0;
  const [adminNotes, setAdminNotes] = useState('');
  const [pendingAction, setPendingAction] = useState(null); // {kind, refund}
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  const { refunds, meta, loading, isRefetching, error, actingId, refetch, approve, reject, retry } = useRefunds({
    status: filters.status,
    eventId: filters.eventId,
    search: filters.search,
    page: filters.page,
    perPage: filters.perPage,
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
  const metrics = useMemo(() => {
    const pending = refunds.filter((r) => r.status === 'pending');
    return {
      pending: pending.length,
      pendingAmount: pending.reduce((sum, r) => sum + (Number(r.refundAmount) || 0), 0),
      currency: refunds[0]?.currency ?? 'NGN',
      failed: refunds.filter((r) => r.status === 'failed').length,
    };
  }, [refunds]);

  const confirmAction = async (reason) => {
    if (!pendingAction) return;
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

  const pagination = normalizePagination(
    { meta },
    { page: filters.page, perPage: filters.perPage },
  );

  return (
    <div className="mx-auto max-w-7xl p-6">
      <header className="mb-6">
        <h1 className="text-3xl font-bold text-slate-900">Admin Refund Dashboard</h1>
        <p className="mt-1 text-sm text-slate-500">
          Oversee all refund requests across the platform. Approve, reject, or retry failed refunds.
        </p>
      </header>

      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        <div className="rounded-lg border border-slate-200 p-4">
          <p className="text-sm text-slate-500">Pending (this page)</p>
          <p className="text-2xl font-bold text-indigo-600">{metrics.pending}</p>
        </div>
        <div className="rounded-lg border border-slate-200 p-4">
          <p className="text-sm text-slate-500">Pending amount (this page)</p>
          <p className="text-2xl font-bold text-indigo-600">{metrics.currency} {metrics.pendingAmount.toLocaleString()}</p>
        </div>
        <div className="rounded-lg border border-slate-200 p-4">
          <p className="text-sm text-slate-500">Failed (this page)</p>
          <p className="text-2xl font-bold text-rose-600">{metrics.failed}</p>
        </div>
        <div className="rounded-lg border border-slate-200 p-4">
          <p className="text-sm text-slate-500">Total matching</p>
          <p className="text-2xl font-bold">{meta?.total ?? refunds.length}</p>
        </div>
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
          className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
      </div>

      {loading && refunds.length === 0 ? (
        <LoadingSpinner message="Loading refund requests..." />
      ) : error && refunds.length === 0 ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-5" role="alert">
          <p className="text-sm font-medium text-red-800">{error}</p>
          <button type="button" onClick={refetch}
            className="mt-3 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">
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
          <RefundTable
            refunds={refunds}
            actingId={actingId}
            onView={viewRefund}
            onApprove={(r) => { setActionError(''); setPendingAction({ kind: 'approve', refund: r }); }}
            onReject={(r) => { setActionError(''); setPendingAction({ kind: 'reject', refund: r }); }}
            onRetry={(r) => { setActionError(''); setPendingAction({ kind: 'retry', refund: r }); }}
          />
          {selected && (
            <section aria-label="Refund detail" className="mt-4 rounded-lg border border-slate-200 p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-lg font-semibold text-slate-900">
                  Refund {selected.referenceNumber || selected.refundRequestId}
                </h2>
                <button type="button" onClick={() => setSelected(null)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">
                  Close
                </button>
              </div>
              <div className="mb-3"><RefundStatusBadge status={selected.status} label={selected.statusLabel} /></div>
              <dl className="grid grid-cols-2 gap-3 text-sm md:grid-cols-3">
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
          <PaginationControls
            page={pagination.currentPage}
            lastPage={pagination.lastPage}
            perPage={pagination.perPage}
            total={pagination.total}
            disabled={isRefetching}
            onPageChange={setPage}
            onPerPageChange={setPerPage}
            label="Refunds pagination"
          />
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

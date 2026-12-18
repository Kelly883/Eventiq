import React, { useMemo, useState } from 'react';
import { showToast } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { LoadingSpinner } from '../../common';
import { useRefunds } from '../hooks/useRefunds';
import { refundApiError } from '../services/refundService';
import RefundFilterBar from '../components/RefundFilterBar';
import RefundTable from '../components/RefundTable';

const AdminRefundDashboardPage = () => {
  const { loading: authLoading, checkAdminAccess } = useAuthContext();
  const isAdmin = checkAdminAccess();
  const [filters, setFilters] = useState({ status: '', eventId: '' });
  const [page, setPage] = useState(1);
  const [adminNotes, setAdminNotes] = useState('');

  const { refunds, meta, loading, error, actingId, refetch, approve, reject, retry } = useRefunds({
    status: filters.status,
    eventId: filters.eventId,
    page,
    enabled: isAdmin && !authLoading,
  });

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

  const run = async (label, fn) => {
    try {
      await fn();
      showToast('Success', label, 'success');
      setAdminNotes('');
    } catch (err) {
      showToast('Error', refundApiError(err, 'Failed to update refund status.'), 'error');
    }
  };

  if (authLoading) return <LoadingSpinner message="Loading admin refund dashboard..." />;
  if (!isAdmin) {
    return <div className="p-6 text-center"><h3>Access Denied - Only administrators can view the refund dashboard</h3></div>;
  }

  const lastPage = meta?.last_page ?? 1;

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
        setFilters={(next) => { setFilters(next); setPage(1); }}
      />

      <div className="mb-4">
        <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="refund-admin-notes">
          Admin notes (sent with the next approve/reject)
        </label>
        <input id="refund-admin-notes" type="text" maxLength={1000} value={adminNotes}
          onChange={(e) => setAdminNotes(e.target.value)}
          placeholder="Optional note for the buyer / audit trail"
          className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
      </div>

      {loading ? (
        <LoadingSpinner message="Loading refund requests..." />
      ) : error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-5" role="alert">
          <p className="text-sm font-medium text-red-800">{error}</p>
          <button type="button" onClick={refetch}
            className="mt-3 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">
            Try again
          </button>
        </div>
      ) : (
        <>
          <RefundTable
            refunds={refunds}
            actingId={actingId}
            onApprove={(r) => run('Refund approved.', () => approve(r.refundRequestId, { adminNotes }))}
            onReject={(r) => run('Refund rejected.', () => reject(r.refundRequestId, { adminNotes }))}
            onRetry={(r) => run('Refund processing retried.', () => retry(r.refundRequestId))}
          />
          {lastPage > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
              <span>Page {meta?.current_page ?? page} of {lastPage}</span>
              <div className="flex gap-2">
                <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium disabled:opacity-50">Previous</button>
                <button type="button" disabled={page >= lastPage || loading} onClick={() => setPage((p) => p + 1)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium disabled:opacity-50">Next</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default AdminRefundDashboardPage;

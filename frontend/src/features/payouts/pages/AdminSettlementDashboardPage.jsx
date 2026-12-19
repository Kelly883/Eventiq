import React, { useState } from 'react';
import { showToast } from '../../../lib/api';
import { useAuthContext } from '../../auth/context/AuthContext';
import { useSettlementData } from '../hooks';
import { SummaryCards, PayoutTable, FilterBar, ExportButton } from '../components';

const PER_PAGE = 20;

const AdminSettlementDashboardPage = () => {
  const { user } = useAuthContext() ?? {};
  const [filters, setFilters] = useState({});
  const [page, setPage] = useState(1);
  const {
    settlements, meta, summary, loading, error, actingId, generating,
    approvePayout, rejectPayout, cancelPayout, retryPayout, processPayout,
    generateSettlements,
  } = useSettlementData({ ...filters, page, per_page: PER_PAGE });

  const lastPage = meta?.last_page ?? 1;

  const run = async (label, fn) => {
    try {
      await fn();
      showToast('Success', label, 'success');
    } catch (err) {
      showToast('Error', err?.response?.data?.message || err?.message || 'Payout action failed.', 'error');
    }
  };

  const handleAction = (action, payout) => {
    const amount = `${payout.currency ?? 'NGN'} ${Number(payout.amount || 0).toLocaleString()}`;
    if (action === 'approve' && window.confirm(`Approve payout #${payout.id} (${amount})?`)) {
      run('Payout approved.', () => approvePayout(payout.id));
    } else if (action === 'reject') {
      const notes = window.prompt('Reason for rejecting this payout:', 'Rejected by admin');
      if (notes != null) run('Payout rejected.', () => rejectPayout(payout.id, notes));
    } else if (action === 'cancel') {
      const notes = window.prompt('Reason for cancelling this payout:', 'Cancelled by admin');
      if (notes != null) run('Payout cancelled.', () => cancelPayout(payout.id, notes));
    } else if (action === 'process' && window.confirm(`Process payout #${payout.id} (${amount}) via the payment gateway?`)) {
      run('Payout processing started.', () => processPayout(payout.id));
    } else if (action === 'retry' && window.confirm(`Retry payout #${payout.id}?`)) {
      run('Payout retry dispatched.', () => retryPayout(payout.id));
    }
  };

  const handleGenerate = () => {
    if (!window.confirm('Generate settlements for the last completed period for all organizers?')) return;
    run('Settlements generated.', () => generateSettlements({}));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Platform Settlements</h1>
          <p className="text-sm text-gray-500 mt-1">Organizer payouts across events. Approve, reject, cancel, process, or retry settlements.</p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleGenerate}
            disabled={generating}
            className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50"
          >
            {generating ? 'Generating…' : 'Generate settlements'}
          </button>
          <ExportButton
            filters={filters}
            onError={(err) => showToast('Export failed', err?.response?.data?.message || err?.message || 'Export failed.', 'error')}
          />
        </div>
      </div>

      {error && (
        <div className="p-4 text-red-700 bg-red-100 rounded-md" role="alert">
          {error}
        </div>
      )}

      <SummaryCards summary={summary} variant="admin" />

      <FilterBar
        filters={filters}
        showAdminFilters
        onFiltersChange={(next) => { setFilters(next); setPage(1); }}
      />

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <PayoutTable
          payouts={settlements}
          loading={loading}
          actingId={actingId}
          currentUserId={user?.id}
          onAction={handleAction}
        />
      </div>

      {lastPage > 1 && (
        <div className="flex items-center justify-between text-sm text-gray-600">
          <span>Page {meta?.current_page ?? page} of {lastPage}{meta?.total != null ? ` · ${meta.total} payouts` : ''}</span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium disabled:opacity-50">Previous</button>
            <button type="button" disabled={page >= lastPage || loading} onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
              className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium disabled:opacity-50">Next</button>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminSettlementDashboardPage;

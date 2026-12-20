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
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState('');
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

  const toggleSelect = (payout) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (next.has(payout.id)) next.delete(payout.id); else next.add(payout.id);
    return next;
  });

  // Bulk = sequential per-item calls; maker-checker (own payouts) and
  // cooling-off are enforced server-side and reported per item.
  const runBulk = async (kind) => {
    const targets = settlements.filter((p) => selectedIds.has(p.id) && ['calculated', 'pending'].includes(p.status));
    if (!targets.length || bulkBusy) return;
    const notes = kind === 'reject' ? window.prompt('Reason for rejecting these payouts:', 'Rejected by admin') : null;
    if (kind === 'reject' && notes == null) return;
    if (!window.confirm(`${kind === 'approve' ? 'Approve' : 'Reject'} ${targets.length} settlement(s)? Each is processed individually.`)) return;
    setBulkBusy(true); setBulkResult('');
    let ok = 0; const failures = [];
    for (const payout of targets) {
      try {
        if (kind === 'approve') await approvePayout(payout.id);
        else await rejectPayout(payout.id, notes);
        ok += 1;
      } catch (err) {
        failures.push(`#${String(payout.id).slice(0, 8)}: ${err?.response?.data?.message || err?.message || 'failed'}`);
      }
    }
    setBulkResult(`Bulk ${kind}: ${ok} succeeded, ${failures.length} failed${failures.length ? ` — ${failures.join('; ')}` : ''}.`);
    setSelectedIds(new Set());
    setBulkBusy(false);
  };

  const methodBreakdown = (() => {
    const counts = {};
    settlements.forEach((p) => { const m = p.payout_method || 'unspecified'; counts[m] = (counts[m] || 0) + 1; });
    return Object.entries(counts);
  })();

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

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-500">{selectedIds.size} selected (calculated/pending only)</span>
        <button type="button" disabled={!selectedIds.size || bulkBusy} onClick={() => runBulk('approve')}
          className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700 disabled:opacity-50">
          {bulkBusy ? 'Working…' : 'Bulk approve'}
        </button>
        <button type="button" disabled={!selectedIds.size || bulkBusy} onClick={() => runBulk('reject')}
          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50">
          Bulk reject
        </button>
        {methodBreakdown.length > 0 && (
          <span className="text-xs text-gray-500" aria-label="Settlement method breakdown (this page)">
            Methods (this page): {methodBreakdown.map(([m, c]) =>
              `${String(m).replace(/_/g, ' ')} ${settlements.length ? Math.round((c / settlements.length) * 100) : 0}% (${c})`).join(' · ')}
          </span>
        )}
      </div>
      {bulkResult && <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{bulkResult}</p>}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <PayoutTable
          payouts={settlements}
          loading={loading}
          actingId={actingId}
          currentUserId={user?.id}
          onAction={handleAction}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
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

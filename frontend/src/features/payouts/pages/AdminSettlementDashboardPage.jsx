import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { showToast } from '../../../lib/api';
import { useAuthContext } from '../../auth/context/AuthContext';
import { useSettlementData } from '../hooks';
import { SummaryCards, PayoutTable, FilterBar, ExportButton } from '../components';

const PER_PAGE = 20;

const AdminSettlementDashboardPage = () => {
  const { settlementId: deepLinkSettlementId } = useParams();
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
      run(`Payout approved for ${amount}.`, () => approvePayout(payout.id));
    } else if (action === 'reject') {
      const notes = window.prompt('Reason for rejecting this payout:', 'Rejected by admin');
      if (notes != null) run(`Payout rejected (${amount}).`, () => rejectPayout(payout.id, notes));
    } else if (action === 'cancel') {
      const notes = window.prompt('Reason for cancelling this payout:', 'Cancelled by admin');
      if (notes != null) run('Payout cancelled.', () => cancelPayout(payout.id, notes));
    } else if (action === 'process' && window.confirm(`Process payout #${payout.id} (${amount}) via the payment gateway?`)) {
      run(`Payout processing started for ${amount}.`, () => processPayout(payout.id));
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

  // PRD 265 Manual Payout Trigger: modal selecting the organizer
  // (blank = all) and period (blank = last completed period).
  const [showManualTrigger, setShowManualTrigger] = useState(false);
  const [manualForm, setManualForm] = useState({ organizerId: '', periodStart: '', periodEnd: '' });
  const [manualError, setManualError] = useState('');
  const handleManualTrigger = async (e) => {
    e.preventDefault();
    const payload = {};
    if (manualForm.organizerId.trim()) {
      const organizerId = Number(manualForm.organizerId.trim());
      if (!Number.isInteger(organizerId) || organizerId <= 0) {
        setManualError('Organizer ID must be a positive whole number, or left blank for all organizers.');
        return;
      }
      payload.organizer_id = organizerId;
    }
    if (Boolean(manualForm.periodStart) !== Boolean(manualForm.periodEnd)) {
      setManualError('Choose both period dates, or leave both blank for the last completed period.');
      return;
    }
    if (manualForm.periodStart && manualForm.periodEnd < manualForm.periodStart) {
      setManualError('Period end must be on or after period start.');
      return;
    }
    if (manualForm.periodStart) {
      payload.period_start = manualForm.periodStart;
      payload.period_end = manualForm.periodEnd;
    }
    setManualError('');
    setShowManualTrigger(false);
    await run(payload.organizer_id
      ? `Manual payout triggered for organizer #${payload.organizer_id}.`
      : 'Manual payout triggered for all organizers.',
    () => generateSettlements(payload));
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
            onClick={() => setShowManualTrigger(true)}
            disabled={generating}
            className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50"
          >
            {generating ? 'Generating…' : 'Manual Payout Trigger'}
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

      {deepLinkSettlementId && !loading && !error
        && !settlements.some((p) => String(p.id) === String(deepLinkSettlementId)) && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
          Settlement {deepLinkSettlementId} is not in the current view — it may be on another
          page, filtered out, or no longer exist.{' '}
          <Link to="/admin/settlements/dashboard" className="font-semibold underline">View all settlements</Link>
        </div>
      )}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <PayoutTable
          payouts={settlements}
          loading={loading}
          actingId={actingId}
          currentUserId={user?.id}
          onAction={handleAction}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          initialExpandedId={deepLinkSettlementId ?? null}
        />
      </div>

      {showManualTrigger && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleManualTrigger}
            role="dialog" aria-modal="true" aria-label="Manual Payout Trigger"
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
          >
            <h2 className="text-lg font-bold text-gray-900">Manual Payout Trigger</h2>
            <p className="mt-1 text-sm text-gray-500">
              Generate settlements now. Leave the organizer blank for all organizers and
              the dates blank for the last completed period. Generated payouts still need
              approval before any money moves.
            </p>
            <label className="mt-4 block text-sm font-medium text-gray-700" htmlFor="manual-organizer-id">
              Organizer ID (optional)
            </label>
            <input
              id="manual-organizer-id" inputMode="numeric" value={manualForm.organizerId}
              onChange={(e) => setManualForm((f) => ({ ...f, organizerId: e.target.value }))}
              placeholder="All organizers"
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700" htmlFor="manual-period-start">Period start</label>
                <input
                  id="manual-period-start" type="date" value={manualForm.periodStart}
                  onChange={(e) => setManualForm((f) => ({ ...f, periodStart: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700" htmlFor="manual-period-end">Period end</label>
                <input
                  id="manual-period-end" type="date" value={manualForm.periodEnd}
                  onChange={(e) => setManualForm((f) => ({ ...f, periodEnd: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
            {manualError && <p role="alert" className="mt-3 text-sm text-red-600">{manualError}</p>}
            <div className="mt-6 flex justify-end gap-3">
              <button type="button" onClick={() => setShowManualTrigger(false)}
                className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50">
                Cancel
              </button>
              <button type="submit" disabled={generating}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                {generating ? 'Triggering…' : 'Trigger payout generation'}
              </button>
            </div>
          </form>
        </div>
      )}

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

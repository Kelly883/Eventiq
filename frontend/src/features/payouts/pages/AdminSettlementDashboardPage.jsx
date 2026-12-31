import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { showToast } from '../../../lib/api';
import { useAuthContext } from '../../auth/context/AuthContext';
import { useSettlementData, useDeepLinkPayout, withDeepLinkPayout } from '../hooks';
import { payoutService } from '../services';
import { SummaryCards, PayoutTable, FilterBar, ExportButton, CommissionRateCard } from '../components';
import PayoutFailureDialog from '../components/PayoutFailureDialog';
import { payoutErrorMessage } from '../utils/payoutErrors';
import { BreakdownChart } from '../../../components/BreakdownChart';
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';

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
    settlements, meta, summary, summaryError, loading, error, actingId, generating,
    approvePayout, rejectPayout, cancelPayout, retryPayout, processPayout,
    generateSettlements,
  } = useSettlementData({ ...filters, page, per_page: PER_PAGE });

  const lastPage = meta?.last_page ?? 1;
  // PRD 265: deep link fetches the settlement by id and expands it
  // even when it is not on the current list page.
  const { deepLinkPayout, deepLinkError, deepLinkLoading } =
    useDeepLinkPayout(deepLinkSettlementId, payoutService.getAdminSettlement);
  const displaySettlements = withDeepLinkPayout(settlements, deepLinkPayout);

  // PRD 319: action failures open a dialog with the reason and a
  // backoff-gated, user-confirmed Retry (never auto-retry money moves).
  const [failure, setFailure] = useState(null);
  const [failureBusy, setFailureBusy] = useState(false);
  const run = async (label, fn, attempt = 1) => {
    try {
      await fn();
      setFailure(null);
      showToast('Success', label, 'success');
      return true;
    } catch (err) {
      setFailure({
        title: 'Payout action failed',
        message: payoutErrorMessage(err, 'Payout action failed.'),
        label, fn, attempt,
      });
      return false;
    }
  };
  const retryFailure = async () => {
    if (!failure || failureBusy) return;
    setFailureBusy(true);
    try {
      await run(failure.label, failure.fn, failure.attempt + 1);
    } finally {
      setFailureBusy(false);
    }
  };

  const handleAction = (action, payout) => {
    const amount = `${payout.currency ?? 'NGN'} ${Number(payout.amount || 0).toLocaleString()}`;
    if (action === 'approve' && window.confirm(`Approve payout #${payout.id} (${amount})?`)) {
      run(`Payout approved for ${amount}.`, () => approvePayout(payout.id));
    } else if (action === 'reject') {
      const notes = window.prompt('Reason for rejecting this payout:', 'Rejected by admin');
      if (notes?.trim()) run(`Payout rejected (${amount}).`, () => rejectPayout(payout.id, notes.trim()));
    } else if (action === 'cancel') {
      const notes = window.prompt('Reason for cancelling this payout:', 'Cancelled by admin');
      if (notes?.trim()) run('Payout cancelled.', () => cancelPayout(payout.id, notes.trim()));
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
    if (kind === 'reject' && !notes?.trim()) return;
    if (!window.confirm(`${kind === 'approve' ? 'Approve' : 'Reject'} ${targets.length} settlement(s)? Each is processed individually.`)) return;
    setBulkBusy(true); setBulkResult('');
    let ok = 0; const failures = [];
    for (const payout of targets) {
      try {
        if (kind === 'approve') await approvePayout(payout.id);
        else await rejectPayout(payout.id, notes.trim());
        ok += 1;
      } catch (err) {
        failures.push(`#${String(payout.id).slice(0, 8)}: ${payoutErrorMessage(err, 'failed')}`);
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
    if (generating) return;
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
      <AdminPageHeader icon="chart" title="Platform Settlements" subtitle="Organizer payouts across events. Approve, reject, cancel, process, or retry settlements." actions={(
        <>
          <button
            type="button"
            onClick={() => setShowManualTrigger(true)}
            disabled={generating}
            className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50"
          >
            {generating ? 'Generating…' : 'Manual Payout Trigger'}
          </button>
          <ExportButton
            filters={filters}
            onError={(err) => showToast('Export failed', payoutErrorMessage(err, 'Export failed.'), 'error')}
          />
        </>
      )} />

      {error && (
        <div className="p-4 text-red-700 bg-red-100 rounded-md" role="alert">
          {error}
        </div>
      )}

      {summaryError && (
        <div className="p-4 text-amber-900 bg-amber-50 border border-amber-200 rounded-md" role="alert">
          Settlement summary unavailable: {summaryError}
        </div>
      )}
      <SummaryCards summary={summary} variant="admin" loading={!summary && !error && !summaryError} />

      <CommissionRateCard />

      <FilterBar
        filters={filters}
        showAdminFilters
        onFiltersChange={(next) => { setFilters(next); setPage(1); }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="settlement-sort" className="text-sm font-medium text-slate-700">Sort settlements by</label>
        <select id="settlement-sort" className="min-h-[44px] max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          value={filters.sort_by ? `${filters.sort_by}:${filters.sort_order || 'desc'}` : ''}
          onChange={(e) => {
            const [sort_by, sort_order] = e.target.value.split(':');
            setFilters((prev) => ({ ...prev, sort_by: sort_by || undefined, sort_order: sort_order || undefined }));
            setPage(1);
          }}>
          <option value="">Newest first (default)</option>
          <option value="created_at:desc">Date, newest first</option>
          <option value="created_at:asc">Date, oldest first</option>
          <option value="payout_amount:desc">Payout amount, high to low</option>
          <option value="payout_amount:asc">Payout amount, low to high</option>
          <option value="gross_revenue:desc">Gross revenue, high to low</option>
          <option value="gross_revenue:asc">Gross revenue, low to high</option>
          <option value="status:asc">Status A–Z</option>
        </select>
        {page < lastPage && (
          <button type="button" disabled={loading} onClick={() => setPage((p) => p + 1)}
            className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Load more ({settlements.length} of {meta?.total ?? settlements.length})
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-500">{selectedIds.size} selected (calculated/pending only)</span>
        <button type="button" disabled={!selectedIds.size || bulkBusy} onClick={() => runBulk('approve')}
          className="min-h-[44px] inline-flex items-center justify-center rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700 disabled:opacity-50">
          {bulkBusy ? 'Working…' : 'Bulk approve'}
        </button>
        <button type="button" disabled={!selectedIds.size || bulkBusy} onClick={() => runBulk('reject')}
          className="min-h-[44px] inline-flex items-center justify-center rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50">
          Bulk reject
        </button>
        {methodBreakdown.length > 0 && (
          <BreakdownChart
            title="Settlement method breakdown (this page)"
            entries={methodBreakdown}
            formatLabel={(m) => String(m).replace(/_/g, ' ')}
          />
        )}
      </div>
      {bulkResult && <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{bulkResult}</p>}

      {deepLinkSettlementId && deepLinkLoading && (
        <p role="status" className="text-sm text-slate-500">Loading linked settlement…</p>
      )}
      {deepLinkSettlementId && deepLinkError && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
          {deepLinkError === 'not-found'
            ? <>Settlement {deepLinkSettlementId} was not found.</>
            : <>Could not load settlement {deepLinkSettlementId}. Please try again.</>}{' '}
          <Link to="/admin/settlements/dashboard" className="min-h-[44px] inline-flex items-center justify-center font-semibold underline">View all settlements</Link>
        </div>
      )}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <PayoutTable
          payouts={displaySettlements}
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
              className="min-h-[44px] mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-sm font-medium text-gray-700" htmlFor="manual-period-start">Period start</label>
                <input
                  id="manual-period-start" type="date" value={manualForm.periodStart}
                  onChange={(e) => setManualForm((f) => ({ ...f, periodStart: e.target.value }))}
                  className="min-h-[44px] mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700" htmlFor="manual-period-end">Period end</label>
                <input
                  id="manual-period-end" type="date" value={manualForm.periodEnd}
                  onChange={(e) => setManualForm((f) => ({ ...f, periodEnd: e.target.value }))}
                  className="min-h-[44px] mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
            {manualError && <p role="alert" className="mt-3 text-sm text-red-600">{manualError}</p>}
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button type="button" onClick={() => setShowManualTrigger(false)}
                className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50">
                Cancel
              </button>
              <button type="submit" disabled={generating}
                className="min-h-[44px] inline-flex items-center justify-center rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                {generating ? 'Triggering…' : 'Trigger payout generation'}
              </button>
            </div>
          </form>
        </div>
      )}

      <PayoutFailureDialog
        failure={failure}
        busy={failureBusy}
        onRetry={retryFailure}
        onClose={() => setFailure(null)}
      />

      {lastPage > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-gray-600">
          <span>Page {meta?.current_page ?? page} of {lastPage}{meta?.total != null ? ` · ${meta.total} payouts` : ''}</span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium disabled:opacity-50">Previous</button>
            <button type="button" disabled={page >= lastPage || loading} onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
              className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium disabled:opacity-50">Next</button>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminSettlementDashboardPage;

import React, { useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { usePayouts, useDeepLinkPayout, withDeepLinkPayout } from '../hooks';
import { SummaryCards, PayoutTable, FilterBar, PayoutMethodDisplay } from '../components';
import { payoutService } from '../services';
import { formatCurrency } from '../utils';
import { showToast } from '../../../lib/api';
import { PaginationControls } from '../../admin/components/common/PaginationControls';
import { normalizePagination } from '../../admin/utils/pagination';
import { payoutErrorMessage } from '../utils/payoutErrors';
import PayoutFailureDialog from '../components/PayoutFailureDialog';

const PER_PAGE = 20;

const fmtDate = (v) => (v ? new Date(v).toLocaleDateString() : '—');
const COLUMNS = [
  { key: 'id', label: 'Payout ID', value: (p) => p.id },
  { key: 'period', label: 'Settlement Period', value: (p) => p.period_start ?? '',
    render: (p) => `${fmtDate(p.period_start)} – ${fmtDate(p.period_end)}` },
  { key: 'gross', label: 'Gross Revenue', value: (p) => Number(p.gross_revenue) || 0,
    render: (p) => formatCurrency(p.gross_revenue, p.currency) },
  { key: 'commission', label: 'Commission', value: (p) => Number(p.platform_commission_amount) || 0,
    render: (p) => `${formatCurrency(p.platform_commission_amount, p.currency)}${p.platform_commission_percentage != null ? ` (${p.platform_commission_percentage}%)` : ''}` },
  { key: 'fees', label: 'Processing Fees', value: (p) => Number(p.processing_fee_amount) || 0,
    render: (p) => formatCurrency(p.processing_fee_amount, p.currency) },
  { key: 'refunds', label: 'Refunds Deducted', value: (p) => Number(p.refunds_deducted) || 0,
    render: (p) => formatCurrency(p.refunds_deducted, p.currency) },
  { key: 'amount', label: 'Net Payout', value: (p) => Number(p.amount) || 0 },
  { key: 'status', label: 'Status', value: (p) => p.status ?? '' },
];

const OrganizerPayoutDashboardPage = () => {
  const { payoutId: deepLinkPayoutId } = useParams();
  const [filters, setFilters] = useState({});
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(PER_PAGE);
  const { payouts, meta, summary, loading, isRefetching, error, summaryError, refetch } =
    usePayouts({ ...filters, page, per_page: perPage });
  const pagination = normalizePagination({ meta }, { page, perPage });
  // PRD 265: deep link fetches the payout by id (own payouts only;
  // foreign/missing ids 404 server-side) and expands it even when
  // it is not on the current list page.
  const { deepLinkPayout, deepLinkError, deepLinkLoading } =
    useDeepLinkPayout(deepLinkPayoutId, payoutService.getPayoutDetails);
  const displayPayouts = withDeepLinkPayout(payouts, deepLinkPayout);
  // Changing any filter resets to page 1 (PRD 237).
  const handleFiltersChange = (next) => { setFilters(next); setPage(1); };
  const [downloading, setDownloading] = useState(false);
  const [retryingId, setRetryingId] = useState(null);
  const [failure, setFailure] = useState(null);

  // PRD 210: retry own failed payout; server enforces ownership,
  // retry budget/backoff, and the job claim prevents double-pay.
  const attemptRetry = async (payout, attempt = 1) => {
    setRetryingId(payout.id);
    try {
      await payoutService.retryOrganizerPayout(payout.id);
      setFailure(null);
      showToast('Retry dispatched', 'Your payout retry has been queued.', 'success');
      refetch();
    } catch (err) {
      // PRD 319: failure dialog with reason + backoff-gated retry.
      setFailure({
        title: 'Payout retry failed',
        message: payoutErrorMessage(err, 'Could not retry this payout.'),
        payout, attempt,
      });
    } finally {
      setRetryingId(null);
    }
  };
  const handleRetry = async (action, payout) => {
    if (action !== 'retry' || retryingId) return;
    if (!window.confirm(`Retry payout #${String(payout.id).slice(0, 8)} (${formatCurrency(payout.amount, payout.currency)})?`)) return;
    await attemptRetry(payout);
  };

  const navClass = ({ isActive }) =>
    `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      isActive ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
    }`;

  const verification = summary?.verification ?? null;
  const payoutBlocked = verification && verification.payoutEligible === false;
  const fraudHold = verification?.reasons?.includes('fraud_hold');
  const hasActiveFilters = Object.entries(filters).some(
    ([key, value]) => !['sort_by', 'sort_dir'].includes(key)
      && value !== undefined && value !== '' && value !== null
      && !(Array.isArray(value) && value.length === 0),
  );
  const latestMethod = payouts.find((p) => p.bank_last4 || p.payout_method);
  const failed = payouts.filter((p) => p.status === 'failed');

  const downloadStatement = async () => {
    if (downloading || !payouts.length) return;
    setDownloading(true);
    try {
      await payoutService.exportPayouts(filters, { format: 'pdf', filename: 'payout-statement', payouts });
    } catch (err) {
      showToast('Statement failed', payoutErrorMessage(err, 'Could not generate statement.'), 'error');
    } finally { setDownloading(false); }
  };

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 sm:px-6 md:py-10">
      <PayoutFailureDialog
        failure={failure}
        busy={Boolean(retryingId)}
        onRetry={() => failure && attemptRetry(failure.payout, failure.attempt + 1)}
        onClose={() => setFailure(null)}
      />
      <nav aria-label="Organizer" className="flex flex-wrap items-center gap-1 border-b border-slate-200 pb-4">
        <NavLink to="/dashboard" end className={navClass}>Dashboard</NavLink>
        <NavLink to="/dashboard/organizer" className={navClass}>Organizer Dashboard</NavLink>
        <NavLink to="/organizer/events" className={navClass}>My Events</NavLink>
        <NavLink to="/organizer/payouts" className={navClass}>Payouts</NavLink>
        <NavLink to="/organizer/settings" className={navClass}>Organizer Settings</NavLink>
      </nav>
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">My Payouts</h1>
          <p className="text-sm text-gray-500 mt-1">Payments for your events only. For platform-wide settlement data, ask an admin.</p>
          {latestMethod && (
            <p className="text-sm text-gray-600 mt-1">
              Payout method: <PayoutMethodDisplay payoutMethod={latestMethod.payout_method}
                bankLast4={latestMethod.bank_last4} bankName={latestMethod.bank_name} />
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/organizer/settings/payments"
            className="rounded-lg border border-indigo-600 px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">
            Payout bank account
          </Link>
        <button type="button" onClick={downloadStatement} disabled={downloading || !payouts.length}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {downloading ? 'Generating…' : 'Download Statement'}
        </button>
        </div>
      </div>

      {error && (
        <div className="p-4 text-red-700 bg-red-100 rounded-md" role="alert">
          {error}{' '}
          <button type="button" onClick={refetch} className="font-semibold underline">Retry</button>
        </div>
      )}

      {summaryError && !error && (
        <div className="p-4 text-amber-800 bg-amber-50 rounded-md" role="alert">
          {summaryError}{' '}
          <button type="button" onClick={refetch} className="font-semibold underline">Retry</button>
        </div>
      )}

      {payoutBlocked && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
          <p className="font-semibold">
            {fraudHold ? 'Payouts are paused' : 'Complete verification to receive payouts'}
          </p>
          <p className="mt-1">
            {fraudHold
              ? 'Your account is under review, so settlements and payouts are paused. Contact support for help.'
              : 'Payouts are blocked until you verify your phone number and bank account. This applies to every organizer, including existing accounts — settlements will not be generated or paid until verification is complete.'}
          </p>
          {!fraudHold && (
            <Link to="/organizer/verification" className="mt-2 inline-block font-semibold underline">
              Go to verification
            </Link>
          )}
        </div>
      )}

      <SummaryCards summary={summary} variant="organizer" loading={!summary && !summaryError} />

      <FilterBar filters={filters} onFiltersChange={handleFiltersChange} />
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="payout-sort" className="text-sm font-medium text-slate-700">Sort payouts by</label>
        <select id="payout-sort" className="min-h-[44px] max-w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          value={filters.sort_by ? `${filters.sort_by}:${filters.sort_dir || 'desc'}` : ''}
          onChange={(e) => {
            const [sort_by, sort_dir] = e.target.value.split(':');
            handleFiltersChange({ ...filters, sort_by: sort_by || undefined, sort_dir: sort_dir || undefined });
          }}>
          <option value="">Newest first (default)</option>
          <option value="createdAt:desc">Date, newest first</option>
          <option value="createdAt:asc">Date, oldest first</option>
          <option value="payoutAmount:desc">Payout amount, high to low</option>
          <option value="payoutAmount:asc">Payout amount, low to high</option>
          <option value="grossRevenue:desc">Gross revenue, high to low</option>
          <option value="grossRevenue:asc">Gross revenue, low to high</option>
          <option value="status:asc">Status A–Z</option>
        </select>
        {pagination.currentPage < pagination.lastPage && (
          <button type="button" disabled={isRefetching} onClick={() => setPage((p) => p + 1)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            Load more ({payouts.length} of {pagination.total})
          </button>
        )}
      </div>

      {failed.length > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
          {failed.map((p) => (
            <p key={p.id}>Payout #{String(p.id).slice(0, 8)} failed{p.failure_reason ? `: ${p.failure_reason}` : ''}.
              Use the Retry action in the table below, or contact support if it keeps failing.</p>
          ))}
        </div>
      )}

      {!loading && !error && payouts.length === 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center">
          {hasActiveFilters ? (
            <>
              <h2 className="font-bold text-slate-800">No payouts match these filters</h2>
              <p className="mt-1 text-sm text-slate-500">
                Try a different status or date range, or clear the filters to see all your payouts.
              </p>
              <button type="button" onClick={() => handleFiltersChange({})}
                className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
                Clear filters
              </button>
            </>
          ) : (
            <>
              <h2 className="font-bold text-slate-800">No payouts yet</h2>
              <p className="mt-1 text-sm text-slate-500">
                Settlements are calculated after each payout period for your paid orders,
                then approved and paid to your payout method. They will appear here.
                {payoutBlocked && !fraudHold &&
                  ' Until verification is complete, settlements are not generated.'}
              </p>
              {payoutBlocked && !fraudHold && (
                <Link to="/organizer/verification"
                  className="mt-4 inline-block rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
                  Complete verification
                </Link>
              )}
            </>
          )}
        </div>
      )}

      {deepLinkPayoutId && deepLinkLoading && (
        <p role="status" className="text-sm text-slate-500">Loading linked payout…</p>
      )}
      {deepLinkPayoutId && deepLinkError && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
          {deepLinkError === 'not-found'
            ? <>Payout {deepLinkPayoutId} was not found — it may not exist or may belong to another organizer.</>
            : <>Could not load payout {deepLinkPayoutId}. Please try again.</>}{' '}
          <Link to="/organizer/payouts" className="font-semibold underline">View all payouts</Link>
        </div>
      )}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <PayoutTable payouts={displayPayouts} columns={COLUMNS} loading={loading} initialExpandedId={deepLinkPayoutId ?? null}
          onAction={handleRetry} allowedActions={['retry']} actingId={retryingId} />
        <div className="px-4">
          <PaginationControls
            page={pagination.currentPage}
            lastPage={pagination.lastPage}
            perPage={pagination.perPage}
            total={pagination.total}
            disabled={isRefetching}
            onPageChange={setPage}
            onPerPageChange={(next) => { setPerPage(next); setPage(1); }}
            label="Payouts pagination"
          />
        </div>
      </div>
    </div>
  );
};

export default OrganizerPayoutDashboardPage;

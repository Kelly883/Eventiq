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
    <div className="min-w-0 space-y-5 py-5 sm:space-y-6 md:py-8">
      <PayoutFailureDialog
        failure={failure}
        busy={Boolean(retryingId)}
        onRetry={() => failure && attemptRetry(failure.payout, failure.attempt + 1)}
        onClose={() => setFailure(null)}
      />
      {/* Dashboard-family hero (organizer dashboard / payment
          settings): indigo-violet gradient, breadcrumb back into
          the organizer area, real payout state only. The shell
          header/sidebar/drawer come from DashboardLayout. */}
      <header className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-indigo-500 p-5 text-white shadow-lg shadow-indigo-200 md:p-6">
        <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-14 h-44 w-44 rounded-full bg-white/15" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-20 right-24 h-40 w-40 rounded-full bg-rose-300/25" />
        <div className="relative">
          <nav aria-label="Organizer" className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-indigo-100">
            <NavLink to="/dashboard/organizer" className="rounded-full bg-white/10 px-2.5 py-1 ring-1 ring-inset ring-white/20 transition hover:bg-white/20">
              Organizer Dashboard
            </NavLink>
            <span aria-hidden="true">/</span>
            <NavLink to="/organizer/payouts" className="rounded-full bg-white px-2.5 py-1 text-indigo-700">
              Payouts
            </NavLink>
          </nav>
          <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-widest text-indigo-200">Organizer payouts</p>
              <h1 className="mt-1 break-words text-2xl font-extrabold leading-tight md:text-3xl">My Payouts</h1>
              <p className="mt-1 max-w-xl text-sm leading-relaxed text-indigo-100">
                Payments for your events only, net of commission. For platform-wide settlement data, ask an admin.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${fraudHold
                  ? 'bg-rose-400/20 text-rose-100 ring-rose-300/40'
                  : payoutBlocked
                    ? 'bg-amber-400/20 text-amber-100 ring-amber-300/40'
                    : summary
                      ? 'bg-emerald-400/20 text-emerald-100 ring-emerald-300/40'
                      : 'bg-white/10 text-indigo-100 ring-white/20'}`}>
                  {fraudHold ? 'Payouts paused' : payoutBlocked ? 'Action needed' : summary ? 'Ready to receive payouts' : 'Checking payout setup…'}
                </span>
                {latestMethod && (
                  <span className="inline-flex min-w-0 items-center rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold text-indigo-50 ring-1 ring-inset ring-white/20">
                    Payout method:&nbsp;
                    <PayoutMethodDisplay payoutMethod={latestMethod.payout_method}
                      bankLast4={latestMethod.bank_last4} bankName={latestMethod.bank_name} />
                  </span>
                )}
              </div>
            </div>
            <div className="grid w-full grid-cols-1 gap-2 min-[420px]:grid-cols-2 sm:w-auto sm:flex sm:flex-wrap">
              <Link to="/organizer/settings/payments"
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-indigo-700 shadow-sm transition hover:bg-indigo-50">
                Payout bank account
              </Link>
              <button type="button" onClick={downloadStatement} disabled={downloading || !payouts.length}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-white/50 bg-white/10 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-50">
                {downloading ? 'Generating…' : 'Download Statement'}
              </button>
            </div>
          </div>
        </div>
      </header>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          {error}{' '}
          <button type="button" onClick={refetch} className="font-semibold underline">Retry</button>
        </div>
      )}

      {summaryError && !error && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
          {summaryError}{' '}
          <button type="button" onClick={refetch} className="font-semibold underline">Retry</button>
        </div>
      )}

      {payoutBlocked && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 sm:p-5" role="alert">
          <p className="font-bold">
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
        <select id="payout-sort" className="min-h-[44px] w-full max-w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-base text-slate-700 shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:w-auto sm:text-sm"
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
      </div>

      {failed.length > 0 && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          {failed.map((p) => (
            <p key={p.id}>Payout #{String(p.id).slice(0, 8)} failed{p.failure_reason ? `: ${p.failure_reason}` : ''}.
              Use the Retry action in the table below, or contact support if it keeps failing.</p>
          ))}
        </div>
      )}

      {!loading && !error && displayPayouts.length === 0 && (
        <div className="rounded-3xl border border-dashed border-slate-200 bg-white p-6 text-center shadow-sm sm:p-8">
          {hasActiveFilters ? (
            <>
              <h2 className="font-bold text-slate-800">No payouts match these filters</h2>
              <p className="mt-1 text-sm text-slate-500">
                Try a different status or date range, or clear the filters to see all your payouts.
              </p>
              <button type="button" onClick={() => handleFiltersChange({})}
                className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-indigo-700">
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
                  className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-indigo-700">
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
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
          {deepLinkError === 'not-found'
            ? <>Payout {deepLinkPayoutId} was not found — it may not exist or may belong to another organizer.</>
            : <>Could not load payout {deepLinkPayoutId}. Please try again.</>}{' '}
          <Link to="/organizer/payouts" className="font-semibold underline">View all payouts</Link>
        </div>
      )}

      <section aria-label="Payout history" className="min-w-0 overflow-hidden rounded-3xl border border-slate-100 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-4 sm:px-6">
          <div>
            <h2 className="text-lg font-bold text-slate-800">Payout history</h2>
            <p className="text-xs text-slate-500">Each settlement for your events, with its breakdown.</p>
          </div>
          {pagination.total > 0 && (
            <span className="text-xs font-medium text-slate-400">{pagination.total} payout{pagination.total === 1 ? '' : 's'}</span>
          )}
        </div>
        <PayoutTable payouts={displayPayouts} columns={COLUMNS} loading={loading} hideEmptyState initialExpandedId={deepLinkPayoutId ?? null}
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
      </section>
    </div>
  );
};

export default OrganizerPayoutDashboardPage;

import React, { useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { usePayouts } from '../hooks';
import { SummaryCards, PayoutTable, FilterBar, PayoutMethodDisplay } from '../components';
import { payoutService } from '../services';
import { formatCurrency } from '../utils';
import { showToast } from '../../../lib/api';
import { PaginationControls } from '../../admin/components/common/PaginationControls';
import { normalizePagination } from '../../admin/utils/pagination';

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
  // Changing any filter resets to page 1 (PRD 237).
  const handleFiltersChange = (next) => { setFilters(next); setPage(1); };
  const [downloading, setDownloading] = useState(false);

  const navClass = ({ isActive }) =>
    `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      isActive ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
    }`;

  const latestMethod = payouts.find((p) => p.bank_last4 || p.payout_method);
  const failed = payouts.filter((p) => p.status === 'failed');

  const downloadStatement = async () => {
    if (downloading || !payouts.length) return;
    setDownloading(true);
    try {
      await payoutService.exportPayouts(filters, { format: 'pdf', filename: 'payout-statement', payouts });
    } catch (err) {
      showToast('Statement failed', err?.message || 'Could not generate statement.', 'error');
    } finally { setDownloading(false); }
  };

  return (
    <div className="space-y-6">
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
        <button type="button" onClick={downloadStatement} disabled={downloading || !payouts.length}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {downloading ? 'Generating…' : 'Download Statement'}
        </button>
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

      <SummaryCards summary={summary} />

      <FilterBar filters={filters} onFiltersChange={handleFiltersChange} />

      {failed.length > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
          {failed.map((p) => (
            <p key={p.id}>Payout #{String(p.id).slice(0, 8)} failed{p.failure_reason ? `: ${p.failure_reason}` : ''}.
              Retries are dispatched by an admin after review — contact support if this persists.</p>
          ))}
        </div>
      )}

      {!loading && !error && payouts.length === 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center">
          <h2 className="font-bold text-slate-800">No payouts yet</h2>
          <p className="mt-1 text-sm text-slate-500">
            Settlements are calculated after each payout period for your paid orders,
            then approved and paid to your payout method. They will appear here.
          </p>
        </div>
      )}

      {deepLinkPayoutId && !loading && !error
        && !payouts.some((p) => String(p.id) === String(deepLinkPayoutId)) && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
          Payout {deepLinkPayoutId} is not in the current view — it may be on another page,
          filtered out, or no longer exist.{' '}
          <Link to="/organizer/payouts" className="font-semibold underline">View all payouts</Link>
        </div>
      )}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <PayoutTable payouts={payouts} columns={COLUMNS} loading={loading} initialExpandedId={deepLinkPayoutId ?? null} />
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

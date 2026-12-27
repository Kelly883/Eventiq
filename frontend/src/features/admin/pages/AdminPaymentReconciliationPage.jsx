import React from 'react';
import { usePaymentReconciliation } from '../hooks/usePaymentReconciliation';
import { useUrlListState } from '../hooks/useUrlListState';
import { PaginationControls } from '../components/common/PaginationControls';
import { AdminPageHeader } from '../components/common/AdminPageHeader';
import { adminApi } from '../services/apiClient';
import { exportAdminList } from '../utils/exportList';
import { datedFilename } from '../utils/csv';
import { showToast } from '../../../lib/api';
import {
  PaymentTable,
  PaymentDetailsPanel,
  PaymentFilters,
  ReconciliationReport,
  PaymentMethodChart,
} from '../components/payments';
import { adminErrorMessage, reportAdminError } from '../utils/adminErrors';
import { AdminAccessDenied } from '../components/common/AdminAccessDenied';

const AdminPaymentReconciliationPage = () => {
  const { values: filters, setValues, setPage, setPerPage } = useUrlListState({
    page: 1,
    perPage: 20,
    search: '',
    status: '',
    paymentMethod: '',
    date_from: '',
    date_to: '',
    sort_by: '',
    sort_order: '',
  });
  const {
    loading,
    isRefetching,
    error,
    errorStatus,
    payments,
    selectedPayment,
    pagination,
    report,
    chart,
    setSelectedPayment,
    refundPayment,
    refundingId,
    refetch,
  } = usePaymentReconciliation(filters);
  const [pendingRefund, setPendingRefund] = React.useState(null);
  const [exporting, setExporting] = React.useState(false);

  const handleFiltersChange = (next) => {
    const { page: _page, perPage: _perPage, ...rest } = next;
    setValues(rest, { replace: rest.search !== filters.search || rest.paymentMethod !== filters.paymentMethod });
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const result = await exportAdminList({
        resource: 'payments',
        filters,
        listFn: (f) => adminApi.listPayments(f),
        filename: datedFilename('admin-payments'),
        columns: [
          { key: 'id', label: 'id' },
          { key: 'orderId', label: 'orderId' },
          { key: 'gatewayReference', label: 'gatewayReference' },
          { key: 'buyerEmail', label: 'buyerEmail' },
          { key: 'amount', label: 'amount' },
          { key: 'currency', label: 'currency' },
          { key: 'fees', label: 'fees' },
          { key: 'netAmount', label: 'netAmount' },
          { key: 'refundedAmount', label: 'refundedAmount' },
          { key: 'paymentMethod', label: 'paymentMethod' },
          { key: 'gateway', label: 'gateway' },
          { key: 'status', label: 'status' },
          { key: 'timestamp', label: 'timestamp' },
        ],
      });
      showToast(
        'Export downloaded',
        result.truncated
          ? `CSV downloaded but truncated at ${result.rows} rows — narrow the filters for a complete export.`
          : 'Payments CSV downloaded.',
        result.truncated ? 'warning' : 'success',
      );
    } catch (e) {
      reportAdminError(e, 'payments-export'); showToast('Export failed', adminErrorMessage(e, 'Could not export payments.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  if (errorStatus === 403) return <AdminAccessDenied pageName="payment reconciliation" />;
  return (
    <div className="space-y-6">
      <AdminPageHeader icon="💳" title="Payment Reconciliation" subtitle="Match gateway payments against orders and tickets." actions={(
        <>
          <button
            type="button"
            className="px-3 py-1.5 rounded bg-white border text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
            onClick={handleExport}
            disabled={exporting}
          >
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
          <button
            type="button"
            className="px-3 py-1.5 rounded bg-white border text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
            onClick={() => refetch()}
            disabled={isRefetching}
          >
            {isRefetching ? 'Refreshing…' : 'Refresh'}
          </button>
        </>
      )} />

      <PaymentFilters filters={filters} onFiltersChange={handleFiltersChange} />

      {error && <div className="p-4 rounded-md bg-red-50 text-red-800" role="alert">{error} <button type="button" className="ml-2 min-h-[44px] underline" onClick={() => refetch()}>Retry</button></div>}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <div className="p-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="min-w-0 lg:col-span-2">
            <PaymentTable loading={loading} payments={payments} onRowClick={(p) => setSelectedPayment(p)}
              sortBy={filters.sort_by} sortOrder={filters.sort_order}
              onSort={(sort_by, sort_order) => setValues({ sort_by, sort_order })}
              onRefund={(payment) => setPendingRefund(payment)}
              refundingId={refundingId} />
            <PaginationControls
              page={pagination.currentPage}
              lastPage={pagination.lastPage}
              perPage={pagination.perPage}
              total={pagination.total}
              disabled={isRefetching}
              onPageChange={setPage}
              onPerPageChange={setPerPage}
              label="Payments pagination"
            />
          </div>
          <div className="min-w-0">
            <PaymentDetailsPanel loading={loading} payment={selectedPayment} />
          </div>
        </div>
        <div className="p-4 border-t">
          <ReconciliationReport loading={loading} report={report} />
          <div className="mt-4">
            <PaymentMethodChart loading={loading} report={report} chart={chart} />
          </div>
        </div>
      </div>
      {pendingRefund && (
        <div role="dialog" aria-modal="true" aria-label="Confirm refund"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-bold text-gray-900">
              Refund {pendingRefund.currency} {pendingRefund.amount}?
            </h2>
            <p className="mt-2 break-words text-sm text-gray-600">
              This approves the pending refund request for payment{' '}
              {pendingRefund.gatewayReference ?? pendingRefund.id} to{' '}
              {pendingRefund.buyerEmail ?? 'the buyer'} and starts payout processing
              to the original payment method. Maker-checker applies: you cannot
              approve a refund you requested. Money movement cannot be undone
              from this console.
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setPendingRefund(null)}
                className="rounded border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50">
                Cancel
              </button>
              <button type="button" disabled={refundingId === pendingRefund.id}
                className="rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                onClick={async () => {
                  try {
                    await refundPayment(pendingRefund);
                    showToast('Success', 'Refund approved.', 'success');
                    setPendingRefund(null);
                  } catch (e) {
                    showToast('Refund failed', adminErrorMessage(e, 'Could not approve refund.'), 'error');
                  }
                }}>
                {refundingId === pendingRefund.id ? 'Refunding…' : 'Confirm refund'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminPaymentReconciliationPage;

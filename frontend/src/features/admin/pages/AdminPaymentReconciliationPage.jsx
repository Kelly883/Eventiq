import React from 'react';
import { usePaymentReconciliation } from '../hooks/usePaymentReconciliation';
import { useUrlListState } from '../hooks/useUrlListState';
import { PaginationControls } from '../components/common/PaginationControls';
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

const AdminPaymentReconciliationPage = () => {
  const { values: filters, setValues, setPage, setPerPage } = useUrlListState({
    page: 1,
    perPage: 20,
    search: '',
    status: '',
    paymentMethod: '',
    date_from: '',
    date_to: '',
  });
  const {
    loading,
    isRefetching,
    error,
    payments,
    selectedPayment,
    pagination,
    report,
    chart,
    setSelectedPayment,
    refetch,
  } = usePaymentReconciliation(filters);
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
      showToast('Export failed', e?.response?.data?.message || e?.message || 'Could not export payments.', 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-900">Payment Reconciliation</h1>
        <div className="flex gap-2">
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
        </div>
      </div>

      <PaymentFilters filters={filters} onFiltersChange={handleFiltersChange} />

      {error && <div className="p-4 rounded-md bg-red-50 text-red-800" role="alert">{error} <button type="button" className="ml-2 min-h-[44px] underline" onClick={() => refetch()}>Retry</button></div>}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <div className="p-4 grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2">
            <PaymentTable loading={loading} payments={payments} onRowClick={(p) => setSelectedPayment(p)} />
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
          <div>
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
    </div>
  );
};

export default AdminPaymentReconciliationPage;

import React from 'react';
import { useAuditLogs } from '../hooks/useAuditLogs';
import { AuditLogsTable, FilterPanel, ExportButton, BulkActionBar } from '../components';
import { useUrlListState } from '../../admin/hooks/useUrlListState';
import { PaginationControls } from '../../admin/components/common/PaginationControls';
import { showToast } from '../../../lib/api';
import { Link } from 'react-router-dom';
import '../../../styles/shared-pages.css';
import { complianceErrorMessage } from '../utils/complianceErrors';
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';

const AuditLogsViewerPage = () => {
  const { values: filters, setValues, setPage, setPerPage } = useUrlListState({
    page: 1,
    perPage: 20,
    query: '',
    start: '',
    end: '',
    action: '', actions: '',
    targetType: '', targetTypes: '',
    status: '', statuses: '',
    classification: '', classifications: '',
    sortBy: '', sortOrder: '',
  });
  const {
    loading,
    isRefetching,
    exporting,
    error,
    logs,
    summary,
    pagination,
    bulkAction,
    bulkTag,
    clearSelection,
    selectedIds,
    setSelectedIds,
    setSelectedLogId,
    selectedLog,
    detailLoading,
    detailError,
    exportCsv,
    refetch,
  } = useAuditLogs(filters);

  const handleFiltersChange = (next) => {
    const { page: _page, perPage: _perPage, ...rest } = next;
    setValues(rest, { replace: rest.query !== filters.query });
    setSelectedIds([]);
  };

  const handleExport = async (format = 'csv') => {
    try {
      const result = await exportCsv(format);
      showToast(
        'Export downloaded',
        result.truncated
          ? `Audit log ${format.toUpperCase()} downloaded but truncated at ${result.rows} rows — narrow the filters for a complete export.`
          : `Audit log ${format.toUpperCase()} downloaded.`,
        result.truncated ? 'warning' : 'success',
      );
    } catch (e) {
      showToast('Export failed', complianceErrorMessage(e, 'Could not export audit logs.'), 'error');
    }
  };

  return (
    <div className="spa-page">
      <div className="spa-container">
        <AdminPageHeader icon={(<svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>)} title="Audit Logs" subtitle="Platform audit trail and activity logs." actions={(
          <>
          <Link className="inline-flex min-h-[44px] items-center rounded-xl px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-50" to="/admin/compliance/reports">Compliance Reports</Link>
            <button
              type="button"
              className="min-h-[44px] rounded-xl bg-white border border-gray-300 px-3 text-sm font-semibold text-gray-900 hover:bg-gray-50 disabled:opacity-50"
              onClick={() => refetch()}
              disabled={isRefetching}
            >
              {isRefetching ? 'Refreshing…' : 'Refresh'}
            </button>
            <ExportButton filters={filters} onExport={handleExport} loading={exporting} />
          </>
        )} />

        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Audit log summary">
          {[['Total events', summary?.totalEvents], ['Success rate', summary ? `${summary.successRate}%` : null], ['Failed', summary?.failedCount], ['Retention days left', summary?.retentionDaysRemaining]].map(([label, value]) => (
            <div key={label} className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-500">{label}</p>
              <p className="mt-1 text-2xl font-extrabold text-slate-900">{value ?? '—'}</p>
            </div>))}
        </div>
        <p className="mb-3 text-sm text-slate-600" role="status">{loading ? 'Loading audit logs…' : `Showing ${logs.length} of ${pagination.total} audit log${pagination.total === 1 ? '' : 's'}`}</p>

        <FilterPanel filters={filters} onFiltersChange={handleFiltersChange} />

        {error && <div className="spa-alert spa-alert--error" role="alert">{error} <button type="button" className="spa-btn" onClick={() => refetch()}>Retry</button></div>}

        <div className="spa-card">
          <div style={{ padding: 16, borderBottom: '1px solid #E3E4E6' }}>
            <BulkActionBar
              loading={loading || isRefetching}
              selectedCount={selectedIds?.length ?? 0}
              onTag={async (tag, notes) => {
                try { await bulkTag(tag, notes); showToast('Logs tagged', `Tagged as ${tag}.`, 'success'); }
                catch (e) { showToast('Tagging failed', complianceErrorMessage(e, 'Could not tag logs.'), 'error'); throw e; }
              }}
              onClearSelection={clearSelection}
              onAction={(action) => bulkAction(action)}
            />
          </div>

          <AuditLogsTable
            loading={loading}
            logs={logs}
            selectedIds={selectedIds}
            setSelectedIds={setSelectedIds}
            onSort={(sortBy, sortOrder) => setValues({ sortBy, sortOrder })}
            onExpand={setSelectedLogId}
            detailLog={selectedLog}
            detailLoading={detailLoading}
            detailError={detailError}
            hasActiveFilters={Boolean(filters.query || filters.start || filters.end || filters.actions || filters.action || filters.targetTypes || filters.targetType || filters.statuses || filters.status || filters.classifications || filters.classification)}
            onClearFilters={() => handleFiltersChange({ query: '', start: '', end: '', action: '', actions: '', targetType: '', targetTypes: '', status: '', statuses: '', classification: '', classifications: '' })}
          />
          <div style={{ padding: '0 16px' }}>
            <PaginationControls
              page={pagination.currentPage}
              lastPage={pagination.lastPage}
              perPage={pagination.perPage}
              total={pagination.total}
              disabled={isRefetching}
              onPageChange={(page) => { setSelectedIds([]); setPage(page); }}
              onPerPageChange={setPerPage}
              label="Audit logs pagination"
            />
            {pagination.currentPage < pagination.lastPage && (
              <button type="button" disabled={isRefetching}
                onClick={() => setPage(pagination.currentPage + 1)}
                className="mb-4 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                Load more ({logs.length} of {pagination.total})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default AuditLogsViewerPage;

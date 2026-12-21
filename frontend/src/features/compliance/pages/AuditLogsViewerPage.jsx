import React from 'react';
import { useAuditLogs } from '../hooks/useAuditLogs';
import { AuditLogsTable, FilterPanel, ExportButton, BulkActionBar } from '../components';
import { useUrlListState } from '../../admin/hooks/useUrlListState';
import { PaginationControls } from '../../admin/components/common/PaginationControls';
import { showToast } from '../../../lib/api';
import { Link } from 'react-router-dom';
import '../../../styles/shared-pages.css';
import { complianceErrorMessage } from '../utils/complianceErrors';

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
        <div className="spa-page__header" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
          <h1 className="spa-page__title">Audit Logs</h1>
          <Link className="underline text-sm" to="/admin/compliance/reports">Compliance Reports</Link>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="px-3 py-2 rounded bg-white border border-gray-300 text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
              onClick={() => refetch()}
              disabled={isRefetching}
            >
              {isRefetching ? 'Refreshing…' : 'Refresh'}
            </button>
            <ExportButton filters={filters} onExport={handleExport} loading={exporting} />
          </div>
        </div>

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

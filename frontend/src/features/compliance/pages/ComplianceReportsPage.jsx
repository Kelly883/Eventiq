import React from 'react';
import { useComplianceReports } from '../hooks/useComplianceReports';
import { ReportGenerator, ComplianceChecklist, ExportButton } from '../components';
import { showToast } from '../../../lib/api';
import { complianceErrorMessage } from '../utils/complianceErrors';
import { Link } from 'react-router-dom';
import '../../../styles/shared-pages.css';

const READY_STATUSES = ['completed', 'complete', 'ready', 'done', 'succeeded'];

const ComplianceReportsPage = () => {
  const {
    loading, isRefetching, generating, downloadingId, error,
    definitions, generations, checklist, checklistError, lastGeneration, generationProgress,
    generateReport, downloadReport, exportCsv,
    selectedReportCode, setSelectedReportCode, refetch, page, meta, goToPage,
  } = useComplianceReports();

  const handleGenerate = async (reportCode, filters) => {
    try {
      const result = await generateReport(reportCode, filters);
      showToast(
        'Report generation queued',
        result?.status
          ? `Generation ${result.id ?? ''} is ${result.status}. Download it from the list below once ready.`
          : 'The report is being generated.',
        'success',
      );
    } catch (e) {
      showToast('Generation failed', complianceErrorMessage(e, 'Could not generate report.'), 'error');
    }
  };

  const handleDownload = async (generationId) => {
    try {
      const result = await downloadReport(generationId);
      if (result.downloaded) {
        showToast('Download started', 'Compliance report downloaded.', 'success');
      } else {
        showToast('Report not ready', `Generation status is "${result.status}". Refresh and try again once it completes.`, 'warning');
      }
    } catch (e) {
      showToast('Download failed', complianceErrorMessage(e, 'Could not download report.'), 'error');
    }
  };

  const handleExport = () => {
    exportCsv();
    showToast('Export downloaded', 'Compliance reports and checklist CSV downloaded.', 'success');
  };

  return (
    <div className="spa-page">
      <div className="spa-container">
        <div className="spa-page__header" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
          <h1 className="spa-page__title">Compliance Reports</h1>
          <Link className="underline text-sm" to="/admin/compliance/audit-logs">Audit Logs</Link>
          <div className="flex gap-2">
            <button type="button" className="px-3 py-2 rounded bg-white border border-gray-300 text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50" onClick={() => refetch()} disabled={isRefetching}>
              {isRefetching ? 'Refreshing…' : 'Refresh'}
            </button>
            <ExportButton onExport={handleExport} label="Export CSV" />
          </div>
        </div>

        {error && <div className="spa-alert spa-alert--error" role="alert">{error} <button type="button" className="spa-btn" onClick={() => refetch()}>Retry</button></div>}
        {lastGeneration && (
          <div className="spa-alert spa-alert--info" role="status">
            Latest generation {lastGeneration.id ?? ''} ({lastGeneration.reportCode}): {generationProgress?.status ?? lastGeneration.status ?? 'queued'}
            {generationProgress ? ' — updating automatically…' : ''}
          </div>
        )}
        {!loading && definitions.length === 0 && (
          <div className="spa-alert spa-alert--info" role="note">
            No compliance report definitions are available from the API yet, so nothing can be
            generated. Export CSV still downloads the current checklist state.
          </div>
        )}

        <ReportGenerator
          loading={loading || generating}
          definitions={definitions}
          selectedReportCode={selectedReportCode}
          onSelect={setSelectedReportCode}
          onGenerate={handleGenerate}
        />

        <div className="bg-white shadow rounded-lg p-4" style={{ marginTop: 16 }}>
          <div className="text-sm font-semibold text-gray-900">Generated reports</div>
          {loading && generations.length === 0 ? (
            <div className="text-sm text-gray-500 mt-2" role="status" aria-label="Loading generated reports">Loading…</div>
          ) : generations.length === 0 ? (
            <div className="text-sm text-gray-500 mt-2">No reports have been generated yet.</div>
          ) : (
            <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left mt-3" aria-label="Generated reports">
              <thead>
                <tr className="text-xs uppercase tracking-wide text-gray-500 border-b">
                  <th scope="col" className="py-2 pr-3">Report</th>
                  <th scope="col" className="py-2 pr-3">Status</th>
                  <th scope="col" className="py-2 pr-3">Created</th>
                  <th scope="col" className="py-2 text-right">Download</th>
                </tr>
              </thead>
              <tbody>
                {generations.map((g) => (
                  <tr key={g.id} className="text-sm border-b border-gray-50">
                    <td className="py-2 pr-3">{g.reportCode || g.id}</td>
                    <td className="py-2 pr-3">{g.status}</td>
                    <td className="py-2 pr-3">{g.createdAt ? new Date(g.createdAt).toLocaleString() : '—'}</td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        className="px-3 py-1.5 rounded bg-white border border-gray-300 text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
                        onClick={() => handleDownload(g.id)}
                        disabled={downloadingId === g.id || g.downloadable === false}
                        title={READY_STATUSES.includes(String(g.status).toLowerCase()) ? undefined : 'May not be ready yet — the server reports its status if so'}
                      >
                        {downloadingId === g.id ? 'Downloading…' : g.downloadable === false ? 'Restricted' : 'Download'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>

        {meta && meta.lastPage > 1 && (
          <div className="flex items-center gap-2" style={{ marginTop: 12 }}>
            <button type="button" className="px-3 py-1.5 rounded bg-white border border-gray-300 text-gray-900 text-sm disabled:opacity-50" disabled={page <= 1 || isRefetching} onClick={() => goToPage(page - 1)}>Previous</button>
            <span className="text-sm text-gray-600">Page {meta.currentPage} of {meta.lastPage} ({meta.total} generations)</span>
            <button type="button" className="px-3 py-1.5 rounded bg-white border border-gray-300 text-gray-900 text-sm disabled:opacity-50" disabled={page >= meta.lastPage || isRefetching} onClick={() => goToPage(page + 1)}>Next</button>
          </div>
        )}

        <div style={{ marginTop: 16 }}>
          {checklistError && (
            <div className="spa-alert spa-alert--error" role="alert" style={{ marginBottom: 12 }}>
              {checklistError}{' '}
              <button type="button" className="spa-btn" onClick={() => refetch()}>Retry</button>
            </div>
          )}
          <ComplianceChecklist loading={loading} checklist={checklist} />
        </div>
      </div>
    </div>
  );
};

export default ComplianceReportsPage;

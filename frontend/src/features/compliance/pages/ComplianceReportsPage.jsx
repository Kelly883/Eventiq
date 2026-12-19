import React from 'react';
import { useComplianceReports } from '../hooks/useComplianceReports';
import { ReportGenerator, ComplianceChecklist, ExportButton } from '../components';
import { showToast } from '../../../lib/api';
import '../../../styles/shared-pages.css';

const ComplianceReportsPage = () => {
  const {
    loading,
    isRefetching,
    generating,
    downloading,
    error,
    reports,
    checklist,
    lastGeneration,
    generateReport,
    downloadReport,
    exportCsv,
    selectedReportId,
    setSelectedReportId,
    refetch,
  } = useComplianceReports();

  const handleGenerate = async (reportCode) => {
    try {
      const result = await generateReport(reportCode);
      showToast(
        'Report generation queued',
        result?.status
          ? `Generation ${result.id ?? ''} is ${result.status}. Use Download once it is ready.`
          : 'The report is being generated.',
        'success',
      );
    } catch (e) {
      showToast('Generation failed', e?.response?.data?.message || e?.message || 'Could not generate report.', 'error');
    }
  };

  const handleDownload = async () => {
    const reportId = lastGeneration?.id ?? selectedReportId;
    if (!reportId) {
      showToast('Nothing to download', 'Generate or select a report first.', 'warning');
      return;
    }
    try {
      const result = await downloadReport(reportId);
      if (result.downloaded) {
        showToast('Download started', 'Compliance report downloaded.', 'success');
      } else {
        showToast(
          'Report not ready',
          `Generation status is "${result.status}". Try downloading again once it completes.`,
          'warning',
        );
      }
    } catch (e) {
      showToast('Download failed', e?.response?.data?.message || e?.message || 'Could not download report.', 'error');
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
          <div className="flex gap-2">
            <button
              type="button"
              className="px-3 py-2 rounded bg-white border border-gray-300 text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
              onClick={() => refetch()}
              disabled={isRefetching}
            >
              {isRefetching ? 'Refreshing…' : 'Refresh'}
            </button>
            <button
              type="button"
              className="px-3 py-2 rounded bg-white border border-gray-300 text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
              onClick={handleDownload}
              disabled={downloading || (!lastGeneration && !selectedReportId)}
            >
              {downloading ? 'Downloading…' : 'Download report'}
            </button>
            <ExportButton onExport={handleExport} label="Export CSV" />
          </div>
        </div>

        {error && <div className="spa-alert spa-alert--error" role="alert">{error}</div>}
        {lastGeneration && (
          <div className="spa-alert spa-alert--info" role="status">
            Latest generation {lastGeneration.id ?? lastGeneration.jobId ?? ''}: {lastGeneration.status ?? 'queued'}
          </div>
        )}
        {!loading && reports.length === 0 && (
          <div className="spa-alert spa-alert--info" role="note">
            No compliance report definitions are available from the API yet. Export CSV still
            downloads the current reports/checklist state.
          </div>
        )}

        <ReportGenerator
          loading={loading || generating}
          reports={reports}
          selectedReportId={selectedReportId}
          onSelect={setSelectedReportId}
          onGenerate={handleGenerate}
        />

        <ComplianceChecklist loading={loading} checklist={checklist} />
      </div>
    </div>
  );
};

export default ComplianceReportsPage;

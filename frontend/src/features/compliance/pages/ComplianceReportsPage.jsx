import React from 'react';
import { useComplianceReports } from '../hooks/useComplianceReports';
import { ReportGenerator, ComplianceChecklist, ExportButton } from '../components';
import { showToast } from '../../../lib/api';
import { complianceErrorMessage } from '../utils/complianceErrors';
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';
import { Link } from 'react-router-dom';
import '../../../styles/shared-pages.css';

const READY_STATUSES = ['completed', 'complete', 'ready', 'done', 'succeeded'];

const ComplianceReportsPage = () => {
  const {
    loading, isRefetching, generating, downloadingId, error,
    definitions, generations, checklist, checklistError, lastGeneration, generationProgress,
    generateReport, downloadReport, exportCsv,
    selectedReportCode, setSelectedReportCode, refetch, page, meta, goToPage,
    schedules, search, statusFilter, applySearch,
    previewReport, deleteReport, createSchedule, deleteSchedule, checkGenerationStatus,
  } = useComplianceReports();
  const [preview, setPreview] = React.useState(null);
  const [previewError, setPreviewError] = React.useState('');
  const [scheduleFor, setScheduleFor] = React.useState(null);
  const [scheduleFrequency, setScheduleFrequency] = React.useState('weekly');
  const [scheduleBusy, setScheduleBusy] = React.useState(false);
  const [scheduleError, setScheduleError] = React.useState('');
  const [checkingStatus, setCheckingStatus] = React.useState(false);
  const [deletingId, setDeletingId] = React.useState(null);

  const handlePreview = async (generation) => {
    setPreviewError('');
    try {
      const result = await previewReport(generation.id);
      setPreview({ generation, ...result });
    } catch (e) {
      setPreviewError(complianceErrorMessage(e, 'Could not preview report.'));
    }
  };

  const handleDelete = async (generation) => {
    if (deletingId != null) return;
    if (!window.confirm(`Delete generated report ${generation.reportCode} (#${generation.id})? The file will be removed.`)) return;
    setDeletingId(generation.id);
    try {
      await deleteReport(generation.id);
      if (preview?.generation?.id === generation.id) setPreview(null);
      showToast('Report deleted', '', 'success');
    } catch (e) {
      showToast('Delete failed', complianceErrorMessage(e, 'Could not delete report.'), 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const handleCreateSchedule = async (e) => {
    e.preventDefault();
    if (!scheduleFor || scheduleBusy) return;
    setScheduleBusy(true);
    setScheduleError('');
    try {
      await createSchedule(scheduleFor, scheduleFrequency);
      showToast('Schedule created', `Report will generate ${scheduleFrequency}.`, 'success');
      setScheduleFor(null);
    } catch (err) {
      // PRD 321: scheduling failure shows inside the schedule modal
      // (modal stays open so the admin can fix/retry), not just a toast.
      setScheduleError(complianceErrorMessage(err, 'Could not create schedule.'));
    } finally {
      setScheduleBusy(false);
    }
  };

  const handleDeleteSchedule = async (schedule) => {
    if (deletingId != null) return;
    if (!window.confirm(`Delete the ${schedule.frequency} schedule for ${schedule.name}?`)) return;
    setDeletingId(schedule.id);
    try {
      await deleteSchedule(schedule.id);
      showToast('Schedule deleted', '', 'success');
    } catch (e) {
      showToast('Delete failed', complianceErrorMessage(e, 'Could not delete schedule.'), 'error');
    } finally {
      setDeletingId(null);
    }
  };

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
        <AdminPageHeader icon="📄" title="Compliance Reports" subtitle="Generated compliance reports and exports." actions={(
          <>
          <Link className="min-h-[44px] inline-flex items-center justify-center underline text-sm" to="/admin/compliance/audit-logs">Audit Logs</Link>
            <button type="button" className="min-h-[44px] inline-flex items-center justify-center px-3 py-2 rounded bg-white border border-gray-300 text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50" onClick={() => refetch()} disabled={isRefetching}>
              {isRefetching ? 'Refreshing…' : 'Refresh'}
            </button>
            <ExportButton onExport={handleExport} label="Export CSV" disabled={!loading && definitions.length === 0 && generations.length === 0 && checklist.length === 0} disabledReason="Nothing to export yet" />
          </>
        )} />

        {error && <div className="spa-alert spa-alert--error" role="alert">{error} <button type="button" className="spa-btn" onClick={() => refetch()}>Retry</button></div>}
        {lastGeneration && (
          <div className="spa-alert spa-alert--info" role="status">
            Latest generation {lastGeneration.id ?? ''} ({lastGeneration.reportCode}): {generationProgress?.status ?? lastGeneration.status ?? 'queued'}
            {generationProgress
              ? ` — updating automatically…${generationProgress.elapsedSeconds != null ? ` ${generationProgress.elapsedSeconds}s elapsed;` : ''} ${generationProgress.estimatedSecondsRemaining != null
                ? `estimated ${generationProgress.estimatedSecondsRemaining}s remaining (based on ${generationProgress.etaBasisCount} previous run(s))`
                : 'ETA unavailable (no completed run history for this report)'}`
              : ''}
          </div>
        )}
        {generationProgress?.timedOut && (
          <div className="spa-alert spa-alert--error" role="alert">
            <p>
              Report generation is taking longer than expected
              {generationProgress.elapsedSeconds != null
                ? ` (${generationProgress.elapsedSeconds}s so far, status: ${generationProgress.status})`
                : ''}. It may still finish — check its status, or generate it again.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="spa-btn" disabled={checkingStatus}
                onClick={async () => {
                  setCheckingStatus(true);
                  try { await checkGenerationStatus?.(); } finally { setCheckingStatus(false); }
                }}>
                {checkingStatus ? 'Checking…' : 'Check Status'}
              </button>
              <button type="button" className="spa-btn" disabled={generating || !generationProgress.reportCode}
                onClick={() => handleGenerate(generationProgress.reportCode, {})}>
                {generating ? 'Generating…' : 'Retry generation'}
              </button>
            </div>
          </div>
        )}
        {!loading && !error && definitions.length === 0 && (
          <div className="spa-alert spa-alert--info" role="note">
            No compliance report definitions are available from the API yet, so nothing can be
            generated. Export CSV still downloads the current checklist state.
          </div>
        )}

        <ReportGenerator
          loading={loading} generating={generating}
          definitions={definitions}
          selectedReportCode={selectedReportCode}
          onSelect={setSelectedReportCode}
          onGenerate={handleGenerate}
          onSchedule={(code) => { setScheduleError(''); setScheduleFor(code); }}
        />

        {schedules.length > 0 && (
          <div className="bg-white shadow rounded-lg p-4" style={{ marginTop: 16 }}>
            <div className="text-sm font-semibold text-gray-900">Scheduled reports</div>
            <ul className="mt-2 divide-y divide-gray-100">
              {schedules.map((schedule) => (
                <li key={schedule.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span>
                    <span className="font-medium text-gray-900">{schedule.name}</span>
                    {' · '}{schedule.frequency}
                    {schedule.nextRunAt ? ` · next ${new Date(schedule.nextRunAt).toLocaleString()}` : ''}
                    {schedule.lastRunAt ? ` · last ${new Date(schedule.lastRunAt).toLocaleString()}` : ''}
                  </span>
                  <button type="button" onClick={() => handleDeleteSchedule(schedule)} disabled={deletingId != null}
                    className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border border-red-300 text-red-700 text-sm hover:bg-red-50 disabled:opacity-50">
                    {deletingId === schedule.id ? 'Deleting…' : 'Delete schedule'}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="bg-white shadow rounded-lg p-4" style={{ marginTop: 16 }}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold text-gray-900">Generated reports</div>
            <div className="flex flex-wrap gap-2">
              <label className="sr-only" htmlFor="report-search">Search generated reports</label>
              <input id="report-search" type="search" value={search} placeholder="Search by report or ID"
                onChange={(e) => applySearch(e.target.value, statusFilter)}
                className="min-h-[44px] min-w-0 max-w-full rounded border border-gray-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
              <label className="sr-only" htmlFor="report-status-filter">Filter by status</label>
              <select id="report-status-filter" value={statusFilter}
                onChange={(e) => applySearch(search, e.target.value)}
                className="min-h-[44px] max-w-full rounded border border-gray-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                <option value="">All statuses</option>
                {['queued', 'processing', 'ready', 'failed'].map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
            </div>
          </div>
          {previewError && <p role="alert" className="mt-2 text-sm text-red-600">{previewError}</p>}
          {preview?.preview && (
            <section aria-label="Report preview" className="mt-3 rounded-lg border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-gray-900">
                  Preview: {preview.generation.reportCode} (#{preview.generation.id})
                </h3>
                <button type="button" onClick={() => setPreview(null)}
                  className="min-h-[44px] inline-flex items-center justify-center px-2 py-1 rounded bg-white border border-gray-300 text-xs text-gray-700">Close preview</button>
              </div>
              <p className="mt-1 text-xs text-gray-500">
                {preview.preview.total_rows} row(s)
                {preview.preview.truncated ? ` — showing first ${preview.preview.rows.length}` : ''}
              </p>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-xs" aria-label="Report preview rows">
                  <thead>
                    <tr className="border-b text-gray-500">
                      {preview.preview.headers.map((h) => <th key={h} scope="col" className="py-1 pr-3">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.preview.rows.map((row, i) => (
                      <tr key={i} className="border-b border-gray-50">
                        {preview.preview.headers.map((h) => (
                          <td key={h} className="py-1 pr-3">{row[h] ?? '—'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {loading && generations.length === 0 ? (
            <div className="text-sm text-gray-500 mt-2" role="status" aria-label="Loading generated reports">Loading…</div>
          ) : generations.length === 0 ? (
            <div className="text-sm text-gray-500 mt-2">{search || statusFilter ? 'No generated reports match this search/filter.' : 'No reports have been generated yet.'}</div>
          ) : (
            <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left mt-3" aria-label="Generated reports">
              <thead>
                <tr className="text-xs uppercase tracking-wide text-gray-500 border-b">
                  <th scope="col" className="py-2 pr-3">Report</th>
                  <th scope="col" className="py-2 pr-3">Status</th>
                  <th scope="col" className="py-2 pr-3">Created</th>
                  <th scope="col" className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {generations.map((g) => (
                  <tr key={g.id} className="text-sm border-b border-gray-50">
                    <td className="py-2 pr-3">{g.reportCode || g.id}</td>
                    <td className="py-2 pr-3">{g.status}</td>
                    <td className="py-2 pr-3">{g.createdAt ? new Date(g.createdAt).toLocaleString() : '—'}</td>
                    <td className="py-2 text-right">
                      <span className="inline-flex flex-wrap justify-end gap-1">
                      <button
                        type="button"
                        className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border border-gray-300 text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
                        onClick={() => handlePreview(g)}
                        disabled={!READY_STATUSES.includes(String(g.status).toLowerCase())}
                      >
                        Preview
                      </button>
                      <button
                        type="button"
                        className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border border-gray-300 text-gray-900 text-sm hover:bg-gray-50 disabled:opacity-50"
                        onClick={() => handleDownload(g.id)}
                        disabled={downloadingId === g.id || g.downloadable === false || !READY_STATUSES.includes(String(g.status).toLowerCase())}
                        title={READY_STATUSES.includes(String(g.status).toLowerCase()) ? undefined : 'May not be ready yet — the server reports its status if so'}
                      >
                        {downloadingId === g.id ? 'Downloading…' : g.downloadable === false ? 'Restricted' : READY_STATUSES.includes(String(g.status).toLowerCase()) ? 'Download' : 'Not ready'}
                      </button>
                      <button
                        type="button"
                        className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border border-red-300 text-red-700 text-sm hover:bg-red-50 disabled:opacity-50"
                        onClick={() => handleDelete(g)}
                        disabled={g.status === 'processing' || deletingId != null}
                      >
                        Delete
                      </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>

        {meta && meta.lastPage > 1 && (
          <div className="flex flex-wrap items-center gap-2" style={{ marginTop: 12 }}>
            <button type="button" className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border border-gray-300 text-gray-900 text-sm disabled:opacity-50" disabled={page <= 1 || isRefetching} onClick={() => goToPage(page - 1)}>Previous</button>
            <span className="text-sm text-gray-600">Page {meta.currentPage} of {meta.lastPage} ({meta.total} generations)</span>
            <button type="button" className="min-h-[44px] inline-flex items-center justify-center px-3 py-1.5 rounded bg-white border border-gray-300 text-gray-900 text-sm disabled:opacity-50" disabled={page >= meta.lastPage || isRefetching} onClick={() => goToPage(page + 1)}>Next</button>
          </div>
        )}

        {scheduleFor && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
            <form onSubmit={handleCreateSchedule} role="dialog" aria-modal="true" aria-label="Schedule report"
              className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
              <h2 className="text-lg font-bold text-gray-900">Schedule report</h2>
              <p className="mt-1 text-sm text-gray-500">
                Automatically generate {definitions.find((d) => d.code === scheduleFor)?.name ?? scheduleFor}.
                The first run is one period from now; generated reports appear in the list above.
              </p>
              <label className="mt-4 block text-sm font-medium text-gray-700" htmlFor="schedule-frequency">
                Frequency
              </label>
              <select id="schedule-frequency" value={scheduleFrequency}
                onChange={(e) => setScheduleFrequency(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
              {scheduleError && (
                <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  {scheduleError}
                </p>
              )}
              <div className="mt-6 flex flex-wrap justify-end gap-3">
                <button type="button" onClick={() => setScheduleFor(null)}
                  className="min-h-[44px] inline-flex items-center justify-center rounded-lg border border-gray-200 px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50">
                  Cancel
                </button>
                <button type="submit" disabled={scheduleBusy}
                  className="min-h-[44px] inline-flex items-center justify-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
                  {scheduleBusy ? 'Scheduling…' : 'Create schedule'}
                </button>
              </div>
            </form>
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

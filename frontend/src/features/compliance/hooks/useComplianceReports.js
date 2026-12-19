import { useCallback, useEffect, useRef, useState } from 'react';
import { complianceService } from '../services/complianceService';
import { downloadCsv, downloadBlobResponse, datedFilename } from '../../admin/utils/csv';

const errText = (e, fallback) => e?.response?.data?.message ?? e?.message ?? fallback;

export const useComplianceReports = () => {
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState(null);
  const [reports, setReports] = useState([]);
  const [selectedReportId, setSelectedReportId] = useState(null);
  const [checklist, setChecklist] = useState([]);
  const [lastGeneration, setLastGeneration] = useState(null);
  const hasDataRef = useRef(false);

  const fetchReports = useCallback(async () => {
    if (hasDataRef.current) setIsRefetching(true);
    setError(null);
    try {
      const [reportsData, checklistData] = await Promise.all([
        complianceService.getComplianceReports(),
        complianceService.getComplianceChecklist(),
      ]);
      setReports(reportsData);
      setChecklist(checklistData);
      setSelectedReportId((prev) =>
        prev ?? (reportsData[0] ? reportsData[0].id ?? reportsData[0].code ?? reportsData[0].name : null),
      );
      hasDataRef.current = true;
    } catch (e) {
      setError(errText(e, 'Failed to load reports'));
    } finally {
      setLoading(false);
      setIsRefetching(false);
    }
  }, []);

  useEffect(() => {
    void fetchReports();
  }, [fetchReports]);

  const generateReport = async (reportCode) => {
    if (!reportCode) return null;
    setGenerating(true);
    setError(null);
    try {
      const result = await complianceService.generateComplianceReport(reportCode, {});
      setLastGeneration(result);
      await fetchReports();
      return result;
    } catch (e) {
      setError(errText(e, 'Failed to generate report'));
      throw e;
    } finally {
      setGenerating(false);
    }
  };

  /**
   * Download a generated report. The endpoint may return a file or a
   * JSON status ({id, report_code, status}) while generation is
   * queued — surface the status instead of saving JSON as a "report".
   * Returns { downloaded, status }.
   */
  const downloadReport = async (reportId) => {
    if (!reportId) return { downloaded: false, status: null };
    setDownloading(true);
    try {
      const response = await complianceService.downloadComplianceReport(reportId);
      const result = await downloadBlobResponse(response, datedFilename(`compliance-report-${reportId}`));
      if (result.ok) return { downloaded: true, status: 'ready' };
      return { downloaded: false, status: result.json?.status ?? 'unknown' };
    } finally {
      setDownloading(false);
    }
  };

  /** Real CSV download of the reports list + checklist currently shown. */
  const exportCsv = () => {
    downloadCsv(
      datedFilename('compliance-reports'),
      [
        { key: 'type', label: 'type' },
        { key: 'id', label: 'id' },
        { key: 'code', label: 'code' },
        { key: 'name', label: 'name' },
        { key: 'status', label: 'status' },
        { key: 'detail', label: 'detail' },
      ],
      [
        ...reports.map((r) => ({
          type: 'report',
          id: r.id ?? '',
          code: r.code ?? r.report_code ?? '',
          name: r.name ?? '',
          status: r.status ?? '',
          detail: r.description ?? '',
        })),
        ...checklist.map((item, i) => ({
          type: 'checklist',
          id: item.id ?? i,
          code: item.code ?? '',
          name: item.name ?? item.title ?? item.label ?? '',
          status: item.status ?? (item.completed ? 'completed' : ''),
          detail: item.description ?? '',
        })),
      ],
    );
  };

  return {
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
    refetch: fetchReports,
  };
};

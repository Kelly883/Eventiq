import { useCallback, useEffect, useRef, useState } from 'react';
import { complianceService } from '../services/complianceService';
import { downloadCsv, downloadBlobResponse, datedFilename } from '../../admin/utils/csv';
import { complianceErrorMessage } from '../utils/complianceErrors';

const errText = complianceErrorMessage;

/** PRD 321: a generation still queued/processing after this long is
 * surfaced as "taking longer than expected" with Check Status/Retry,
 * instead of an indefinite spinner. Polling continues regardless. */
export const GENERATION_TIMEOUT_SECONDS = 120;

/**
 * Compliance reports state. Definitions (what can be generated, keyed by
 * report code) and generations (past runs, keyed by generation id, the only
 * thing download accepts) are kept separate — see complianceService contract.
 */
export const useComplianceReports = () => {
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null);
  const [error, setError] = useState(null);
  const [definitions, setDefinitions] = useState([]);
  const [generations, setGenerations] = useState([]);
  const [selectedReportCode, setSelectedReportCode] = useState(null);
  const [checklist, setChecklist] = useState([]);
  const [checklistError, setChecklistError] = useState(null);
  const [lastGeneration, setLastGeneration] = useState(null);
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState(null);
  const [schedules, setSchedules] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const searchRef = useRef({ search: '', status: '' });
  const hasDataRef = useRef(false);

  const fetchReports = useCallback(async (targetPage = page, { silent = false } = {}) => {
    if (!silent && hasDataRef.current) setIsRefetching(true);
    if (!silent) setError(null);
    // PRD 321: reports and checklist load independently — a checklist
    // failure must not blank the reports (and vice versa); each
    // surfaces its own plain-language error.
    const [reportsResult, checklistResult] = await Promise.allSettled([
      complianceService.getComplianceReports(targetPage, 25, {
        search: searchRef.current.search || undefined,
        status: searchRef.current.status || undefined,
      }),
      complianceService.getComplianceChecklist(),
    ]);
    try {
      if (reportsResult.status === 'fulfilled') {
        const { definitions: defs, generations: gens, schedules: scheds, meta: pageMeta } = reportsResult.value;
        setDefinitions(defs);
        setGenerations(gens);
        setSchedules(scheds ?? []);
        setMeta(pageMeta);
        if (pageMeta) setPage(pageMeta.currentPage);
        setSelectedReportCode((prev) =>
          prev && defs.some((d) => d.code === prev) ? prev : (defs[0]?.code ?? null),
        );
        hasDataRef.current = true;
      } else if (!silent) {
        setError(errText(reportsResult.reason, 'Failed to load reports'));
      }
      if (checklistResult.status === 'fulfilled') {
        setChecklist(checklistResult.value);
        setChecklistError(null);
      } else if (!silent) {
        setChecklistError(errText(checklistResult.reason, 'Failed to load compliance checklist'));
      }
    } finally {
      setLoading(false);
      setIsRefetching(false);
    }
  }, [page]);

  useEffect(() => { void fetchReports(); }, [fetchReports]);

  // PRD 239: generation is async (queued job). Poll silently every 5s
  // while any generation is queued/processing so the list/preview reach
  // their terminal status without a manual refresh; stops when done.
  const pendingGeneration = generations.find((g) => ['queued', 'processing'].includes(g.status))
    ?? (['queued', 'processing'].includes(lastGeneration?.status) ? lastGeneration : null);
  useEffect(() => {
    if (!pendingGeneration) return undefined;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchReports(page, { silent: true });
    }, 5000);
    return () => clearInterval(timer);
    // pendingGeneration identity changes each poll; key on its id/status.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingGeneration?.id, pendingGeneration?.status, fetchReports, page]);
  // Step 239 progress from real status only. ETA is computed solely
  // from completed generations of the same report in the loaded list
  // (median created->completed duration minus elapsed); with no such
  // history it is null and the UI states ETA unavailable — never a
  // fabricated estimate.
  const generationProgress = (() => {
    if (!pendingGeneration) return null;
    const startedAt = pendingGeneration.createdAt ? Date.parse(pendingGeneration.createdAt) : NaN;
    const elapsedSeconds = Number.isFinite(startedAt)
      ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : null;
    const durations = generations
      .filter((g) => g.reportCode === pendingGeneration.reportCode
        && ['completed', 'ready', 'succeeded'].includes(g.status)
        && g.createdAt && g.completedAt)
      .map((g) => (Date.parse(g.completedAt) - Date.parse(g.createdAt)) / 1000)
      .filter((d) => Number.isFinite(d) && d > 0)
      .sort((a, b) => a - b);
    const median = durations.length
      ? durations[Math.floor(durations.length / 2)] : null;
    return {
      generationId: pendingGeneration.id,
      status: pendingGeneration.status,
      reportCode: pendingGeneration.reportCode ?? null,
      startedAt: pendingGeneration.createdAt ?? null,
      elapsedSeconds,
      timedOut: elapsedSeconds != null && elapsedSeconds > GENERATION_TIMEOUT_SECONDS,
      estimatedSecondsRemaining: median != null && elapsedSeconds != null
        ? Math.max(0, Math.round(median - elapsedSeconds)) : null,
      etaBasisCount: durations.length,
    };
  })();

  const generateReport = async (reportCode, filters = {}) => {
    // Object payload = PRD report-type path; string = definition code.
    const byType = reportCode && typeof reportCode === 'object';
    if (!reportCode) return null;
    setGenerating(true);
    setError(null);
    try {
      const result = byType
        ? await complianceService.generateComplianceReportByType(reportCode)
        : await complianceService.generateComplianceReport(reportCode, filters);
      setLastGeneration(result);
      await fetchReports(1);
      return result;
    } catch (e) {
      setError(errText(e, 'Failed to generate report'));
      throw e;
    } finally {
      setGenerating(false);
    }
  };

  /**
   * Download a generated report by generation id. The endpoint may return a
   * file or a JSON status while generation is queued — surface the status
   * instead of saving JSON as a "report". Returns { downloaded, status }.
   */
  const downloadReport = async (generationId) => {
    if (!generationId) return { downloaded: false, status: null };
    setDownloadingId(generationId);
    try {
      const response = await complianceService.downloadComplianceReport(generationId);
      const result = await downloadBlobResponse(response, datedFilename(`compliance-report-${generationId}`));
      if (result.ok) return { downloaded: true, status: 'ready' };
      return { downloaded: false, status: result.json?.status ?? 'unknown' };
    } catch (e) {
      // A failed generation answers 409 with a JSON status body (as a blob
      // under responseType:'blob'); surface that status, not a raw error.
      const data = e?.response?.data;
      if (data instanceof Blob) {
        try {
          const json = JSON.parse(await data.text());
          if (json?.status) return { downloaded: false, status: json.status };
        } catch { /* fall through to rethrow */ }
      }
      throw e;
    } finally {
      setDownloadingId(null);
    }
  };

  /** Real CSV download of the definitions/generations/checklist currently shown. */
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
        ...definitions.map((d) => ({ type: 'definition', id: '', code: d.code, name: d.name, status: '', detail: d.description })),
        ...generations.map((g) => ({ type: 'generation', id: g.id, code: g.reportCode, name: '', status: g.status, detail: g.createdAt ?? '' })),
        ...checklist.map((item) => ({ type: 'checklist', id: item.id, code: '', name: item.title, status: item.done ? 'completed' : (item.status || 'pending'), detail: item.description })),
      ],
    );
  };

  // PRD 212: search/filter the generations list server-side.
  const applySearch = (nextSearch, nextStatus) => {
    searchRef.current = { search: nextSearch, status: nextStatus };
    setSearch(nextSearch);
    setStatusFilter(nextStatus);
    void fetchReports(1);
  };

  const previewReport = async (generationId) => complianceService.previewComplianceReport(generationId);

  const deleteReport = async (generationId) => {
    await complianceService.deleteComplianceReport(generationId);
    await fetchReports(page);
  };

  const createSchedule = async (reportCode, frequency) => {
    const created = await complianceService.createComplianceSchedule({
      report_code: reportCode, frequency,
    });
    await fetchReports(page);
    return created;
  };

  const deleteSchedule = async (scheduleId) => {
    await complianceService.deleteComplianceSchedule(scheduleId);
    await fetchReports(page);
  };

  return {
    loading,
    isRefetching,
    generating,
    downloading: downloadingId !== null,
    downloadingId,
    error,
    definitions,
    generations,
    // Back-compat aliases for older callers/tests.
    reports: definitions,
    checklist,
    checklistError,
    lastGeneration,
    generationProgress,
    generateReport,
    downloadReport,
    exportCsv,
    selectedReportCode,
    setSelectedReportCode,
    selectedReportId: selectedReportCode,
    setSelectedReportId: setSelectedReportCode,
    page,
    meta,
    schedules,
    search,
    statusFilter,
    applySearch,
    previewReport,
    deleteReport,
    createSchedule,
    deleteSchedule,
    goToPage: (next) => fetchReports(Math.max(1, next)),
    refetch: () => fetchReports(page),
    /** PRD 321 Check Status: immediate silent poll of generation state. */
    checkGenerationStatus: () => fetchReports(page, { silent: true }),
  };
};

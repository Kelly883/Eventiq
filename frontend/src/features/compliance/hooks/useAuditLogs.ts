import { useEffect, useState, useCallback, useRef } from 'react';
import { complianceService } from '../services/complianceService';
import type { AuditLog, AuditLogMetrics } from '../types/audit';
import { normalizePagination, type AdminPagination } from '../../admin/utils/pagination';
import { downloadCsv, downloadBlobResponse, datedFilename } from '../../admin/utils/csv';
import { complianceErrorMessage } from '../utils/complianceErrors';
import { mergeById } from '../../../lib/mergeList';

export interface AuditLogUiFilters {
  query: string;
  start: string;
  end: string;
  action: string;
  actions?: string;
  targetType: string;
  targetTypes?: string;
  status: string;
  statuses?: string;
  classification: string;
  classifications?: string;
  page: number;
  perPage: number;
  sortBy?: string;
  sortOrder?: string;
  // Only createdAt/action/status are server-sortable (AuditLogIndexRequest
  // 422s anything else); other columns sort client-side in the table.
}
const splitMulti = (v?: string) => (v ? v.split(',').filter(Boolean) : []);

const toQueryParams = (filters: AuditLogUiFilters) => ({
  page: filters.page,
  per_page: filters.perPage,
  ...(splitMulti(filters.actions).length > 1 ? { actions: splitMulti(filters.actions) } : filters.action && { action: filters.action }),
  ...(splitMulti(filters.targetTypes).length > 1 ? { targetTypes: splitMulti(filters.targetTypes) } : filters.targetType && { targetType: filters.targetType }),
  ...(splitMulti(filters.statuses).length > 1 ? { statuses: splitMulti(filters.statuses) } : filters.status && { status: filters.status }),
  ...(splitMulti(filters.classifications).length > 1 ? { classifications: splitMulti(filters.classifications) } : filters.classification && { classification: filters.classification }),
  ...(filters.start && { from: filters.start }),
  ...(filters.end && { to: filters.end }),
  ...(filters.query && { search: filters.query }),
  ...(['createdAt', 'action', 'status'].includes(filters.sortBy ?? '')
    ? { sortBy: filters.sortBy as 'createdAt' | 'action' | 'status' } : {}),
  ...(['asc', 'desc'].includes(filters.sortOrder ?? '')
    ? { sortOrder: filters.sortOrder as 'asc' | 'desc' } : {}),
});

const CSV_COLUMNS = [
  { key: 'id', label: 'id' },
  { key: 'createdAt', label: 'createdAt' },
  { key: 'action', label: 'action' },
  { key: 'targetType', label: 'targetType' },
  { key: 'targetId', label: 'targetId' },
  { key: 'performedByName', label: 'performedByName' },
  { key: 'status', label: 'status' },
  { key: 'complianceClassification', label: 'complianceClassification' },
  { key: 'description', label: 'description' },
  { key: 'ipAddress', label: 'ipAddress' },
];

/**
 * Audit log list. Filters/page/perPage are owned by the page via URL
 * state. Previous rows stay visible while refetching (loading is only
 * the first load). Export downloads a real CSV file: server export
 * endpoint first, client-built CSV from paged list rows as fallback.
 */
export const useAuditLogs = (filters: AuditLogUiFilters) => {
  const [loading, setLoading] = useState(true);
  const [isRefetching, setIsRefetching] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [summary, setSummary] = useState<AuditLogMetrics | null>(null);
  const [pagination, setPagination] = useState<AdminPagination>({
    total: 0,
    perPage: filters.perPage,
    currentPage: filters.page,
    lastPage: 1,
  });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [selectedLog, setSelectedLog] = useState<AuditLog | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const hasDataRef = useRef(false);
  const requestSeq = useRef(0);
  // Search debounce (PRD 239): typing updates the URL/filter instantly,
  // but the API only fires 300ms after the last keystroke. Other filter
  // changes apply immediately (they ride the same effective filters).
  const [debouncedQuery, setDebouncedQuery] = useState(filters.query);
  useEffect(() => {
    if (filters.query === debouncedQuery) return undefined;
    const timer = setTimeout(() => setDebouncedQuery(filters.query), 300);
    return () => clearTimeout(timer);
  }, [filters.query, debouncedQuery]);
  const effectiveFilters = { ...filters, query: debouncedQuery };
  const filtersKey = JSON.stringify(effectiveFilters);

  const fetchLogs = useCallback(async (silent = false) => {
    const seq = ++requestSeq.current;
    if (hasDataRef.current) setIsRefetching(true);
    try {
      const parsed = JSON.parse(filtersKey) as AuditLogUiFilters;
      const response = await complianceService.getAuditLogs(toQueryParams(parsed));
      if (seq !== requestSeq.current) return;
      // Step 239: paging appends, 30s poll (silent, page 1) merges
      // new events on top; only a filter/sort load replaces.
      if (silent) setLogs((prev) => mergeById(prev, response.data ?? [], { prependNew: true }));
      else if (parsed.page > 1) setLogs((prev) => mergeById(prev, response.data ?? []));
      else setLogs(response.data ?? []);
      setSummary(response.summary ?? null);
      setPagination(
        normalizePagination(response as unknown as Record<string, unknown>, {
          page: parsed.page,
          perPage: parsed.perPage,
        }),
      );
      setError(null);
      hasDataRef.current = true;
    } catch (e: any) {
      if (seq !== requestSeq.current) return;
      // PRD 321: a failed background poll is silent — current rows
      // stay and no banner interrupts an investigation.
      if (!silent) setError(complianceErrorMessage(e, 'Failed to load audit logs'));
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setIsRefetching(false);
      }
    }
  }, [filtersKey]);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  // PRD 212: poll for new events every 30s. Only on page 1 (newest
  // first) so a paginated investigation is not shifted under the
  // admin; selection is id-based and survives the refresh.
  useEffect(() => {
    if (filters.page !== 1) return undefined;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchLogs(true);
    }, 30000);
    return () => clearInterval(id);
  }, [fetchLogs, filters.page]);

  // Expanded-row detail: GET /admin/compliance/audit-logs/{id}/details.
  // The list row stays visible while loading / on failure.
  useEffect(() => {
    if (!selectedLogId) {
      setSelectedLog(null);
      setDetailError(null);
      return undefined;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    complianceService
      .getAuditLog(selectedLogId)
      .then((detail) => { if (!cancelled) setSelectedLog(detail); })
      .catch((e: any) => {
        if (!cancelled) {
          setSelectedLog(null);
          setDetailError(complianceErrorMessage(e, 'Failed to load log details'));
        }
      })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [selectedLogId]);

  /** Download CSV for the current filters (all matching rows). */
  const exportCsv = useCallback(async (format: 'csv' | 'json' = 'csv'): Promise<{ source: string; rows: number | null; truncated: boolean }> => {
    const parsed = JSON.parse(filtersKey) as AuditLogUiFilters;
    setExporting(true);
    try {
      try {
        const response = await complianceService.exportAuditLogs(toQueryParams(parsed), format);
        const result = await downloadBlobResponse(response, datedFilename('audit-logs', format));
        if (result.ok) return { source: 'server', rows: null, truncated: false };
        if (format === 'json') throw new Error('Server did not return a JSON export.');
      } catch (e: any) {
        if (![404, 405, 501].includes(e?.response?.status)) throw e;
      }
      // Fallback: page the list endpoint and build CSV client-side.
      const rows: AuditLog[] = [];
      let page = 1;
      let lastPage = 1;
      let total = 0;
      do {
        const response = await complianceService.getAuditLogs({
          ...toQueryParams(parsed),
          page,
          per_page: 100,
        });
        rows.push(...(response.data ?? []));
        const meta = normalizePagination(response as unknown as Record<string, unknown>, {
          page,
          perPage: 100,
        });
        total = meta.total;
        lastPage = meta.lastPage;
        page += 1;
        if ((response.data ?? []).length === 0) break;
      } while (page <= lastPage && rows.length < 5000);
      downloadCsv(datedFilename('audit-logs'), CSV_COLUMNS, rows.slice(0, 5000));
      return { source: 'client', rows: Math.min(rows.length, 5000), truncated: total > rows.length };
    } finally {
      setExporting(false);
    }
  }, [filtersKey]);

  const bulkTag = async (tag: string, notes?: string): Promise<void> => {
    if (!selectedIds.length) return;
    await complianceService.bulkTagAuditLogs(selectedIds, tag, notes);
    setSelectedIds([]);
    await fetchLogs();
  };
  const bulkAction = async (action: string): Promise<void> => {
    if (!selectedIds.length && action !== 'clear') return;
    setError(null);
    try {
      if (action === 'clear') {
        setSelectedIds([]);
      } else if (action === 'export') {
        // Real download of the selected rows (current page selection).
        const selected = logs.filter((log) => selectedIds.includes(log.id));
        downloadCsv(datedFilename('audit-logs-selected'), CSV_COLUMNS, selected);
      }
    } catch (e: any) {
      setError(complianceErrorMessage(e, 'Bulk action failed'));
    }
  };

  return {
    loading,
    isRefetching,
    exporting,
    error,
    logs,
    summary,
    pagination,
    selectedIds,
    setSelectedIds,
    selectedLogId,
    setSelectedLogId,
    selectedLog,
    detailLoading,
    detailError,
    bulkAction,
    bulkTag,
    clearSelection: () => setSelectedIds([]),
    exportCsv,
    refetch: fetchLogs,
  };
};

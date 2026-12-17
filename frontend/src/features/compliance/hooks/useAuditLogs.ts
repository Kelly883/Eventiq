import { useEffect, useState, useCallback, useMemo } from 'react';
import { complianceService } from '../services/complianceService';
import type { AuditLog, AuditLogMetrics } from '../types/audit';

export interface AuditLogUiFilters {
  query: string;
  start: string;
  end: string;
  action: string;
  targetType: string;
  status: string;
  classification: string;
}

const EMPTY_FILTERS: AuditLogUiFilters = {
  query: '',
  start: '',
  end: '',
  action: '',
  targetType: '',
  status: '',
  classification: '',
};

export const useAuditLogs = () => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [summary, setSummary] = useState<AuditLogMetrics | null>(null);
  const [filters, setFilters] = useState<AuditLogUiFilters>(EMPTY_FILTERS);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await complianceService.getAuditLogs({
        per_page: 20,
        ...(filters.action && { action: filters.action }),
        ...(filters.targetType && { targetType: filters.targetType }),
        ...(filters.status && { status: filters.status }),
        ...(filters.classification && { classification: filters.classification }),
        ...(filters.start && { from: filters.start }),
        ...(filters.end && { to: filters.end }),
        ...(filters.query && { search: filters.query }),
      });
      setLogs(response.data ?? []);
      setSummary(response.summary ?? null);
      setSelectedIds([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load audit logs');
    } finally {
      setLoading(false);
    }
  }, [filters]);

  const filtersString = useMemo(() => JSON.stringify(filters), [filters]);

  useEffect(() => {
    fetchLogs();
  }, [filtersString, fetchLogs]);

  const bulkAction = async (action: string): Promise<void> => {
    if (!selectedIds.length) return;
    setLoading(true);
    setError(null);
    try {
      if (action === 'tag') {
        const tag = prompt('Enter tag name:');
        if (tag) {
          await complianceService.bulkTagAuditLogs(selectedIds, tag);
          await fetchLogs();
        }
      } else if (action === 'export') {
        await complianceService.exportAuditLogs({
          per_page: 100,
          ...(filters.action && { action: filters.action }),
          ...(filters.targetType && { targetType: filters.targetType }),
          ...(filters.status && { status: filters.status }),
          ...(filters.classification && { classification: filters.classification }),
          ...(filters.start && { from: filters.start }),
          ...(filters.end && { to: filters.end }),
          ...(filters.query && { search: filters.query }),
        });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Bulk action failed');
    } finally {
      setLoading(false);
    }
  };

  return {
    loading,
    error,
    logs,
    summary,
    filters,
    setFilters,
    selectedIds,
    setSelectedIds,
    bulkAction,
    refetch: fetchLogs,
  };
};

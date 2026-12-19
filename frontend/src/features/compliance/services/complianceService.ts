import { api } from '../../../lib/api';
import type {
  AuditLog,
  AuditLogFilter,
  AuditLogListResponse,
} from '../types/audit';
import { normalizeAuditLog } from '../types/audit';

export interface AuditLogQueryParams extends AuditLogFilter {
  readonly per_page?: number;
  readonly format?: 'csv' | 'json';
}

function toParams(params: AuditLogQueryParams): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const { perPage, ...rest } = params;
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined && value !== '') {
      out[key] = value as string | number;
    }
  }
  if (params.per_page !== undefined) {
    out.per_page = params.per_page;
  } else if (perPage !== undefined) {
    out.per_page = perPage;
  }
  return out;
}

export const complianceService = {
  getAuditLogs: async (
    params: AuditLogQueryParams = {},
  ): Promise<AuditLogListResponse> => {
    const response = await api.get<AuditLogListResponse>(
      '/admin/compliance/audit-logs',
      { params: toParams(params) },
    );
    return {
      ...response.data,
      data: (response.data.data ?? []).map((raw) => normalizeAuditLog(raw)),
    };
  },

  getAuditLog: async (logId: string): Promise<AuditLog> => {
    const response = await api.get<{ data: AuditLog }>(
      `/admin/compliance/audit-logs/${logId}`,
    );
    return normalizeAuditLog(response.data.data);
  },

  /**
   * Real CSV export: GET /admin/compliance/audit-logs/export?format=csv
   * returns a text/csv attachment. Returns the raw blob response so the
   * caller can save it with the server-provided filename. If the server
   * answers JSON instead, downloadBlobResponse surfaces it and the
   * caller falls back to building CSV from list rows.
   */
  exportAuditLogs: async (
    params: AuditLogQueryParams = {},
  ): Promise<{ data: Blob; headers: Record<string, string> }> => {
    const response = await api.get('/admin/compliance/audit-logs/export', {
      params: { ...toParams(params), format: 'csv' },
      responseType: 'blob',
    });
    return response as { data: Blob; headers: Record<string, string> };
  },

  bulkTagAuditLogs: async (
    logIds: string[],
    tag: string,
  ): Promise<{ updated: number }> => {
    const response = await api.post<{ updated: number }>(
      '/admin/compliance/audit-logs/bulk-tag',
      { logIds, tag },
    );
    return response.data;
  },

  getComplianceReports: async (): Promise<any[]> => {
    const response = await api.get<{ reports?: any[]; data?: any[] }>(
      '/admin/compliance/reports',
    );
    return response.data?.reports ?? response.data?.data ?? [];
  },

  generateComplianceReport: async (
    reportCode: string,
    filters: Record<string, unknown> = {},
  ): Promise<unknown> => {
    const response = await api.post('/admin/compliance/reports/generate', {
      reportCode,
      filters,
    });
    return response.data;
  },

  downloadComplianceReport: async (
    reportId: string,
  ): Promise<{ data: Blob; headers: Record<string, string> }> => {
    const response = await api.get(
      `/admin/compliance/reports/${encodeURIComponent(reportId)}/download`,
      { responseType: 'blob' },
    );
    return response as { data: Blob; headers: Record<string, string> };
  },

  getComplianceChecklist: async (): Promise<any[]> => {
    const response = await api.get<{ checklist?: any[]; data?: any[] }>(
      '/admin/compliance/checklist',
    );
    return response.data?.checklist ?? response.data?.data ?? [];
  },
};

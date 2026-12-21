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

function toParams(params: AuditLogQueryParams): Record<string, string | number | string[]> {
  const out: Record<string, string | number | string[]> = {};
  const { perPage, ...rest } = params;
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)) {
      out[key] = value as string | number | string[];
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
      `/admin/compliance/audit-logs/${encodeURIComponent(logId)}/details`,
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
    format: 'csv' | 'json' = 'csv',
  ): Promise<{ data: Blob; headers: Record<string, string> }> => {
    const response = await api.get('/admin/compliance/audit-logs/export', {
      params: { ...toParams(params), format },
      responseType: 'blob',
    });
    return response as { data: Blob; headers: Record<string, string> };
  },

  bulkTagAuditLogs: async (
    logIds: string[],
    tag: string,
    notes?: string,
  ): Promise<{ updated: number }> => {
    const response = await api.post<{ updated: number }>(
      '/admin/compliance/audit-logs/bulk-tag',
      { logIds, tag, ...(notes ? { notes } : {}) },
    );
    return response.data;
  },

  /**
   * Compliance reports — RESTful admin endpoints (assumed contract, aligned
   * with backend/app/Features/Compliance/Routes/api.php):
   *
   *   GET  /admin/compliance/reports
   *        -> { reports: [...] } | { data: [...] } | [...]
   *        Rows may be report *definitions* ({ code|report_code, name|title,
   *        description }) and/or past *generations* ({ id, report_code,
   *        status, created_at }). Both are normalized and returned separately
   *        so the UI never passes a definition id where a generation id (for
   *        download) or a report code (for generate) is expected — the old UI
   *        conflated all three in one selectedReportId.
   *   POST /admin/compliance/reports/generate  { reportCode, filters }
   *        -> { id, jobId?, status } (possibly wrapped in { data: ... })
   *   GET  /admin/compliance/reports/{generationId}/download
   *        -> file attachment when ready; JSON { id, report_code, status }
   *           while queued/generating (caller surfaces the status).
   *   GET  /admin/compliance/checklist -> { checklist: [...] } | { data: [...] }
   *        items { id?, title|name|label, description?, done|completed|status }
   */
  getComplianceReports: async (
    page = 1,
    perPage = 25,
    filters: { search?: string; status?: string; report_code?: string } = {},
  ): Promise<{
    definitions: ComplianceReportDefinition[];
    generations: ComplianceReportGeneration[];
    schedules: ComplianceReportSchedule[];
    meta: ComplianceReportsMeta | null;
  }> => {
    const params: Record<string, string | number> = { page, per_page: perPage };
    if (filters.search) params.search = filters.search;
    if (filters.status) params.status = filters.status;
    if (filters.report_code) params.report_code = filters.report_code;
    const response = await api.get<any>('/admin/compliance/reports', { params });
    return normalizeComplianceReports(response.data);
  },

  previewComplianceReport: async (generationId: string) => {
    const response = await api.get<any>(
      `/admin/compliance/reports/${encodeURIComponent(generationId)}/preview`,
    );
    return response.data as {
      id: number; report_code: string; status: string;
      preview: { headers: string[]; rows: Array<Record<string, string | null>>; total_rows: number; truncated: boolean } | null;
    };
  },

  deleteComplianceReport: async (generationId: string) => {
    const response = await api.delete<any>(
      `/admin/compliance/reports/${encodeURIComponent(generationId)}`,
    );
    return response.data;
  },

  createComplianceSchedule: async (payload: { report_code: string; frequency: string; filters?: Record<string, unknown> }) => {
    const response = await api.post<any>('/admin/compliance/reports/schedules', payload);
    return normalizeSchedule(response.data?.data ?? response.data);
  },

  deleteComplianceSchedule: async (scheduleId: string | number) => {
    const response = await api.delete<any>(
      `/admin/compliance/reports/schedules/${encodeURIComponent(String(scheduleId))}`,
    );
    return response.data;
  },

  generateComplianceReport: async (
    reportCode: string,
    filters: Record<string, unknown> = {},
  ): Promise<ComplianceReportGeneration> => {
    const response = await api.post<any>('/admin/compliance/reports/generate', {
      reportCode,
      filters,
    });
    const raw = response.data?.data ?? response.data ?? {};
    return normalizeGeneration({ ...raw, report_code: raw.report_code ?? raw.reportCode ?? reportCode });
  },

  generateComplianceReportByType: async (payload: {
    reportType: string; startDate: string; endDate: string;
    classification?: string; format?: string;
  }): Promise<ComplianceReportGeneration> => {
    const response = await api.post<any>('/admin/compliance/reports/generate', payload);
    const raw = response.data?.data ?? response.data ?? {};
    return normalizeGeneration({ ...raw, report_code: raw.report_code ?? raw.reportCode ?? payload.reportType });
  },

  downloadComplianceReport: async (
    generationId: string,
  ): Promise<{ data: Blob; headers: Record<string, string> }> => {
    const response = await api.get(
      `/admin/compliance/reports/${encodeURIComponent(generationId)}/download`,
      { responseType: 'blob' },
    );
    return response as { data: Blob; headers: Record<string, string> };
  },

  getComplianceChecklist: async (): Promise<ComplianceChecklistEntry[]> => {
    const response = await api.get<any>('/admin/compliance/checklist');
    const rows = response.data?.checklist ?? response.data?.data ?? response.data ?? [];
    return (Array.isArray(rows) ? rows : []).map(normalizeChecklistEntry);
  },
};

export interface ComplianceReportDefinition {
  code: string;
  name: string;
  description: string;
}

export interface ComplianceReportGeneration {
  id: string;
  reportCode: string;
  status: string;
  createdAt: string | null;
  completedAt?: string | null;
  includesRestricted?: boolean;
  downloadable?: boolean;
}

export interface ComplianceReportSchedule {
  id: string;
  reportCode: string;
  name: string;
  frequency: string;
  isActive: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
}

export interface ComplianceReportsMeta {
  currentPage: number;
  lastPage: number;
  perPage: number;
  total: number;
}

export interface ComplianceChecklistEntry {
  id: string;
  title: string;
  description: string;
  done: boolean;
  status: string;
}

const asArray = (v: unknown): any[] => (Array.isArray(v) ? v : []);

export function normalizeGeneration(raw: any): ComplianceReportGeneration {
  return {
    id: String(raw?.id ?? raw?.jobId ?? ''),
    reportCode: String(raw?.report_code ?? raw?.reportCode ?? raw?.code ?? ''),
    status: String(raw?.status ?? 'queued'),
    createdAt: raw?.created_at ?? raw?.createdAt ?? null,
    completedAt: raw?.completed_at ?? raw?.completedAt ?? raw?.finished_at ?? null,
    includesRestricted: Boolean(raw?.includes_restricted ?? raw?.includesRestricted ?? false),
    downloadable: raw?.downloadable !== false,
  };
}

export function normalizeChecklistEntry(raw: any, index = 0): ComplianceChecklistEntry {
  const status = String(raw?.status ?? '');
  return {
    id: String(raw?.id ?? raw?.code ?? index),
    title: String(raw?.title ?? raw?.name ?? raw?.label ?? 'Item'),
    description: String(raw?.description ?? ''),
    done: Boolean(raw?.done ?? raw?.completed ?? ['done', 'completed', 'green', 'pass', 'passed'].includes(status.toLowerCase())),
    status,
  };
}

export function normalizeSchedule(raw: any): ComplianceReportSchedule {
  return {
    id: String(raw?.id ?? ''),
    reportCode: String(raw?.report_code ?? raw?.reportCode ?? ''),
    name: String(raw?.name ?? raw?.report_code ?? ''),
    frequency: String(raw?.frequency ?? ''),
    isActive: raw?.is_active !== false,
    nextRunAt: raw?.next_run_at ?? null,
    lastRunAt: raw?.last_run_at ?? null,
  };
}

export function normalizeComplianceReports(payload: any): {
  definitions: ComplianceReportDefinition[];
  generations: ComplianceReportGeneration[];
  schedules: ComplianceReportSchedule[];
  meta: ComplianceReportsMeta | null;
} {
  const rows = asArray(payload?.reports ?? payload?.data ?? payload);
  // A payload may also split the two explicitly.
  const definitionRows = [...asArray(payload?.definitions), ...rows];
  const generationRows = [...asArray(payload?.generations), ...rows];

  const generations = generationRows
    .filter((r) => r && (r.id != null || r.jobId != null) && (r.status != null || r.report_code != null || r.reportCode != null))
    .map(normalizeGeneration)
    .filter((g) => g.id !== '');

  const byCode = new Map<string, ComplianceReportDefinition>();
  for (const r of definitionRows) {
    const code = r?.code ?? r?.report_code ?? r?.reportCode;
    if (!code) continue;
    const key = String(code);
    // Prefer a row that carries a human name/description (a definition)
    // over a bare generation row for the same code.
    const existing = byCode.get(key);
    const name = r?.name ?? r?.title;
    if (!existing || (name && existing.name === existing.code)) {
      byCode.set(key, {
        code: key,
        name: String(name ?? key),
        description: String(r?.description ?? existing?.description ?? ''),
      });
    }
  }
  const rawMeta = payload?.meta;
  const meta = rawMeta
    ? {
        currentPage: Number(rawMeta.current_page ?? rawMeta.currentPage ?? 1),
        lastPage: Number(rawMeta.last_page ?? rawMeta.lastPage ?? 1),
        perPage: Number(rawMeta.per_page ?? rawMeta.perPage ?? generations.length),
        total: Number(rawMeta.total ?? generations.length),
      }
    : null;
  const schedules = asArray(payload?.schedules).map(normalizeSchedule).filter((sch) => sch.id !== '');
  return { definitions: [...byCode.values()], generations, schedules, meta };
}

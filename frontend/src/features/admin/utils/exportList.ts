import { adminApi } from '../services/apiClient';
import { downloadCsv, downloadBlobResponse } from './csv';
import { normalizePagination } from './pagination';

const MAX_EXPORT_ROWS = 5000;
const EXPORT_PAGE_SIZE = 100;

/**
 * Real CSV export for an admin list:
 *  1. Try the server export endpoint (GET /admin/{resource}/export).
 *  2. On 404/405/501 (endpoint not landed yet) or a JSON answer, page
 *     through the list endpoint with the same filters and build the
 *     CSV client-side, capped at MAX_EXPORT_ROWS with truncation
 *     reported to the caller instead of silently dropping rows.
 * Returns { source: 'server' | 'client', rows, truncated }.
 */
export async function exportAdminList({
  resource,
  filters = {},
  listFn,
  columns,
  filename,
}: {
  resource: 'users' | 'events' | 'payments';
  filters?: Record<string, unknown>;
  listFn: (filters: Record<string, unknown>) => Promise<any>;
  columns: any[];
  filename: string;
}): Promise<{ source: 'server' | 'client'; rows: number | null; truncated: boolean }> {
  try {
    const response = await adminApi.exportCsv(resource, filters);
    const result = await downloadBlobResponse(response, filename);
    if (result.ok) return { source: 'server', rows: null, truncated: false };
    // JSON answer: fall through to client-side export.
  } catch (e: any) {
    const status = e?.response?.status;
    if (![404, 405, 501].includes(status)) throw e;
  }

  const rows: any[] = [];
  let page = 1;
  let lastPage = 1;
  let total = 0;
  do {
    const response = await listFn({ ...filters, page, perPage: EXPORT_PAGE_SIZE });
    const batch = response?.data ?? [];
    rows.push(...batch);
    const meta = normalizePagination(response, { page, perPage: EXPORT_PAGE_SIZE });
    total = meta.total;
    lastPage = meta.lastPage;
    page += 1;
    if (batch.length === 0) break;
  } while (page <= lastPage && rows.length < MAX_EXPORT_ROWS);

  const truncated = total > rows.length;
  downloadCsv(filename, columns, rows.slice(0, MAX_EXPORT_ROWS));
  return { source: 'client', rows: Math.min(rows.length, MAX_EXPORT_ROWS), truncated };
}

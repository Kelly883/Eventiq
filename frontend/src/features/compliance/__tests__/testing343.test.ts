import { describe, expect, it, vi, beforeEach } from 'vitest';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../../lib/api', () => ({ api: { get, post } }));

import { complianceService } from '../services/complianceService';

/**
 * Step 343 compliance testing gaps (frontend service contract).
 * Deviation kept: report generation is CSV-only and unscheduled —
 * there is no schedule call in this service, and the by-type payload
 * carries format:'csv' (backend 422s pdf/json, pinned in
 * Testing341To345GapsTest). Already covered elsewhere: table/filter/
 * export-button/report-generator/checklist components
 * (complianceComponents184), report normalization + generate/download
 * (complianceReports.test), polling + error mapping (compliance212,
 * errorHandling321), backend masking/export/bulk-tag/visibility
 * (Compliance*Test).
 */
describe('step 343 compliance service gaps', () => {
  beforeEach(() => { get.mockReset(); post.mockReset(); });

  it('audit export defaults to CSV blob with cleaned params', async () => {
    const blob = new Blob(['a,b'], { type: 'text/csv' });
    get.mockResolvedValue({ data: blob, headers: {} });
    const result = await complianceService.exportAuditLogs({
      action: 'payment.completed', status: '', perPage: 50,
    } as never);
    expect(result.data).toBe(blob);
    expect(get).toHaveBeenCalledWith('/admin/compliance/audit-logs/export', {
      params: { action: 'payment.completed', per_page: 50, format: 'csv' },
      responseType: 'blob',
    });
  });

  it('bulk tag posts ids+tag, omitting empty notes', async () => {
    post.mockResolvedValue({ data: { updated: 2 } });
    await expect(complianceService.bulkTagAuditLogs(['id-1', 'id-2'], 'compliance_review'))
      .resolves.toEqual({ updated: 2 });
    expect(post).toHaveBeenCalledWith('/admin/compliance/audit-logs/bulk-tag', {
      logIds: ['id-1', 'id-2'], tag: 'compliance_review',
    });
    await complianceService.bulkTagAuditLogs(['id-1'], 'flagged', 'check this');
    expect(post).toHaveBeenLastCalledWith('/admin/compliance/audit-logs/bulk-tag', {
      logIds: ['id-1'], tag: 'flagged', notes: 'check this',
    });
  });

  it('by-type report generation sends the CSV-only PRD shape unchanged', async () => {
    post.mockResolvedValue({ data: { id: 7, status: 'queued' } });
    const generation = await complianceService.generateComplianceReportByType({
      reportType: 'payment_audit', startDate: '2026-01-01',
      endDate: '2026-01-31', format: 'csv',
    });
    expect(post).toHaveBeenCalledWith('/admin/compliance/reports/generate', {
      reportType: 'payment_audit', startDate: '2026-01-01',
      endDate: '2026-01-31', format: 'csv',
    });
    expect(generation.id).toBe('7');
  });

  it('non-admin 403 propagates from export instead of a fake download', async () => {
    const forbidden = Object.assign(new Error('Forbidden'), { response: { status: 403 } });
    get.mockRejectedValue(forbidden);
    await expect(complianceService.exportAuditLogs()).rejects.toBe(forbidden);
  });
});

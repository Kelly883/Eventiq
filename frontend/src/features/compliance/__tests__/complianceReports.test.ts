import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.get, post: mocks.post },
  showToast: vi.fn(),
}));

import { complianceService, normalizeComplianceReports } from '../services/complianceService';

describe('normalizeComplianceReports', () => {
  it('separates definitions from generations', () => {
    const { definitions, generations } = normalizeComplianceReports({
      reports: [
        { code: 'payment_audit', name: 'Payment audit', description: 'Payments' },
        { id: 'gen-1', report_code: 'payment_audit', status: 'completed', created_at: '2026-12-19T00:00:00Z' },
      ],
    });
    expect(definitions).toEqual([{ code: 'payment_audit', name: 'Payment audit', description: 'Payments' }]);
    expect(generations).toEqual([{ id: 'gen-1', reportCode: 'payment_audit', status: 'completed', createdAt: '2026-12-19T00:00:00Z', completedAt: null, includesRestricted: false, downloadable: true }]);
  });
  it('derives a definition from generation-only lists and handles empty payloads', () => {
    expect(normalizeComplianceReports({ reports: [] })).toEqual({ definitions: [], generations: [], schedules: [], meta: null });
    const { definitions } = normalizeComplianceReports([{ id: 'g1', report_code: 'data_access', status: 'queued' }]);
    expect(definitions[0].code).toBe('data_access');
  });
});

describe('complianceService report endpoints', () => {
  beforeEach(() => vi.clearAllMocks());
  it('generates with reportCode + filters and unwraps the generation', async () => {
    mocks.post.mockResolvedValue({ data: { id: 'gen-9', status: 'queued' } });
    const res = await complianceService.generateComplianceReport('payment_audit', { created_from: '2026-12-01' });
    expect(mocks.post).toHaveBeenCalledWith('/admin/compliance/reports/generate', {
      reportCode: 'payment_audit', filters: { created_from: '2026-12-01' },
    });
    expect(res).toEqual({ id: 'gen-9', reportCode: 'payment_audit', status: 'queued', createdAt: null, completedAt: null, includesRestricted: false, downloadable: true });
  });
  it('downloads by generation id as a blob', async () => {
    mocks.get.mockResolvedValue({ data: new Blob(['x']), headers: {} });
    await complianceService.downloadComplianceReport('gen-9');
    expect(mocks.get).toHaveBeenCalledWith('/admin/compliance/reports/gen-9/download', { responseType: 'blob' });
  });
  it('requests a reports page and normalizes pagination meta', async () => {
    mocks.get.mockResolvedValue({ data: { reports: [], definitions: [], meta: { current_page: 2, last_page: 4, per_page: 25, total: 80 } } });
    const res = await complianceService.getComplianceReports(2);
    expect(mocks.get).toHaveBeenCalledWith('/admin/compliance/reports', { params: { page: 2, per_page: 25 } });
    expect(res.meta).toEqual({ currentPage: 2, lastPage: 4, perPage: 25, total: 80 });
  });
  it('normalizes checklist entries', async () => {
    mocks.get.mockResolvedValue({ data: { checklist: [{ title: 'Audit log retention', completed: true }, { name: 'PII purge', status: 'pending' }] } });
    const items = await complianceService.getComplianceChecklist();
    expect(items[0]).toMatchObject({ title: 'Audit log retention', done: true });
    expect(items[1]).toMatchObject({ title: 'PII purge', done: false });
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const getAuditLogs = vi.hoisted(() => vi.fn());
const getComplianceReports = vi.hoisted(() => vi.fn());
const getComplianceChecklist = vi.hoisted(() => vi.fn());
vi.mock('../services/complianceService', () => ({
  complianceService: {
    getAuditLogs: (...a: unknown[]) => getAuditLogs(...a),
    getComplianceReports: (...a: unknown[]) => getComplianceReports(...a),
    getComplianceChecklist: (...a: unknown[]) => getComplianceChecklist(...a),
    exportAuditLogs: vi.fn(),
    bulkTagAuditLogs: vi.fn(),
    getAuditLog: vi.fn(),
  },
}));

import { complianceErrorMessage } from '../utils/complianceErrors';
import { useAuditLogs } from '../hooks/useAuditLogs';
// @ts-ignore JS module
import { useComplianceReports } from '../hooks/useComplianceReports';

const err = (status: number, message = 'raw', errors?: Record<string, string[]>) =>
  ({ response: { status, data: { message, errors } } });
const filters = {
  query: '', start: '', end: '', action: '', targetType: '', status: '',
  classification: '', page: 1, perPage: 20,
};

describe('PRD 321 compliance error handling', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('mapping: 401/403/422/500/network plain', () => {
    expect(complianceErrorMessage(err(401, 'raw'), 'x')).toMatch(/Your session expired\. Please sign in again\./);
    expect(complianceErrorMessage(err(403, 'raw'), 'x')).toMatch(/You no longer have permission to access this page\./);
    expect(complianceErrorMessage(err(422, 'bad', { to: ['End date must be after start date'] }), 'x'))
      .toMatch(/End date must be after start date/);
    expect(complianceErrorMessage(err(500, 'SQLSTATE'), 'x')).toMatch(/Something went wrong\. Please try again later\./);
    expect(complianceErrorMessage(err(500, 'SQLSTATE'), 'x')).not.toMatch(/SQLSTATE/);
    expect(complianceErrorMessage(new Error('Network Error'), 'Failed to load audit logs'))
      .toBe('Failed to load audit logs');
  });

  it('audit poll failure is silent; first-load failure is plain with rows kept later', async () => {
    vi.useFakeTimers();
    getAuditLogs.mockResolvedValue({ data: [{ id: '1' }], summary: null, meta: { total: 1 } });
    const { result } = renderHook(() => useAuditLogs(filters));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.logs).toHaveLength(1);
    getAuditLogs.mockRejectedValue(err(500, 'SQLSTATE boom'));
    await act(async () => { vi.advanceTimersByTime(30000); await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.error).toBeNull();
    expect(result.current.logs).toHaveLength(1);
  });

  it('checklist failure does not kill reports; checklistError surfaced separately', async () => {
    getComplianceReports.mockResolvedValue({
      definitions: [{ code: 'a', name: 'A' }], generations: [], meta: null,
    });
    getComplianceChecklist.mockRejectedValue(err(500, 'SQLSTATE boom'));
    const { result } = renderHook(() => useComplianceReports());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.definitions).toHaveLength(1);
    expect(result.current.error).toBeNull();
    expect(result.current.checklistError).toMatch(/Something went wrong|checklist/i);
    expect(result.current.checklistError).not.toMatch(/SQLSTATE/);
  });
});

describe('PRD 321 generation timeout state', () => {
  it('pending generation older than the timeout is flagged timedOut', async () => {
    getComplianceReports.mockResolvedValue({
      definitions: [{ code: 'audit', name: 'Audit' }],
      generations: [{
        id: 9, reportCode: 'audit', status: 'processing',
        createdAt: new Date(Date.now() - 10 * 60_000).toISOString(), completedAt: null,
      }],
      schedules: [], meta: null,
    });
    getComplianceChecklist.mockResolvedValue([]);
    const { result } = renderHook(() => useComplianceReports());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.generationProgress?.timedOut).toBe(true);
    expect(result.current.generationProgress?.elapsedSeconds).toBeGreaterThan(120);
    expect(typeof result.current.checkGenerationStatus).toBe('function');
  });

  it('fresh pending generation is not timed out', async () => {
    getComplianceReports.mockResolvedValue({
      definitions: [{ code: 'audit', name: 'Audit' }],
      generations: [{
        id: 10, reportCode: 'audit', status: 'queued',
        createdAt: new Date().toISOString(), completedAt: null,
      }],
      schedules: [], meta: null,
    });
    getComplianceChecklist.mockResolvedValue([]);
    const { result } = renderHook(() => useComplianceReports());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.generationProgress?.timedOut).toBe(false);
  });
});

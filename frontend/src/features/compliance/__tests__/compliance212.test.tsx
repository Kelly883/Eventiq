import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { renderHook } from '@testing-library/react';

vi.mock('../services/complianceService', () => ({
  complianceService: {
    getAuditLogs: vi.fn(async () => ({ data: [], summary: null, meta: { total: 0, page: 1, perPage: 20 } })),
    exportAuditLogs: vi.fn(),
    bulkTagAuditLogs: vi.fn(),
  },
}));
import { complianceService } from '../services/complianceService';
import { useAuditLogs } from '../hooks/useAuditLogs';
// @ts-ignore JSX
import { AuditLogsTable } from '../components/AuditLogsTable';

const filters = { query: '', start: '', end: '', action: '', targetType: '', status: '', classification: '', page: 1, perPage: 20 };

describe('step 212 compliance', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); });
  afterEach(() => vi.useRealTimers());
  it('polls audit logs every 30s on page 1', async () => {
    renderHook(() => useAuditLogs(filters));
    await act(async () => { await Promise.resolve(); });
    expect(complianceService.getAuditLogs).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(30000); await Promise.resolve(); });
    expect(complianceService.getAuditLogs).toHaveBeenCalledTimes(2);
  });
  it('audit table is labelled with scoped headers', () => {
    vi.useRealTimers();
    render(<AuditLogsTable loading={false} logs={[{ id: 'l1', action: 'user_login', status: 'success', createdAt: '2026-12-20T00:00:00Z' }]} selectedIds={[]} setSelectedIds={vi.fn()} />);
    expect(screen.getByRole('table', { name: 'Audit logs' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Timestamp/ })).toHaveAttribute('scope', 'col');
  });
});

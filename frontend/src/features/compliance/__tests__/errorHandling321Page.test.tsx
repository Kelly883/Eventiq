import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const hookState = vi.hoisted(() => ({ current: {} as any }));
vi.mock('../hooks/useComplianceReports', () => ({
  useComplianceReports: () => hookState.current,
}));
vi.mock('../../../lib/api', () => ({ showToast: vi.fn() }));

// @ts-ignore JSX page
import ComplianceReportsPage from '../pages/ComplianceReportsPage';
import { complianceErrorMessage } from '../utils/complianceErrors';

const baseState = (overrides: Record<string, unknown> = {}) => ({
  loading: false, isRefetching: false, generating: false, downloadingId: null,
  error: null,
  definitions: [{ code: 'audit', name: 'Audit report', description: 'd' }],
  generations: [], checklist: [], checklistError: null,
  lastGeneration: null, generationProgress: null,
  generateReport: vi.fn().mockResolvedValue({ id: 9, status: 'queued', reportCode: 'audit' }),
  downloadReport: vi.fn(), exportCsv: vi.fn(),
  selectedReportCode: 'audit', setSelectedReportCode: vi.fn(),
  refetch: vi.fn(), page: 1, meta: null, goToPage: vi.fn(),
  schedules: [], search: '', statusFilter: '', applySearch: vi.fn(),
  previewReport: vi.fn(), deleteReport: vi.fn(),
  createSchedule: vi.fn(), deleteSchedule: vi.fn(),
  checkGenerationStatus: vi.fn().mockResolvedValue(undefined),
  ...overrides,
});

describe('PRD 321 compliance timeout + schedule errors', () => {
  beforeEach(() => vi.clearAllMocks());

  it('timeout error message is plain and points at status check', () => {
    const timeout = Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
    expect(complianceErrorMessage(timeout, 'x')).toMatch(/taking longer than expected/);
    expect(complianceErrorMessage(timeout, 'x')).not.toMatch(/30000/);
  });

  it('timed-out generation shows Check Status + Retry generation', async () => {
    const checkGenerationStatus = vi.fn().mockResolvedValue(undefined);
    const generateReport = vi.fn().mockResolvedValue({ id: 10, status: 'queued', reportCode: 'audit' });
    hookState.current = baseState({
      checkGenerationStatus, generateReport,
      generationProgress: {
        generationId: 9, status: 'processing', reportCode: 'audit',
        elapsedSeconds: 180, timedOut: true, estimatedSecondsRemaining: null, etaBasisCount: 0,
      },
    });
    render(<MemoryRouter><ComplianceReportsPage /></MemoryRouter>);
    expect(screen.getByText(/taking longer than expected/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check Status' }));
    expect(checkGenerationStatus).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry generation' }));
    expect(generateReport).toHaveBeenCalledWith('audit', {});
  });

  it('load error does not also claim no definitions are available', () => {
    hookState.current = baseState({
      error: 'Something went wrong. Please try again later.',
      definitions: [], selectedReportCode: null,
    });
    render(<MemoryRouter><ComplianceReportsPage /></MemoryRouter>);
    expect(screen.getByRole('alert')).toHaveTextContent(/Something went wrong/);
    expect(screen.queryByText(/No compliance report definitions are available/)).not.toBeInTheDocument();
  });

  it('scheduling failure shows inside the modal and keeps it open', async () => {
    const createSchedule = vi.fn().mockRejectedValue(
      { response: { status: 500, data: { message: 'SQLSTATE boom' } } },
    );
    hookState.current = baseState({ createSchedule });
    render(<MemoryRouter><ComplianceReportsPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Schedule' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create schedule' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Something went wrong/);
    expect(alert).not.toHaveTextContent(/SQLSTATE/);
    // Modal still open for fix/retry.
    expect(screen.getByRole('dialog', { name: 'Schedule report' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create schedule' })).toBeInTheDocument();
  });
});

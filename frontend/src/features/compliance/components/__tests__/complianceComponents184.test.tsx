import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
// @ts-ignore JS components
import { AuditLogsTable } from '../AuditLogsTable';
// @ts-ignore
import { FilterPanel } from '../FilterPanel';
// @ts-ignore
import { ExportButton } from '../ExportButton';
// @ts-ignore
import { BulkActionBar } from '../BulkActionBar';
// @ts-ignore
import { ReportGenerator } from '../ReportGenerator';
// @ts-ignore
import { ComplianceChecklist } from '../ComplianceChecklist';

const log = (over = {}) => ({
  id: 'l1', action: 'user_login', userId: 'u1', performedByName: 'Ada', performedByEmail: 'ada@x.test',
  targetType: 'user', targetId: 'u9', status: 'success', description: 'Signed in',
  complianceClassification: 'internal', createdAt: '2026-12-01T10:00:00Z', metadata: { requestId: 'r1' }, ...over,
});

describe('184 compliance components', () => {
  it('table columns, category colours, sort, expand, empty, skeleton', () => {
    const rows = [
      log(),
      log({ id: 'l2', action: 'admin_setting_changed', status: 'success', createdAt: '2026-12-03T10:00:00Z' }),
      log({ id: 'l3', action: 'payment_processed', status: 'failure', errorMessage: 'gateway down', createdAt: '2026-12-02T10:00:00Z' }),
      log({ id: 'l4', action: 'ticket.purged', userId: null, performedByName: null, performedByEmail: null, createdAt: '2026-12-04T10:00:00Z' }),
    ];
    const { rerender } = render(<AuditLogsTable logs={rows} selectedIds={[]} setSelectedIds={vi.fn()} />);
    for (const h of [/Timestamp/, /Action/, /Actor/, /Target type/, /Target ID/, /Status/, /Metadata/])
      expect(screen.getByRole('button', { name: new RegExp(`Sort by ${h.source}`) })).toBeInTheDocument();
    expect(screen.getByText('User login')).toHaveClass('bg-blue-100'); expect(screen.getByText('user_login')).toBeInTheDocument();
    expect(screen.getByText('Admin setting changed')).toHaveClass('bg-orange-100');
    expect(screen.getByText('Payment processed')).toHaveClass('bg-red-100');
    expect(screen.getByText('Ticket purged')).toHaveClass('bg-green-100');
    expect(screen.getByText('System')).toBeInTheDocument();
    expect(screen.getAllByText('ada@x.test').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Sort by Timestamp/ }));
    const actions = screen.getAllByText(/user_login|admin_setting_changed|payment_processed|ticket.purged/).map((e) => e.textContent);
    expect(actions).toEqual(['user_login', 'payment_processed', 'admin_setting_changed', 'ticket.purged']);
    fireEvent.click(screen.getByRole('button', { name: /Expand log l3/ }));
    expect(screen.getByText('gateway down')).toBeInTheDocument();
    rerender(<AuditLogsTable logs={[]} />);
    expect(screen.getByText(/No audit logs yet/)).toBeInTheDocument();
    rerender(<AuditLogsTable loading logs={[]} />);
    expect(screen.getByRole('status', { name: /Loading audit logs/ })).toBeInTheDocument();
  });
  it('filter panel multi-select, clear all, active badge', () => {
    const onFilterChange = vi.fn();
    render(<FilterPanel filters={{ query: '', start: '', end: '', actions: 'user_login', action: 'user_login' }} onFilterChange={onFilterChange} />);
    expect(screen.getByLabelText(/1 active filters/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Search target ID or actor/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/User Logout/));
    expect(onFilterChange).toHaveBeenCalledWith(expect.objectContaining({ actions: 'user_login,user_logout', action: '' }));
    expect(screen.getByText('Status')).toBeInTheDocument();
    expect(screen.getByText('Classification')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear All/ }));
    expect(onFilterChange).toHaveBeenLastCalledWith(expect.objectContaining({ query: '', actions: '', statuses: '' }));
  });
  it('export button format + progress + callbacks', async () => {
    const onExport = vi.fn(async () => ({ ok: true }));
    const onExportStart = vi.fn(); const onExportComplete = vi.fn();
    render(<ExportButton filters={{ status: 'success' }} onExport={onExport} onExportStart={onExportStart} onExportComplete={onExportComplete} />);
    fireEvent.change(screen.getByLabelText(/Export format/), { target: { value: 'json' } });
    fireEvent.click(screen.getByRole('button', { name: /Export JSON/ }));
    await waitFor(() => expect(onExportComplete).toHaveBeenCalled());
    expect(onExportStart).toHaveBeenCalledWith('json');
    expect(onExport).toHaveBeenCalledWith('json', { status: 'success' });
  });
  it('bulk bar tag modal validation + clear', async () => {
    const onTag = vi.fn(async () => {}); const onClearSelection = vi.fn();
    render(<BulkActionBar selectedCount={3} onTag={onTag} onClearSelection={onClearSelection} />);
    fireEvent.click(screen.getByRole('button', { name: /Tag for Review/ }));
    expect(screen.getByRole('button', { name: /Tag logs/ })).toBeDisabled();
    fireEvent.change(document.getElementById('bulk-tag-name')!, { target: { value: 'needs_investigation' } });
    fireEvent.change(screen.getByLabelText(/Notes/), { target: { value: 'check this' } });
    expect(screen.getByText('10/500')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Tag logs/ }));
    await waitFor(() => expect(onTag).toHaveBeenCalledWith('needs_investigation', 'check this'));
    fireEvent.click(screen.getByRole('button', { name: /Clear Selection/ }));
    expect(onClearSelection).toHaveBeenCalled();
  });
  it('report generator types, validation, format, progress', async () => {
    const onGenerate = vi.fn(async () => ({ id: 'job-9' }));
    const onReportGenerated = vi.fn();
    render(<ReportGenerator onGenerate={onGenerate} onReportGenerated={onReportGenerated} />);
    for (const t of [/Data access/, /User activity/, /Payment audit/, /Refund audit/, /Data retention/, /Incident report/])
      expect(screen.getByRole('radio', { name: t })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /PDF/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Format: CSV/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Generate Report/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/required/);
    fireEvent.change(screen.getByLabelText(/Created from/), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByLabelText(/Created to/), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: /Generate Report/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/after the start/);
    fireEvent.change(screen.getByLabelText(/Created from/), { target: { value: '2026-11-01' } });
    fireEvent.click(screen.getByRole('radio', { name: /Payment audit/ }));
    fireEvent.click(screen.getByRole('button', { name: /Generate Report/ }));
    await waitFor(() => expect(onReportGenerated).toHaveBeenCalledWith('job-9', { id: 'job-9' }));
    expect(onGenerate).toHaveBeenCalledWith(expect.objectContaining({ reportType: 'payment_audit', format: 'csv', startDate: '2026-11-01', endDate: '2026-12-01' }));
    // ETA is never fabricated: without server progress it says so.
    expect(screen.getByText(/ETA unavailable/)).toBeInTheDocument();
  });
  it('checklist summary + status dots + last checked', () => {
    render(<ComplianceChecklist items={[
      { id: 'a', title: 'Audit logging', description: 'on', complianceStatus: 'compliant', lastCheckedAt: '2026-12-01T00:00:00Z' },
      { id: 'b', title: 'Retention', complianceStatus: 'warning' },
      { id: 'c', title: 'Encryption', complianceStatus: 'non-compliant' },
    ]} />);
    expect(screen.getByText('1/3 requirements met')).toBeInTheDocument();
    expect(screen.getByText('Compliant')).toBeInTheDocument();
    expect(screen.getByText('Warning')).toBeInTheDocument();
    expect(screen.getByText('Non-compliant')).toBeInTheDocument();
    expect(screen.getByText(/Last checked/)).toBeInTheDocument();
  });
});

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
// @ts-ignore
import { AuditLogsTable } from '../AuditLogsTable';
// @ts-ignore
import { FilterPanel } from '../FilterPanel';

const log = (over = {}) => ({
  id: 'l1', action: 'admin_setting_changed', userId: 'u1', performedByName: 'Ada Admin',
  performedByEmail: 'ada@x.test', targetType: 'setting', targetId: 'platform.name',
  status: 'failure', description: 'Changed platform name', complianceClassification: 'restricted',
  createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  changedFields: { password: 'hunter2-secret', api_token: 'tok-123', name: { from: 'A', to: 'B' } },
  ...over,
});

describe('audit logs UI/UX', () => {
  it('humanizes action/status, shows relative + absolute time and actor name', () => {
    render(<AuditLogsTable logs={[log()]} selectedIds={[]} setSelectedIds={vi.fn()} />);
    expect(screen.getAllByText('Admin setting changed').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Failed').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/5 minutes ago/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Ada Admin').length).toBeGreaterThan(0);
    // raw action preserved for investigation
    expect(screen.getAllByText('admin_setting_changed').length).toBeGreaterThan(0);
  });

  it('redacts secrets in expanded changed-fields detail', () => {
    render(<AuditLogsTable logs={[log()]} selectedIds={[]} setSelectedIds={vi.fn()} />);
    fireEvent.click(screen.getAllByRole('button', { name: /Expand log l1/ })[0]);
    expect(screen.queryByText(/hunter2-secret/)).not.toBeInTheDocument();
    expect(screen.queryByText(/tok-123/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/\[redacted\]/).length).toBeGreaterThan(0);
  });

  it('distinguishes true-empty from filtered-empty with clear action', () => {
    const onClear = vi.fn();
    const { rerender } = render(<AuditLogsTable logs={[]} />);
    expect(screen.getByText(/No audit logs yet/)).toBeInTheDocument();
    rerender(<AuditLogsTable logs={[]} hasActiveFilters onClearFilters={onClear} />);
    expect(screen.getByText(/No audit logs match these filters/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear filters/ }));
    expect(onClear).toHaveBeenCalled();
  });

  it('filter inputs are 16px on phones (no iOS zoom)', () => {
    render(<FilterPanel filters={{ query: '', start: '', end: '' }} onFiltersChange={vi.fn()} />);
    expect(screen.getByLabelText(/Search target ID or actor/)).toHaveClass('text-base');
    expect(screen.getByLabelText(/Start date/)).toHaveClass('text-base');
  });
});

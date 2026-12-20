import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';

// @ts-ignore JSX barrel
import { RoleTable, PermissionCard, AuditLogViewer, BulkActionBar, PermissionRequestModal, RoleBadge } from '../components/index.js';

const users = [
  { id: '2', email: 'b@example.com', name: 'Bee', role: 'organizer', permission_count: 3, created_at: '2026-01-02', permissions: [{ name: 'events:read' }] },
  { id: '1', email: 'a@example.com', name: 'Aye', role: 'admin', permission_count: 9, created_at: '2026-01-01', permissions: [] },
];

describe('role/permission components (PRD step 164)', () => {
  it('RoleTable sorts internally without onSort and expands rows', async () => {
    render(<RoleTable users={users} selectedUserIds={[]} onSelectUser={() => {}} onSelectAll={() => {}} />);
    const rowsBefore = screen.getAllByTestId(/^user-row-/).map((r) => r.getAttribute('data-testid'));
    expect(rowsBefore).toEqual(['user-row-2', 'user-row-1']);
    fireEvent.click(screen.getByRole('button', { name: /Sort by Email/ }));
    const rowsAfter = screen.getAllByTestId(/^user-row-/).map((r) => r.getAttribute('data-testid'));
    expect(rowsAfter).toEqual(['user-row-1', 'user-row-2']);
    // Keyboard expand fires once (no double toggle).
    const expand = screen.getByRole('button', { name: /Expand b@example.com/ });
    expand.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('user-expand-2')).toBeInTheDocument();
  });

  it('RoleTable checkbox selection + empty/loading/error states', () => {
    const onSelectUser = vi.fn();
    const { rerender } = render(<RoleTable users={users} selectedUserIds={[]} onSelectUser={onSelectUser} />);
    fireEvent.click(screen.getByTestId('select-user-1'));
    expect(onSelectUser).toHaveBeenCalledWith('1', true);
    rerender(<RoleTable users={[]} />);
    expect(screen.getByText(/No users found/)).toBeInTheDocument();
    rerender(<RoleTable users={[]} isLoading />);
    expect(screen.getByLabelText('Loading users')).toBeInTheDocument();
    rerender(<RoleTable users={[]} error="Boom" onRetry={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
  });

  it('PermissionCard toggles for admin, read-only badge for user', () => {
    const onToggle = vi.fn();
    const perms = [{ name: 'events:read', description: 'Read events', enabled: true }];
    const { rerender } = render(<PermissionCard category="Event Management" permissions={perms} isAdmin onTogglePermission={onToggle} />);
    fireEvent.click(screen.getByTestId('permission-toggle-events:read'));
    expect(onToggle).toHaveBeenCalledWith('events:read', false);
    rerender(<PermissionCard category="Event Management" permissions={perms} isAdmin={false} />);
    expect(screen.getByTestId('permission-badge-events:read')).toHaveTextContent('Enabled');
  });

  it('BulkActionBar applies with numeric role id from roles prop, hidden at zero', () => {
    const onApply = vi.fn();
    const { rerender } = render(<BulkActionBar selectedCount={0} onApply={onApply} />);
    expect(screen.queryByTestId('bulk-action-bar')).not.toBeInTheDocument();
    rerender(<BulkActionBar selectedCount={2} onApply={onApply} roles={[{ id: 7, name: 'organizer' }]} />);
    expect(screen.getByTestId('bulk-action-count')).toHaveTextContent('2 users selected');
    fireEvent.change(screen.getByTestId('bulk-action-role-select'), { target: { value: '7' } });
    fireEvent.change(screen.getByTestId('bulk-action-reason'), { target: { value: 'promo' } });
    fireEvent.click(screen.getByTestId('bulk-action-apply'));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ roleId: '7', reason: 'promo' }));
  });

  it('PermissionRequestModal validates, caps reason, Escape closes', async () => {
    const onSubmit = vi.fn(); const onClose = vi.fn();
    render(<PermissionRequestModal isOpen onClose={onClose} onSubmit={onSubmit}
      permissions={[{ id: '5', name: 'events:write' }]} />);
    expect(screen.getByTestId('permission-modal-submit')).toBeDisabled();
    fireEvent.change(screen.getByTestId('permission-select'), { target: { value: '5' } });
    const reason = screen.getByTestId('permission-reason');
    expect(reason).toHaveAttribute('maxLength', '500');
    fireEvent.change(reason, { target: { value: 'need it' } });
    fireEvent.click(screen.getByTestId('permission-modal-submit'));
    expect(onSubmit).toHaveBeenCalledWith({ permissionId: '5', reason: 'need it' });
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('AuditLogViewer paginates internally and RoleBadge colors roles', () => {
    const logs = Array.from({ length: 25 }, (_, i) => ({
      id: String(i), createdAt: '2026-01-01T00:00:00Z', adminName: 'Admin',
      action: 'role_assigned', oldValue: 'attendee', newValue: 'organizer', reason: 'r',
    }));
    render(<><AuditLogViewer logs={logs} pageSize={20} /><RoleBadge role="admin" /><RoleBadge role="support" size="sm" /></>);
    expect(screen.getByTestId('audit-log-row-0')).toBeInTheDocument();
    expect(screen.queryByTestId('audit-log-row-24')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('audit-log-next'));
    expect(screen.getByTestId('audit-log-row-24')).toBeInTheDocument();
    expect(screen.getByTestId('role-badge-admin')).toHaveTextContent('Admin');
    expect(screen.getByTestId('role-badge-support')).toHaveTextContent('Support');
  });
});

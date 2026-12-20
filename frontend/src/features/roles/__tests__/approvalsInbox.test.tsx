import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('../services/roleService', () => ({
  roleService: {
    listRoleRequests: vi.fn(),
    listPermissionRequests: vi.fn(),
    listApprovals: vi.fn(),
    approveRoleRequest: vi.fn(),
    rejectRoleRequest: vi.fn(),
    approvePermissionRequest: vi.fn(),
    rejectPermissionRequest: vi.fn(),
    approveApproval: vi.fn(),
    rejectApproval: vi.fn(),
  },
}));
vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

import { roleService } from '../services/roleService';
// @ts-ignore JSX component
import { ApprovalsInbox } from '../components/ApprovalsInbox';

const svc = roleService as unknown as Record<string, ReturnType<typeof vi.fn>>;

const roleRequest = (overrides = {}) => ({
  id: 'req-1',
  status: 'pending',
  reason: 'Needs admin for support rota',
  createdAt: '2026-12-18T10:00:00Z',
  requester: { id: 'admin-2', name: 'Second Admin', email: 'second@example.com' },
  requesterId: 'admin-2',
  targetUser: { id: 'user-9', name: 'Amina Yusuf', email: 'amina@example.com' },
  role: { id: 1, name: 'admin' },
  ...overrides,
});

describe('ApprovalsInbox maker-checker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    svc.listPermissionRequests.mockResolvedValue([]);
    svc.listApprovals.mockResolvedValue({ approvals: [], total: 0, page: 1, perPage: 20, lastPage: 1 });
  });

  it('shows pending role requests and approves via confirmation', async () => {
    svc.listRoleRequests
      .mockResolvedValueOnce({ requests: [roleRequest()], total: 1, page: 1, limit: 20 })
      .mockResolvedValue({ requests: [], total: 0, page: 1, limit: 20 });
    svc.approveRoleRequest.mockResolvedValue({ message: 'ok' });

    render(<ApprovalsInbox currentUserId="admin-1" />);
    expect(await screen.findByText(/Amina Yusuf/)).toBeInTheDocument();
    expect(screen.getByText(/requested by second admin/i)).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    const dialog = await screen.findByRole('alertdialog');
    expect(screen.getByText(/sessions will be invalidated/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(svc.approveRoleRequest).toHaveBeenCalledWith('req-1', ''));
    expect(await screen.findByText(/no pending role requests/i)).toBeInTheDocument();
  });

  it('requester cannot approve their own request (second admin rule)', async () => {
    svc.listRoleRequests.mockResolvedValue({
      requests: [roleRequest({ requesterId: 'admin-1', requester: { id: 'admin-1', name: 'Me' } })],
      total: 1, page: 1, limit: 20,
    });
    render(<ApprovalsInbox currentUserId="admin-1" />);
    expect(await screen.findByText(/second admin must approve/i)).toBeInTheDocument();
    const approveButtons = screen.getAllByRole('button', { name: 'Approve' });
    expect(approveButtons[approveButtons.length - 1]).toBeDisabled();
  });

  it('rejecting requires a reason', async () => {
    svc.listRoleRequests.mockResolvedValue({ requests: [roleRequest()], total: 1, page: 1, limit: 20 });
    svc.rejectRoleRequest.mockResolvedValue({ message: 'ok' });
    render(<ApprovalsInbox currentUserId="admin-1" />);
    expect(await screen.findByText(/Amina Yusuf/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Reject' })[0]);
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Reject' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'Not justified' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(svc.rejectRoleRequest).toHaveBeenCalledWith('req-1', 'Not justified'));
  });

  it('shows generic destructive-action approvals with canApprove gating', async () => {
    svc.listRoleRequests.mockResolvedValue({ requests: [], total: 0, page: 1, limit: 20 });
    svc.listApprovals.mockResolvedValue({
      approvals: [{
        id: 'ap-1', type: 'setting_change', status: 'pending',
        requesterId: 'admin-2', requester: { id: 'admin-2', name: 'Second Admin' },
        targetType: 'setting', targetId: 'platform.maintenance_mode',
        payload: { setting_key: 'platform.maintenance_mode', value: true },
        reason: 'Deploy window', createdAt: '2026-12-18T10:00:00Z', canApprove: false,
      }],
      total: 1, page: 1, perPage: 20, lastPage: 1,
    });
    render(<ApprovalsInbox currentUserId="admin-1" />);
    expect(await screen.findByText(/change platform setting/i)).toBeInTheDocument();
    expect(screen.getByText(/needs a superadmin approver/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Approve' })[0]).toBeDisabled();
  });
});

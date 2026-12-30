import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));
const authState = vi.hoisted(() => ({
  user: { id: 'admin-1', role: 'superadmin', roles: [{ name: 'superadmin' }] },
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: authState.user, loading: false }),
}));

import { api } from '../../../lib/api';
// @ts-ignore JSX components
import UserRoleTable from '../components/UserRoleTable';
// @ts-ignore
import UserPermissionsPage from '../pages/UserPermissionsPage';
import { resetRolesStores } from '../store/rolesStores';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const usersPayload = {
  users: [
    {
      id: 'u-1', name: 'Amina Yusuf', email: 'amina@example.com',
      role: { id: 3, name: 'attendee' }, permissionCount: 1,
      permissions: [{ id: 10, name: 'events.view', riskLevel: 'low' }],
    },
    {
      id: 'u-2', name: 'Bola Ade', email: 'bola@example.com',
      role: { id: 2, name: 'organizer' }, permissionCount: 0, permissions: [],
    },
  ],
  total: 2, page: 1, limit: 20,
};

describe('step191 UserRoleTable', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRolesStores();
    authState.user = { id: 'admin-1', role: 'superadmin', roles: [{ name: 'superadmin' }] };
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/admin/users/list') return Promise.resolve({ data: usersPayload });
      if (url === '/admin/audit-log/list') {
        return Promise.resolve({
          data: {
            logs: [{
              id: 1, action: 'role_assigned', reason: 'rota',
              admin: { name: 'Root' }, targetUser: { name: 'Amina Yusuf' },
              createdAt: '2026-12-20T10:00:00Z',
            }],
            total: 1, page: 1, limit: 10,
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
    mockedApi.post.mockResolvedValue({ data: { updated: 1, message: 'ok' } });
  });

  it('loads users from /admin/users/list, bulk-assigns with confirmation', async () => {
    render(
      <MemoryRouter>
        <UserRoleTable roles={[{ id: 2, name: 'organizer' }, { id: 3, name: 'attendee' }]}
          allPermissions={[{ id: 10, name: 'events.view' }]} currentUserId="admin-1" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('amina@example.com')).toBeInTheDocument();
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/users/list',
      expect.objectContaining({ params: expect.objectContaining({ page: 1 }) }));

    fireEvent.click(screen.getByLabelText('Select amina@example.com'));
    fireEvent.change(screen.getByLabelText('Bulk assign role'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /apply to 1 user/i }));
    expect((await screen.findByRole('alertdialog')).textContent).toMatch(/organizer.*1 user/i);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm assignment' }));

    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith('/admin/roles/assign',
      expect.objectContaining({ userIds: ['u-1'], roleId: 2 })));
  });

  it('expandable row toggles a direct permission via /admin/permissions/update', async () => {
    render(
      <MemoryRouter>
        <UserRoleTable roles={[{ id: 2, name: 'organizer' }]}
          allPermissions={[{ id: 10, name: 'events.view' }, { id: 11, name: 'events.create' }]}
          currentUserId="admin-1" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('amina@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /permissions for amina@example.com/i }));
    const toggle = await screen.findByLabelText('events.create for amina@example.com');
    fireEvent.click(toggle);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm permission change' }));
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith('/admin/permissions/update',
      expect.objectContaining({ userId: 'u-1', permissionIds: [11], action: 'grant' })));
  });

  it('audit log section loads recent changes', async () => {
    render(
      <MemoryRouter>
        <UserRoleTable roles={[]} allPermissions={[]} currentUserId="admin-1" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('amina@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /audit log/i }));
    expect(await screen.findByText(/role_assigned/)).toBeInTheDocument();
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/audit-log/list',
      expect.objectContaining({ params: expect.objectContaining({ limit: 10 }) }));
  });
});

describe('step191 UserPermissionsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRolesStores();
    authState.user = { id: 'u-9', role: 'organizer', roles: [{ name: 'organizer' }] } as any;
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/users/me/permissions') {
        return Promise.resolve({
          data: {
            data: {
              roles: ['organizer'], permissionCount: 2,
              permissions: [
                { id: 1, name: 'events.create', group: 'events', source: 'role' },
                { id: 2, name: 'analytics.view', group: 'analytics', source: 'direct' },
              ],
            },
          },
        });
      }
      if (url === '/users/me/permission-requests') {
        return Promise.resolve({
          data: {
            data: [{
              id: 5, status: 'pending', reason: 'need it',
              permission: { id: 9, name: 'admin-access' },
              createdAt: '2026-12-19T10:00:00Z',
            }],
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
  });

  it('shows grouped granted permissions and pending requests from the API', async () => {
    render(<MemoryRouter><UserPermissionsPage /></MemoryRouter>);
    expect(await screen.findByText('events.create')).toBeInTheDocument();
    expect(screen.getByText('analytics.view')).toBeInTheDocument();
    expect(screen.getByText(/2 granted permissions/i)).toBeInTheDocument();
    expect(await screen.findByText('admin-access')).toBeInTheDocument();
    expect(screen.getByText('pending')).toBeInTheDocument();
  });

  it('superadmin counts as admin (no access-request form)', async () => {
    authState.user = { id: 'root-1', role: 'superadmin', roles: [{ name: 'superadmin' }] } as any;
    render(<MemoryRouter><UserPermissionsPage /></MemoryRouter>);
    expect(await screen.findByText('Administrator')).toBeInTheDocument();
    expect(screen.getByText(/Manage other users' permissions/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit Request' })).not.toBeInTheDocument();
  });
});

describe('step219 roles state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRolesStores();
    mockedApi.get.mockImplementation((url: string, opts?: { params?: { page?: number } }) => {
      if (url === '/admin/users/list') return Promise.resolve({ data: usersPayload });
      if (url === '/admin/audit-log/list') {
        const page = opts?.params?.page ?? 1;
        const logs = Array.from({ length: page === 1 ? 10 : 2 }, (_, i) => ({
          id: (page - 1) * 10 + i + 1,
          action: `action_${(page - 1) * 10 + i + 1}`,
          admin: { name: 'Root' }, targetUser: { name: 'Amina Yusuf' },
          createdAt: '2026-12-20T10:00:00Z',
        }));
        return Promise.resolve({ data: { logs, total: 12, page, limit: 10 } });
      }
      if (url === '/users/me/permissions') return Promise.reject(new Error('perms down'));
      if (url === '/users/me/permission-requests') {
        return Promise.resolve({
          data: { data: [{ id: 5, status: 'pending', permission: { name: 'organizer-access' }, created_at: '2026-12-20T10:00:00Z' }] },
        });
      }
      return Promise.resolve({ data: {} });
    });
  });

  it('changing search clears the bulk selection', async () => {
    render(
      <MemoryRouter>
        <UserRoleTable roles={[{ id: 2, name: 'organizer' }]} allPermissions={[]} currentUserId="admin-1" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('amina@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Select amina@example.com'));
    expect(screen.getByLabelText('Select amina@example.com')).toBeChecked();
    fireEvent.change(screen.getByLabelText('Search users by name or email'), { target: { value: 'bola' } });
    await waitFor(() => expect(screen.getByLabelText('Select amina@example.com')).not.toBeChecked());
  });

  it('audit log paginates with load more (append)', async () => {
    render(
      <MemoryRouter>
        <UserRoleTable roles={[]} allPermissions={[]} currentUserId="admin-1" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('amina@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /audit log/i }));
    expect(await screen.findByText(/action_1\b/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /load more \(10 of 12\)/i }));
    expect(await screen.findByText(/action_12\b/)).toBeInTheDocument();
    expect(screen.getByText(/action_1\b/)).toBeInTheDocument();
  });

  it('permissions failure does not hide access requests', async () => {
    render(
      <MemoryRouter>
        <UserPermissionsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('organizer-access')).toBeInTheDocument();
    expect(screen.getByText(/could not load your permissions/i)).toBeInTheDocument();
  });
});

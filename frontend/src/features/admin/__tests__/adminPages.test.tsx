import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));

const authState = vi.hoisted(() => ({ user: { id: 'admin-1', role: 'admin', roles: [{ name: 'admin' }] } }));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: authState.user, loading: false, checkAdminAccess: () => true }),
}));

import { api } from '../../../lib/api';
// @ts-ignore JSX pages
import AdminUserManagementPage from '../pages/AdminUserManagementPage';
// @ts-ignore
import AdminSettingsPage from '../pages/AdminSettingsPage';
// @ts-ignore
import AuditLogsViewerPage from '../../compliance/pages/AuditLogsViewerPage';
// @ts-ignore
import AdminRoleManagementPage from '../../roles/pages/AdminRoleManagementPage';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const LocationProbe = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}{location.search}</div>;
};

const userRow = (n: number) => ({
  id: `u-${n}`, name: `User ${n}`, email: `user${n}@example.com`, role: 'attendee',
  status: 'active', registeredAt: '2026-01-01T00:00:00Z', lastLoginAt: null,
  emailVerified: true, twoFactorEnabled: false,
});

describe('AdminUserManagementPage pagination URL state', () => {
  beforeEach(() => vi.clearAllMocks());

  it('page 2 is reachable, sent to the API and reflected in the URL', async () => {
    mockedApi.get.mockImplementation((url: string, config: any) => {
      const page = config?.params?.page ?? 1;
      return Promise.resolve({
        data: {
          data: [userRow(page)],
          currentPage: page, lastPage: 3, perPage: 20, total: 45,
        },
      });
    });
    render(
      <MemoryRouter initialEntries={['/admin/users']}>
        <LocationProbe />
        <AdminUserManagementPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('User 1')).toBeInTheDocument();
    expect(screen.getByText(/Showing 1–20 of 45/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(await screen.findByText('User 2')).toBeInTheDocument();
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/users', {
      params: { page: 2, perPage: 20 },
    });
    expect(screen.getByTestId('location')).toHaveTextContent('/admin/users?page=2');
  });

  it('deep link ?page=3 loads page 3 directly', async () => {
    mockedApi.get.mockImplementation((url: string, config: any) =>
      Promise.resolve({
        data: { data: [userRow(config.params.page)], currentPage: config.params.page, lastPage: 3, perPage: 20, total: 45 },
      }));
    render(
      <MemoryRouter initialEntries={['/admin/users?page=3']}>
        <AdminUserManagementPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('User 3')).toBeInTheDocument();
  });
});

describe('AuditLogsViewerPage export', () => {
  beforeEach(() => vi.clearAllMocks());

  it('Export CSV downloads the server CSV file (not a discarded refetch)', async () => {
    const csvBlob = new Blob(['id,action\r\n1,login\r\n'], { type: 'text/csv' });
    mockedApi.get.mockImplementation((url: string) => {
      if (url.includes('/export')) {
        return Promise.resolve({
          data: csvBlob,
          headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="audit-logs.csv"' },
        });
      }
      return Promise.resolve({
        data: {
          data: [{ id: 'l1', action: 'user_login', targetType: 'user', status: 'success', createdAt: '2026-12-18T00:00:00Z' }],
          summary: null,
          meta: { total: 1, page: 1, perPage: 20 },
        },
      });
    });
    const createObjectURL = vi.fn(() => 'blob:x');
    Object.assign(window.URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    render(<MemoryRouter initialEntries={['/admin/compliance/audit-logs']}><AuditLogsViewerPage /></MemoryRouter>);
    expect(await screen.findByText('user_login')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /export csv/i }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(mockedApi.get).toHaveBeenCalledWith(
      '/admin/compliance/audit-logs/export',
      expect.objectContaining({ responseType: 'blob' }),
    );
    click.mockRestore();
  });
});

describe('AdminSettingsPage semantic validation', () => {
  beforeEach(() => vi.clearAllMocks());

  const settings = [
    {
      id: 's1', settingKey: 'payments.platform_commission_percentage', settingValue: 10,
      valueType: 'number', description: 'Commission', category: 'payments', isEditable: true,
    },
    {
      id: 's2', settingKey: 'platform.maintenance_mode', settingValue: false,
      valueType: 'boolean', description: 'Maintenance', category: 'platform', isEditable: true,
    },
  ];

  it('commission -1000 is blocked with a range error and never sent', async () => {
    mockedApi.get.mockResolvedValue({
      data: { data: settings, currentPage: 1, lastPage: 1, perPage: 20, total: 2 },
    });
    render(
      <MemoryRouter initialEntries={['/admin/settings']}>
        <Routes><Route path="/admin/settings/*" element={<AdminSettingsPage />} /></Routes>
      </MemoryRouter>,
    );
    const input = await screen.findByLabelText('payments.platform_commission_percentage');
    fireEvent.change(input, { target: { value: '-1000' } });
    expect(await screen.findByText(/out of range/i)).toBeInTheDocument();
    const saveButtons = screen.getAllByRole('button', { name: 'Save' });
    expect(saveButtons[0]).toBeDisabled();
    expect(mockedApi.put).not.toHaveBeenCalled();
  });

  it('enabling maintenance mode warns before saving', async () => {
    mockedApi.get.mockResolvedValue({
      data: { data: settings, currentPage: 1, lastPage: 1, perPage: 20, total: 2 },
    });
    render(
      <MemoryRouter initialEntries={['/admin/settings']}>
        <Routes><Route path="/admin/settings/*" element={<AdminSettingsPage />} /></Routes>
      </MemoryRouter>,
    );
    const select = await screen.findByLabelText('platform.maintenance_mode');
    fireEvent.change(select, { target: { value: 'true' } });
    expect(await screen.findByText(/blocks all non-admin traffic/i)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[1]);
    expect(await screen.findByText(/turn maintenance mode on\?/i)).toBeInTheDocument();
    expect(mockedApi.put).not.toHaveBeenCalled();
  });
});

describe('AdminRoleManagementPage superadmin gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/admin/roles') {
        return Promise.resolve({
          data: [{ id: 1, name: 'admin', description: null, isSystemRole: true, permissions: ['audit.view'], users_count: 2 }],
        });
      }
      if (url === '/admin/permissions') return Promise.resolve({ data: { data: [] } });
      if (url === '/admin/roles/requests') return Promise.resolve({ data: { requests: [], total: 0, page: 1, limit: 20 } });
      if (url === '/admin/permission-requests') return Promise.resolve({ data: { data: [] } });
      if (url === '/admin/approvals') {
        return Promise.resolve({ data: { data: [], currentPage: 1, lastPage: 1, perPage: 20, total: 0 } });
      }
      return Promise.resolve({ data: {} });
    });
  });

  it('plain admin sees read-only roles (permissions as names) and the approvals inbox', async () => {
    authState.user = { id: 'admin-1', role: 'admin', roles: [{ name: 'admin' }] };
    render(<MemoryRouter><AdminRoleManagementPage /></MemoryRouter>);
    expect(await screen.findByText('audit.view')).toBeInTheDocument();
    expect(screen.getByText(/read-only access to roles/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create role/i })).not.toBeInTheDocument();
    expect(screen.getAllByText(/pending approvals/i).length).toBeGreaterThan(0);
  });

  it('superadmin sees create/assign/edit UI', async () => {
    authState.user = { id: 'root-1', role: 'superadmin', roles: [{ name: 'superadmin' }] };
    render(<MemoryRouter><AdminRoleManagementPage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: /create role/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /assign role to user/i })).toBeInTheDocument();
    expect(screen.queryByText(/read-only access to roles/i)).not.toBeInTheDocument();
  });
});

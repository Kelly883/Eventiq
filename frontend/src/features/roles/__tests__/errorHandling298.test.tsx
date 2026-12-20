import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), showToast: vi.fn(), showToastWithAction: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.get, post: mocks.post, put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: mocks.showToast,
  showToastWithAction: mocks.showToastWithAction,
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'admin-1', role: 'superadmin', roles: [{ name: 'superadmin' }] }, loading: false }),
}));

// @ts-ignore JSX component
import UserRoleTable from '../components/UserRoleTable';
// @ts-ignore JSX component
import UserPermissionsPage from '../pages/UserPermissionsPage';

const usersPayload = {
  users: [{
    id: 'u-1', name: 'Amina Yusuf', email: 'amina@example.com',
    role: { id: 3, name: 'attendee' }, permissionCount: 0, permissions: [],
  }],
  total: 1, page: 1, limit: 20,
};
const roles = [{ id: 2, name: 'organizer', permissions: [] }, { id: 3, name: 'attendee', permissions: [] }];

describe('PRD 298 role error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.get.mockImplementation((url: string) => {
      if (url === '/admin/users/list') return Promise.resolve({ data: usersPayload });
      return Promise.resolve({ data: {} });
    });
  });

  it('filter failure keeps loaded users and reverts the filter', async () => {
    let calls = 0;
    mocks.get.mockImplementation((url: string, opts?: { params?: { role?: string } }) => {
      if (url === '/admin/users/list') {
        calls += 1;
        if (opts?.params?.role === 'organizer') {
          return Promise.reject({ response: { status: 500, data: { message: 'SQLSTATE boom' } }, message: 'Request failed with status code 500' });
        }
        return Promise.resolve({ data: usersPayload });
      }
      return Promise.resolve({ data: {} });
    });
    render(<MemoryRouter><UserRoleTable roles={roles} allPermissions={[]} currentUserId="admin-1" /></MemoryRouter>);
    expect(await screen.findByText('Amina Yusuf')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/filter by role/i), { target: { value: 'organizer' } });
    // Toast + banner, users stay, filter reverts to All roles.
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      'Could not load users', 'Something went wrong. Please try again.', 'error'));
    expect(screen.getByText('Amina Yusuf')).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText(/filter by role/i) as HTMLSelectElement).value).toBe(''));
    expect(calls).toBeGreaterThan(1);
  });

  it('bulk assign 429 shows rate-limit message in the dialog with retry', async () => {
    mocks.post.mockRejectedValue({ response: { status: 429, data: {} } });
    render(<MemoryRouter><UserRoleTable roles={roles} allPermissions={[]} currentUserId="admin-1" /></MemoryRouter>);
    expect(await screen.findByText('Amina Yusuf')).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/select amina@example.com/i));
    fireEvent.change(screen.getByLabelText(/bulk assign role/i), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /apply to 1 user/i }));
    fireEvent.click(await screen.findByRole('button', { name: /confirm assignment/i }));
    expect(await screen.findByText(/Too many requests, try again in a minute/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /retry assignment/i })).toBeTruthy();
  });

  it('audit log failure is non-blocking with retry in its section', async () => {
    mocks.get.mockImplementation((url: string) => {
      if (url === '/admin/users/list') return Promise.resolve({ data: usersPayload });
      if (url === '/admin/audit-log/list') return Promise.reject(new Error('Network Error'));
      return Promise.resolve({ data: {} });
    });
    render(<MemoryRouter><UserRoleTable roles={roles} allPermissions={[]} currentUserId="admin-1" /></MemoryRouter>);
    expect(await screen.findByText('Amina Yusuf')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /audit log/i }));
    expect(await screen.findByText(/Failed to load audit log/)).toBeTruthy();
    expect(screen.getByText('Amina Yusuf')).toBeTruthy();
  });

  it('UserPermissionsPage initial network failure is full-screen with Retry', async () => {
    mocks.get.mockRejectedValue(new Error('Network Error'));
    render(<MemoryRouter><UserPermissionsPage /></MemoryRouter>);
    expect(await screen.findByText('Something went wrong')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^retry$/i })).toBeTruthy();
  });
});

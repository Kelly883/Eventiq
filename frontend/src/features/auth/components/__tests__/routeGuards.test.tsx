import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useSearchParams } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ auth: { user: null as any, loading: false, checkAdminAccess: (): boolean => false } }));
vi.mock('../../context/AuthContext', () => ({ useAuthContext: () => mocks.auth }));
vi.mock('../../../../lib/api', () => ({ showToast: vi.fn() }));
import { showToast } from '../../../../lib/api';

// @ts-ignore JSX components
import { ProtectedRoute, PublicRoute } from '../RouteGuards';
import appSource from '../../../../App.jsx?raw';

const ResetProbe = () => {
  const [params] = useSearchParams();
  return <div>reset token: {params.get('token') ?? 'none'}</div>;
};

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<PublicRoute><div>Login page</div></PublicRoute>} />
        <Route path="/register" element={<PublicRoute><div>Register page</div></PublicRoute>} />
        <Route path="/forgot-password" element={<PublicRoute><div>Forgot page</div></PublicRoute>} />
        <Route path="/reset-password" element={<PublicRoute><ResetProbe /></PublicRoute>} />
        <Route path="/dashboard" element={<ProtectedRoute><div>Dashboard page</div></ProtectedRoute>} />
        <Route path="/my-tickets" element={<ProtectedRoute><div>My Tickets page</div></ProtectedRoute>} />
        <Route path="/my-tickets/:ticketId" element={<ProtectedRoute><div>Ticket detail page</div></ProtectedRoute>} />
        <Route path="/settings/accessibility" element={<ProtectedRoute><div>Accessibility page</div></ProtectedRoute>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('auth routing guards (step 110)', () => {
  beforeEach(() => {
    mocks.auth = { user: null, loading: false, checkAdminAccess: () => false };
    vi.mocked(showToast).mockClear();
  });

  it('registers the four auth routes as PublicRoute and dashboard as ProtectedRoute', () => {
    const src = appSource as string;
    for (const path of ['/login', '/register', '/forgot-password', '/reset-password']) {
      expect(src).toContain(`path="${path}" element={<PublicRoute>`);
    }
    expect(src).toContain('path="/dashboard" element={<ProtectedRoute>');
  });

  it('logged-out user can reach login/register/forgot/reset', () => {
    for (const [path, text] of [
      ['/login', 'Login page'],
      ['/register', 'Register page'],
      ['/forgot-password', 'Forgot page'],
    ] as const) {
      const { unmount } = renderAt(path);
      expect(screen.getByText(text)).toBeTruthy();
      unmount();
    }
  });

  it('reset-password reads token from query string', () => {
    renderAt('/reset-password?token=abc123');
    expect(screen.getByText('reset token: abc123')).toBeTruthy();
  });

  it('logged-out user hitting /dashboard is redirected to /login', () => {
    renderAt('/dashboard');
    expect(screen.getByText('Login page')).toBeTruthy();
    expect(screen.queryByText('Dashboard page')).toBeNull();
  });

  it('logged-in user hitting /login is redirected to dashboard', () => {
    mocks.auth = { user: { id: 'u1', roles: [{ name: 'attendee' }] }, loading: false, checkAdminAccess: () => false };
    renderAt('/login');
    expect(screen.getByText('Dashboard page')).toBeTruthy();
    expect(screen.queryByText('Login page')).toBeNull();
  });

  it('249: logged-in user can still reach /forgot-password and /reset-password', () => {
    mocks.auth = { user: { id: 'u1', roles: [{ name: 'attendee' }] }, loading: false, checkAdminAccess: () => false };
    const { unmount } = renderAt('/forgot-password');
    expect(screen.getByText('Forgot page')).toBeTruthy();
    unmount();
    renderAt('/reset-password?token=abc123');
    expect(screen.getByText('reset token: abc123')).toBeTruthy();
  });

  it('249: logged-in user hitting /register is redirected away', () => {
    mocks.auth = { user: { id: 'u1', roles: [{ name: 'attendee' }] }, loading: false, checkAdminAccess: () => false };
    renderAt('/register');
    expect(screen.getByText('Dashboard page')).toBeTruthy();
    expect(screen.queryByText('Register page')).toBeNull();
  });

  it('260: logged-out /my-tickets and ticket deep link redirect to login', () => {
    const first = renderAt('/my-tickets');
    expect(screen.getByText('Login page')).toBeTruthy();
    expect(screen.queryByText('My Tickets page')).toBeNull();
    first.unmount();
    renderAt('/my-tickets/42');
    expect(screen.getByText('Login page')).toBeTruthy();
    expect(screen.queryByText('Ticket detail page')).toBeNull();
  });

  it('260: after login, return target wins over dashboard (my-tickets + ticket)', () => {
    mocks.auth = { user: { id: 'u1', roles: [{ name: 'attendee' }] }, loading: false, checkAdminAccess: () => false };
    const tree = (from: string) => (
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { from } }]}>
        <Routes>
          <Route path="/login" element={<PublicRoute><div>Login page</div></PublicRoute>} />
          <Route path="/dashboard" element={<div>Dashboard page</div>} />
          <Route path="/my-tickets" element={<div>My Tickets page</div>} />
          <Route path="/my-tickets/:ticketId" element={<div>Ticket detail page</div>} />
        </Routes>
      </MemoryRouter>
    );
    const first = render(tree('/my-tickets'));
    expect(screen.getByText('My Tickets page')).toBeTruthy();
    first.unmount();
    render(tree('/my-tickets/42'));
    expect(screen.getByText('Ticket detail page')).toBeTruthy();
  });

  it('logged-in user can reach /dashboard', () => {
    mocks.auth = { user: { id: 'u1', roles: [{ name: 'attendee' }] }, loading: false, checkAdminAccess: () => false };
    renderAt('/dashboard');
    expect(screen.getByText('Dashboard page')).toBeTruthy();
  });
});

describe('roles wiring (step 245)', () => {
  beforeEach(() => {
    vi.mocked(showToast).mockClear();
  });

  const rolesTree = () => (
    <MemoryRouter initialEntries={['/admin/roles']}>
      <Routes>
        <Route path="/admin/roles" element={<ProtectedRoute requiredRole="admin"><div>Roles page</div></ProtectedRoute>} />
        <Route path="/settings/permissions" element={<div>Permissions page</div>} />
        <Route path="/login" element={<div>Login page</div>} />
      </Routes>
    </MemoryRouter>
  );

  it('non-admin hitting /admin/roles lands on permissions with Access Denied toast', () => {
    mocks.auth = { user: { id: 'u1', roles: [{ name: 'attendee' }] }, loading: false, checkAdminAccess: () => false };
    render(rolesTree());
    expect(screen.getByText('Permissions page')).toBeTruthy();
    expect(showToast).toHaveBeenCalledWith('Access Denied', 'Only admins can manage roles.', 'warning', 5000);
  });

  it('admin demoted while viewing /admin/roles is redirected with revoked toast', () => {
    mocks.auth = { user: { id: 'u1', roles: [{ name: 'admin' }] }, loading: false, checkAdminAccess: () => true };
    const { rerender } = render(rolesTree());
    expect(screen.getByText('Roles page')).toBeTruthy();
    mocks.auth = { user: { id: 'u1', roles: [{ name: 'attendee' }] }, loading: false, checkAdminAccess: () => false };
    rerender(rolesTree());
    expect(screen.getByText('Permissions page')).toBeTruthy();
    expect(screen.queryByText('Roles page')).toBeNull();
    expect(showToast).toHaveBeenCalledWith('Admin access revoked', 'Your admin access has been revoked.', 'warning', 5000);
  });

  it('logged-out /admin/roles redirects to login', () => {
    mocks.auth = { user: null, loading: false, checkAdminAccess: () => false };
    render(rolesTree());
    expect(screen.getByText('Login page')).toBeTruthy();
  });
});

describe('settings deep link (step 133)', () => {
  beforeEach(() => {
    mocks.auth = { user: null, loading: false, checkAdminAccess: () => false };
    vi.mocked(showToast).mockClear();
  });

  it('logged-out /settings/accessibility redirects to login with the preferences toast', () => {
    renderAt('/settings/accessibility');
    expect(screen.getByText('Login page')).toBeTruthy();
    expect(screen.queryByText('Accessibility page')).toBeNull();
    expect(showToast).toHaveBeenCalledWith(
      'Sign in to customize your preferences',
      '',
      'warning',
      5000,
    );
  });
});

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';

const authState: {
  user: { id: string; roles: string[] } | null;
  loading: boolean;
  checkAdminAccess: () => boolean;
} = {
  user: null,
  loading: false,
  checkAdminAccess: () => false,
};

vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => authState,
}));

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));

// @ts-ignore JSX components under test
import { ProtectedRoute } from '../../auth/components/RouteGuards';
// @ts-ignore
import AdminNotFoundPage from '../pages/AdminNotFoundPage';

const LocationProbe = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
};

/**
 * Mirrors the admin route subtree declared in App.jsx (guard + layout outlet,
 * index dashboard, /admin/dashboard alias, admin catch-all). App.jsx itself
 * is asserted in src/__tests__/appRoutes.test.ts so the two cannot drift
 * silently.
 */
const renderAdmin = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <LocationProbe />
      <Routes>
        <Route
          path="/admin"
          element={
            <ProtectedRoute requiredRole="admin" unauthenticatedToast={false}>
              <div data-testid="admin-layout">
                <Outlet />
              </div>
            </ProtectedRoute>
          }
        >
          <Route index element={<div>Admin dashboard</div>} />
          <Route path="dashboard" element={<Navigate to="/admin" replace />} />
          <Route path="users" element={<div>Admin users</div>} />
          <Route path="*" element={<AdminNotFoundPage />} />
        </Route>
        <Route path="/login" element={<div>Login page</div>} />
        <Route path="/access-denied" element={<div>Access denied page</div>} />
      </Routes>
    </MemoryRouter>,
  );

const asAdmin = () => {
  authState.user = { id: '1', roles: ['admin'] };
  authState.loading = false;
  authState.checkAdminAccess = () => true;
};

const asAttendee = () => {
  authState.user = { id: '2', roles: ['attendee'] };
  authState.loading = false;
  authState.checkAdminAccess = () => false;
};

beforeEach(() => {
  authState.user = null;
  authState.loading = false;
  authState.checkAdminAccess = () => false;
});

describe('admin routing and guard', () => {
  it('admin can access the /admin landing dashboard', () => {
    asAdmin();
    renderAdmin('/admin');
    expect(screen.getByText('Admin dashboard')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/admin');
  });

  it('/admin/dashboard alias redirects to /admin', () => {
    asAdmin();
    renderAdmin('/admin/dashboard');
    expect(screen.getByText('Admin dashboard')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/admin');
  });

  it('admin can deep-link an admin subpage', () => {
    asAdmin();
    renderAdmin('/admin/users');
    expect(screen.getByText('Admin users')).toBeTruthy();
  });

  it('invalid admin URL shows admin 404 inside the layout', () => {
    asAdmin();
    renderAdmin('/admin/does-not-exist');
    expect(screen.getByTestId('admin-layout')).toBeTruthy();
    expect(screen.getByText('Admin page not found')).toBeTruthy();
    expect(screen.getByText('/admin/does-not-exist', { selector: 'code' })).toBeTruthy();
    expect(screen.getByText('Go to admin dashboard')).toBeTruthy();
  });

  it('unauthenticated user is redirected to login', () => {
    renderAdmin('/admin');
    expect(screen.getByText('Login page')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/login');
    expect(screen.queryByText('Admin dashboard')).toBeNull();
  });

  it('unauthenticated deep link to invalid admin URL still goes to login, not 404', () => {
    renderAdmin('/admin/does-not-exist');
    expect(screen.getByText('Login page')).toBeTruthy();
    expect(screen.queryByText('Admin page not found')).toBeNull();
  });

  it('authenticated non-admin is denied', () => {
    asAttendee();
    renderAdmin('/admin');
    expect(screen.getByText('Access denied page')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/access-denied');
    expect(screen.queryByText('Admin dashboard')).toBeNull();
  });

  it('auth loading shows spinner without redirecting', () => {
    authState.loading = true;
    renderAdmin('/admin');
    expect(screen.getByText(/Checking authentication/)).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/admin');
    expect(screen.queryByText('Login page')).toBeNull();
  });
});

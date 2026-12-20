import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  auth: { user: null as unknown, loading: false, checkAdminAccess: (): boolean => false },
}));
vi.mock('../../auth/context/AuthContext', () => ({ useAuthContext: () => mocks.auth }));
const showToast = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: (...a: unknown[]) => showToast(...a),
}));

import { api } from '../../../lib/api';
// @ts-ignore JS components
import { ProtectedRoute } from '../../auth/components/RouteGuards';
// @ts-ignore JS page
import AdminSettlementDashboardPage from '../pages/AdminSettlementDashboardPage';
// @ts-ignore JS component
import PayoutTable from '../components/PayoutTable';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const renderGuards = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/admin/settlements/dashboard"
        element={<ProtectedRoute requiredRole="admin"><div>Admin settlements</div></ProtectedRoute>} />
      <Route path="/organizer/payouts"
        element={<ProtectedRoute requiredRole="organizer"><div>Organizer payouts</div></ProtectedRoute>} />
      <Route path="/access-denied" element={<div>Access denied page</div>} />
      <Route path="/dashboard" element={<div>Dashboard</div>} />
    </Routes>
  </MemoryRouter>,
);

describe('PRD 265 cross-role payout redirects', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('organizer hitting admin settlements lands on /organizer/payouts with Access Denied toast', async () => {
    mocks.auth = { user: { id: 2, roles: ['organizer'] }, loading: false, checkAdminAccess: () => false };
    renderGuards('/admin/settlements/dashboard');
    expect(await screen.findByText('Organizer payouts')).toBeInTheDocument();
    expect(showToast).toHaveBeenCalledWith('Access Denied', expect.stringContaining('admin-only'), 'warning', 5000);
  });

  it('admin hitting organizer payouts lands on /admin/settlements/dashboard', async () => {
    mocks.auth = { user: { id: 1, roles: ['admin'] }, loading: false, checkAdminAccess: () => true };
    renderGuards('/organizer/payouts');
    expect(await screen.findByText('Admin settlements')).toBeInTheDocument();
    expect(showToast).toHaveBeenCalledWith('Access Denied', expect.stringContaining('organizer-only'), 'warning', 5000);
  });

  it('plain attendee hitting admin settlements still gets access-denied, not payouts', async () => {
    mocks.auth = { user: { id: 3, roles: ['attendee'] }, loading: false, checkAdminAccess: () => false };
    renderGuards('/admin/settlements/dashboard');
    expect(await screen.findByText('Access denied page')).toBeInTheDocument();
  });
});

describe('PRD 265 deep-link expansion', () => {
  it('PayoutTable expands the deep-linked payout row', () => {
    const rows = [
      { id: 'p-1', organizer_name: 'Ada', amount: 100, currency: 'NGN', status: 'calculated', created_at: '2026-12-01' },
      { id: 'p-2', organizer_name: 'Bola', amount: 200, currency: 'NGN', status: 'calculated', created_at: '2026-12-02' },
    ];
    render(<PayoutTable payouts={rows} initialExpandedId="p-2" />);
    expect(screen.getByRole('button', { name: /Collapse payout p-2/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Expand payout p-1/ })).toBeInTheDocument();
  });
});

describe('PRD 265 Manual Payout Trigger modal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth = { user: { id: 'admin-1' }, loading: false, checkAdminAccess: () => true };
    mockedApi.get.mockImplementation((url: string) => Promise.resolve(
      url === '/admin/settlements/summary'
        ? { data: { total_settled: 0, total_pending: 0 } }
        : { data: { data: [], meta: { current_page: 1, last_page: 1, total: 0, per_page: 20 } } },
    ));
    mockedApi.post.mockResolvedValue({ data: { created: true } });
  });

  it('selecting an organizer posts organizer_id; invalid id is rejected inline', async () => {
    render(<MemoryRouter><AdminSettlementDashboardPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Manual Payout Trigger' }));
    fireEvent.change(screen.getByLabelText(/Organizer ID/), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: /Trigger payout generation/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/positive whole number/);
    expect(mockedApi.post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Organizer ID/), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: /Trigger payout generation/ }));
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith(
      '/admin/settlements/generate', { organizer_id: 9 },
    ));
    expect(showToast).toHaveBeenCalledWith('Success',
      expect.stringContaining('organizer #9'), 'success');
  });
});

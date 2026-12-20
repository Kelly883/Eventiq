import React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: 1, name: 'Admin', roles: [{ name: 'admin' }] },
    sessionExpired: false,
    logout: vi.fn(),
  }),
}));
vi.mock('../../../fraud/services/fraudApi', () => ({
  fraudApi: { getStats: vi.fn() },
}));
vi.mock('../../../notifications/components/NotificationBell', () => ({ default: () => null }));
vi.mock('../common/AdminHeader', () => ({ AdminHeader: () => null }));

import { fraudApi } from '../../../fraud/services/fraudApi';
// @ts-ignore plain JSX
import AdminLayout from '../AdminLayout';

const getStats = (fraudApi as unknown as { getStats: ReturnType<typeof vi.fn> }).getStats;

describe('PRD 258 admin fraud badge', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => { vi.useRealTimers(); });

  it('shows pending+escalated count on Fraud Detection and refreshes every 30s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    getStats
      .mockResolvedValueOnce({ pending: 3, escalated: 2 })
      .mockResolvedValue({ pending: 1, escalated: 0 });
    render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<div>Admin home</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    const badge = await screen.findByTestId('fraud-pending-badge');
    expect(badge).toHaveTextContent('5');
    expect(screen.getByRole('link', { name: /Fraud Detection/ })).toHaveAttribute(
      'href', '/admin/fraud/dashboard',
    );
    await act(async () => { vi.advanceTimersByTime(30000); });
    await waitFor(() => expect(screen.getByTestId('fraud-pending-badge')).toHaveTextContent('1'));
    expect(getStats.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('no badge when nothing awaits review', async () => {
    getStats.mockResolvedValue({ pending: 0, escalated: 0 });
    render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<div>Admin home</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Admin home')).toBeInTheDocument();
    await waitFor(() => expect(getStats).toHaveBeenCalled());
    expect(screen.queryByTestId('fraud-pending-badge')).not.toBeInTheDocument();
  });
});

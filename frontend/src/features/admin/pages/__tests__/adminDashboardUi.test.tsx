import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const hookState: any = {};
vi.mock('../../hooks/useAdminDashboard', () => ({
  useAdminDashboard: () => hookState.current,
}));
vi.mock('../../../../config/firebase', () => ({
  requestNotificationPermissionAndToken: vi.fn(async () => null),
}));
const downloadCsv = vi.fn();
vi.mock('../../utils/csv', () => ({
  downloadCsv: (...args: any[]) => downloadCsv(...args),
  datedFilename: (name: string) => `${name}.csv`,
}));

// @ts-ignore JS page
import AdminDashboardPage from '../AdminDashboardPage';

const metrics = {
  period: '30d',
  activeEvents: 0,
  pendingApprovals: 0,
  flaggedTransactions: 0,
  failedPayouts: 0,
  totalRevenue: '0.00',
  revenueByCurrency: [],
  revenueTrend: 'flat',
  eventsTrend: 'flat',
  transactionsTrend: 'flat',
};

const base = {
  loading: false,
  isRefetching: false,
  error: null,
  errorStatus: null,
  refreshError: null,
  metrics,
  activity: [
    { id: 1, action: 'auth.login', targetType: 'user', performedByName: 'kelechi', status: 'success', createdAt: new Date().toISOString() },
  ],
  alerts: [
    { id: 9, title: 'Audit failure', description: 'Auth.login failed', severity: 'critical', timestamp: new Date().toISOString(), actionUrl: '/admin/compliance/audit-logs' },
  ],
  lastUpdatedAt: new Date(),
  refetch: vi.fn(),
};

const renderPage = () => render(<MemoryRouter><AdminDashboardPage /></MemoryRouter>);

describe('admin dashboard UI upgrade', () => {
  beforeEach(() => {
    downloadCsv.mockClear();
    hookState.current = { ...base, refetch: vi.fn() };
  });

  it('hero renders real summary chips and honest-zero quick stats', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Admin Dashboard' })).toBeInTheDocument();
    expect(screen.getByText('EventIQ')).toBeInTheDocument();
    expect(screen.getByLabelText('Dashboard summary')).toBeInTheDocument();
    expect(screen.getByText('Open alerts')).toBeInTheDocument();
    // zero states read as caught-up, not broken
    expect(screen.getByText('All caught up')).toBeInTheDocument();
    expect(screen.getByText('Nothing flagged')).toBeInTheDocument();
    expect(screen.getByText('No live events yet')).toBeInTheDocument();
    expect(screen.getByText(/Quick stats/)).toBeInTheDocument();
  });

  it('alert severity chip + relative time; activity readable with relative time', () => {
    renderPage();
    expect(screen.getByText('Audit failure')).toBeInTheDocument();
    expect(screen.getByText('critical')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View' })).toHaveAttribute('href', '/admin/compliance/audit-logs');
    expect(screen.getByText(/auth login/i)).toBeInTheDocument();
    expect(screen.getAllByText('just now').length).toBeGreaterThanOrEqual(2);
  });

  it('empty alerts/activity distinct from error state', () => {
    hookState.current = { ...base, activity: [], alerts: [], refetch: vi.fn() };
    const { unmount } = renderPage();
    expect(screen.getByText('No alerts')).toBeInTheDocument();
    expect(screen.getByText(/All clear/)).toBeInTheDocument();
    expect(screen.getByText('No recent admin activity.')).toBeInTheDocument();
    unmount();

    hookState.current = { ...base, metrics: null, error: 'Boom', refetch: vi.fn() };
    renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('No alerts')).not.toBeInTheDocument();
  });

  it('refresh and export CSV still wired; period selector present', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(hookState.current.refetch).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Export activity CSV' }));
    expect(downloadCsv).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Metrics period')).toBeInTheDocument();
    expect(screen.getByLabelText('Filter by severity')).toBeInTheDocument();
  });

  it('navigation tiles link to real admin sections', () => {
    renderPage();
    expect(screen.getByRole('link', { name: /User Management/ })).toHaveAttribute('href', '/admin/users');
    expect(screen.getAllByRole('link', { name: /Pending approvals/ }).length).toBeGreaterThanOrEqual(2);
  });
});

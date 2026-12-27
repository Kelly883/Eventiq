import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const hookState: any = {};
vi.mock('../../hooks/useAdminDashboard', () => ({
  useAdminDashboard: () => hookState.current,
}));
vi.mock('../../../../config/firebase', () => ({
  requestNotificationPermissionAndToken: vi.fn(async () => null),
}));
vi.mock('../../utils/csv', () => ({
  downloadCsv: vi.fn(),
  datedFilename: (name: string) => `${name}.csv`,
}));

// @ts-ignore JS page
import AdminDashboardPage from '../AdminDashboardPage';
// @ts-ignore JS component
import { AdminHeader } from '../../components/common/AdminHeader';

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

const metrics = {
  period: '30d',
  activeEvents: 123456,
  pendingApprovals: 3,
  flaggedTransactions: 0,
  failedPayouts: 0,
  totalRevenue: 'NGN 1,234,567,890.00',
  revenueByCurrency: [{ currency: 'NGN', gross: 1234567890, orders: 42 }],
  revenueTrend: 'up',
  eventsTrend: 'flat',
  transactionsTrend: 'down',
};

const base = {
  loading: false,
  isRefetching: false,
  error: null,
  errorStatus: null,
  refreshError: null,
  metrics,
  activity: [
    { id: 1, action: 'auth.login', targetType: 'user', performedByName: 'a-very-long-admin-name-that-must-not-widen-the-phone-viewport', status: 'success', createdAt: new Date().toISOString() },
  ],
  alerts: [
    { id: 9, title: 'Audit failure with an unbroken-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', description: 'Auth.login failed for a very long identifier bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', severity: 'critical', timestamp: new Date().toISOString(), actionUrl: '/admin/compliance/audit-logs' },
  ],
  lastUpdatedAt: new Date(),
  refetch: vi.fn(),
};

describe('admin dashboard mobile responsive (360-430px invariants)', () => {
  beforeEach(() => {
    hookState.current = { ...base, refetch: vi.fn() };
  });

  it('page shell drops the double padding and keeps safe-area bottom space', () => {
    const { container } = render(<MemoryRouter><AdminDashboardPage /></MemoryRouter>);
    const page = container.querySelector('.spa-page');
    expect(page?.className).toContain('admin-dashboard');
    const css = src('src/styles/shared-pages.css');
    expect(css).toMatch(/\.admin-dashboard\s*\{[^}]*padding:\s*12px 0/);
    expect(css).toMatch(/\.admin-dashboard\s*\{[^}]*env\(safe-area-inset-bottom\)/);
  });

  it('hero: period control full-width row on phones, 16px select (no iOS zoom), revenue wraps', () => {
    render(<MemoryRouter><AdminDashboardPage /></MemoryRouter>);
    const period = screen.getByLabelText('Metrics period');
    expect(period.className).toContain('text-base');
    expect(period.className).toContain('sm:text-sm');
    expect(period.className).toContain('min-h-[44px]');
    expect(period.closest('label')?.className).toContain('w-full');
    const revenue = screen.getByText(/1,234,567,890/);
    expect(revenue.className).toContain('break-words');
    expect(revenue.className).toContain('text-2xl');
    expect(revenue.closest('div')?.className).toContain('min-w-0');
  });

  it('controls wrap full-width with 44px targets; activity select is 16px on phones', () => {
    render(<MemoryRouter><AdminDashboardPage /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Refresh' }).className).toContain('flex-1');
    expect(screen.getByRole('button', { name: 'Export activity CSV' }).className).toContain('flex-1');
    const items = screen.getByLabelText('Activity items');
    expect(items.className).toContain('text-base');
    expect(items.className).toContain('min-h-[44px]');
    expect(items.closest('label')?.className).toContain('w-full');
  });

  it('alerts: severity controls wrap, long alert text breaks instead of clipping', () => {
    render(<MemoryRouter><AdminDashboardPage /></MemoryRouter>);
    const severity = screen.getByLabelText('Filter by severity');
    expect(severity.className).toContain('text-base');
    expect(severity.className).toContain('min-w-0');
    const title = screen.getByText(/Audit failure with/);
    expect(title.className).toContain('break-words');
    expect(screen.getByText(/very long identifier/).className).toContain('break-words');
  });

  it('quick stats and tiles stay 2-col with shrinkable, wrapping content', () => {
    render(<MemoryRouter><AdminDashboardPage /></MemoryRouter>);
    const stat = screen.getByRole('link', { name: /Active events/ });
    expect(stat.className).toContain('min-w-0');
    expect(stat.parentElement?.className).toContain('grid-cols-2');
    const tile = screen.getByRole('link', { name: /Payment Reconciliation/ });
    expect(tile.className).toContain('min-w-0');
    expect(tile.parentElement?.className).toContain('grid-cols-2');
  });

  it('admin header: search/date inputs 16px on phones, date fields stack label-over-input', () => {
    render(
      <MemoryRouter>
        <AdminHeader user={{ name: 'kelechi' }} sectionLabel="Dashboard" onSearch={() => {}} onDateRangeChange={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText(/Search users/).className).toContain('text-base');
    for (const label of ['Start date', 'End date']) {
      const input = screen.getByLabelText(label);
      expect(input.className).toContain('text-base');
      expect(input.className).toContain('min-h-[44px]');
      expect(input.className).toContain('w-full');
      expect(input.closest('div')?.className).toContain('min-w-0');
    }
  });

  it('layout keeps safe-area bottom padding on phones', () => {
    const layout = src('src/features/admin/components/AdminLayout.jsx');
    expect(layout).toContain('env(safe-area-inset-bottom)');
  });
});

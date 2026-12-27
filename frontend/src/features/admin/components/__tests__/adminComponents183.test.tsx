import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
// @ts-ignore JS components
import { AdminHeader } from '../common/AdminHeader';
// @ts-ignore
import { StatusBadge } from '../common/StatusBadge';
// @ts-ignore
import { RoleBadge } from '../common/RoleBadge';
// @ts-ignore
import { MetricCardSkeleton, TableRowSkeleton, ActivityItemSkeleton } from '../common/LoadingSkeletons';
// @ts-ignore
import { EmptyState } from '../common/EmptyState';
// @ts-ignore
import { ErrorBanner } from '../common/ErrorBanner';
// @ts-ignore
import { AdminTable } from '../common/AdminTable';
// @ts-ignore
import { BulkActionBar } from '../common/BulkActionBar';
// @ts-ignore
import { MetricCard } from '../dashboard/MetricCard';
// @ts-ignore
import { NavigationTiles } from '../dashboard/NavigationTiles';
// @ts-ignore
import { ActivityFeed } from '../dashboard/ActivityFeed';
// @ts-ignore
import { AlertsSection } from '../dashboard/AlertsSection';
// @ts-ignore
import { QuickStatsSection } from '../dashboard/QuickStatsSection';

describe('183 admin components', () => {
  it('header search, date range, user menu', () => {
    const onSearch = vi.fn(); const onDateRangeChange = vi.fn(); const onLogout = vi.fn();
    render(<MemoryRouter><AdminHeader user={{ name: 'Ada Admin' }} onSearch={onSearch} onDateRangeChange={onDateRangeChange} onLogout={onLogout} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: /EventIQ admin home/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Search users/), { target: { value: 'ada@x.test' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(onSearch).toHaveBeenCalledWith('ada@x.test');
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-12-10' } });
    expect(onDateRangeChange).toHaveBeenLastCalledWith('2026-12-01', '2026-12-10');
    fireEvent.click(screen.getByRole('button', { name: /Ada Admin/ }));
    // My Profile is the account profile, not the organizer-only
    // /my/profile (403 for admins without the organizer role).
    expect(screen.getByRole('menuitem', { name: 'My Profile' }))
      .toHaveAttribute('href', '/settings/account');
    expect(screen.queryByRole('menuitem', { name: 'Organizer Profile' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Log out' }));
    expect(onLogout).toHaveBeenCalled();
  });
  it.each([
    ['active', 'bg-green-100'], ['published', 'bg-green-100'], ['completed', 'bg-green-100'],
    ['pending', 'bg-amber-100'], ['draft', 'bg-amber-100'], ['suspended', 'bg-red-100'],
    ['cancelled', 'bg-red-100'], ['failed', 'bg-red-100'], ['flagged', 'bg-orange-100'], ['refunded', 'bg-blue-100'],
  ])('status %s %s', (status, cls) => {
    render(<StatusBadge status={status} type="user" />);
    expect(screen.getByText(status)).toHaveClass(cls);
  });
  it.each([['admin', 'bg-purple-100'], ['organizer', 'bg-blue-100'], ['attendee', 'bg-gray-100']])('role %s %s', (role, cls) => {
    render(<RoleBadge role={role} />);
    expect(screen.getByText(role)).toHaveClass(cls);
  });
  it('skeletons, empty state action, error retry', () => {
    const onRetry = vi.fn();
    render(<><MetricCardSkeleton /><TableRowSkeleton rows={2} /><ActivityItemSkeleton />
      <EmptyState title="No users" description="Try another search" illustration="users"
        actionButton={<button type="button">Clear search</button>} />
      <ErrorBanner error="API down" onRetry={onRetry} /></>);
    expect(screen.getByRole('status', { name: /Loading metrics/ })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: /Loading table/ })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: /Loading activity/ })).toBeInTheDocument();
    expect(screen.getByText('No users')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalled();
  });
  it('metric card trend percent + colour', () => {
    render(<MetricCard title="Total Revenue" value="$45,230" trend="up" trendPercent={12} icon="💰" />);
    expect(screen.getByText('$45,230')).toBeInTheDocument();
    expect(screen.getByLabelText(/trend up 12%/)).toHaveClass('text-emerald-600');
  });
  it('navigation tiles core six + click', () => {
    const onTileClick = vi.fn();
    render(<MemoryRouter><NavigationTiles onTileClick={onTileClick} /></MemoryRouter>);
    for (const name of [/User Management/, /Event Moderation/, /Payment Reconciliation/, /Dispute Resolution/, /System Configuration/, /Reports/])
      expect(screen.getByRole('link', { name })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: /User Management/ }));
    expect(onTileClick).toHaveBeenCalledWith('users');
  });
  it('activity feed aliases, error, refresh, collapse', () => {
    const onRefresh = vi.fn();
    render(<ActivityFeed activities={[{ id: 1, action: 'user_suspended', targetType: 'user', performedByName: 'Ada', createdAt: '2026-12-01T00:00:00Z' }]}
      error="stale" onRefresh={onRefresh} filter="" onFilterChange={() => {}} onClearFilter={() => {}} />);
    expect(screen.getByText(/user suspended/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('stale');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(screen.getByRole('button', { name: 'Expand' })).toBeInTheDocument();
  });
  it('alerts severity filter', () => {
    const onSeverityChange = vi.fn();
    render(<MemoryRouter><AlertsSection onSeverityChange={onSeverityChange} alerts={[
      { id: 1, severity: 'critical', title: 'Payments failing', description: 'x' },
      { id: 2, severity: 'info', title: 'Deploy done', description: 'y' },
    ]} /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/Filter by severity/), { target: { value: 'critical' } });
    expect(onSeverityChange).toHaveBeenCalledWith('critical');
    expect(screen.getByText(/Payments failing/)).toBeInTheDocument();
    expect(screen.queryByText(/Deploy done/)).not.toBeInTheDocument();
  });
  it('quick stats health only when supplied', () => {
    const data = { period: '30d', activeEvents: 3, pendingApprovals: 2, flaggedTransactions: 1, failedPayouts: 4 };
    const { rerender } = render(<MemoryRouter><QuickStatsSection data={data} /></MemoryRouter>);
    expect(screen.queryByText('Uptime')).not.toBeInTheDocument();
    rerender(<MemoryRouter><QuickStatsSection data={data} stats={{ uptime: 99.9, apiResponseTime: 120, dbQueryTime: 8 }} /></MemoryRouter>);
    expect(screen.getByText('99.9%')).toBeInTheDocument();
    expect(screen.getByText('120 ms')).toBeInTheDocument();
  });
  it('admin table sort/filter/expand/paginate/bulk', () => {
    const onBulkAction = vi.fn(); const onPageChange = vi.fn();
    const columns = [{ key: 'name', label: 'Name' }, { key: 'amount', label: 'Amount' }];
    const data = [
      { id: 1, name: 'Bravo', amount: 50, status: 'active', email: 'b@x.test' },
      { id: 2, name: 'Alpha', amount: 900, status: 'suspended', email: 'a@x.test' },
    ];
    render(<AdminTable columns={columns} data={data} type="user"
      bulkActions={[{ id: 'suspend', label: 'Suspend', destructive: true }]} onBulkAction={onBulkAction}
      pagination={{ page: 1, totalPages: 3, onPageChange }} />);
    fireEvent.click(screen.getByRole('button', { name: /Sort by Amount/ }));
    expect(screen.getAllByText(/Alpha|Bravo/).map((e) => e.textContent)).toEqual(['Bravo', 'Alpha']);
    fireEvent.change(screen.getByLabelText(/Filter table/), { target: { value: 'alpha' } });
    expect(screen.queryByText('Bravo')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Filter table/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Expand row 2/ }));
    expect(screen.getByText('a@x.test')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Select row 1/));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Suspend' }));
    expect(onBulkAction).toHaveBeenCalledWith('suspend', [1]);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });
  it('bulk bar hidden at zero', () => {
    const { container } = render(<BulkActionBar selectedCount={0} actions={['Suspend']} onAction={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

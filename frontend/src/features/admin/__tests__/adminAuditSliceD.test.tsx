import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../hooks/useUserManagement', () => ({
  useUserManagement: () => ({
    loading: false, isRefetching: false, error: null, errorStatus: null,
    users: [], selectedUser: null, total: 0,
    pagination: { total: 0, perPage: 20, currentPage: 1, lastPage: 1 },
    setSelectedUser: vi.fn(), auditLogs: [], suspendUser: vi.fn(),
    unsuspendUser: vi.fn(), actionError: null, refetch: vi.fn(),
  }),
}));

// @ts-ignore JSX components
import { PaymentTable } from '../components/payments/PaymentTable';
// @ts-ignore JSX components
import { PaginationControls } from '../components/common/PaginationControls';
// @ts-ignore JSX components
import { AdminHeader } from '../components/common/AdminHeader';
// @ts-ignore JSX components
import { UserDetailsPanel } from '../components/users/UserDetailsPanel';
// @ts-ignore JSX components
import { EventTable } from '../components/events/EventTable';
// @ts-ignore JSX page
import AdminUserManagementPage from '../pages/AdminUserManagementPage';

const payment = {
  id: 'p1', amount: '5000.00', currency: 'NGN', gateway: 'paystack',
  status: 'success', gatewayReference: 'REF-1',
  timestamp: new Date().toISOString(),
  // Legacy gateway row: no buyerEmail/paymentMethod, only fallbacks.
  buyerEmail: null, customerEmail: 'amina@example.com',
  paymentMethod: null, paymentChannel: 'bank_transfer',
};

describe('admin audit slice D', () => {
  it('payments: buyer/method fallbacks render instead of dashes, actions sticky', () => {
    render(<PaymentTable loading={false} payments={[payment]} onRowClick={vi.fn()} />);
    expect(screen.queryByText('—')).not.toBeInTheDocument();
    expect(screen.getByText('Bank transfer')).toBeInTheDocument();
    const view = screen.getByRole('button', { name: /View order/ });
    expect(view.closest('td')?.className).toContain('sticky');
    expect(view.closest('td')?.className).toContain('right-0');
  });

  it('payments: Amount sort starts ascending, then toggles descending', () => {
    const onSort = vi.fn();
    const { rerender } = render(
      <PaymentTable loading={false} payments={[payment]} onRowClick={vi.fn()} onSort={onSort} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Amount' }));
    expect(onSort).toHaveBeenLastCalledWith('amount', 'asc');
    rerender(
      <PaymentTable loading={false} payments={[payment]} onRowClick={vi.fn()}
        onSort={onSort} sortBy="amount" sortOrder="asc" />,
    );
    expect(screen.getByRole('button', { name: 'Sort by Amount' }).textContent).toContain('↑');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Amount' }));
    expect(onSort).toHaveBeenLastCalledWith('amount', 'desc');
  });

  it('pagination: current page is not white-on-white', () => {
    render(<PaginationControls page={1} lastPage={3} perPage={20} total={55}
      onPageChange={vi.fn()} onPerPageChange={vi.fn()} />);
    const current = screen.getByRole('button', { name: 'Page 1' });
    expect(current.className).toContain('bg-gray-900');
    expect(current.className).toContain('text-white');
    expect(current.className).not.toContain('bg-white');
    expect(current.className).not.toContain('text-gray-900');
    expect(current.getAttribute('aria-current')).toBe('page');
  });

  it('header: global date range can be hidden where the page has its own', () => {
    const { rerender } = render(
      <MemoryRouter><AdminHeader user={{ name: 'Admin' }} sectionLabel="Audit Logs" showDateRange={false} /></MemoryRouter>,
    );
    expect(screen.queryByLabelText('Start date')).not.toBeInTheDocument();
    rerender(
      <MemoryRouter><AdminHeader user={{ name: 'Admin' }} sectionLabel="Dashboard" /></MemoryRouter>,
    );
    expect(screen.getByLabelText('Start date')).toBeInTheDocument();
  });

  it('user details: verified timestamp counts even if boolean is false', () => {
    render(<UserDetailsPanel loading={false} auditLogs={[]} actionError={null}
      onSuspend={vi.fn()} onUnsuspend={vi.fn()}
      user={{ id: 'u1', name: 'Amina', email: 'amina@example.com', role: 'attendee',
        status: 'active', emailVerified: false, emailVerifiedAt: '2026-12-01T00:00:00Z',
        twoFactorEnabled: false }} />);
    expect(screen.getByText(/Email verified: yes/)).toBeInTheDocument();
  });

  it('events: actions column sticky so Moderation Notes cannot hide it', () => {
    render(<EventTable loading={false} onRowClick={vi.fn()} events={[{
      id: 1, title: 'Gig', organizerName: 'Org', status: 'published',
      ticketsSold: 3, attendeeCount: 3, revenue: 'NGN 1,500.00',
      startDatetime: new Date().toISOString(),
    }]} />);
    const view = screen.getByRole('button', { name: 'View Event' });
    expect(view.closest('td')?.className).toContain('sticky');
  });

  it('create administrator: disabled while empty/invalid, password fields masked', () => {
    render(<MemoryRouter><AdminUserManagementPage /></MemoryRouter>);
    const submit = screen.getByRole('button', { name: 'Create administrator' });
    expect(submit).toBeDisabled();
    expect(screen.getByLabelText('Initial password')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Confirm initial password')).toHaveAttribute('type', 'password');
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'New Admin' } });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'new@example.com' } });
    fireEvent.change(screen.getByLabelText('Initial password'), { target: { value: 'long-enough-1' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Confirm initial password'), { target: { value: 'long-enough-1' } });
    expect(submit).not.toBeDisabled();
  });
});

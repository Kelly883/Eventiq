import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: 'org-1', name: 'Ada Organizer', email: 'ada@example.com', roles: [{ name: 'organizer' }] },
    loading: false,
    logout: vi.fn(async () => {}),
    checkAdminAccess: () => false,
  }),
}));
vi.mock('../../notifications/components/NotificationBell', () => ({ default: () => null }));
vi.mock('../../dashboard/components/dashboard/AccountDropdown', () => ({ default: () => null }));
vi.mock('../../checkout/components/CartNavLink', () => ({ default: () => null }));
vi.mock('../../common/components/BrandLogo', () => ({
  default: () => <span>eventIQ</span>,
}));

import { api } from '../../../lib/api';
// @ts-ignore JS modules
import DashboardLayout from '../../dashboard/components/DashboardLayout';
// @ts-ignore
import OrganizerPayoutDashboardPage from '../pages/OrganizerPayoutDashboardPage';
// @ts-ignore
import SummaryCards from '../components/SummaryCards';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

describe('organizer payouts redesign (dashboard family)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/organizer/payouts/summary') {
        return Promise.resolve({
          data: {
            currency: 'NGN',
            total_earned: 0,
            total_pending: 0,
            total_processed: 0,
            verification: { payoutEligible: true, reasons: [] },
          },
        });
      }
      return Promise.resolve({
        data: { data: [], meta: { current_page: 1, last_page: 1, total: 0, per_page: 20 } },
      });
    });
  });

  it('renders inside the dashboard shell with logo, sidebar and hero — no plain tab bar', async () => {
    render(
      <MemoryRouter initialEntries={['/organizer/payouts']}>
        <Routes>
          <Route path="/organizer/payouts" element={<DashboardLayout />}>
            <Route index element={<OrganizerPayoutDashboardPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    // Dashboard shell header carries the brand logo (mobile + desktop).
    expect(screen.getAllByText('eventIQ').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'EventIQ home' }).length).toBeGreaterThan(0);

    // Sidebar marks Payouts active; generic dashboard title is not duplicated.
    const sidebar = screen.getByRole('navigation', { name: 'Dashboard' });
    expect(within(sidebar).getByRole('link', { name: /Payouts/ })).toHaveClass('active');
    expect(screen.queryByRole('heading', { name: 'Dashboard' })).not.toBeInTheDocument();

    // Hero + breadcrumb replace the old plain nav tabs.
    expect(await screen.findByRole('heading', { name: 'My Payouts' })).toBeInTheDocument();
    const breadcrumb = screen.getByRole('navigation', { name: 'Organizer' });
    expect(within(breadcrumb).getByRole('link', { name: 'Organizer Dashboard' }))
      .toHaveAttribute('href', '/dashboard/organizer');
    expect(within(breadcrumb).getByRole('link', { name: 'Payouts' }))
      .toHaveAttribute('aria-current', 'page');
    expect(within(breadcrumb).queryByRole('link', { name: 'My Events' })).not.toBeInTheDocument();
    expect(screen.getByText('Ready to receive payouts')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Payout history' })).toBeInTheDocument();
    expect(await screen.findByText('No payouts yet')).toBeInTheDocument();
  });

  it('summary cards are compact two-column on mobile and honest at zero', () => {
    const { container } = render(
      <SummaryCards
        variant="organizer"
        summary={{
          currency: 'NGN',
          total_earned: 0,
          total_pending: 0,
          total_processed: 0,
          last_payout_date: null,
          next_payout: 0,
          next_payout_date: null,
          byCurrency: {},
        }}
      />,
    );
    const grid = screen.getByLabelText('Payout summary');
    expect(grid).toHaveClass('grid-cols-2');
    expect(grid).toHaveClass('lg:grid-cols-5');
    expect(screen.getAllByText('None yet')).toHaveLength(2);
    expect(screen.getByText('Ticket sales for your events')).toBeInTheDocument();
    // Fifth card spans the mobile row instead of leaving a giant gap.
    expect(container.querySelector('.col-span-2')).not.toBeNull();
  });
});

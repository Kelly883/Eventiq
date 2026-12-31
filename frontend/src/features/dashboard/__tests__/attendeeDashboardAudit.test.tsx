import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args), patch: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: {
      name: 'Kelechi Admin',
      email: 'k@example.com',
      roles: [{ name: 'attendee' }, { name: 'organizer' }, { name: 'admin' }],
    },
    logout: vi.fn(),
  }),
}));
vi.mock('../../notifications/notificationsApi', () => ({
  fetchUnreadCount: () => Promise.resolve(0),
  NOTIFICATIONS_CHANGED_EVENT: 'notifications-changed',
}));

// @ts-expect-error plain JSX component without types
import AttendeeBottomNav from '../components/AttendeeBottomNav';
// @ts-expect-error plain JSX component without types
import AttendeeLayout from '../components/AttendeeLayout';
// @ts-expect-error plain JSX component without types
import AccountDropdown from '../components/dashboard/AccountDropdown';
// @ts-expect-error plain JSX component without types
import UpcomingEvents from '../components/dashboard/UpcomingEvents';
import RecommendationsCarousel from '../components/RecommendationsCarousel';
import NotificationBell from '../../notifications/components/NotificationBell';
import UserDashboardPage from '../pages/UserDashboardPage';

describe('attendee dashboard audit', () => {
  beforeEach(() => apiGet.mockReset());

  it('bottom nav: only Calendar is active on /events/calendar', () => {
    render(
      <MemoryRouter initialEntries={['/events/calendar']}>
        <AttendeeBottomNav />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /calendar/i })).toHaveClass('active');
    expect(screen.getByRole('link', { name: /browse/i })).not.toHaveClass('active');
  });

  it('desktop nav fits trimmed role links without horizontal scrolling', () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AttendeeLayout><p>content</p></AttendeeLayout>
      </MemoryRouter>,
    );
    const nav = screen.getByRole('navigation', { name: /dashboard/i });
    expect(nav.className).not.toMatch(/overflow-x-auto/);
    expect(screen.getByRole('link', { name: 'Admin' })).toBeInTheDocument();
  });

  it('account button has an accessible name and Escape closes the menu', () => {
    render(
      <MemoryRouter>
        <AccountDropdown />
      </MemoryRouter>,
    );
    const button = screen.getByRole('button', { name: /account menu/i });
    fireEvent.click(button);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('notification bell is a 44px target', () => {
    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /notifications/i }).className).toMatch(/min-h-\[44px\]/);
  });

  it('recommendations have no dead scroll buttons and distinct link names', () => {
    render(
      <MemoryRouter>
        <RecommendationsCarousel events={[
          { id: 1, title: 'Alpha Show', startDatetime: '2027-01-01T10:00:00Z' },
          { id: 2, title: 'Beta Show', startDatetime: '2027-01-02T10:00:00Z' },
        ]} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: /scroll recommendations/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view event: alpha show/i })).toHaveAttribute('href', '/events/alpha-show-1');
    expect(screen.getByRole('link', { name: /view event: beta show/i })).toHaveAttribute('href', '/events/beta-show-2');
  });

  it('upcoming event links have distinct accessible names', () => {
    render(
      <MemoryRouter>
        <UpcomingEvents events={[
          { id: 11, title: 'Lagos Live', start_datetime: '2027-01-15T19:00:00Z', location: 'Eko Hall' },
          { id: 12, title: 'Abuja Tech Fest', start_datetime: '2027-02-01T10:00:00Z', location: 'ICC' },
        ]} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /view details: lagos live/i })).toHaveAttribute('href', '/events/lagos-live-11');
    expect(screen.getByRole('link', { name: /view details: abuja tech fest/i })).toHaveAttribute('href', '/events/abuja-tech-fest-12');
  });

  it('live badge is Paused when auto-refresh is off, and multi-currency spend is not summed', async () => {
    apiGet.mockImplementation((url: string) => Promise.resolve(
      url?.endsWith('/dashboard-preferences')
        ? { data: { data: { showRecommendations: true, showActivityFeed: true, autoRefreshEnabled: false } } }
        : {
            data: {
              data: {
                totalTickets: 2, upcomingTickets: 1, upcomingEventsCount: 1,
                totalSpent: 15000, currency: 'NGN',
                totalSpentByCurrency: [
                  { currency: 'NGN', total: 15000 },
                  { currency: 'USD', total: 40 },
                ],
                upcoming_events: [], recentActivity: [], recommendations: [],
              },
            },
          },
    ));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <UserDashboardPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Paused')).toBeInTheDocument();
    expect(screen.queryByText('Live')).not.toBeInTheDocument();
    await waitFor(() => expect(document.querySelectorAll('.stat-value').length).toBe(4));
    const statValues = Array.from(document.querySelectorAll('.stat-value')).map((el) => el.textContent);
    expect(statValues[3]).toMatch(/15,000/);
    expect(statValues[3]).toMatch(/40/);
    expect(statValues[3]).not.toMatch(/15,040/);
  });
});

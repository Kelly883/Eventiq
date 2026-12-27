import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const apiGet = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args), patch: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: {
      name: 'Ada Attendee',
      email: 'ada@example.com',
      roles: [{ name: 'attendee' }, { name: 'admin' }],
    },
    logout: vi.fn(),
  }),
}));
vi.mock('../../notifications/notificationsApi', () => ({
  fetchUnreadCount: () => Promise.resolve(0),
  NOTIFICATIONS_CHANGED_EVENT: 'notifications-changed',
}));

// @ts-expect-error plain JSX component without types
import AccountDropdown from '../components/dashboard/AccountDropdown';
// @ts-expect-error plain JSX component without types
import UpcomingEvents from '../components/dashboard/UpcomingEvents';
import UserDashboardPage, { normalizeOverview } from '../pages/UserDashboardPage';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

const mockOverview = (overview: Record<string, unknown>) => {
  apiGet.mockImplementation((url: string) => Promise.resolve(
    url?.endsWith('/dashboard-preferences')
      ? { data: { data: { showRecommendations: true, showActivityFeed: true, autoRefreshEnabled: false } } }
      : { data: { data: overview } },
  ));
};

const renderPage = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><UserDashboardPage /></MemoryRouter>
  </QueryClientProvider>,
);

describe('attendee dashboard flagged fixes', () => {
  beforeEach(() => apiGet.mockReset());

  it('normalizeOverview: happening-now event sorts first and is flagged', () => {
    const normalized = normalizeOverview({
      data: {
        upcoming_events: [
          { id: 2, title: 'Future Show', starts_at: hoursFromNow(72), ends_at: hoursFromNow(75), ticket_count: 1 },
          { id: 1, title: 'Live Now Show', starts_at: hoursFromNow(-2), ends_at: hoursFromNow(2), ticket_count: 2 },
          { id: 3, title: 'Later Show', starts_at: hoursFromNow(24), ends_at: hoursFromNow(27), ticket_count: 1 },
        ],
      },
    });
    expect(normalized.upcomingEvents.map((e) => e.id)).toEqual([1, 3, 2]);
    expect(normalized.upcomingEvents[0].isHappeningNow).toBe(true);
    expect(normalized.upcomingEvents[1].isHappeningNow).toBe(false);
  });

  it('upcoming list labels the ongoing event "Happening now"', () => {
    render(
      <MemoryRouter>
        <UpcomingEvents events={[
          { id: 1, title: 'Live Now Show', start_datetime: hoursFromNow(-2), end_datetime: hoursFromNow(2), isHappeningNow: true, location: 'Eko Hall' },
          { id: 2, title: 'Future Show', start_datetime: hoursFromNow(72), end_datetime: hoursFromNow(75), isHappeningNow: false, location: 'ICC' },
        ]} />
      </MemoryRouter>,
    );
    expect(screen.getAllByText('Happening now')).toHaveLength(1);
    expect(screen.getByRole('link', { name: /view details: live now show/i })).toBeInTheDocument();
  });

  it('next-event card says Happening now, and hero CTAs are not duplicated in the welcome banner', async () => {
    mockOverview({
      totalTickets: 2, upcomingTickets: 2, upcomingEventsCount: 2,
      totalSpent: 15000, currency: 'NGN',
      upcoming_events: [
        { id: 2, title: 'Future Show', starts_at: hoursFromNow(72), ends_at: hoursFromNow(75), ticket_count: 1, venue_name: 'ICC' },
        { id: 1, title: 'Live Now Show', starts_at: hoursFromNow(-2), ends_at: hoursFromNow(2), is_happening_now: true, ticket_count: 1, venue_name: 'Eko Hall' },
      ],
      recentActivity: [], recommendations: [],
    });
    renderPage();
    expect(await screen.findByText(/Welcome back, Ada/)).toBeInTheDocument();
    // Ongoing event is the next-event card, labelled honestly.
    const hero = screen.getByTestId('dashboard-hero');
    expect(within(hero).getByText('Live Now Show')).toBeInTheDocument();
    expect(within(hero).getAllByText('Happening now').length).toBeGreaterThan(0);
    // One clear CTA set: header hero actions only; welcome banner
    // carries no Browse/My Tickets links of its own.
    expect(screen.getByTestId('dashboard-hero-actions').querySelectorAll('a')).toHaveLength(2);
    expect(screen.queryByRole('link', { name: /explore events/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /maybe later/i })).not.toBeInTheDocument();
    const banner = document.querySelector('.welcome-banner');
    expect(banner?.querySelectorAll('a')).toHaveLength(0);
  });

  it('getting started: no fabricated completion, every step is an actionable link', async () => {
    mockOverview({
      totalTickets: 0, upcomingTickets: 0, upcomingEventsCount: 0,
      totalSpent: 0, currency: 'NGN',
      upcoming_events: [], recentActivity: [], recommendations: [],
    });
    renderPage();
    expect(await screen.findByText('Getting Started')).toBeInTheDocument();
    expect(screen.getByText('0 of 3 completed')).toBeInTheDocument();
    const steps = screen.getByTestId('getting-started-steps');
    expect(steps.querySelectorAll('.onboarding-step.completed')).toHaveLength(0);
    expect(within(steps).getByRole('link', { name: /browse events/i })).toHaveAttribute('href', '/events');
    expect(within(steps).getByRole('link', { name: /view your tickets/i })).toHaveAttribute('href', '/my-tickets');
  });

  it('account menu icons match their items (bell, heart, shield, gear)', () => {
    render(
      <MemoryRouter>
        <AccountDropdown />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /account menu/i }));
    const iconOf = (name: RegExp) => screen
      .getByRole('menuitem', { name })
      .querySelector('svg')
      ?.getAttribute('data-icon');
    expect(iconOf(/notifications/i)).toBe('bell');
    expect(iconOf(/favorites/i)).toBe('heart');
    expect(iconOf(/^admin$/i)).toBe('shield');
    expect(iconOf(/^settings$/i)).toBe('settings');
    expect(iconOf(/my tickets/i)).toBe('ticket');
    expect(iconOf(/my profile/i)).toBe('user');
  });

  it('bottom-nav active state is indigo, not coral (scoped, no global token flip)', () => {
    const css = src('src/features/dashboard/dashboard.css');
    const navBlock = css.slice(css.indexOf('.attendee-bottom-nav'));
    expect(navBlock).not.toMatch(/(?:color|background):\s*var\(--color-primary/);
    expect(navBlock).toMatch(/#4f46e5|#4338ca/i);
    // Scope guard: the global coral token itself is untouched.
    expect(css).toMatch(/--color-primary:\s*#FF6B6B/);
    const nav = src('src/features/dashboard/components/AttendeeBottomNav.jsx');
    expect(nav).not.toMatch(/FF6B6B/);
  });
});

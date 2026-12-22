import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
vi.mock('../../../../lib/api', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args), patch: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { name: 'Ada Attendee', email: 'ada@example.com', roles: [{ name: 'attendee' }] },
    logout: vi.fn(),
  }),
}));

import UserDashboardPage from '../UserDashboardPage';

const OVERVIEW = {
  data: {
    totalTickets: 4, upcomingTickets: 2, pastTickets: 2, checkedIn: 1,
    upcomingEventsCount: 2, pastEventsCount: 3, totalSpent: 25000, currency: 'NGN',
    recommendations: [{ id: 31, title: 'Recommended Show', start_datetime: '2027-03-01T10:00:00Z', venue_name: 'Arena', image: 'https://example.com/rec.jpg' }],
    upcoming_events: [
      { id: 11, title: 'Lagos Live', start_datetime: '2027-01-15T19:00:00Z', venue_name: 'Eko Hall', ticket_count: 2, image: 'https://example.com/lagos.jpg' },
      { id: 12, title: 'Abuja Tech Fest', start_datetime: '2027-02-01T10:00:00Z', venue_name: 'ICC' },
    ],
    recentActivity: [{ id: 5, event_name: 'Lagos Live', ticket_id: 'TKT-5', status: 'confirmed', purchased_at: '2026-12-01T00:00:00Z' }],
  },
};

const renderPage = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><UserDashboardPage /></MemoryRouter>
  </QueryClientProvider>,
);

describe('user dashboard UI/UX upgrade', () => {
  beforeEach(() => apiGet.mockReset());

  it('welcome hero for ticket holders beside next-event card with image; merged account action; new stats', async () => {
    apiGet.mockResolvedValue({ data: OVERVIEW });
    renderPage();
    expect(await screen.findByText(/Welcome back, Ada/)).toBeInTheDocument();
    const hero = screen.getByTestId('dashboard-hero');
    expect(hero.className).toMatch(/lg:grid-cols-2/);
    expect(hero.querySelector('img[src="https://example.com/lagos.jpg"]')).not.toBeNull();
    expect(screen.getByText('Next upcoming event')).toBeInTheDocument();
    // stats: Total / Upcoming Tickets / Upcoming Events / Total Spent, 2-col mobile
    const values = Array.from(document.querySelectorAll('.stat-value')).map((el) => el.textContent);
    expect(values.slice(0, 3)).toEqual(['4', '2', '2']);
    expect(values[3]).toMatch(/25,000/);
    expect(screen.getByText('Upcoming Tickets')).toBeInTheDocument();
    expect(screen.queryByText('Past Events')).not.toBeInTheDocument();
    const statsGrid = document.querySelector('.stat-value')?.closest('div.grid');
    expect(statsGrid?.className).toMatch(/grid-cols-2/);
    // duplicate Account / Account Settings merged into one
    expect(screen.getAllByRole('link', { name: /^Account/ })).toHaveLength(1);
    // upcoming + activity side by side on desktop
    const split = screen.getByTestId('dashboard-split');
    expect(split.className).toMatch(/lg:grid-cols-2/);
    expect(split).toHaveTextContent('Upcoming Events');
    expect(split).toHaveTextContent('Recent Purchases');
    // recommendations are image cards
    expect(document.querySelector('img[src="https://example.com/rec.jpg"]')).not.toBeNull();
  });
});

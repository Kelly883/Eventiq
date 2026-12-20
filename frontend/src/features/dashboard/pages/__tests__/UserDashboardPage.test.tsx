import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
vi.mock('../../../../lib/api', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args) },
  showToast: vi.fn(),
}));

vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { name: 'Ada Attendee', email: 'ada@example.com', roles: [{ name: 'attendee' }] },
    logout: vi.fn(),
  }),
}));

import UserDashboardPage from '../UserDashboardPage';

const renderPage = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <UserDashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

const OVERVIEW = {
  data: {
    totalTickets: 4,
    upcomingTickets: 2,
    pastTickets: 2,
    checkedIn: 1,
    upcomingEventsCount: 2,
    pastEventsCount: 3,
    totalSpent: 25000,
    currency: 'NGN',
    recommendations: [{ id: 31, title: 'Recommended Show', start_datetime: '2027-03-01T10:00:00Z', venue_name: 'Arena' }],
    upcoming_events: [
      {
        id: 11,
        title: 'Lagos Live',
        start_datetime: '2027-01-15T19:00:00Z',
        venue_name: 'Eko Hall',
      },
      {
        id: 12,
        title: 'Abuja Tech Fest',
        start_datetime: '2027-02-01T10:00:00Z',
        venue_name: 'ICC',
      },
    ],
    recentActivity: [
      {
        id: 5,
        event_name: 'Lagos Live',
        ticket_id: 'TKT-5',
        status: 'confirmed',
        purchased_at: '2026-12-01T00:00:00Z',
      },
    ],
  },
};

describe('UserDashboardPage (attendee)', () => {
  beforeEach(() => apiGet.mockReset());

  it('wires the overview API: counts, real upcoming events, no organizer actions', async () => {
    apiGet.mockResolvedValue({ data: OVERVIEW });
    renderPage();

    expect((await screen.findAllByText('Lagos Live')).length).toBeGreaterThan(0);
    expect(screen.getByText('Abuja Tech Fest')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/users/me/dashboard-overview');

    // Counts from the API, not hardcoded zeros.
    const statValues = Array.from(document.querySelectorAll('.stat-value')).map(
      (el) => el.textContent,
    );
    expect(statValues.slice(0,3)).toEqual(['4', '2', '3']);
    expect(statValues[3]).toMatch(/25,000/);
    expect(screen.getByText('Recommended Show')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View Event' })).toHaveAttribute('href', '/events/31');

    // Pure attendees never see organizer sales copy or Create Event.
    expect(screen.queryByText(/track sales/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /create/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/create new event/i)).not.toBeInTheDocument();

    // Working actions.
    expect(screen.getAllByRole('link', { name: /browse events/i })[0]).toHaveAttribute(
      'href',
      '/events',
    );
    const viewLinks = screen.getAllByRole('link', { name: 'View Details' });
    expect(viewLinks[0]).toHaveAttribute('href', '/events/11');
    expect(screen.getByRole('link', { name: /view all tickets/i })).toHaveAttribute(
      'href',
      '/my-tickets',
    );
  });

  it('shows an honest empty state when there are no upcoming events', async () => {
    apiGet.mockResolvedValue({
      data: {
        data: {
          totalTickets: 0,
          upcomingTickets: 0,
          pastTickets: 0,
          checkedIn: 0,
          upcoming_events: [],
          recentActivity: [],
        },
      },
    });
    renderPage();
    expect(await screen.findByText('No upcoming events')).toBeInTheDocument();
    expect(screen.getByText('No tickets yet')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows an error state with retry, distinct from empty (failure is not 0 tickets)', async () => {
    apiGet.mockRejectedValueOnce({
      response: { status: 500, data: { message: 'Overview exploded' } },
    });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Overview exploded');
    expect(screen.queryByText('No upcoming events')).not.toBeInTheDocument();

    apiGet.mockResolvedValue({ data: OVERVIEW });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect((await screen.findAllByText('Lagos Live')).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('falls back to nextUpcomingEvent when upcoming_events is absent', async () => {
    apiGet.mockResolvedValue({
      data: {
        data: {
          totalTickets: 1,
          upcomingTickets: 1,
          pastTickets: 0,
          checkedIn: 0,
          nextUpcomingEvent: {
            id: 21,
            title: 'Solo Show',
            start_datetime: '2027-03-01T18:00:00Z',
            venue: 'Arena',
          },
          recentActivity: [],
        },
      },
    });
    renderPage();
    expect(await screen.findByText('Solo Show')).toBeInTheDocument();
  });
});

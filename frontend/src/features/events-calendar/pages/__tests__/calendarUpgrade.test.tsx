import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({ api: { get: vi.fn() } }));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, isAuthenticated: false }),
}));
vi.mock('../../components/calendar/CalendarGrid', () => ({
  default: () => <div data-testid="calendar-grid" />,
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventCalendarPage from '../EventCalendarPage';

const mockedGet = (api as unknown as { get: ReturnType<typeof vi.fn> }).get;
const envelope = (rows: unknown[]) => ({
  data: { success: true, data: { events: { data: rows, current_page: 1, last_page: 1, per_page: 200, total: rows.length } } },
});
const apiEvent = {
  id: 1, organizer_id: 7, title: 'Lagos Jazz Night',
  start_datetime: '2026-12-01T19:00:00', end_datetime: '2026-12-01T23:00:00',
  venue_name: 'Eko', venue_address: 'Lagos', status: 'published', category: 'Music',
  capacity: 200, total_available: 160, total_sold: 40, min_price: 50, max_price: 150,
  popularity: 40, availability_status: 'available',
  organizer: { id: 7, displayName: 'Amaka', avatarUrl: null },
};
const mockApi = (rows: unknown[], categories: unknown[] | null) => {
  mockedGet.mockImplementation((url: string) =>
    url === '/categories'
      ? categories === null
        ? Promise.reject(new Error('down'))
        : Promise.resolve({ data: { data: categories } })
      : Promise.resolve(envelope(rows)),
  );
};

describe('EventCalendarPage upgrade', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

  it('hero shows real stats: events, categories, viewing month; Browse pill, no Create for guest', async () => {
    mockApi([apiEvent], [{ id: 1, name: 'Music', slug: 'music' }, { id: 2, name: 'Food', slug: 'food' }]);
    render(<MemoryRouter initialEntries={['/events/calendar?month=2026-12']}><EventCalendarPage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: /event calendar/i })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Events this period').previousSibling).toHaveTextContent('1'));
    expect(screen.getByText('Categories').previousSibling).toHaveTextContent('2');
    expect(screen.getByText('Viewing').previousSibling).toHaveTextContent(/December 2026/);
    expect(screen.getByRole('link', { name: 'Browse events' })).toHaveAttribute('href', '/events');
    expect(screen.queryByRole('link', { name: /create event/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/no events scheduled/i)).not.toBeInTheDocument();
  });

  it('true-empty: single gradient empty card with Browse all events, categories dash when unavailable', async () => {
    mockApi([], null);
    render(<MemoryRouter initialEntries={['/events/calendar?month=2026-12']}><EventCalendarPage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: /no events scheduled this month/i })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { name: /no events|no matching/i })).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Browse all events' })).toHaveAttribute('href', '/events');
    expect(screen.queryByRole('button', { name: /clear all filters/i })).not.toBeInTheDocument();
    expect(screen.getByText('Categories').previousSibling).toHaveTextContent('—');
    expect(screen.getByTestId('calendar-grid')).toBeInTheDocument();
  });

  it('filtered-empty: No matching events plus Clear filters, not true-empty copy', async () => {
    mockApi([], []);
    render(<MemoryRouter initialEntries={['/events/calendar?month=2026-12&category=Music']}><EventCalendarPage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: /no matching events/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /clear all filters/i })).toBeInTheDocument();
    expect(screen.queryByText(/no events scheduled this month/i)).not.toBeInTheDocument();
  });

  it('no transient empty banner while the first load is pending', async () => {
    mockedGet.mockImplementation((url: string) =>
      url === '/categories' ? Promise.resolve({ data: { data: [] } }) : new Promise(() => {}),
    );
    render(<MemoryRouter initialEntries={['/events/calendar?month=2026-12']}><EventCalendarPage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: /event calendar/i })).toBeInTheDocument();
    expect(screen.queryByText(/no events scheduled|no matching events/i)).not.toBeInTheDocument();
  });
});

import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn() },
}));
const auth = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: auth.user, isAuthenticated: Boolean(auth.user) }),
}));

const gridProps: { current: Record<string, any> | null } = { current: null };
vi.mock('../../components/calendar/CalendarGrid', () => ({
  default: (props: Record<string, any>) => {
    gridProps.current = props;
    return <div data-testid="calendar-grid" />;
  },
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventCalendarPage from '../EventCalendarPage';

const mockedGet = (api as unknown as { get: ReturnType<typeof vi.fn> }).get;

const apiEvent = (id: number, day: string, title: string) => ({
  id,
  organizer_id: 7,
  title,
  start_datetime: `${day}T19:00:00`,
  end_datetime: `${day}T23:00:00`,
  venue_name: 'Eko Convention Centre',
  venue_address: 'Lagos',
  status: 'published',
  category: 'Music',
  capacity: 200,
  total_available: 160,
  total_sold: 40,
  min_price: 50,
  max_price: 150,
  popularity: 40,
  availability_status: 'available',
  organizer: { id: 7, displayName: 'Amaka Okonkwo', avatarUrl: null },
});

const envelope = (rows: unknown[], lastPage = 1) => ({
  data: {
    success: true,
    data: {
      events: { data: rows, current_page: 1, last_page: lastPage, per_page: 200, total: rows.length },
      summary: [],
      filters: {},
    },
  },
});

describe('EventCalendarPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gridProps.current = null;
    auth.user = null;
  });

  it('fetches the real /events/public/calendar endpoint and maps rows for the grid', async () => {
    mockedGet.mockResolvedValue(
      envelope([apiEvent(1, '2026-12-01', 'Lagos Jazz Night')]),
    );
    render(
      <MemoryRouter initialEntries={['/events/calendar?selectedDate=2026-12-01']}>
        <EventCalendarPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(gridProps.current?.events).toHaveLength(1));
    expect(mockedGet).toHaveBeenCalledWith(
      '/events/public/calendar',
      expect.objectContaining({
        params: expect.objectContaining({
          start_date: '2026-11-29',
          end_date: '2027-01-02',
          per_page: 200,
          page: 1,
        }),
      }),
    );
    const [gridEvent] = gridProps.current!.events;
    expect(gridEvent.title).toBe('Lagos Jazz Night');
    expect(gridEvent.start).toBeInstanceOf(Date);
    expect(gridEvent.end).toBeInstanceOf(Date);

    // Day panel shows only the selected day's event, as a real EventCard.
    expect(await screen.findByText(/events on/i)).toBeInTheDocument();
    expect(screen.getByText('Amaka Okonkwo')).toBeInTheDocument();
  });

  it('pages through last_page so a busy month is not truncated at 200', async () => {
    mockedGet
      .mockResolvedValueOnce(envelope([apiEvent(1, '2026-12-01', 'One')], 2))
      .mockResolvedValueOnce(envelope([apiEvent(2, '2026-12-02', 'Two')], 2));
    render(
      <MemoryRouter initialEntries={['/events/calendar?selectedDate=2026-12-01']}>
        <EventCalendarPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(gridProps.current?.events).toHaveLength(2));
    const calendarCalls = mockedGet.mock.calls.filter(([url]) => url === '/events/public/calendar');
    expect(calendarCalls).toHaveLength(2);
    expect(calendarCalls[1][1].params.page).toBe(2);
  });

  it('filters the day panel to the selected date only', async () => {
    mockedGet.mockResolvedValue(
      envelope([
        apiEvent(1, '2026-12-01', 'On The Day'),
        apiEvent(2, '2026-12-05', 'Another Day'),
      ]),
    );
    render(
      <MemoryRouter initialEntries={['/events/calendar?selectedDate=2026-12-01']}>
        <EventCalendarPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('On The Day')).toBeInTheDocument();
    expect(screen.queryByText('Another Day')).not.toBeInTheDocument();
  });

  it('surfaces a fetch failure with a retry instead of a silent empty calendar', async () => {
    mockedGet.mockRejectedValue(new Error('boom'));
    render(
      <MemoryRouter initialEntries={['/events/calendar?selectedDate=2026-12-01']}>
        <EventCalendarPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load events/i);
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    // Error and empty/content never co-render.
    expect(screen.queryByTestId('calendar-grid')).not.toBeInTheDocument();
    expect(screen.queryByText(/no events scheduled/i)).not.toBeInTheDocument();
  });

  it('shows Create to guests (via login with return) and organizers, not to admins', async () => {
    mockedGet.mockResolvedValue(envelope([]));
    const LocationProbe = () => {
      const location = useLocation();
      return (
        <div data-testid="location">
          {location.pathname}
          {JSON.stringify(location.state)}
        </div>
      );
    };
    const tree = (
      <MemoryRouter initialEntries={['/events/calendar']}>
        <Routes>
          <Route path="/events/calendar" element={<EventCalendarPage />} />
          <Route path="/login" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    );

    // Guest: button exists and routes through login, returning to create.
    const guest = render(tree);
    fireEvent.click(await screen.findByRole('button', { name: /create event/i }));
    expect(await screen.findByTestId('location')).toHaveTextContent('/login');
    expect(screen.getByTestId('location')).toHaveTextContent('/organizer/events/create');
    guest.unmount();

    // Admin: no button (the create route is organizer-only).
    auth.user = { id: 1, roles: [{ name: 'admin' }] };
    const admin = render(tree);
    await screen.findByText(/no events scheduled this month/i);
    expect(screen.queryByRole('button', { name: /create event/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /create event/i })).not.toBeInTheDocument();
    admin.unmount();

    // Organizer: direct link to the create page.
    auth.user = { id: 2, roles: [{ name: 'organizer' }] };
    render(tree);
    expect(await screen.findByRole('link', { name: /create event/i })).toHaveAttribute(
      'href',
      '/organizer/events/create',
    );
  });

  it('keeps month/view/selectedDate in the URL and flags invalid params', async () => {
    mockedGet.mockResolvedValue(envelope([apiEvent(1, '2026-12-01', 'Lagos Jazz Night')]));
    const LocationProbe = () => {
      const location = useLocation();
      return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
    };
    render(
      <MemoryRouter
        initialEntries={['/events/calendar?month=2026-12&view=week&selectedDate=2026-12-01']}
      >
        <EventCalendarPage />
        <LocationProbe />
      </MemoryRouter>,
    );
    await waitFor(() => expect(gridProps.current?.events).toHaveLength(1));
    expect(gridProps.current?.view).toBe('week');
    expect(gridProps.current?.date.getMonth()).toBe(11);

    // Grid navigation/view changes write back to the URL.
    act(() => gridProps.current?.onNavigate(new Date(2027, 0, 15)));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('month=2027-01'),
    );
    act(() => gridProps.current?.onViewChange('day'));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('view=day'),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('selectedDate=2026-12-01');
  });

  it('notices an invalid selectedDate instead of silently ignoring it', async () => {
    mockedGet.mockResolvedValue(envelope([]));
    render(
      <MemoryRouter initialEntries={['/events/calendar?selectedDate=2026-13-40']}>
        <EventCalendarPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/not a valid date/i);
    expect(screen.getByRole('button', { name: /clear invalid parameters/i })).toBeInTheDocument();
    expect(screen.queryByText(/events on/i)).not.toBeInTheDocument();
  });
});

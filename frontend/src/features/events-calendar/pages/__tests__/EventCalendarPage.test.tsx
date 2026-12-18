import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn() },
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, isAuthenticated: false }),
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
    expect(mockedGet).toHaveBeenCalledTimes(2);
    expect(mockedGet.mock.calls[1][1].params.page).toBe(2);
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
      <MemoryRouter initialEntries={['/events/calendar']}>
        <EventCalendarPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load events/i);
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });
});

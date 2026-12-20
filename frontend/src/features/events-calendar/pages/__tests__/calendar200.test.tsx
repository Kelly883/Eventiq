import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({ api: { get: vi.fn() } }));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null }),
}));
vi.mock('../../components/calendar/CalendarGrid', () => ({
  default: () => <div data-testid="calendar-grid" />,
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventCalendarPage from '../EventCalendarPage';
import EventCard from '../../components/events/EventCard';

const mockedGet = (api as unknown as { get: ReturnType<typeof vi.fn> }).get;
const row = {
  id: 1, title: 'Gala', start_datetime: '2027-03-15T19:00:00',
  end_datetime: '2027-03-15T23:00:00', venue_name: 'Hall',
  total_available: 10, total_sold: 0, min_price: 100, currency: 'NGN',
  availability_status: 'available',
  organizer: { id: 7, displayName: 'Amaka', avatarUrl: null },
};
const envelope = (rows: unknown[]) => ({
  data: { success: true, data: { events: { data: rows, last_page: 1 } } },
});

describe('step200 calendar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedGet.mockImplementation((url: string) =>
      url === '/categories'
        ? Promise.resolve({ data: { data: [] } })
        : Promise.resolve(envelope([row])));
  });
  afterEach(() => vi.useRealTimers());

  it('selectedDate outside ?month= syncs visible month so day events load', async () => {
    render(
      <MemoryRouter initialEntries={['/events/calendar?month=2027-01&selectedDate=2027-03-15']}>
        <EventCalendarPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      const ranges = mockedGet.mock.calls
        .filter(([u]) => u === '/events/public/calendar')
        .map(([, cfg]) => cfg.params);
      expect(ranges.some((r) =>
        r.start_date <= '2027-03-15' && r.end_date >= '2027-03-15')).toBe(true);
    });
    expect(await screen.findByText('Gala')).toBeInTheDocument();
  });

  it('silently refreshes every 30s, keeping events on failure', async () => {
    vi.useFakeTimers();
    render(
      <MemoryRouter initialEntries={['/events/calendar?month=2027-03&selectedDate=2027-03-15']}>
        <EventCalendarPage />
      </MemoryRouter>,
    );
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const calls = () => mockedGet.mock.calls
      .filter(([u]) => u === '/events/public/calendar').length;
    const before = calls();
    mockedGet.mockRejectedValue(new Error('down'));
    await act(async () => { vi.advanceTimersByTime(30000); await Promise.resolve(); });
    expect(calls()).toBe(before + 1);
    expect(screen.getByText('Gala')).toBeInTheDocument();
    expect(screen.queryByText(/could not load events/i)).not.toBeInTheDocument();
  });

  it('event card applies organizer branding accent when present', () => {
    const { container } = render(
      <EventCard
        event={{
          ...row,
          organizer: {
            ...row.organizer,
            brandingColors: { primaryColor: '#123456', accentColor: '#abcdef' },
          },
        } as never}
        onClick={() => {}}
      />,
    );
    const article = container.querySelector('article');
    expect(article?.style.borderTopColor).toBe('rgb(18, 52, 86)');
  });
});

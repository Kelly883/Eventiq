import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({ api: { get: vi.fn() } }));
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
import appSource from '../../../../App.jsx?raw';

const mockedGet = (api as unknown as { get: ReturnType<typeof vi.fn> }).get;
const envelope = (rows: unknown[] = []) => ({
  data: { success: true, data: { events: { data: rows, last_page: 1 }, summary: [], filters: {} } },
});
const Probe = () => {
  const l = useLocation();
  return <div data-testid="loc">{`${l.pathname}${l.search} ${JSON.stringify(l.state)}`}</div>;
};

describe('PRD 256 calendar wiring', () => {
  beforeEach(() => { vi.clearAllMocks(); gridProps.current = null; mockedGet.mockResolvedValue(envelope()); });

  it('deep link ?category=&priceMin=&priceMax= applies filters to the API query', async () => {
    render(
      <MemoryRouter initialEntries={['/events/calendar?category=concerts&priceMin=50&priceMax=200']}>
        <EventCalendarPage />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(mockedGet).toHaveBeenCalledWith('/events/public/calendar',
        expect.objectContaining({ params: expect.objectContaining({ category: 'concerts', min_price: 50, max_price: 200 }) })),
    );
  });

  it('invalid price range is noticed, not sent to the API, and clearable', async () => {
    render(
      <MemoryRouter initialEntries={['/events/calendar?priceMin=500&priceMax=10']}>
        <EventCalendarPage /><Probe />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/price range is not valid/i);
    const call = mockedGet.mock.calls.find(([u]) => u === '/events/public/calendar');
    expect(call![1].params).not.toHaveProperty('min_price');
    fireEvent.click(screen.getByRole('button', { name: /clear invalid parameters/i }));
    await waitFor(() => expect(screen.getByTestId('loc')).not.toHaveTextContent('priceMin'));
  });

  it('selecting an event carries the filtered calendar URL for Back to Calendar', async () => {
    render(
      <MemoryRouter initialEntries={['/events/calendar?category=concerts&selectedDate=2026-12-01']}>
        <Routes>
          <Route path="/events/calendar" element={<EventCalendarPage />} />
          <Route path="/events/:eventId" element={<Probe />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(gridProps.current).not.toBeNull());
    act(() => gridProps.current?.onSelectEvent({ id: 9 }));
    expect(await screen.findByTestId('loc')).toHaveTextContent('/events/event-9');
    expect(screen.getByTestId('loc')).toHaveTextContent('/events/calendar?category=concerts&selectedDate=2026-12-01');
  });

  it('Clear Filters drops category and price aliases and re-queries', async () => {
    render(
      <MemoryRouter initialEntries={['/events/calendar?category=concerts&priceMin=50']}>
        <EventCalendarPage /><Probe />
      </MemoryRouter>,
    );
    await waitFor(() => expect(mockedGet.mock.calls.some(([u]) => u === '/events/public/calendar')).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: /clear filters/i }));
    await waitFor(() => expect(screen.getByTestId('loc')).not.toHaveTextContent('category='));
    expect(screen.getByTestId('loc')).not.toHaveTextContent('priceMin');
    await waitFor(() => {
      const calls = mockedGet.mock.calls.filter(([u]) => u === '/events/public/calendar');
      expect(calls[calls.length - 1][1].params).not.toHaveProperty('category');
    });
  });

  it('day deep-link route redirects into the calendar day panel', () => {
    expect(appSource).toContain('path="/events/calendar/day/:date"');
    expect(appSource).toContain("params.set('selectedDate', date)");
  });
});

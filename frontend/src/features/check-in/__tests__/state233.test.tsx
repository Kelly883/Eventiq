import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const apiGet = vi.fn();
vi.mock('../../../lib/api', () => ({ api: { get: (...a: unknown[]) => apiGet(...a) } }));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { name: 'Door Dana', roles: [{ name: 'venue_staff' }] }, logout: vi.fn() }),
}));
vi.mock('../../analytics/components/EventSelector', () => ({ default: () => <div>event selector</div> }));
vi.mock('../components', () => ({
  CheckInNavigation: () => <nav>nav</nav>,
  VenueDeskHeader: () => <header>desk</header>,
  EventContextBanner: () => <div>banner</div>,
}));
vi.mock('../hooks/useVenueEvent', () => ({
  useVenueEvent: () => ({ notFound: false, loading: false, event: { id: 7, title: 'Lagos Live' } }),
}));
vi.mock('../../offline/services/offlineTicketStore', () => ({
  offlineTicketStore: { getTicketByCode: vi.fn(), getTicketsByEventId: vi.fn(), getTickets: vi.fn() },
}));

// @ts-ignore JS pages
import CheckInStatsPage from '../pages/CheckInStatsPage';
// @ts-ignore JS pages
import CheckInSearchPage from '../pages/CheckInSearchPage';

const renderAt = (path: string, route: string, ui: React.ReactElement) =>
  render(<MemoryRouter initialEntries={[path]}><Routes><Route path={route} element={ui} /></Routes></MemoryRouter>);

describe('PRD 233 check-in state', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
  afterEach(() => { vi.useRealTimers(); });

  it('stats auto-refreshes every 5s silently and shows void count', async () => {
    const intervalSpy = vi.spyOn(window, 'setInterval');
    apiGet.mockResolvedValue({ data: { data: { total: 10, checked_in: 4, totalRemaining: 6, totalVoid: 1, rate: 40 } } });
    renderAt('/check-in/stats?eventId=7', '/check-in/stats', <CheckInStatsPage />);
    expect(await screen.findByText('Void')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
    const calls = () => apiGet.mock.calls.filter(([u]: any[]) => u === '/venue/check-ins/stats').length;
    expect(calls()).toBe(1);
    const poll = intervalSpy.mock.calls.find(([, ms]: any[]) => ms === 5000)?.[0] as () => void;
    expect(poll).toBeTypeOf('function');
    await act(async () => { poll(); });
    await waitFor(() => expect(calls()).toBe(2));
    // Silent poll: stats stay on screen, no skeleton swap.
    expect(screen.getByText('Checked In')).toBeInTheDocument();
  });

  it('search debounces 300ms, stores recent searches (max 10, persisted)', async () => {
    apiGet.mockResolvedValue({ data: { results: [{ id: 1, attendeeName: 'Amina Yusuf', qrCodeData: 'TCK-1' }] } });
    renderAt('/check-in/search?eventId=7', '/check-in/search', <CheckInSearchPage />);
    const input = screen.getByPlaceholderText(/Enter ticket code/i);
    fireEvent.change(input, { target: { value: 'am' } });
    fireEvent.change(input, { target: { value: 'amina' } });
    expect(apiGet).not.toHaveBeenCalled();
    expect(await screen.findByText('Amina Yusuf')).toBeInTheDocument();
    const searchCalls = apiGet.mock.calls.filter(([u]: any[]) => u === '/venue/check-ins/search');
    expect(searchCalls).toHaveLength(1);
    expect(searchCalls[0][1]).toEqual({ params: { q: 'amina', event_id: '7' } });
    expect(await screen.findByRole('button', { name: 'amina' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('eventiq-checkin-recent-searches') || '[]')).toEqual(['amina']);
  });
});

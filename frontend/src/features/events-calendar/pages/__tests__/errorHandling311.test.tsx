import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({ api: { get: vi.fn() } }));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, isAuthenticated: false }),
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/toast', () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn() } }));

const gridProps: { current: Record<string, any> | null } = { current: null };
vi.mock('../../components/calendar/CalendarGrid', () => ({
  default: (props: Record<string, any>) => {
    gridProps.current = props;
    return <div data-testid="calendar-grid" />;
  },
}));
vi.mock('../../../events/components/FilterSidebar', () => ({
  default: ({ onChange, currentFilters }: any) => (
    <div>
      <span data-testid="active-category">{currentFilters.category || 'none'}</span>
      <button type="button" onClick={() => onChange({ category: 'Music' })}>Apply Music filter</button>
      <button type="button" onClick={() => onChange({})}>Clear filters</button>
    </div>
  ),
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventCalendarPage from '../EventCalendarPage';
// @ts-expect-error plain JSX modal
import CalendarDayDetailModal from '../CalendarDayDetailModal';
import SearchBar from '../../../events/components/SearchBar';

const mockedGet = (api as unknown as { get: ReturnType<typeof vi.fn> }).get;
const apiEvent = (id: number, title: string) => ({
  id, organizer_id: 7, title,
  start_datetime: '2026-12-01T19:00:00', end_datetime: '2026-12-01T23:00:00',
  venue_name: 'Hall', venue_address: 'Lagos', status: 'published', category: 'Music',
  capacity: 200, total_available: 160, total_sold: 40, min_price: 50, max_price: 150,
  popularity: 40, availability_status: 'available',
  organizer: { id: 7, displayName: 'Amaka', avatarUrl: null },
});
const envelope = (rows: unknown[], lastPage = 1) => ({
  data: { success: true, data: { events: { data: rows, current_page: 1, last_page: lastPage, per_page: 200, total: rows.length }, summary: [], filters: {} } },
});
const LocationProbe = () => {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname}{loc.search}</div>;
};
const renderPage = (entry = '/events/calendar?month=2026-12') =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/events/calendar" element={<><EventCalendarPage /><LocationProbe /></>} />
        <Route path="/login" element={<div>Login page</div>} />
      </Routes>
    </MemoryRouter>,
  );

describe('PRD 311 calendar error handling', () => {
  beforeEach(() => { vi.clearAllMocks(); gridProps.current = null; });

  it('initial network failure: full error with Retry, no grid; Retry recovers', async () => {
    let failCalendar = true;
    mockedGet.mockImplementation((url: string) =>
      url === '/categories' ? Promise.resolve({ data: { data: [] } })
        : failCalendar ? Promise.reject(new Error('Network Error'))
        : Promise.resolve(envelope([apiEvent(1, 'Recovered')])));
    renderPage();
    expect(await screen.findByText(/something went wrong|could not load events/i)).toBeInTheDocument();
    expect(screen.queryByTestId('calendar-grid')).not.toBeInTheDocument();
    failCalendar = false;
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => expect(gridProps.current?.events).toHaveLength(1));
  });

  it('500 shows friendly message (no HTTP jargon), Retry and contact-support link', async () => {
    mockedGet.mockRejectedValue({ response: { status: 500, data: { message: 'SQLSTATE boom' } } });
    renderPage();
    expect(await screen.findByText(/something went wrong/i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE|HTTP 500/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /contact support/i })).toBeInTheDocument();
  });

  it('401 redirects to login', async () => {
    mockedGet.mockRejectedValue({ response: { status: 401, data: {} } });
    renderPage();
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('403 shows a generic error, not a redirect', async () => {
    mockedGet.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden: role x' } } });
    renderPage();
    expect(await screen.findByText(/something went wrong|access denied/i)).toBeInTheDocument();
    expect(screen.queryByText(/role x/)).not.toBeInTheDocument();
  });

  it('pagination failure keeps already-loaded events and notifies', async () => {
    mockedGet.mockImplementation((url: string, opts: any) =>
      url === '/categories' ? Promise.resolve({ data: { data: [] } })
        : opts?.params?.page === 2 ? Promise.reject(new Error('Network Error'))
        : Promise.resolve(envelope([apiEvent(1, 'Page One')], 2)));
    renderPage();
    await waitFor(() => expect(gridProps.current?.events).toHaveLength(1));
    expect(screen.getByTestId('calendar-grid')).toBeInTheDocument();
    expect(toastError).toHaveBeenCalled();
  });

  it('filter change failure notifies, keeps events and reverts the filter', async () => {
    mockedGet.mockImplementation((_url: string, opts: any) =>
      opts?.params?.category
        ? Promise.reject(new Error('Network Error'))
        : Promise.resolve(envelope([apiEvent(1, 'Kept Event')])));
    renderPage();
    await waitFor(() => expect(gridProps.current?.events).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /apply music filter/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('active-category')).toHaveTextContent('none'));
    expect(screen.getByTestId('location')).not.toHaveTextContent('category=Music');
    await waitFor(() => expect(gridProps.current?.events).toHaveLength(1));
    expect(screen.getByTestId('calendar-grid')).toBeInTheDocument();
  });

  it('clearing filters failure notifies and reverts so user can retry', async () => {
    mockedGet.mockImplementation((_url: string, opts: any) =>
      opts?.params?.category
        ? Promise.resolve(envelope([apiEvent(1, 'Filtered')]))
        : Promise.reject(new Error('Network Error')));
    renderPage('/events/calendar?month=2026-12&category=Music');
    await waitFor(() => expect(gridProps.current?.events).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /clear filters/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('active-category')).toHaveTextContent('Music'));
    expect(screen.getByTestId('calendar-grid')).toBeInTheDocument();
  });

  it('modal: load failure shows Unable to load events with Close and Retry; empty is not an error', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <CalendarDayDetailModal selectedDate="2026-12-01" events={[]} error="boom" onRetry={onRetry} onClose={vi.fn()} />,
    );
    expect(screen.getByText(/unable to load events/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /close/i })).toBeInTheDocument();
    rerender(<CalendarDayDetailModal selectedDate="2026-12-01" events={[]} onClose={vi.fn()} />);
    expect(screen.getByText(/no events scheduled for this date/i)).toBeInTheDocument();
    expect(screen.queryByText(/unable to load/i)).not.toBeInTheDocument();
  });

  it('search failure keeps previous suggestions; empty search is an empty state', async () => {
    mockedGet
      .mockResolvedValueOnce({ data: { data: [{ id: 1, title: 'Jazz Night' }] } })
      .mockRejectedValueOnce(new Error('Network Error'));
    render(<MemoryRouter><SearchBar label="Search events" /></MemoryRouter>);
    const input = screen.getByLabelText(/search events/i);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'jazz' } });
    expect(await screen.findByText('Jazz Night', {}, { timeout: 3000 })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'jazzz' } });
    expect(await screen.findByText(/search temporarily unavailable/i, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText('Jazz Night')).toBeInTheDocument();
  });
});

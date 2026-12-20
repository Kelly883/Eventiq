import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventsResult: {} as Record<string, unknown>,
  detailResult: {} as Record<string, unknown>,
  metricsResult: {} as Record<string, unknown>,
  activityResult: {} as Record<string, unknown>,
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
  apiGet: vi.fn(),
  hotToastError: vi.fn(),
  hotToastSuccess: vi.fn(),
}));

vi.mock('../hooks/useEvents', () => ({
  useEvents: () => mocks.eventsResult,
  useEventDetail: () => mocks.detailResult,
}));
vi.mock('../hooks/useDashboardMetrics', () => ({
  useDashboardMetrics: () => mocks.metricsResult,
  useSalesActivity: () => mocks.activityResult,
  useSalesActivitySSE: () => {},
}));
vi.mock('../components/DashboardEventCard', () => ({
  DashboardEventCard: ({ event }: any) => <div data-testid={`event-card-${event.id}`}>{event.title}</div>,
  DashboardEventCardSkeleton: () => <div>loading event</div>,
}));
vi.mock('../components/dashboard/DashboardHeader', () => ({
  DashboardHeader: () => <div>dashboard header</div>,
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { name: 'Org User', roles: [{ name: 'organizer' }] } }),
}));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.apiGet, post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: mocks.showToast,
  showToastWithAction: mocks.showToastWithAction,
}));
vi.mock('react-hot-toast', () => ({
  default: { error: mocks.hotToastError, success: mocks.hotToastSuccess },
}));

import OrganizerDashboardPage from '../pages/OrganizerDashboardPage';
import EventDetailWidget from '../components/EventDetailWidget';
import { SalesActivityFeed } from '../components/SalesActivityFeed';
import { MetricCardRow } from '../components/MetricCard';
import { useDashboardPreferences } from '../hooks/useDashboardPreferences';
import { fetchDashboardEvents } from '../services/dashboardService';
// @ts-ignore JSX boundary
import GlobalErrorBoundary from '../../common/components/ErrorBoundary';

const err = (status: number, data: any = {}) => ({ response: { status, data } });
const EVENTS = [{ id: 1, title: 'Lagos Jazz', status: 'active', category: 'concert' }];
const ACTIVITY = [{
  id: 'act-1', eventId: 'evt-1', eventName: 'Tech Conference 2024', eventInitials: 'TC',
  tier: 'Early Bird', tierId: 'tier-1', quantity: 2, price: 5000, totalAmount: 10000,
  buyerEmail: 'buyer@example.com', timestamp: new Date().toISOString(),
}];
const METRICS = {
  totalEvents: 2, eventsPublished: 1, totalTicketsSold: 10, ticketsRefunded: 0,
  revenueByCurrency: [{ currency: 'NGN', net: 1500 }],
  totalPageViews: null, pageViewsAvailable: false,
  revenueTrend: null, ticketsTrend: null, pageViewsTrend: null,
};

const baseEvents = (overrides: Record<string, unknown> = {}) => ({
  events: EVENTS,
  pagination: { currentPage: 1, lastPage: 2, perPage: 20, total: 30 },
  isLoading: false, isFetching: false, error: null,
  refetch: vi.fn(), fetchNextPage: vi.fn(),
  hasNextPage: true, isFetchingNextPage: false,
  ...overrides,
});

const dashboardTree = () => (
  <MemoryRouter initialEntries={['/dashboard/organizer']}>
    <Routes>
      <Route path="/dashboard/organizer" element={<OrganizerDashboardPage />} />
      <Route path="/login" element={<div>Login page</div>} />
    </Routes>
  </MemoryRouter>
);
function renderDashboard() {
  return render(dashboardTree());
}
const toastText = () => [...mocks.showToast.mock.calls, ...mocks.showToastWithAction.mock.calls]
  .map((c) => `${c[0]} ${c[1]}`).join(' | ');

describe('PRD 310 dashboard error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.eventsResult = baseEvents();
    mocks.detailResult = { data: undefined, isLoading: false, isError: false, error: null };
    mocks.metricsResult = { data: METRICS, isLoading: false, error: null };
    mocks.activityResult = {
      data: ACTIVITY, isLoading: false, isFetching: false, error: null,
      refetch: vi.fn(), dataUpdatedAt: 0,
    };
    useDashboardPreferences.setState({
      expandedEventId: null,
      filters: { dateRange: 'all', status: 'all', category: 'all', search: '' },
      isActivityFeedVisible: true,
      autoRefreshEnabled: false,
    } as never);
  });

  it('initial network failure: full-screen Unable to load dashboard with Retry, no partial data', () => {
    mocks.eventsResult = baseEvents({ events: [], error: new Error('Network Error') });
    renderDashboard();
    expect(screen.getAllByText(/unable to load dashboard/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByText(/your events/i)).not.toBeInTheDocument();
  });

  it('401 redirects to login with Session expired toast; 403 is Access Denied with back', async () => {
    mocks.eventsResult = baseEvents({ events: [], error: err(401) });
    const { unmount } = renderDashboard();
    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(toastText()).toMatch(/session expired/i);
    unmount();
    mocks.eventsResult = baseEvents({ events: [], error: err(403) });
    renderDashboard();
    expect(screen.getByText(/access denied — only organizers can view dashboard/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back/i })).toBeInTheDocument();
  });

  it('500 with previous data keeps events visible behind a Something went wrong banner', () => {
    mocks.eventsResult = baseEvents({ error: err(500, { message: 'SQLSTATE boom' }) });
    renderDashboard();
    expect(screen.getByText(/something went wrong/i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByText('Lagos Jazz')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('timeout shows Request timed out with Retry', () => {
    mocks.eventsResult = baseEvents({
      events: [],
      error: Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' }),
    });
    renderDashboard();
    expect(screen.getAllByText(/request timed out/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('dashboard API calls use a 10 second timeout', async () => {
    mocks.apiGet.mockResolvedValue({ data: {} });
    await fetchDashboardEvents({ page: 1, perPage: 20 });
    expect(mocks.apiGet).toHaveBeenCalledWith('/organizer/dashboard/events',
      expect.objectContaining({ timeout: 10_000 }));
  });

  it('load-more failure toasts Failed to load more events and keeps loaded events', async () => {
    const fetchNextPage = vi.fn().mockRejectedValue(new Error('Network Error'));
    mocks.eventsResult = baseEvents({ fetchNextPage });
    renderDashboard();
    fireEvent.click(screen.getByRole('button', { name: /load more events/i }));
    await waitFor(() => expect(toastText()).toMatch(/failed to load more events/i));
    expect(screen.getByText('Lagos Jazz')).toBeInTheDocument();
  });

  it('filter failure toasts Failed to apply filter and reverts the selection', async () => {
    const { rerender } = renderDashboard();
    const status = screen.getByLabelText(/event status/i) as HTMLSelectElement;
    fireEvent.change(status, { target: { value: 'draft' } });
    expect(status.value).toBe('draft');
    // The filtered query now fails while previous events stay on screen.
    mocks.eventsResult = baseEvents({ error: new Error('Network Error') });
    rerender(dashboardTree());
    await waitFor(() => expect(toastText()).toMatch(/failed to apply filter/i));
    await waitFor(() => expect(
      (screen.getByLabelText(/event status/i) as HTMLSelectElement).value).toBe('all'));
    expect(screen.getByText('Lagos Jazz')).toBeInTheDocument();
  });

  it('offline shows No internet connection and disables auto-refresh', async () => {
    renderDashboard();
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(await screen.findByText(/no internet connection/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/auto-refresh/i)).toBeDisabled();
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(screen.queryByText(/no internet connection/i)).not.toBeInTheDocument());
  });

  it('widget load failure: Unable to load event details with a Close that collapses it', () => {
    mocks.detailResult = { data: undefined, isLoading: false, isError: true, error: err(500) };
    render(<MemoryRouter><EventDetailWidget eventId={7} /></MemoryRouter>);
    expect(screen.getByText(/unable to load event details/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByText(/unable to load event details/i)).not.toBeInTheDocument();
  });

  it('widget missing tier/pricing data shows placeholders instead of crashing', () => {
    mocks.detailResult = {
      data: {
        id: 7, title: 'Lagos Jazz', status: 'active', venueName: 'Arena',
        startDate: '2027-01-01', tiers: undefined, pricing_timeline: undefined,
      },
      isLoading: false, isError: false, error: null,
    };
    render(<MemoryRouter><EventDetailWidget eventId={7} /></MemoryRouter>);
    expect(screen.getByText(/tier data unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/no pricing windows configured/i)).toBeInTheDocument();
  });

  it('activity feed failure keeps previous activities and toasts; empty feed says No sales yet', async () => {
    mocks.activityResult = {
      data: ACTIVITY, isLoading: false, isFetching: false,
      error: new Error('Network Error'), refetch: vi.fn(), dataUpdatedAt: 0,
    };
    const { unmount } = render(
      <MemoryRouter><SalesActivityFeed autoRefreshEnabled={false} /></MemoryRouter>);
    expect(screen.getAllByText('Tech Conference 2024').length).toBeGreaterThan(0);
    await waitFor(() => expect(toastText()).toMatch(/failed to load activity feed/i));
    unmount();

    mocks.activityResult = {
      data: [], isLoading: false, isFetching: false, error: null,
      refetch: vi.fn(), dataUpdatedAt: 0,
    };
    render(<MemoryRouter><SalesActivityFeed autoRefreshEnabled={false} /></MemoryRouter>);
    expect(screen.getByText(/^no sales yet$/i)).toBeInTheDocument();
  });

  it('activity auto-refresh failure is silent (no toast, activities stay)', async () => {
    mocks.activityResult = {
      data: ACTIVITY, isLoading: false, isFetching: false,
      error: new Error('Network Error'), refetch: vi.fn(), dataUpdatedAt: 0,
    };
    render(<MemoryRouter><SalesActivityFeed autoRefreshEnabled /></MemoryRouter>);
    expect(screen.getAllByText('Tech Conference 2024').length).toBeGreaterThan(0);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(toastText()).not.toMatch(/failed to load activity feed/i);
  });

  it('CSV export failure toasts Failed to export activity with Retry', async () => {
    URL.createObjectURL = vi.fn(() => { throw new Error('boom'); });
    render(<MemoryRouter><SalesActivityFeed autoRefreshEnabled={false} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /export activity/i }));
    await waitFor(() => expect(mocks.showToastWithAction).toHaveBeenCalledWith(
      expect.stringMatching(/failed to export activity/i),
      expect.any(String), 'error', 'Retry', expect.any(Function)));
  });

  it('metric failure shows N/A placeholders, not errors; previous values survive a refresh error', () => {
    mocks.metricsResult = { data: undefined, isLoading: false, error: err(500) };
    const { unmount } = render(<MetricCardRow />);
    expect(screen.getAllByText('N/A').length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText(/^error$/i)).not.toBeInTheDocument();
    unmount();
    mocks.metricsResult = { data: METRICS, isLoading: false, error: err(500) };
    render(<MetricCardRow />);
    expect(screen.getByText(/1,500/)).toBeInTheDocument();
  });

  it('global error boundary shows Something went wrong with Reload Page', () => {
    const Boom = () => { throw new Error('kaboom'); };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Boundary = GlobalErrorBoundary as React.ComponentType<{ children: React.ReactNode }>;
    render(<Boundary><Boom /></Boundary>);
    expect(screen.getByText(/something went wrong/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reload page/i })).toBeInTheDocument();
    spy.mockRestore();
  });
});

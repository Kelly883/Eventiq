import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventsResult: {} as Record<string, unknown>,
  detailResult: {} as Record<string, unknown>,
  useEventsArgs: [] as unknown[],
  headerProps: [] as Record<string, unknown>[],
  fetchNextPage: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock('../../hooks/useEvents', () => ({
  useEvents: (args: unknown) => {
    mocks.useEventsArgs.push(args);
    return mocks.eventsResult;
  },
  useEventDetail: () => mocks.detailResult,
}));

vi.mock('../../components/DashboardEventCard', () => ({
  DashboardEventCard: ({ event, isExpanded, onToggle }: any) => (
    <div data-testid={`event-card-${event.id}`}>
      <span>{event.title}</span>
      {isExpanded && <span>expanded</span>}
      <button onClick={onToggle}>toggle {event.title}</button>
    </div>
  ),
  DashboardEventCardSkeleton: () => <div>loading event</div>,
}));

vi.mock('../../components/MetricCard', () => ({
  MetricCardRow: () => <div>metrics</div>,
}));

vi.mock('../../components/dashboard/DashboardHeader', () => ({
  DashboardHeader: (props: Record<string, unknown>) => {
    mocks.headerProps.push(props);
    return <div>dashboard header</div>;
  },
}));

vi.mock('../../components/SalesActivityFeed', () => ({
  SalesActivityFeed: () => <div>sales activity feed</div>,
}));

vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { name: 'Org User', roles: [{ name: 'organizer' }] },
  }),
}));

import OrganizerDashboardPage from '../OrganizerDashboardPage';
import { useDashboardPreferences } from '../../hooks/useDashboardPreferences';

const event = (id: number, title: string, category?: string) => ({
  id,
  title,
  status: 'active',
  category,
});

const lastUseEventsArgs = () =>
  mocks.useEventsArgs[mocks.useEventsArgs.length - 1] as {
    status?: string;
    category?: string;
    search?: string;
  };

const baseEventsResult = (overrides: Record<string, unknown> = {}) => ({
  events: [event(1, 'Lagos Jazz', 'concert'), event(2, 'Abuja Summit', 'summit')],
  pagination: { currentPage: 1, lastPage: 1, perPage: 20, total: 2 },
  isLoading: false,
  isFetching: false,
  error: null,
  refetch: mocks.refetch,
  fetchNextPage: mocks.fetchNextPage,
  hasNextPage: false,
  isFetchingNextPage: false,
  ...overrides,
});

const renderPage = (entry = '/dashboard/organizer') =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <OrganizerDashboardPage />
    </MemoryRouter>,
  );

describe('OrganizerDashboardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useEventsArgs = [];
    mocks.headerProps = [];
    mocks.eventsResult = baseEventsResult();
    mocks.detailResult = { data: undefined, isLoading: false, isError: false, error: null };
    localStorage.clear();
    useDashboardPreferences.setState({
      expandedEventId: null,
      filters: { dateRange: 'all', status: 'all', category: 'all', search: '' },
      isActivityFeedVisible: true,
      autoRefreshEnabled: false,
    });
  });

  it('renders no demo panels and preserves the compare link', () => {
    renderPage();
    expect(screen.queryByText(/Interactive Filter Store/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Live Zustand Inspect/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Feed Controller/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Event Actions/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /compare event analytics/i })).toHaveAttribute(
      'href',
      '/organizer/analytics/compare',
    );
  });

  it('inventory card links to the events list when nothing is selected', () => {
    renderPage();
    expect(screen.getByRole('link', { name: /manage inventory/i })).toHaveAttribute(
      'href',
      '/organizer/events',
    );
  });

  it('inventory card links to the selected event, never a hardcoded id', () => {
    useDashboardPreferences.setState({ expandedEventId: 2 });
    renderPage();
    expect(screen.getByRole('link', { name: /manage inventory/i })).toHaveAttribute(
      'href',
      '/organizer/events/2/inventory',
    );
  });

  it('search is server-side and debounced, not client filtering', () => {
    vi.useFakeTimers();
    try {
      renderPage();
      fireEvent.change(screen.getByLabelText(/search events/i), {
        target: { value: 'jazz' },
      });
      // Not yet sent, and the loaded list is not filtered client-side.
      expect(lastUseEventsArgs().search).toBe('');
      expect(screen.getByText('Abuja Summit')).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(299);
      });
      expect(lastUseEventsArgs().search).toBe('');
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(lastUseEventsArgs().search).toBe('jazz');
    } finally {
      vi.useRealTimers();
    }
  });

  it('persisted search applies on load and clearing applies immediately', () => {
    useDashboardPreferences.setState({
      filters: { dateRange: 'all', status: 'all', category: 'all', search: 'jazz' },
    });
    renderPage();
    expect(lastUseEventsArgs().search).toBe('jazz');
    fireEvent.change(screen.getByLabelText(/search events/i), { target: { value: '' } });
    expect(lastUseEventsArgs().search).toBe('');
  });

  it('status filter offers Completed and wires it to status=completed', () => {
    renderPage();
    const select = screen.getByLabelText(/event status/i) as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toContain('completed');
    fireEvent.change(select, { target: { value: 'completed' } });
    expect(lastUseEventsArgs().status).toBe('completed');
    fireEvent.change(select, { target: { value: 'cancelled' } });
    expect(lastUseEventsArgs().status).toBe('cancelled');
  });

  it('honors a persisted completed status', () => {
    useDashboardPreferences.setState({
      filters: { dateRange: 'all', status: 'completed', category: 'all', search: '' },
    });
    renderPage();
    expect((screen.getByLabelText(/event status/i) as HTMLSelectElement).value).toBe(
      'completed',
    );
    expect(lastUseEventsArgs().status).toBe('completed');
  });

  it('category options populate from row categories and stay selectable', () => {
    useDashboardPreferences.setState({
      filters: { dateRange: 'all', status: 'all', category: 'concert', search: '' },
    });
    renderPage();
    const header = mocks.headerProps[mocks.headerProps.length - 1] as {
      filterOptions: { value: string; label: string }[];
      filterValue: string;
    };
    expect(header.filterValue).toBe('concert');
    expect(header.filterOptions.map((o) => o.value)).toEqual([
      'all',
      'concert',
      'summit',
    ]);
    expect(lastUseEventsArgs().category).toBe('concert');
  });

  it('category options do not collapse when the list is filtered down', () => {
    const { rerender } = renderPage();
    mocks.eventsResult = baseEventsResult({
      events: [event(1, 'Lagos Jazz', 'concert')],
      pagination: { currentPage: 1, lastPage: 1, perPage: 20, total: 1 },
    });
    rerender(
      <MemoryRouter initialEntries={['/dashboard/organizer']}>
        <OrganizerDashboardPage />
      </MemoryRouter>,
    );
    const header = mocks.headerProps[mocks.headerProps.length - 1] as {
      filterOptions: { value: string }[];
    };
    expect(header.filterOptions.map((o) => o.value)).toEqual(['all', 'concert', 'summit']);
  });

  it('error state does not also render the empty state', () => {
    mocks.eventsResult = baseEventsResult({ events: [], error: new Error('boom') });
    renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent(/unable to load dashboard/i);
    expect(screen.queryByText(/No Events/i)).not.toBeInTheDocument();
  });

  it('empty state renders without an error', () => {
    mocks.eventsResult = baseEventsResult({
      events: [],
      pagination: { currentPage: 1, lastPage: 1, perPage: 20, total: 0 },
    });
    renderPage();
    expect(screen.getByRole('heading', { name: /No Events/i })).toBeInTheDocument();
    expect(screen.getByText(/ticket inventory appears here/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows pagination total and load-more', () => {
    mocks.eventsResult = baseEventsResult({
      pagination: { currentPage: 1, lastPage: 3, perPage: 20, total: 55 },
      hasNextPage: true,
    });
    renderPage();
    expect(screen.getByText(/Showing 2 of 55 events/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    expect(mocks.fetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('invalid deep-link id shows a notice and clears the persisted id', () => {
    useDashboardPreferences.setState({ expandedEventId: 'abc' });
    renderPage('/dashboard/organizer?eventId=abc');
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be found|not found/i);
    expect(useDashboardPreferences.getState().expandedEventId).toBeNull();
    expect(screen.getByRole('link', { name: /manage inventory/i })).toHaveAttribute(
      'href',
      '/organizer/events',
    );
  });

  it('deep-link event outside the loaded list is fetched and expanded', () => {
    mocks.detailResult = {
      data: event(99, 'Deep Linked Gala'),
      isLoading: false,
      isError: false,
      error: null,
    };
    renderPage('/dashboard/organizer?eventId=99');
    expect(screen.getByText('Deep Linked Gala')).toBeInTheDocument();
    expect(screen.getByTestId('event-card-99')).toHaveTextContent('expanded');
    expect(screen.getByRole('link', { name: /manage inventory/i })).toHaveAttribute(
      'href',
      '/organizer/events/99/inventory',
    );
  });

  it('deep-link 404 shows a notice and clears the persisted id', () => {
    mocks.detailResult = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: { response: { status: 404 } },
    };
    renderPage('/dashboard/organizer?eventId=777');
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be found|no access/i);
    expect(useDashboardPreferences.getState().expandedEventId).toBeNull();
  });

  it('bogus persisted expanded id is cleared after a 404', () => {
    useDashboardPreferences.setState({ expandedEventId: 777 });
    mocks.detailResult = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: { response: { status: 403 } },
    };
    renderPage();
    expect(useDashboardPreferences.getState().expandedEventId).toBeNull();
  });
  it('step 255: auto-refresh toggle shows pulsing Live badge', () => {
    renderPage();
    expect(screen.queryByText('Live')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/auto-refresh metrics/i));
    expect(useDashboardPreferences.getState().autoRefreshEnabled).toBe(true);
    expect(screen.getByText('Live')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/auto-refresh metrics/i));
    expect(screen.queryByText('Live')).not.toBeInTheDocument();
  });

});

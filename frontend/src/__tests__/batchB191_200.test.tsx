import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

/**
 * Batch B FAIL-OPEN remediation (steps 191-193, 197-200): regression
 * tests for collapsible permission categories with ungranted entries,
 * organizer follow/contact/filters, rich-text sanitization, detailed
 * analytics tabs, expandable sales feed + default auto-refresh, event
 * detail venue/capacity/sticky buy, and the calendar day modal.
 */

vi.mock('../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const authState = vi.hoisted(() => ({ user: null as any }));
vi.mock('../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: authState.user, organizerId: null, loading: false }),
}));
vi.mock('../features/dashboard/hooks/useDashboardMetrics', () => ({
  useSalesActivity: () => ({
    data: [{
      id: 'act-1', eventId: 'evt-1', eventName: 'Tech Conference',
      eventInitials: 'TC', tier: 'Early Bird', tierId: 'tier-1',
      quantity: 2, price: 5000, totalAmount: 10000,
      buyerEmail: 'buyer@example.com', timestamp: new Date().toISOString(),
    }],
    isLoading: false, isFetching: false, error: null,
    refetch: vi.fn(), dataUpdatedAt: 0,
  }),
  useSalesActivitySSE: () => {},
}));
const detailedState = vi.hoisted(() => ({ data: null as any }));
vi.mock('../features/analytics/hooks/useDetailedAnalytics', () => ({
  useDetailedAnalytics: () => ({
    data: detailedState.data, isLoading: false, isError: false,
    error: null, refetch: vi.fn(),
  }),
}));
vi.mock('../features/analytics/hooks/useAnalyticsRangeParams', () => ({
  useAnalyticsRangeParams: () => ({
    params: { startDate: '2026-12-01', endDate: '2026-12-20', timezone: 'Africa/Lagos', interval: 'day' },
    invalid: [], search: '', setRange: vi.fn(),
  }),
}));
vi.mock('../lib/analytics', () => ({ track: vi.fn() }));

import { api } from '../lib/api';
// @ts-ignore plain JSX
import UserPermissionsPage from '../features/roles/pages/UserPermissionsPage';
// @ts-ignore plain JSX
import OrganizerProfileView from '../features/organizer-profile/components/OrganizerProfileView';
// @ts-ignore plain JSX
import { sanitizeEditorHtml } from '../features/events/components/RichTextEditor.jsx';
import DetailedAnalyticsPage from '../features/analytics/pages/DetailedAnalyticsPage';
import { SalesActivityFeed } from '../features/dashboard/components/SalesActivityFeed';
// @ts-ignore plain JS store
import { useDashboardPreferences } from '../features/dashboard/hooks/useDashboardPreferences.js';
// @ts-ignore plain JSX
import CalendarDayDetailModal from '../features/events-calendar/pages/CalendarDayDetailModal.jsx';
// @ts-ignore plain JSX
import EventDetailPage from '../features/events/pages/EventDetailPage';
import { CartProvider } from '../features/checkout/context/CartContext';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  vi.clearAllMocks();
  authState.user = null;
  localStorage.clear();
});

describe('step191 permission categories', () => {
  it('collapsible categories show granted and grayed ungranted permissions', async () => {
    authState.user = { id: 'u-1', role: 'organizer', roles: [{ name: 'organizer' }] };
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/users/me/permissions') {
        return Promise.resolve({ data: { data: {
          roles: ['organizer'], permissionCount: 1,
          permissions: [{ id: 1, name: 'events.create', group: 'events', source: 'role' }],
          availablePermissions: [
            { id: 1, name: 'events.create', group: 'events', granted: true, source: 'role' },
            { id: 2, name: 'events.delete', group: 'events', granted: false, source: null },
            { id: 3, name: 'admin.users', group: 'admin', granted: false, source: null },
          ],
        } } });
      }
      return Promise.resolve({ data: { data: [] } });
    });
    render(<MemoryRouter><UserPermissionsPage /></MemoryRouter>);
    expect(await screen.findByText('events.create')).toBeInTheDocument();
    expect(screen.getByText('events.delete')).toBeInTheDocument();
    expect(screen.getAllByText('(not granted)')).toHaveLength(2);
    const eventsToggle = screen.getByRole('button', { name: /events/i });
    expect(eventsToggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(eventsToggle);
    expect(eventsToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('events.create')).not.toBeInTheDocument();
  });
});

describe('step192 organizer profile', () => {
  const profile = {
    id: 7, displayName: 'Amaka Events', bio: 'Shows', isPublic: true,
    totalEventsCreated: 3, totalTicketsSold: 40,
    followerCount: 5, isFollowing: false, isOwner: false,
  };
  function mockProfile() {
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/organizers/7') return Promise.resolve({ data: { data: profile } });
      if (url === '/organizers/7/events') {
        return Promise.resolve({ data: { events: [{
          id: 1, title: 'Jazz Night', date: '2027-01-10T18:00:00Z',
          ticketsAvailable: 10, category: 'Music',
        }], total: 1 } });
      }
      if (url === '/categories') {
        return Promise.resolve({ data: { data: [{ name: 'Music' }, { name: 'Tech' }] } });
      }
      return Promise.resolve({ data: {} });
    });
  }

  it('follow button posts to the follow endpoint and updates count', async () => {
    authState.user = { id: 'u-2', role: 'attendee', roles: [{ name: 'attendee' }] };
    mockProfile();
    mockedApi.post.mockResolvedValue({ data: { data: { isFollowing: true, followerCount: 6 } } });
    render(<MemoryRouter><OrganizerProfileView organizerId={7} /></MemoryRouter>);
    const follow = await screen.findByRole('button', { name: /follow \(5\)/i });
    fireEvent.click(follow);
    expect(await screen.findByRole('button', { name: /following \(6\)/i })).toBeInTheDocument();
    expect(mockedApi.post).toHaveBeenCalledWith('/organizers/7/follow');
  });

  it('contact opens a modal form (no mailto) and category filter refetches', async () => {
    authState.user = { id: 'u-2', role: 'attendee', roles: [{ name: 'attendee' }] };
    mockProfile();
    mockedApi.post.mockResolvedValue({ data: { message: 'sent' } });
    const { container } = render(
      <MemoryRouter><OrganizerProfileView organizerId={7} /></MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /contact organizer/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(container.querySelector('a[href^="mailto:"]')).toBeNull();
    fireEvent.change(screen.getByLabelText(/subject/i), { target: { value: 'Question' } });
    fireEvent.change(screen.getByLabelText(/message/i), { target: { value: 'Hello, is parking available?' } });
    fireEvent.click(screen.getByRole('button', { name: /send message/i }));
    await vi.waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith(
      '/organizers/7/contact',
      { subject: 'Question', message: 'Hello, is parking available?' },
    ));

    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: 'Music' } });
    await vi.waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith(
      '/organizers/7/events',
      expect.objectContaining({ params: expect.objectContaining({ category: 'Music' }) }),
    ));
  });
});

describe('step193 rich text sanitizer', () => {
  it('allowlist strips scripts, handlers, styles and unsafe links', () => {
    expect(sanitizeEditorHtml('<p onclick="x()" style="color:red">hi</p><script>alert(1)</script>'))
      .toBe('<p>hi</p>');
    expect(sanitizeEditorHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>');
    expect(sanitizeEditorHtml('<svg onload="x()"><circle/></svg><strong>ok</strong>'))
      .toBe('<strong>ok</strong>');
    expect(sanitizeEditorHtml('<p><a href="https://example.com">site</a></p>'))
      .toContain('rel="noopener noreferrer"');
  });
});

describe('step197 detailed analytics tabs', () => {
  it('renders Transactions/Funnel/Cohorts/Pricing/Channels from tabs payload', async () => {
    detailedState.data = {
      event: { id: 7, title: 'Gala' },
      range: { start_date: '2026-12-01', end_date: '2026-12-20', timezone: 'Africa/Lagos', interval: 'day' },
      totals_by_currency: [], timeline: [], tiers: [], trends_by_currency: [],
      lastUpdatedAt: null,
      breakdowns: { by_status: [], by_payment_method: [] },
      tabs: {
        transactions: [{
          id: 42, created_at: '2026-12-10T10:00:00Z', status: 'completed',
          currency: 'NGN', total: 10000, gateway: 'paystack', tickets: 2,
        }],
        transactions_total: 1,
        funnel: [
          { stage: 'Orders placed', count: 10 },
          { stage: 'Orders paid', count: 8 },
          { stage: 'Tickets issued', count: 16 },
          { stage: 'Tickets checked in', count: 4 },
        ],
        cohorts: { buyers: 8, repeat_buyers: 3, first_time_buyers: 5 },
        pricing: [{
          tier_id: 1, name: 'Regular', price: 5000, capacity: 100,
          sold_count: 20, tickets_sold: 16, revenue: 80000, sell_through: 0.16,
        }],
        channels: [{ channel: 'paystack', currency: 'NGN', orders: 8, gross: 80000 }],
      },
    };
    render(
      <MemoryRouter initialEntries={['/organizer/events/7/analytics/detailed']}>
        <Routes>
          <Route path="/organizer/events/:eventId/analytics/detailed" element={<DetailedAnalyticsPage />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Transactions' }));
    expect(screen.getByText('#42')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Funnel' }));
    expect(screen.getByText(/orders placed/i)).toBeInTheDocument();
    expect(screen.getByText(/20% drop-off/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Cohorts' }));
    expect(screen.getByText(/repeat buyers/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Pricing Performance' }));
    expect(screen.getByText('16%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Channels' }));
    expect(screen.getByText(/sales by payment channel/i)).toBeInTheDocument();
    expect(screen.getByText(/marketing attribution/i)).toBeInTheDocument();
  });
});

describe('step198 sales activity feed', () => {
  it('rows expand to full transaction details', () => {
    render(<MemoryRouter><SalesActivityFeed /></MemoryRouter>);
    const row = screen.getByRole('button', { expanded: false });
    fireEvent.click(row);
    expect(screen.getByText('buyer@example.com')).toBeInTheDocument();
    expect(screen.getByText('#act-1')).toBeInTheDocument();
  });

  it('auto-refresh defaults on', () => {
    expect(useDashboardPreferences.getState().autoRefreshEnabled).toBe(true);
  });
});

describe('step199 event detail', () => {
  it('shows venue directions, capacity, sticky buy, sanitized description', async () => {
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/events/public/5' || url === '/events/5') {
        return Promise.resolve({ data: { data: {
          id: 5, title: 'Lagos Jazz Night',
          description: '<p>Live <strong>jazz</strong></p><script>alert(1)</script>',
          start_datetime: '2027-01-10T18:00:00+01:00',
          end_datetime: '2027-01-10T22:00:00+01:00', timezone: 'Africa/Lagos',
          venue_name: 'Eko Convention Centre', venue_address: 'Victoria Island, Lagos',
          latitude: 6.4281, longitude: 3.4219, capacity: 500, tickets_remaining: 120,
          organizer: { id: 7, name: 'Amaka', avatar: null },
          ticket_tiers: [{
            id: 11, name: 'Regular', effective_price: 5000, currency: 'NGN',
            remaining: 120, sold_out: false, min_purchase: 1,
          }],
        } } });
      }
      return Promise.resolve({ data: { data: [] } });
    });
    const { container } = render(
      <MemoryRouter initialEntries={['/events/5']}>
        <CartProvider>
          <Routes><Route path="/events/:eventId" element={<EventDetailPage />} /></Routes>
        </CartProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Lagos Jazz Night' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /get directions/i }))
      .toHaveAttribute('href', expect.stringContaining('6.4281%2C3.4219'));
    expect(screen.getByText(/500 attendees/)).toBeInTheDocument();
    expect(screen.getAllByText(/120 tickets remaining/).length).toBeGreaterThan(0);
    const buy = screen.getByRole('link', { name: /buy tickets/i });
    expect(buy.closest('.sticky')).not.toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText('jazz')).toBeInTheDocument();
  });
});

describe('step200 calendar day modal', () => {
  const event = {
    id: 1, organizer_id: 7, title: 'Jazz Night',
    start_datetime: '2027-01-10T18:00:00Z', end_datetime: '2027-01-10T22:00:00Z',
    venue_name: 'Eko Centre', venue_address: 'Lagos', status: 'published',
    category: 'Music', capacity: 100, total_available: 50, total_sold: 50,
    min_price: 5000, max_price: 5000, currency: 'NGN', is_free: false,
    popularity: 1, availability_status: 'available',
    organizer: { id: 7, displayName: 'Amaka', avatarUrl: null },
    banner_image_url: 'https://example.com/banner.jpg',
  };

  it('renders as a modal with thumbnail and closes on Escape/backdrop', () => {
    const onClose = vi.fn();
    const { container } = render(
      <CalendarDayDetailModal
        selectedDate="2027-01-10" events={[event]}
        onClose={onClose} onSelectEvent={vi.fn()}
      />,
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(container.querySelector('img[src="https://example.com/banner.jpg"]')).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

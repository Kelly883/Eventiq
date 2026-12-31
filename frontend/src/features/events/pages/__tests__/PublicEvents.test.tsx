import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

const auth = vi.hoisted(() => ({ user: null as unknown }));

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: auth.user }),
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventDetailPage from '../EventDetailPage';
// @ts-expect-error plain JSX page
import EventBrowsePage from '../EventBrowsePage';
// @ts-expect-error plain JSX page
import CategoryBrowsePage from '../CategoryBrowsePage';
import { CartProvider } from '../../../checkout/context/CartContext';

const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
};

// Real detail contract: ticket_tiers[] (not ticketTiers), effective_price,
// currency, remaining, sold_out, min/max_purchase, max_per_customer,
// organizer{id,name,avatar}, dates + timezone, venue, category, image.
const DETAIL_EVENT = {
  id: 5,
  title: 'Lagos Jazz Night',
  description: 'Live jazz under the stars.',
  category: { id: 1, name: 'Music', slug: 'music' },
  image_url: 'https://example.com/jazz.jpg',
  start_datetime: '2027-01-10T18:00:00+01:00',
  end_datetime: '2027-01-10T22:00:00+01:00',
  timezone: 'Africa/Lagos',
  venue_name: 'Eko Convention Centre',
  venue_address: 'Victoria Island, Lagos',
  organizer: { id: 7, name: 'Amaka Okonkwo', avatar: 'https://example.com/a.jpg' },
  ticket_tiers: [
    {
      id: 11,
      name: 'Regular',
      price: 5000,
      effective_price: 4000,
      currency: 'NGN',
      remaining: 10,
      sold_out: false,
      min_purchase: 2,
      max_purchase: 8,
      max_per_customer: 3,
    },
    {
      id: 12,
      name: 'VIP',
      price: 20000,
      effective_price: 20000,
      currency: 'NGN',
      remaining: 0,
      sold_out: true,
      min_purchase: 1,
      max_purchase: null,
      max_per_customer: null,
    },
  ],
};

const RELATED = [
  {
    id: 6,
    title: 'Abuja Soul Session',
    start_datetime: '2027-02-01T19:00:00+01:00',
    timezone: 'Africa/Lagos',
    image_url: null,
    min_price: 3000,
    currency: 'NGN',
    is_free: false,
  },
];

function mockDetailApi() {
  mockedApi.get.mockImplementation((url: string) => {
    if (url === '/events/5') return Promise.resolve({ data: { data: DETAIL_EVENT } });
    if (url === '/events/5/related') return Promise.resolve({ data: { data: RELATED } });
    if (url === '/favorites/ids')
      return Promise.resolve({ data: { data: { ids: [] } } });
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={['/events/5']}>
      <CartProvider>
        <Routes>
          <Route path="/events/:eventId" element={<EventDetailPage />} />
        </Routes>
      </CartProvider>
    </MemoryRouter>,
  );
}

describe('EventDetailPage (public detail contract)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = null;
    localStorage.clear();
    document.title = 'EventIQ';
  });

  it('renders the full payload: image, category, organizer, venue, timezone, tiers, related, SEO', async () => {
    mockDetailApi();
    renderDetail();

    expect(await screen.findByRole('heading', { name: 'Lagos Jazz Night' })).toBeInTheDocument();
    expect(screen.getByAltText('Lagos Jazz Night')).toHaveAttribute(
      'src',
      'https://example.com/jazz.jpg',
    );
    expect(screen.getByRole('link', { name: 'Music' })).toHaveAttribute(
      'href',
      '/events?category=music',
    );
    expect(screen.getByRole('link', { name: 'Amaka Okonkwo' })).toHaveAttribute('href', '/o/7');
    expect(screen.getByText(/Eko Convention Centre, Victoria Island, Lagos/)).toBeInTheDocument();
    expect(screen.getByText(/GMT\+1/)).toBeInTheDocument(); // timezone shown once, as GMT offset

    // Effective price in the API currency, not the base price or a hardcoded $.
    expect(screen.getByText('₦4,000')).toBeInTheDocument();
    expect(screen.queryByText(/\$5000/)).not.toBeInTheDocument();
    // Step 199 capacity line + tier card both report remaining tickets.
    expect(screen.getAllByText(/10 tickets remaining/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Max 3 per customer/)).toBeInTheDocument();

    // Sold-out tier is explicit and has no buy controls.
    expect(screen.getByText('This ticket tier is sold out.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add to cart' })).toHaveLength(1);

    // Related events come from the canonical endpoint and link to detail.
    expect(await screen.findByRole('link', { name: /Abuja Soul Session/ })).toHaveAttribute(
      'href',
      '/events/abuja-soul-session-6',
    );
    expect(mockedApi.get).toHaveBeenCalledWith('/events/5/related', {
      params: { limit: 4 },
    });

    // Per-event SEO.
    expect(document.title).toBe('Lagos Jazz Night | EventIQ');
    expect(document.head.querySelector('meta[property="og:title"]')).toHaveAttribute(
      'content',
      'Lagos Jazz Night | EventIQ',
    );
    expect(document.head.querySelector('meta[property="og:image"]')).toHaveAttribute(
      'content',
      'https://example.com/jazz.jpg',
    );
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
  });

  it('enforces min/max_per_customer quantity bounds and adds a checkout-ready cart line as a guest', async () => {
    mockDetailApi();
    renderDetail();

    const quantity = await screen.findByLabelText(/Quantity/);
    // min_purchase=2 is the starting quantity.
    expect(quantity).toHaveValue(2);
    expect(screen.getByRole('button', { name: /decrease quantity/i })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /increase quantity/i }));
    expect(quantity).toHaveValue(3);
    // max_per_customer=3 caps further increases.
    expect(screen.getByRole('button', { name: /increase quantity/i })).toBeDisabled();
    expect(screen.getByText(/Total: ₦12,000/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add to cart' }));

    // Cart persists in localStorage with both spellings the cart/checkout
    // contracts validate (ticket_tier_id/event_id + ticketTierId/unitPrice).
    await waitFor(() => {
      const cart = JSON.parse(localStorage.getItem('cart') || '[]');
      expect(cart).toHaveLength(1);
      expect(cart[0]).toMatchObject({
        event_id: 5,
        ticket_tier_id: 11,
        ticketTierId: 11,
        quantity: 3,
        unitPrice: 4000,
        currency: 'NGN',
        eventTitle: 'Lagos Jazz Night',
        tierName: 'Regular',
      });
    });

    // Guest path: sign in with checkout as the return target.
    expect(await screen.findByRole('link', { name: 'Sign in to check out' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View cart' })).toHaveAttribute('href', '/cart');
    // Per-customer cap reached: no second add for this tier.
    expect(
      screen.getByText(/maximum allowed for this tier in your cart/),
    ).toBeInTheDocument();
  });

  it('shows a loading skeleton, then a not-found state on 404', async () => {
    let rejectDetail: (err: unknown) => void = () => {};
    mockedApi.get.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectDetail = reject;
        }),
    );
    renderDetail();
    expect(screen.getByRole('status', { name: /loading event/i })).toBeInTheDocument();
    expect(screen.queryByText('Event not found')).not.toBeInTheDocument();

    rejectDetail({ response: { status: 404 } });
    expect(await screen.findByText('Event not found')).toBeInTheDocument();
  });

  it('toggles favorite through the favorites endpoint when signed in', async () => {
    auth.user = { id: 1, name: 'Kelechi', roles: [{ name: 'attendee' }] };
    mockDetailApi();
    mockedApi.post.mockResolvedValue({ data: { data: { id: 1 } } });
    renderDetail();

    const button = await screen.findByRole('button', { name: /save to favorites/i });
    fireEvent.click(button);
    await waitFor(() =>
      expect(mockedApi.post).toHaveBeenCalledWith('/favorites', { event_id: 5 }, { skipSessionExpired: true }),
    );
    expect(
      await screen.findByRole('button', { name: /saved to favorites/i }),
    ).toHaveAttribute('aria-pressed', 'true');
  });
});

const BROWSE_EVENT = {
  id: 5,
  title: 'Lagos Jazz Night',
  venue_name: 'Eko Convention Centre',
  start_datetime: '2027-01-10T18:00:00+01:00',
  banner_image_url: null,
  ticket_price: 4000,
  tickets_remaining: 10,
  capacity: 100,
  ticket_tiers: [{ id: 11, name: 'Regular', price: 4000, currency: 'NGN', is_available: true }],
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function mockBrowseApi() {
  mockedApi.get.mockImplementation((url: string) => {
    if (url === '/events')
      return Promise.resolve({
        data: {
          data: [BROWSE_EVENT],
          meta: { current_page: 2, last_page: 3, per_page: 12, total: 30 },
        },
      });
    if (url === '/categories')
      return Promise.resolve({
        data: { data: [{ id: 1, slug: 'music', name: 'Music', events_count: 4 }] },
      });
    if (url === '/favorites/ids') return Promise.resolve({ data: { data: { ids: [] } } });
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

describe('EventBrowsePage (search/sort/pagination URL state)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = null;
    localStorage.clear();
  });

  it('sends search/category/sort/page to the API and renders pagination from meta', async () => {
    mockBrowseApi();
    render(
      <MemoryRouter initialEntries={['/events?q=jazz&category=music&sort=price_asc&page=2']}>
        <EventBrowsePage />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Lagos Jazz Night')).toBeInTheDocument();
    expect(mockedApi.get).toHaveBeenCalledWith('/events', {
      params: { sort: 'price_asc', page: 2, per_page: 12, category: 'music', search: 'jazz' },
    });
    expect(screen.getByText(/30 results/)).toBeInTheDocument();
    expect(screen.getByText(/Page 2 of 3/)).toBeInTheDocument();

    // PRD 217: Load-more append pagination writes back to the URL.
    fireEvent.click(screen.getByRole('button', { name: /Load more events/ }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('page=3'),
    );

    // Sort writes back to the URL and resets the page.
    fireEvent.change(screen.getByLabelText(/sort by/i), { target: { value: 'date_desc' } });
    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('sort=date_desc');
      expect(screen.getByTestId('location')).not.toHaveTextContent('page=');
    });
  });

  it('defaults to upcoming order and updates the URL from the search box', async () => {
    mockBrowseApi();
    render(
      <MemoryRouter initialEntries={['/events']}>
        <EventBrowsePage />
        <LocationProbe />
      </MemoryRouter>,
    );
    await screen.findByText('Lagos Jazz Night');
    expect(mockedApi.get).toHaveBeenCalledWith('/events', {
      params: { sort: 'date_asc', page: 1, per_page: 12 },
    });

    fireEvent.change(screen.getByLabelText(/search events/i), { target: { value: 'soul' } });
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('q=soul'),
      { timeout: 2000 },
    );
  });

  it('shows error without also showing the empty state', async () => {
    mockedApi.get.mockRejectedValue(new Error('boom'));
    render(
      <MemoryRouter initialEntries={['/events']}>
        <EventBrowsePage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t load events/i);
    expect(screen.queryByText('No events found.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('redirects the legacy category route to the canonical ?category= URL', async () => {
    render(
      <MemoryRouter initialEntries={['/events/category/music?sort=price_asc']}>
        <Routes>
          <Route path="/events/category/:categoryId" element={<CategoryBrowsePage />} />
          <Route path="/events" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('location')).toHaveTextContent(
      '/events?sort=price_asc&category=music',
    );
  });
});

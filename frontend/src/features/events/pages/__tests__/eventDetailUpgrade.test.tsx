import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null }),
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventDetailPage from '../EventDetailPage';
import { CartProvider } from '../../../checkout/context/CartContext';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn> };

const BASE = {
  id: 5,
  title: 'Lagos Jazz Night',
  description: 'Live jazz under the stars.',
  category: { id: 1, name: 'Music', slug: 'music' },
  image_url: null,
  start_datetime: '2027-01-10T18:00:00+01:00',
  end_datetime: '2027-01-10T22:00:00+01:00',
  timezone: 'Africa/Lagos',
  venue_name: 'Eko Convention Centre',
  venue_address: 'Victoria Island, Lagos',
  organizer: { id: 7, name: 'Amaka Okonkwo', avatar: null },
  ticket_tiers: [] as unknown[],
};

function mockEvent(event: Record<string, unknown>) {
  mockedApi.get.mockImplementation((url: string) => {
    if (url === '/events/5') return Promise.resolve({ data: { data: event } });
    return Promise.resolve({ data: { data: [] } });
  });
}

function renderDetail(entry: string | { pathname: string; state?: unknown } = '/events/5') {
  return render(
    <MemoryRouter initialEntries={[entry as never]}>
      <CartProvider>
        <Routes>
          <Route path="/events/:eventId" element={<EventDetailPage />} />
        </Routes>
      </CartProvider>
    </MemoryRouter>,
  );
}

describe('EventDetailPage upgrade', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('zero tiers: gradient fallback header, fact chips, honest sticky bar, single back link', async () => {
    mockEvent({ ...BASE });
    const { container } = renderDetail();

    expect(await screen.findByRole('heading', { name: 'Lagos Jazz Night' })).toBeInTheDocument();
    // No image: the gradient band is the header, not a blank gap.
    expect(container.querySelector('.bg-gradient-to-br')).not.toBeNull();
    expect(container.querySelector('img')).toBeNull();
    // Fact chips + About heading; venue appears exactly once.
    expect(screen.getByText('When')).toBeInTheDocument();
    expect(screen.getByText('Where')).toBeInTheDocument();
    expect(screen.getAllByText(/Eko Convention Centre, Victoria Island, Lagos/)).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'About this event' })).toBeInTheDocument();
    // Share/Save sit with the title.
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save to favorites/i })).toBeInTheDocument();
    // Single back link to events; no calendar link without fromCalendar.
    expect(screen.getByRole('link', { name: /back to events/i })).toHaveAttribute('href', '/events');
    expect(screen.queryByRole('link', { name: /back to calendar/i })).not.toBeInTheDocument();
    // Sticky bar must not claim availability with zero tiers.
    expect(screen.queryByText('Tickets available')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /buy tickets/i })).not.toBeInTheDocument();
    expect(screen.getByText('Not on sale yet')).toBeInTheDocument();
    expect(screen.getAllByText(/No tickets on sale yet/).length).toBeGreaterThan(0);
    expect(screen.getByText(/No tickets are on sale for this event yet/)).toBeInTheDocument();
    // Overflow clip + safe-area padding on the sticky bar.
    expect(container.firstElementChild?.className).toContain('overflow-x-clip');
    const sticky = container.querySelector('.sticky');
    expect(sticky?.className).toContain('safe-area-inset-bottom');
  });

  it('fromCalendar: the single back link returns to the filtered calendar', async () => {
    mockEvent({ ...BASE });
    renderDetail({
      pathname: '/events/5',
      state: { fromCalendar: '/events/calendar?month=2027-01' },
    });
    expect(await screen.findByRole('heading', { name: 'Lagos Jazz Night' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to calendar/i })).toHaveAttribute(
      'href',
      '/events/calendar?month=2027-01',
    );
    expect(screen.queryByRole('link', { name: /back to events/i })).not.toBeInTheDocument();
  });

  it('buyable tiers: from-price chip and sticky bar, Buy Tickets link', async () => {
    mockEvent({
      ...BASE,
      ticket_tiers: [
        { id: 11, name: 'Regular', effective_price: 4000, currency: 'NGN', remaining: 10, sold_out: false, min_purchase: 1 },
        { id: 12, name: 'VIP', effective_price: 20000, currency: 'NGN', remaining: 5, sold_out: false, min_purchase: 1 },
      ],
    });
    const { container } = renderDetail();
    expect(await screen.findByRole('heading', { name: 'Lagos Jazz Night' })).toBeInTheDocument();
    // Chip and sticky bar both advertise the cheapest buyable price.
    expect(screen.getAllByText(/from ₦4,000\.00/).length).toBeGreaterThanOrEqual(2);
    const buy = screen.getByRole('link', { name: /buy tickets/i });
    expect(buy.closest('.sticky')).not.toBeNull();
    expect(container.querySelector('.sticky')?.textContent).toContain('15 tickets remaining');
  });

  it('sold out: sticky bar disabled, no buy link, no from-price claim', async () => {
    mockEvent({
      ...BASE,
      ticket_tiers: [
        { id: 11, name: 'Regular', effective_price: 4000, currency: 'NGN', remaining: 0, sold_out: true, min_purchase: 1 },
      ],
    });
    const { container } = renderDetail();
    expect(await screen.findByRole('heading', { name: 'Lagos Jazz Night' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /buy tickets/i })).not.toBeInTheDocument();
    const sticky = container.querySelector('.sticky');
    expect(sticky?.textContent).toContain('Sold out');
    expect(sticky?.textContent).not.toContain('₦');
    expect(screen.queryByText(/from ₦/)).not.toBeInTheDocument();
  });

  it('ended event: badge, disabled sticky bar, no add-to-cart', async () => {
    mockEvent({
      ...BASE,
      start_datetime: '2020-01-10T18:00:00+01:00',
      end_datetime: '2020-01-10T22:00:00+01:00',
      ticket_tiers: [
        { id: 11, name: 'Regular', effective_price: 4000, currency: 'NGN', remaining: 10, sold_out: false, min_purchase: 1 },
      ],
    });
    renderDetail();
    expect(await screen.findByRole('heading', { name: 'Lagos Jazz Night' })).toBeInTheDocument();
    expect(screen.getAllByText(/event ended/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole('link', { name: /buy tickets/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to cart' })).not.toBeInTheDocument();
    expect(screen.getByText('This event has ended.')).toBeInTheDocument();
  });

  it('not found: card with Browse events wording', async () => {
    mockedApi.get.mockRejectedValue({ response: { status: 404 } });
    renderDetail('/events/999');
    expect(await screen.findByRole('heading', { name: 'Event not found' })).toBeInTheDocument();
    expect(screen.getByText('Event no longer available.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse events' })).toHaveAttribute('href', '/events');
  });
});

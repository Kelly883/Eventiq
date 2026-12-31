import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const authState: { user: unknown; loading: boolean } = { user: null, loading: false };
vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => authState,
}));
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventDetailPage from '../EventDetailPage';
import { CartProvider } from '../../../checkout/context/CartContext';
import { dedupeRelated, formatMoney, tierLimitReason, tierUnit } from '../../utils/publicEvent';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn> };

const EVENT = {
  id: 13,
  title: 'Lagos Sunset Live: Afrobeats & Highlife Night',
  description: 'open-air night',
  category: { id: 1, name: 'Concert', slug: 'concert' },
  image_url: null,
  start_datetime: '2027-01-16T18:00:00+01:00',
  end_datetime: '2027-01-16T23:00:00+01:00',
  timezone: 'Africa/Lagos',
  venue_name: 'Harbour Point Garden Victoria Island',
  venue_address: 'Plot 4 Wilmot Point Road, Victoria Island, Lagos',
  capacity: 500,
  organizer: { id: 7, name: 'kelechi', avatar: null },
  ticket_tiers: [
    { id: 31, name: 'Regular', effective_price: 10000, currency: 'NGN', remaining: 300, quantity: 300, sold_out: false, min_purchase: 1, max_purchase: 10 },
    { id: 33, name: 'Table for 5', effective_price: 100000, currency: 'NGN', remaining: 20, quantity: 20, sold_out: false, min_purchase: 1 },
  ],
};

function mockApi(related: unknown[] = []) {
  mockedApi.get.mockImplementation((url: string) => {
    if (url === '/events/13') return Promise.resolve({ data: { data: EVENT } });
    if (url === '/events/13/related') return Promise.resolve({ data: { data: related } });
    return Promise.resolve({ data: { data: [] } });
  });
}

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={['/events/13']}>
      <CartProvider>
        <Routes>
          <Route path="/events/:eventId" element={<EventDetailPage />} />
        </Routes>
      </CartProvider>
    </MemoryRouter>,
  );
}

describe('/events/13 fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    authState.user = null;
    authState.loading = false;
  });

  it('table tier: per-table pricing, tables quantity, whole-money formatting', async () => {
    mockApi();
    renderDetail();
    expect(await screen.findByRole('heading', { name: /Lagos Sunset Live/ })).toBeInTheDocument();
    expect(screen.getByText(/Price is per table · each table seats 5/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Number of tables/)).toBeInTheDocument();
    expect(screen.getByText(/20 tables remaining of 20/)).toBeInTheDocument();
    // Whole amounts without trailing .00
    expect(screen.getAllByText(/₦100,000/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/₦100,000\.00/)).not.toBeInTheDocument();
    // Same-day range does not repeat the date
    expect(screen.getByText(/Jan 16, 2027.*6:00 PM – 11:00 PM/)).toBeInTheDocument();
  });

  it('quantity clamp explains the per-order maximum', async () => {
    mockApi();
    renderDetail();
    await screen.findByRole('heading', { name: /Lagos Sunset Live/ });
    expect(screen.getByText(/Maximum 10 tickets per order\./)).toBeInTheDocument();
    const input = screen.getByLabelText(/Quantity \(max 10\)/);
    fireEvent.change(input, { target: { value: '25' } });
    expect((input as HTMLInputElement).value).toBe('10');
    expect(screen.getByText(/Maximum 10 tickets per order\./)).toBeInTheDocument();
  });

  it('related section stays with honest empty state; self/duplicates filtered', async () => {
    mockApi([
      { id: 13, title: 'Lagos Sunset Live: Afrobeats & Highlife Night' },
      { id: 21, title: 'Other Night', start_datetime: '2027-02-01T18:00:00+01:00' },
      { id: 21, title: 'Other Night' },
    ]);
    renderDetail();
    await screen.findByRole('heading', { name: /Lagos Sunset Live/ });
    expect(await screen.findByRole('heading', { name: 'You Might Also Like' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Other Night/ })).toHaveLength(1);
  });

  it('related empty does not vanish', async () => {
    mockApi([]);
    renderDetail();
    await screen.findByRole('heading', { name: /Lagos Sunset Live/ });
    expect(await screen.findByText(/No related events yet/)).toBeInTheDocument();
  });

  it('auth loading: favorite disabled, no guest checkout flicker after add', async () => {
    authState.loading = true;
    mockApi();
    renderDetail();
    await screen.findByRole('heading', { name: /Lagos Sunset Live/ });
    expect(screen.getByRole('button', { name: /save to favorites/i })).toBeDisabled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add to cart' })[0]);
    expect(await screen.findByText('Added to your cart.')).toBeInTheDocument();
    expect(screen.queryByText(/Sign in to check out/)).not.toBeInTheDocument();
  });

  it('share falls back to clipboard when native share rejects', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      share: vi.fn().mockRejectedValue(new Error('not allowed')),
      clipboard: { writeText },
    });
    mockApi();
    renderDetail();
    await screen.findByRole('heading', { name: /Lagos Sunset Live/ });
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0][0]).toContain('/events/lagos-sunset-live-afrobeats-and-highlife-night-13');
  });

  it('helpers: money, unit, limit reason, dedupe', () => {
    expect(formatMoney(10000, 'NGN')).toBe('₦10,000');
    expect(formatMoney(10000.5, 'NGN')).toBe('₦10,000.50');
    expect(tierUnit({ name: 'Table for 5' })).toEqual({ singular: 'table', plural: 'tables', seatsPerUnit: 5 });
    expect(tierUnit({ name: 'Regular' }).singular).toBe('ticket');
    expect(tierLimitReason({ max_purchase: 10 }, { min: 1, max: 10 })).toEqual({ kind: 'per-order', limit: 10 });
    expect(tierLimitReason({ max_per_customer: 4 }, { min: 1, max: 4 }, 0)?.kind).toBe('per-customer');
    expect(dedupeRelated([{ id: 13 }, { id: 2 }, { id: 2 }], 13)).toHaveLength(1);
  });
});

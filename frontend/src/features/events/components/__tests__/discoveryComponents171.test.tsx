import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
import { api } from '../../../../lib/api';
import AvailabilityBadge from '../AvailabilityBadge';
import OrganizerCard from '../OrganizerCard';
import PricingWindow from '../PricingWindow';
import EventGrid from '../EventGrid';
import FilterSidebar from '../FilterSidebar';
import SearchBar from '../SearchBar';
import TicketTierCard from '../TicketTierCard';
vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, logout: vi.fn() }),
}));
import { CartProvider } from '../../../checkout/context/CartContext';

const mockedGet = (api as unknown as { get: ReturnType<typeof vi.fn> }).get;
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

describe('step 171 discovery components', () => {
  it('AvailabilityBadge: green/amber/red/sold-out, <5% is not sold out', () => {
    const { rerender } = render(<AvailabilityBadge ticketsAvailable={45} ticketsTotal={100} />);
    expect(screen.getByText('45 tickets left')).toHaveClass('availability-badge--green');
    rerender(<AvailabilityBadge ticketsAvailable={10} ticketsTotal={100} />);
    expect(screen.getByText('10 tickets left - limited')).toHaveClass('availability-badge--amber');
    rerender(<AvailabilityBadge ticketsAvailable={3} ticketsTotal={100} />);
    expect(screen.getByText('3 tickets left - limited')).toHaveClass('availability-badge--red');
    rerender(<AvailabilityBadge ticketsAvailable={0} ticketsTotal={100} />);
    expect(screen.getByText('Sold Out')).toBeInTheDocument();
    rerender(<AvailabilityBadge ticketsAvailable={1} ticketsTotal={100} />);
    expect(screen.getByText('1 ticket left - limited')).toBeInTheDocument();
  });

  it('OrganizerCard links to profile, truncates long bio only', () => {
    render(<MemoryRouter><OrganizerCard organizer={{ id: 7, name: 'Amaka', bio: 'Short bio' }} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Amaka' })).toHaveAttribute('href', '/o/7');
    expect(screen.getByText('Short bio')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view amaka's profile/i })).toBeInTheDocument();
  });

  it('PricingWindow shows current/next/countdown and is null-safe', () => {
    const { rerender } = render(<PricingWindow pricing={null} />);
    expect(screen.queryByText(/current price/i)).not.toBeInTheDocument();
    rerender(<PricingWindow currency="NGN" pricing={{ currentPrice: 4000, nextPrice: 6000, nextPriceChangeAt: new Date(Date.now() + 2 * 86400000).toISOString() }} />);
    expect(screen.getByText(/current price/i)).toBeInTheDocument();
    expect(screen.getByText(/next price/i)).toBeInTheDocument();
    expect(screen.getByText(/price changes in 2 days/i)).toBeInTheDocument();
  });

  it('EventGrid loading/empty/error/load-more states', () => {
    const onLoadMore = vi.fn();
    const ev = { id: 1, title: 'Gig', venue_name: 'Hall', start_datetime: '2027-01-01T19:00:00Z', capacity: 100, tickets_remaining: 50, ticket_tiers: [] } as never;
    const { rerender } = render(<EventGrid events={[]} isLoading hasMore={false} />);
    expect(screen.getByRole('status', { name: /loading events/i })).toBeInTheDocument();
    rerender(<EventGrid events={[]} isLoading={false} hasMore={false} />);
    expect(screen.getByText('No events found.')).toBeInTheDocument();
    rerender(<EventGrid events={[]} isLoading={false} hasMore={false} error="Boom" onRetry={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    rerender(<EventGrid events={[ev]} isLoading={false} hasMore onLoadMore={onLoadMore} />);
    expect(screen.getAllByText('Gig')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('FilterSidebar emits single category, date vocab, custom dates, clear', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <FilterSidebar currentFilters={{}} onChange={onChange}
        availableCategories={[{ id: 1, slug: 'music', name: 'Music', events_count: 4 }]} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /music/i }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'music' }));
    fireEvent.click(screen.getByRole('button', { name: /this week/i }));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ dateRange: 'week' }));
    rerender(<FilterSidebar currentFilters={{ dateRange: 'custom', category: 'music' }} onChange={onChange} availableCategories={[]} />);
    fireEvent.change(screen.getByLabelText(/start date/i), { target: { value: '2027-01-01' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ startDate: '2027-01-01', category: 'music' }));
    fireEvent.click(screen.getByRole('button', { name: /clear filters/i }));
    expect(onChange).toHaveBeenLastCalledWith({ minPrice: 0, maxPrice: 100000 });
  });

  it('SearchBar debounces autocomplete, shows organizer, Enter selects', async () => {
    mockedGet.mockResolvedValue({ data: { data: [{ id: 9, title: 'Jazz Night', organizer_name: 'Amaka', start_datetime: '2027-01-10T18:00:00Z' }] } });
    const onSearch = vi.fn();
    render(<MemoryRouter><SearchBar onSearch={onSearch} placeholder="Find" /></MemoryRouter>);
    const input = screen.getByRole('combobox');
    expect(input).toHaveAttribute('placeholder', 'Find');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'jazz' } });
    expect(await screen.findByRole('option', { name: /jazz night/i })).toBeInTheDocument();
    expect(screen.getByText(/Amaka/)).toBeInTheDocument();
    expect(mockedGet).toHaveBeenCalledWith('/events/public/search', { params: { q: 'jazz' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSearch).toHaveBeenCalledWith(expect.objectContaining({ id: 9 }));
  });

  it('TicketTierCard onSelect does not also add to cart (no double-add)', async () => {
    const onSelect = vi.fn().mockResolvedValue(undefined);
    render(
      <CartProvider>
        <TicketTierCard tier={{ id: 11, name: 'Regular', price: 5000, currency: 'NGN', quantity: 100, sold_count: 90, available_count: 10 }} onSelect={onSelect} />
      </CartProvider>,
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /add regular ticket/i }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(JSON.parse(localStorage.getItem('cart') || '[]')).toHaveLength(0);
  });
});

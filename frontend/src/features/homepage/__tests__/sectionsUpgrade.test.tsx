import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const hooks = vi.hoisted(() => ({
  trending: { data: [] as unknown[], isLoading: false, isError: false, refetch: vi.fn() },
  upcoming: { data: [] as unknown[], isLoading: false, isError: false, refetch: vi.fn() },
  categories: { data: [] as unknown[], isLoading: false, isError: false, refetch: vi.fn() },
}));
vi.mock('../hooks/useHomepageData', () => ({
  useTrendingEvents: () => hooks.trending,
  useUpcomingEvents: () => hooks.upcoming,
  useCategories: () => hooks.categories,
}));

// @ts-ignore JSX sections
import TrendingSection from '../sections/TrendingSection';
// @ts-ignore JSX sections
import UpcomingEventsSection from '../sections/UpcomingEventsSection';
// @ts-ignore JSX sections
import CategorySection from '../sections/CategorySection';
// @ts-ignore JSX sections
import DiscoverySection from '../sections/DiscoverySection';

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);
const EVENT = {
  id: 1,
  title: 'Lagos Jazz Night',
  start_datetime: '2027-01-10T18:00:00+01:00',
  venue_name: 'Eko Convention Centre',
  tickets_remaining: 10,
};

describe('homepage sections: error vs empty, honest prices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hooks.trending = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    hooks.upcoming = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    hooks.categories = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
  });

  it('trending error shows unavailable + retry, not a silent vanish', () => {
    hooks.trending.isError = true;
    wrap(<TrendingSection />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Trending events are unavailable/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(hooks.trending.refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/No trending events yet/)).not.toBeInTheDocument();
  });

  it('trending empty shows an honest no-events message with a browse link', () => {
    wrap(<TrendingSection />);
    expect(screen.getByText(/No trending events yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse events' })).toHaveAttribute('href', '/events');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('upcoming error and empty are distinct', () => {
    hooks.upcoming.isError = true;
    const { unmount } = wrap(<UpcomingEventsSection />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Upcoming events are unavailable/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(hooks.upcoming.refetch).toHaveBeenCalledTimes(1);
    unmount();

    hooks.upcoming.isError = false;
    wrap(<UpcomingEventsSection />);
    expect(screen.getByText(/No upcoming events yet/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('category error offers retry; category empty hides the section cleanly', () => {
    hooks.categories.isError = true;
    const { unmount } = wrap(<CategorySection />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Categories are unavailable/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(hooks.categories.refetch).toHaveBeenCalledTimes(1);
    unmount();

    hooks.categories.isError = false;
    const { container } = wrap(<CategorySection />);
    expect(container).toBeEmptyDOMElement();
  });

  it('unknown price is never labelled Free; known zero is', () => {
    hooks.trending.data = [
      { ...EVENT, id: 1, title: 'Unknown Price Gig', ticket_price: null },
      { ...EVENT, id: 2, title: 'Free Gig', ticket_price: 0 },
      { ...EVENT, id: 3, title: 'Priced Gig', ticket_price: 5000 },
    ];
    wrap(<TrendingSection />);
    expect(screen.getByText('See tickets')).toBeInTheDocument();
    expect(screen.getAllByText('Free')).toHaveLength(1);
    // No currency from the API: bare amount, never an invented naira sign.
    expect(screen.getByText('5,000')).toBeInTheDocument();
    expect(screen.queryByText(/₦/)).not.toBeInTheDocument();
  });

  it('upcoming unknown price shows See tickets, not Free', () => {
    hooks.upcoming.data = [{ ...EVENT, ticket_price: null }];
    wrap(<UpcomingEventsSection />);
    expect(screen.getByText('See tickets')).toBeInTheDocument();
    expect(screen.queryByText('Free')).not.toBeInTheDocument();
  });

  it('discovery does not duplicate categories (category section + footer own them)', () => {
    hooks.categories.data = [{ id: 1, slug: 'music', name: 'Music', events_count: 2 }];
    wrap(<DiscoverySection />);
    expect(screen.queryByText('Category')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Music' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /filters/i })).toBeInTheDocument();
  });
});

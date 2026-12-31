import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
vi.mock('../../auth/context/AuthContext', () => ({ useAuthContext: () => ({ user: null }) }));
vi.mock('../../checkout/context/CartContext', () => ({ useCartContext: () => ({ cart: [] }) }));
// @ts-ignore JSX
import HeroSection from '../sections/HeroSection';
// @ts-ignore JSX
import TrendingSection from '../sections/TrendingSection';
// @ts-ignore JSX
import Header from '../Header';
const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('homepage polish 2026-12-30', () => {
  it('search is hero main action, host is text link, copy only real categories', () => {
    wrap(<HeroSection categoryNames={['Concerts', 'Festivals']} />);
    expect(screen.getByLabelText(/Search events/)).toBeTruthy();
    expect(screen.getByText(/Discover concerts, festivals/)).toBeTruthy();
    expect(screen.queryByText(/comedy, sports/)).toBeNull();
    const host = screen.getByRole('link', { name: 'Host an event' });
    expect(host.className).not.toMatch(/btn-hero/);
  });
  it('Lagos event time renders in event timezone, broken image falls back branded', () => {
    hooks.trending.data = [{ id: 13, title: 'Lagos Sunset Live', start_datetime: '2027-01-16T18:00:00+01:00', timezone: 'Africa/Lagos', venue_name: 'Harbour Point', category: 'Concert', banner_image_url: 'https://x/broken.jpg', ticket_price: 10000, tickets_remaining: 10 }];
    const { container } = wrap(<TrendingSection />);
    expect(screen.getByText(/6:00 PM/)).toBeTruthy();
    const img = container.querySelector('img.event-image')!;
    fireEvent.error(img);
    expect(container.querySelector('.event-image--placeholder')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Lagos Sunset Live/ })).toBeTruthy();
  });
  it('header ticket/cart icon has accessible label', () => {
    wrap(<Header />);
    expect(screen.getAllByRole('link', { name: /^Cart/ }).length).toBeGreaterThan(0);
  });
  it('mobile CSS: trust 2x2, kicker one line, compact hero', () => {
    const css = readFileSync(resolve(__dirname, '../homepage.css'), 'utf8');
    expect(css).toMatch(/\.hero-kicker \{ white-space: nowrap/);
    expect(css).toMatch(/trust-features \{ grid-template-columns: repeat\(2/);
  });
});

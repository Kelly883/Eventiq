import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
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
  useHomepageData: () => ({ data: { events: [], categories: [] } }),
}));

const auth = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: auth.user }),
}));

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ data: { data: [] } })), post: vi.fn() },
  showToast: vi.fn(),
}));

// @ts-ignore JSX modules
import Homepage from '../Homepage';
// @ts-ignore JSX modules
import Header from '../Header';
// @ts-ignore JSX modules
import DiscoverySection from '../sections/DiscoverySection';
// @ts-ignore JSX modules
import TrendingSection from '../sections/TrendingSection';
// @ts-ignore JSX modules
import UpcomingEventsSection from '../sections/UpcomingEventsSection';

const wrap = (ui: React.ReactNode, route = '/') =>
  render(<MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>);

const inDays = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
};

const EVENT = {
  id: 1,
  title: 'Lagos Jazz Night',
  start_datetime: inDays(2),
  venue_name: 'Eko Convention Centre',
  tickets_remaining: null as number | null,
  ticket_price: 5000,
  category: 'Music',
};

describe('homepage mobile UX brief', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = null;
    hooks.trending = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    hooks.upcoming = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    hooks.categories = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
  });

  it('1. Categories nav scrolls to the category section, Discover opens /events', () => {
    hooks.categories.data = [{ id: 1, slug: 'music', name: 'Music', events_count: 1 }];
    wrap(<Header hasCategories />);
    expect(screen.getByRole('link', { name: 'Discover' })).toHaveAttribute('href', '/events');
    const categories = screen.getAllByRole('link', { name: 'Categories' });
    expect(categories.length).toBeGreaterThanOrEqual(1);
    categories.forEach((link) => expect(link).toHaveAttribute('href', '/#categories'));
  });

  it('1b. homepage arriving with #categories (from another page) scrolls to the section', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    hooks.trending.data = [EVENT];
    hooks.categories.data = [{ id: 1, slug: 'music', name: 'Music', events_count: 1 }];
    const { container } = wrap(<Homepage />, '/#categories');
    expect(container.querySelector('#categories')).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it('2. unknown ticket count says Check availability, never Tickets available', () => {
    hooks.trending.data = [EVENT];
    hooks.upcoming.data = [{ ...EVENT, id: 2, title: 'Abuja Food Fest' }];
    const { unmount } = wrap(<TrendingSection />);
    expect(screen.getByText('Check availability')).toBeInTheDocument();
    expect(screen.queryByText('Tickets available')).not.toBeInTheDocument();
    unmount();
    wrap(<UpcomingEventsSection />);
    expect(screen.getByText('Check availability')).toBeInTheDocument();
    expect(screen.queryByText('Tickets available')).not.toBeInTheDocument();
  });

  it('3. mobile search: one box, location+date under Filters toggle, no duplicate date controls', () => {
    wrap(<DiscoverySection />);
    const toggle = screen.getByRole('button', { name: /filters/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const panelId = toggle.getAttribute('aria-controls');
    expect(panelId).toBeTruthy();
    const panel = document.getElementById(panelId as string);
    expect(panel).not.toBeNull();
    expect(panel?.querySelector('input[name="location"]')).not.toBeNull();
    expect(panel?.querySelector('input[name="date"]')).not.toBeNull();
    // Exactly one date control in the whole section (no When chips duplicating it).
    expect(document.querySelectorAll('input[type="date"]')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'This week' })).not.toBeInTheDocument();
    expect(screen.queryByText('When')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('4. trending renders right after search in the populated homepage', () => {
    hooks.trending.data = [EVENT];
    hooks.upcoming.data = [{ ...EVENT, id: 2, title: 'Abuja Food Fest' }];
    const { container } = wrap(<Homepage />);
    const order = Array.from(
      container.querySelectorAll('.discovery-section, .trending-section, .category-section'),
    ).map((el) => el.className);
    expect(order[0]).toContain('discovery-section');
    expect(order[1]).toContain('trending-section');
  });

  it('5. no events: one Be the first to host block, no repeated empty sections', () => {
    wrap(<Homepage />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /Be the first to host an event/i,
    );
    expect(screen.queryByText(/No trending events yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No upcoming events yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Have an event\? Sell tickets/)).not.toBeInTheDocument();
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });

  it('5b. error state keeps Retry and is not the empty block', () => {
    hooks.trending.isError = true;
    hooks.upcoming.isError = true;
    wrap(<Homepage />);
    expect(screen.queryByText(/Be the first to host an event/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBeGreaterThan(0);
  });

  it('6. Live this week only when every trending event starts within 7 days', () => {
    hooks.trending.data = [EVENT];
    const { unmount } = wrap(<TrendingSection />);
    expect(screen.getByText('Live this week')).toBeInTheDocument();
    unmount();

    hooks.trending.data = [{ ...EVENT, start_datetime: inDays(30) }];
    wrap(<TrendingSection />);
    expect(screen.queryByText('Live this week')).not.toBeInTheDocument();
    expect(screen.getByText('Popular events')).toBeInTheDocument();
  });

  it('7. no-image event gets a branded category placeholder, not stock', () => {
    hooks.trending.data = [{ ...EVENT, image_url: null, banner_image_url: null, image: null }];
    const { container } = wrap(<TrendingSection />);
    expect(container.innerHTML).not.toContain('unsplash');
    const placeholder = container.querySelector('.event-image--placeholder');
    expect(placeholder).not.toBeNull();
    expect(placeholder?.textContent).toMatch(/music/i);
  });

  it('css: 360px-first search, shorter mobile hero, filters panel hidden until open', () => {
    const css = readFileSync(resolve(__dirname, '../homepage.css'), 'utf8');
    const mobile = css.slice(css.indexOf('@media (max-width: 768px)'));
    // Shorter than the previous 440px mobile hero floor.
    expect(mobile).toMatch(/\.homepage \.hero\s*\{[^}]*min-height:\s*3[0-9]\dpx/);
    // Filters panel collapsed on mobile unless open; toggle only on mobile.
    expect(mobile).toMatch(/\.homepage \.search-filters\s*\{[^}]*display:\s*none/);
    expect(mobile).toMatch(/\.homepage \.search-filters\.is-open\s*\{[^}]*display:\s*(grid|block|flex)/);
    expect(css).toMatch(/\.homepage \.btn-filters-toggle\s*\{[^}]*display:\s*none/);
    expect(mobile).toMatch(/\.homepage \.btn-filters-toggle\s*\{[^}]*display:\s*(inline-flex|flex)/);
    // 16px inputs on mobile (no iOS zoom), category anchor clears the header.
    expect(mobile).toMatch(/\.homepage \.search-input\s*\{[^}]*font-size:\s*16px/);
    expect(css).toMatch(/#categories\s*\{[^}]*scroll-margin-top/);
  });
});

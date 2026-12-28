import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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
import Footer from '../Footer';
// @ts-ignore JSX modules
import TrustSection from '../sections/TrustSection';
// @ts-ignore JSX modules
import TrendingSection from '../sections/TrendingSection';
// @ts-ignore JSX modules
import UpcomingEventsSection from '../sections/UpcomingEventsSection';
// @ts-ignore JSX modules
import DiscoverySection from '../sections/DiscoverySection';

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);
const EVENT = {
  id: 1,
  title: 'Lagos Jazz Night',
  start_datetime: '2027-01-10T18:00:00+01:00',
  venue_name: 'Eko Convention Centre',
  tickets_remaining: 10,
  ticket_price: 5000,
  currency: 'USD',
};

describe('homepage fix: empty-aware, dedupe, honest trust', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = null;
    hooks.trending = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    hooks.upcoming = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    hooks.categories = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
  });

  it('empty catalogue: organizer-first hero, no dead search/trending/upcoming sections', () => {
    wrap(<Homepage />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/first to host an event/i);
    expect(screen.queryByText(/No trending events yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No upcoming events yet/)).not.toBeInTheDocument();
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    // Trust + newsletter + organizer CTA remain actionable.
    expect(screen.getByText(/Why EventIQ/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /create an event/i }).length).toBeGreaterThan(0);
  });

  it('populated catalogue: normal funnel with search and sections', () => {
    hooks.trending.data = [EVENT];
    hooks.upcoming.data = [{ ...EVENT, id: 2, title: 'Abuja Food Fest' }];
    wrap(<Homepage />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Make plans worth remembering/);
    expect(screen.getByRole('search')).toBeInTheDocument();
    expect(screen.getByText('Trending now')).toBeInTheDocument();
    expect(screen.getByText(/Upcoming events/)).toBeInTheDocument();
  });

  it('error state is not treated as empty catalogue', () => {
    hooks.trending.isError = true;
    hooks.upcoming.isError = true;
    wrap(<Homepage />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Make plans worth remembering/);
    expect(screen.getByText(/Trending events are unavailable/)).toBeInTheDocument();
  });

  it('header nav: Discover opens /events, Categories scrolls to the section', () => {
    hooks.categories.data = [{ id: 1, slug: 'music', name: 'Music', events_count: 2 }];
    wrap(<Header hasCategories />);
    expect(screen.getByRole('link', { name: 'Discover' })).toHaveAttribute('href', '/events');
    screen
      .getAllByRole('link', { name: 'Categories' })
      .forEach((link) => expect(link).toHaveAttribute('href', '/#categories'));
  });

  it('discovery does not duplicate category chips (categories live in category section + footer)', () => {
    hooks.categories.data = [{ id: 1, slug: 'music', name: 'Music', events_count: 2 }];
    wrap(<DiscoverySection />);
    expect(screen.queryByRole('link', { name: 'Music' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /filters/i })).toBeInTheDocument();
  });

  it('upcoming excludes trending events; hides when everything already shown', () => {
    hooks.trending.data = [EVENT];
    hooks.upcoming.data = [EVENT, { ...EVENT, id: 2, title: 'Abuja Food Fest' }];
    const { unmount } = wrap(<UpcomingEventsSection />);
    expect(screen.queryByText('Lagos Jazz Night')).not.toBeInTheDocument();
    expect(screen.getByText('Abuja Food Fest')).toBeInTheDocument();
    unmount();

    hooks.upcoming.data = [EVENT];
    const { container } = wrap(<UpcomingEventsSection />);
    expect(container).toBeEmptyDOMElement();
  });

  it('price uses event currency, never hardcoded naira', () => {
    hooks.trending.data = [EVENT];
    wrap(<TrendingSection />);
    expect(screen.getByText('$5,000')).toBeInTheDocument();
    expect(screen.queryByText(/₦/)).not.toBeInTheDocument();
  });

  it('no-image event gets a labelled gradient, not stock photography', () => {
    hooks.trending.data = [{ ...EVENT, image_url: null, banner_image_url: null, image: null }];
    const { container } = wrap(<TrendingSection />);
    expect(container.innerHTML).not.toContain('unsplash');
    expect(screen.getByText(/Event image coming soon/i)).toBeInTheDocument();
  });

  it('trust copy does not promise instant inbox delivery', () => {
    wrap(<TrustSection />);
    expect(screen.queryByText(/Instant delivery/)).not.toBeInTheDocument();
    expect(screen.queryByText(/lands in your inbox the moment you pay/)).not.toBeInTheDocument();
    expect(screen.getByText(/available in your account/i)).toBeInTheDocument();
  });

  it('footer: no generic social links, organizer links gated for guests', () => {
    const { container } = wrap(<Footer />);
    expect(container.innerHTML).not.toContain('https://x.com');
    expect(container.innerHTML).not.toContain('https://instagram.com');
    expect(container.innerHTML).not.toContain('https://facebook.com');
    expect(screen.queryByRole('link', { name: 'Organizer Dashboard' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Payouts' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create an Event' })).toBeInTheDocument();
  });

  it('footer: organizer sees dashboard + payouts links', () => {
    auth.user = { name: 'Org', roles: [{ name: 'organizer' }] };
    wrap(<Footer />);
    expect(screen.getByRole('link', { name: 'Organizer Dashboard' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Payouts' })).toBeInTheDocument();
  });

  it('css: indigo tokens scoped to .homepage, 44px header targets, compressed mobile hero', () => {
    const css = readFileSync(
      resolve(__dirname, '../homepage.css'),
      'utf8',
    );
    expect(css).not.toContain('#FF6B6B');
    expect(css).toMatch(/\.homepage\s*\{[^}]*--color-primary:\s*#4f46e5/i);
    expect(css).not.toMatch(/:root\s*\{[^}]*--color-primary/);
    expect(css).toMatch(/\.homepage \.btn-primary\s*\{[^}]*min-height:\s*44px/);
    expect(css).toMatch(/\.homepage \.btn-text\s*\{[^}]*min-height:\s*44px/);
    // Mobile hero compressed below the old 560px floor.
    const mobile = css.slice(css.indexOf('@media (max-width: 768px)'));
    expect(mobile).toMatch(/\.homepage \.hero\s*\{[^}]*min-height:\s*3\d\dpx/);
    expect(mobile).not.toContain('min-height: 560px');
  });
});

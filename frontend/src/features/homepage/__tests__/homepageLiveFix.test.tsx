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
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null }),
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

const wrap = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('homepage live fix', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hooks.trending = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    hooks.upcoming = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
    hooks.categories = { data: [], isLoading: false, isError: false, refetch: vi.fn() };
  });

  it('loading: neutral skeleton hero, no populated promise or search flash', () => {
    hooks.trending.isLoading = true;
    hooks.upcoming.isLoading = true;
    const { container } = wrap(<Homepage />);
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();
    expect(screen.queryByText(/Make plans worth remembering/)).not.toBeInTheDocument();
    expect(screen.queryByText(/first to host an event/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    expect(screen.queryByText('Trending now')).not.toBeInTheDocument();
    expect(screen.getByText(/Loading events/i)).toBeInTheDocument();
  });

  it('categories nav hidden when no categories, shown when they exist', () => {
    const { unmount } = wrap(<Header />);
    expect(screen.queryByRole('link', { name: 'Categories' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Discover' })).toHaveAttribute('href', '/events');
    unmount();
    wrap(<Header hasCategories />);
    screen.getAllByRole('link', { name: 'Categories' })
      .forEach((l) => expect(l).toHaveAttribute('href', '/#categories'));
  });

  it('empty hero: attendee notify CTA anchors to newsletter form', () => {
    const { container } = wrap(<Homepage />);
    const notify = screen.getByRole('link', { name: /notify me when events launch/i });
    expect(notify).toHaveAttribute('href', '#newsletter');
    expect(container.querySelector('#newsletter')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Browse events' })).not.toBeInTheDocument();
  });

  it('footer balanced, no dead privacy link (no such route)', () => {
    wrap(<Footer />);
    expect(screen.queryByRole('link', { name: /privacy/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Become an Organizer' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contact Us' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Terms of Service' })).toBeInTheDocument();
  });

  it('descriptive title + meta description', () => {
    const html = readFileSync(resolve(__dirname, '../../../../index.html'), 'utf8');
    expect(html).toMatch(/<title>EventIQ — [^<]+<\/title>/);
    expect(html).toMatch(/name="description"/);
  });

  it('css: logo tagline cropped at small sizes, kicker contrast, scroll margins', () => {
    const css = readFileSync(resolve(__dirname, '../homepage.css'), 'utf8');
    expect(css).toMatch(/\.homepage \.brand-logo\s*\{[^}]*object-fit:\s*contain/);
    expect(css).toMatch(/\.homepage \.hero-kicker\s*\{[^}]*text-shadow/);
    expect(css).toMatch(/#newsletter\s*\{[^}]*scroll-margin-top/);
    expect(css).toMatch(/\.hero--loading/);
  });

  it('app: scroll resets on route change, hash navigation preserved', () => {
    const app = readFileSync(resolve(__dirname, '../../../App.jsx'), 'utf8');
    expect(app).toMatch(/ScrollToTop/);
    expect(app).toMatch(/window\.scrollTo\(0, 0\)/);
    expect(app).toMatch(/location\.hash/);
  });
});

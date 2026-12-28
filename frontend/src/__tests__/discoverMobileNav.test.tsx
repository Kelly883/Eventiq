import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, loading: false, logout: vi.fn() }),
}));
vi.mock('../lib/api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ data: { data: [] } })) },
  showToast: vi.fn(),
}));

// @ts-ignore JSX component
import AttendeeLayout from '../features/dashboard/components/AttendeeLayout';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

/**
 * Discover-events navigation regression: /events used to render the
 * App header AND AttendeeLayout's top bar AND the bottom nav, with
 * every destination duplicated. AttendeeLayout is now the single
 * nav system on /events* (App header hidden there); its link row is
 * lg-only so it cannot clip, and the slim bar keeps logo/cart/sign-in.
 * jsdom has no layout, so pin the responsive class invariants.
 */
describe('discover page mobile navigation', () => {
  it('single slim top bar on /events, link row lg-only, bottom nav intact', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/events']}>
        <AttendeeLayout><div>body</div></AttendeeLayout>
      </MemoryRouter>,
    );
    expect(container.querySelectorAll('header')).toHaveLength(1);
    const header = container.querySelector('header');
    expect(header?.className).not.toContain('hidden');
    const nav = screen.getByRole('navigation', { name: 'Dashboard' });
    expect(nav.className).toContain('hidden');
    expect(nav.className).toContain('lg:flex');
    expect(screen.getAllByRole('link', { name: /sign in/i })).toHaveLength(1);
    // Bottom nav remains the mobile section navigation.
    expect(screen.getByRole('navigation', { name: 'Attendee navigation' })).toBeInTheDocument();
  });

  it('keeps a slim actions-only top bar on other attendee pages (no clipped link row)', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AttendeeLayout><div>body</div></AttendeeLayout>
      </MemoryRouter>,
    );
    const header = container.querySelector('header');
    expect(header?.className).not.toContain('hidden');
    const nav = screen.getByRole('navigation', { name: 'Dashboard' });
    // Link row is desktop-only; mobile uses the bottom nav + account menu.
    expect(nav.className).toContain('hidden');
    expect(nav.className).toContain('lg:flex');
    // Trimmed link set fits without horizontal scrolling (it used to
    // overflow even at 1920px); links never squeeze/wrap.
    expect(nav.className).toContain('min-w-0');
    expect(nav.className).toContain('flex-1');
    expect(nav.className).not.toContain('overflow-x-auto');
    const links = nav.querySelectorAll('a');
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.className).toContain('shrink-0');
      expect(link.className).toContain('whitespace-nowrap');
    }
  });

  it('browse page renders the breadcrumb card only when a category is selected', () => {
    const page = src('src/features/events/pages/EventBrowsePage.jsx');
    expect(page).toContain('{category && (');
    expect(page).not.toMatch(/Breadcrumb Navigation \*\/\}\s*<nav/);
  });
});

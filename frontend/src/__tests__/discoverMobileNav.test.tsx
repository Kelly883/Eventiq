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
 * Discover-events mobile screenshot regression: /events rendered the
 * app header (logo + Cart + hamburger) AND AttendeeLayout's top link
 * row (Dashboard / Browse Events / Calendar clipped to "C" / Log in)
 * AND the bottom nav — triple navigation with the middle row clipped.
 * jsdom has no layout, so pin the responsive class invariants.
 */
describe('discover page mobile navigation', () => {
  it('hides the attendee top bar on mobile where the app header already renders (/events*)', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/events']}>
        <AttendeeLayout><div>body</div></AttendeeLayout>
      </MemoryRouter>,
    );
    const header = container.querySelector('header');
    expect(header?.className).toContain('hidden');
    expect(header?.className).toContain('md:block');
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
    expect(nav.className).toContain('md:flex');
    expect(nav.className).not.toContain('overflow-x-auto');
  });

  it('browse page renders the breadcrumb card only when a category is selected', () => {
    const page = src('src/features/events/pages/EventBrowsePage.jsx');
    expect(page).toContain('{category && (');
    expect(page).not.toMatch(/Breadcrumb Navigation \*\/\}\s*<nav/);
  });
});

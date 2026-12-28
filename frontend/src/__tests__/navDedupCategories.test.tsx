import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const authState = vi.hoisted(() => ({ user: null as any }));
vi.mock('../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: authState.user, loading: false, logout: vi.fn() }),
}));
vi.mock('../lib/api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ data: { data: [] } })) },
  showToast: vi.fn(),
}));

// @ts-ignore JSX component
import AttendeeLayout from '../features/dashboard/components/AttendeeLayout';
import FilterSidebar from '../features/events/components/FilterSidebar';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('duplicated nav + categories wording', () => {
  it('App header does not render on /events* (AttendeeLayout is the single nav)', () => {
    const app = src('src/App.jsx');
    expect(app).toContain("!location.pathname.startsWith('/events')");
  });

  it('guest on /events: one header, public links only, single Sign in, bottom nav intact', () => {
    authState.user = null;
    const { container } = render(
      <MemoryRouter initialEntries={['/events']}>
        <AttendeeLayout><div>body</div></AttendeeLayout>
      </MemoryRouter>,
    );
    expect(container.querySelectorAll('header')).toHaveLength(1);
    expect(container.querySelector('header')?.className).not.toContain('hidden');
    expect(screen.getAllByRole('link', { name: /sign in/i })).toHaveLength(1);
    // Header nav (desktop row) must not offer login-walled destinations to guests.
    const headerNav = screen.getByRole('navigation', { name: 'Dashboard' });
    expect(headerNav.querySelector('a[href="/dashboard"]')).toBeNull();
    expect(headerNav.querySelector('a[href="/my-tickets"]')).toBeNull();
    expect(headerNav.querySelector('a[href="/settings"]')).toBeNull();
    expect(headerNav.querySelector('a[href="/events"]')).not.toBeNull();
    expect(headerNav.querySelector('a[href="/events/calendar"]')).not.toBeNull();
    // Cart is a labelled header action, not a nav-row link.
    expect(headerNav.querySelector('a[href="/cart"]')).toBeNull();
    expect(screen.getByRole('link', { name: /^Cart/ })).toHaveAttribute('href', '/cart');
    expect(screen.getByRole('navigation', { name: 'Attendee navigation' })).toBeInTheDocument();
  });

  it('signed-in on /events/calendar: each destination once in header nav', () => {
    authState.user = { id: 'u1', name: 'Ada', roles: [{ name: 'attendee' }] };
    render(
      <MemoryRouter initialEntries={['/events/calendar']}>
        <AttendeeLayout><div>body</div></AttendeeLayout>
      </MemoryRouter>,
    );
    const headerNav = screen.getByRole('navigation', { name: 'Dashboard' });
    for (const href of ['/dashboard', '/events', '/events/calendar', '/my-tickets', '/favorites']) {
      expect(headerNav.querySelectorAll(`a[href="${href}"]`)).toHaveLength(1);
    }
    expect(screen.queryByRole('link', { name: /sign in/i })).toBeNull();
  });

  it('categories successful-empty says No categories yet, not unavailable', () => {
    render(
      <FilterSidebar currentFilters={{}} onChange={vi.fn()} availableCategories={[]} {...({ categoriesState: 'ready' } as any)} />,
    );
    expect(screen.getByText(/No categories yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Categories unavailable/)).toBeNull();
  });

  it('categories failed fetch reserves unavailable wording', () => {
    render(
      <FilterSidebar currentFilters={{}} onChange={vi.fn()} availableCategories={[]} {...({ categoriesState: 'error' } as any)} />,
    );
    expect(screen.getByText(/Categories unavailable right now/)).toBeInTheDocument();
  });

  it('categories loading is distinct from empty/error', () => {
    render(
      <FilterSidebar currentFilters={{}} onChange={vi.fn()} availableCategories={[]} {...({ categoriesState: 'loading' } as any)} />,
    );
    expect(screen.getByText(/Loading categories/)).toBeInTheDocument();
    expect(screen.queryByText(/Categories unavailable/)).toBeNull();
    expect(screen.queryByText(/No categories yet/)).toBeNull();
  });
});

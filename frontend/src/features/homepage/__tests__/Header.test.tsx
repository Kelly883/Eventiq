import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const auth = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: auth.user }),
}));

// @ts-ignore -- Header is a JSX module without type declarations
import Header from '../Header';

const userWithRoles = (...roles: string[]) => ({
  name: 'Test User',
  roles: roles.map((name) => ({ name })),
});

describe('homepage Header dashboard link', () => {
  beforeEach(() => {
    auth.user = null;
  });

  it.each([
    [['organizer'], 'Organizer Dashboard', '/dashboard/organizer'],
    [['organizer', 'venue_staff'], 'Organizer Dashboard', '/dashboard/organizer'],
    [['admin', 'organizer'], 'Admin Dashboard', '/admin'],
    [['venue_staff'], 'Venue Dashboard', '/venue/dashboard'],
    [['attendee'], 'Dashboard', '/dashboard'],
  ])('roles %j link to %s', (roles, label, href) => {
    auth.user = userWithRoles(...(roles as string[]));
    render(
      <MemoryRouter>
        <Header />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: label as string })).toHaveAttribute('href', href);
  });

  it('links to the calendar from the desktop nav', () => {
    render(
      <MemoryRouter>
        <Header />
      </MemoryRouter>,
    );
    const calendarLinks = screen.getAllByRole('link', { name: 'Calendar' });
    expect(calendarLinks.length).toBeGreaterThanOrEqual(1);
    calendarLinks.forEach((link) =>
      expect(link).toHaveAttribute('href', '/events/calendar'),
    );
  });

  it('shows sign in / create account when logged out', () => {
    render(
      <MemoryRouter>
        <Header />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /dashboard/i })).not.toBeInTheDocument();
  });
});

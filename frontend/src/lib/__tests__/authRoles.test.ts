import { describe, it, expect } from 'vitest';
import { getDashboardTarget, getDashboardLabel } from '../authRoles';

describe('dashboard target precedence', () => {
  it.each([
    [['admin'], '/admin', 'Admin Dashboard'],
    [['admin', 'organizer'], '/admin', 'Admin Dashboard'],
    [['admin', 'venue_staff'], '/admin', 'Admin Dashboard'],
    [['organizer'], '/dashboard/organizer', 'Organizer Dashboard'],
    [['organizer', 'venue_staff'], '/dashboard/organizer', 'Organizer Dashboard'],
    [['venue_staff'], '/venue/dashboard', 'Venue Dashboard'],
    [['attendee'], '/dashboard', 'Dashboard'],
    [[], '/dashboard', 'Dashboard'],
  ])('roles %j -> %s (%s)', (roles, target, label) => {
    expect(getDashboardTarget(roles as string[])).toBe(target);
    expect(getDashboardLabel(roles as string[])).toBe(label);
  });

  it('accepts a user object', () => {
    const user = { roles: [{ name: 'venue_staff' }, { name: 'organizer' }] };
    expect(getDashboardTarget(user)).toBe('/dashboard/organizer');
  });
});

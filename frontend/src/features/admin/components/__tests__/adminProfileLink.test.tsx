import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// @ts-ignore plain JSX
import { AdminHeader } from '../common/AdminHeader';

function openAccountMenu(user: unknown) {
  render(
    <MemoryRouter>
      <AdminHeader user={user} sectionLabel="Dashboard" onLogout={vi.fn()} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: /kelechi/i }));
}

describe('admin account menu profile link', () => {
  it('admin without organizer role: My Profile goes to account settings, never the organizer-only profile', () => {
    openAccountMenu({ name: 'kelechi', roles: [{ name: 'admin' }, { name: 'superadmin' }] });
    const profile = screen.getByRole('menuitem', { name: 'My Profile' });
    expect(profile).toHaveAttribute('href', '/settings/account');
    // /my/profile is organizer-gated (403 for this admin) — it must
    // not be offered at all.
    expect(screen.queryByRole('menuitem', { name: /organizer profile/i })).toBeNull();
    expect(document.querySelector('a[href="/my/profile"]')).toBeNull();
  });

  it('admin who is also an organizer keeps My Profile plus a separate Organizer Profile', () => {
    openAccountMenu({ name: 'kelechi', roles: [{ name: 'admin' }, { name: 'organizer' }] });
    expect(screen.getByRole('menuitem', { name: 'My Profile' }))
      .toHaveAttribute('href', '/settings/account');
    expect(screen.getByRole('menuitem', { name: 'Organizer Profile' }))
      .toHaveAttribute('href', '/my/profile');
  });

  it('role given as a plain string is honoured too', () => {
    openAccountMenu({ name: 'kelechi', role: 'organizer', roles: ['admin', 'organizer'] });
    expect(screen.getByRole('menuitem', { name: 'Organizer Profile' }))
      .toHaveAttribute('href', '/my/profile');
  });
});

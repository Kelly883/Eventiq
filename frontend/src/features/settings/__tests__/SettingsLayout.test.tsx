import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const logout = vi.fn(async () => {});
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { name: 'Ada Attendee', email: 'ada@example.com', roles: [{ name: 'attendee' }] },
    logout,
  }),
}));

import SettingsLayout from '../components/SettingsLayout';
import SettingsNotFoundPage from '../pages/SettingsNotFoundPage';

const renderLayout = (path = '/settings/account') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/settings" element={<SettingsLayout />}>
          <Route path="account" element={<div>Account page</div>} />
          <Route path="notifications" element={<div>Notifications page</div>} />
          <Route path="offline-sync" element={<div>Offline page</div>} />
          <Route path="*" element={<SettingsNotFoundPage />} />
        </Route>
        <Route path="/login" element={<div>Login page</div>} />
      </Routes>
    </MemoryRouter>,
  );

describe('SettingsLayout', () => {
  beforeEach(() => logout.mockClear());

  it('renders nav for every settings section with correct hrefs', () => {
    renderLayout();
    const expected: Array<[RegExp, string]> = [
      [/^Account/, '/settings/account'],
      [/^Notifications/, '/settings/notifications'],
      [/^Accessibility/, '/settings/accessibility'],
      [/^Language & region/, '/settings/language'],
      [/^Payment Methods/, '/settings/payment-methods'],
      [/^Permissions/, '/settings/permissions'],
      [/^Ticket Delivery/, '/settings/delivery-settings'],
      [/^Offline Tickets & Devices/, '/settings/offline-sync'],
    ];
    for (const [name, href] of expected) {
      expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
    }
  });

  it('marks the active section', () => {
    renderLayout('/settings/notifications');
    expect(screen.getByRole('link', { name: /^Notifications/ })).toHaveClass('bg-indigo-600');
    expect(screen.getByRole('link', { name: /^Account/ })).not.toHaveClass('bg-indigo-600');
  });

  it('scrolls the active (off-screen on mobile) item into view', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderLayout('/settings/offline-sync');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'center' });
    const active = screen.getByRole('link', { name: /^Offline Tickets & Devices/ });
    expect(active).toHaveAttribute('aria-current', 'page');
    expect(scrollIntoView.mock.instances).toContain(active);
  });

  it('shows a not-found notice for an unknown settings URL instead of bouncing to Account', () => {
    renderLayout('/settings/bogus');
    expect(screen.getByRole('alert')).toHaveTextContent(/Settings page not found/);
    expect(screen.getByRole('alert')).toHaveTextContent('/settings/bogus');
    expect(screen.queryByText('Account page')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Account settings' })).toHaveAttribute(
      'href',
      '/settings/account',
    );
  });

  it('preference pages carry an explicit back link to the settings menu (step 133)', () => {
    renderLayout('/settings/offline-sync');
    expect(screen.getByRole('link', { name: /Back to Settings/ })).toHaveAttribute('href', '/settings');
  });

  it('signs out from settings', async () => {
    renderLayout();
    const buttons = screen.getAllByRole('button', { name: /sign out|log out/i });
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });
  it('compact identity header shows initials, name and email; back link on every subpage', () => {
    renderLayout('/settings/account');
    expect(screen.getByText('AA')).toBeInTheDocument();
    expect(screen.getByText('Ada Attendee')).toBeInTheDocument();
    expect(screen.getByText('ada@example.com')).toHaveClass('break-all');
    expect(screen.getByRole('link', { name: /Back to Settings/ })).toHaveAttribute(
      'href',
      '/settings',
    );
    expect(screen.getByRole('link', { name: /^Account/ })).toHaveClass('min-h-[44px]');
  });
});

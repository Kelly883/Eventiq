import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';

let mockUser: unknown = {
  name: 'Ada Organizer',
  email: 'ada@example.com',
  roles: [{ name: 'organizer' }],
};
vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: mockUser, logout: vi.fn(async () => {}) }),
}));
vi.mock('../../../notifications/components/NotificationBell', () => ({
  default: () => null,
}));
vi.mock('../dashboard/AccountDropdown', () => ({ default: () => null }));
vi.mock('../../../common/components/BrandLogo', () => ({
  default: () => <span>eventIQ</span>,
}));

import DashboardLayout from '../DashboardLayout';
// @ts-ignore JS module without declarations
import OrganizerSettingsLayout from '../../../payment/components/OrganizerSettingsLayout';

const renderLayout = () =>
  render(
    <MemoryRouter initialEntries={['/dashboard/organizer']}>
      <Routes>
        <Route path="/dashboard/organizer" element={<DashboardLayout />}>
          <Route index element={<div>Organizer home</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );

// Mirrors the App.jsx nesting for the organizer settings routes.
const renderSettings = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/organizer/settings" element={<DashboardLayout />}>
          <Route element={<OrganizerSettingsLayout />}>
            <Route index element={<div>Settings overview</div>} />
            <Route path="payments" element={<div>Payment settings body</div>} />
          </Route>
        </Route>
        <Route path="/organizer/profile/settings" element={<DashboardLayout />}>
          <Route index element={<h1>Organizer profile settings</h1>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );

describe('DashboardLayout organizer navigation', () => {
  it('shows Developer and Organizer Settings beside Payouts in the sidebar', () => {
    mockUser = { name: 'Ada Organizer', email: 'ada@example.com', roles: [{ name: 'organizer' }] };
    renderLayout();
    const sidebar = screen.getByRole('navigation', { name: 'Dashboard' });
    expect(within(sidebar).getByRole('link', { name: /Payouts/ })).toHaveAttribute('href', '/organizer/payouts');
    expect(within(sidebar).getByRole('link', { name: /Developer/ })).toHaveAttribute('href', '/developer');
    expect(within(sidebar).getByRole('link', { name: /Organizer Settings/ })).toHaveAttribute(
      'href',
      '/organizer/settings',
    );
  });

  it('shows Payouts, Developer and Organizer Settings in the mobile drawer', () => {
    mockUser = { name: 'Ada Organizer', email: 'ada@example.com', roles: [{ name: 'organizer' }] };
    renderLayout();
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = screen.getByRole('navigation', { name: 'Mobile navigation' });
    expect(within(drawer).getByRole('link', { name: /Payouts/ })).toHaveAttribute('href', '/organizer/payouts');
    expect(within(drawer).getByRole('link', { name: /Developer/ })).toHaveAttribute('href', '/developer');
    expect(within(drawer).getByRole('link', { name: /Organizer Settings/ })).toHaveAttribute(
      'href',
      '/organizer/settings',
    );
  });

  it('hides organizer links from non-organizers', () => {
    mockUser = { name: 'Ada Attendee', email: 'ada@example.com', roles: [{ name: 'attendee' }] };
    renderLayout();
    expect(screen.queryByRole('link', { name: /Developer/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Organizer Settings/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Payouts/ })).not.toBeInTheDocument();
  });
});

describe('DashboardLayout organizer settings shell', () => {
  it('renders /organizer/settings/payments inside the dashboard shell with logo and no duplicate generic title', () => {
    mockUser = { name: 'Ada Organizer', email: 'ada@example.com', roles: [{ name: 'organizer' }] };
    renderSettings('/organizer/settings/payments');
    // Logo header (mobile + desktop) and bottom nav from the shell.
    expect(screen.getAllByText('eventIQ').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeInTheDocument();
    // Own title only — no generic 'Dashboard' heading above it.
    expect(screen.getByRole('heading', { level: 1, name: 'Organizer Settings' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Dashboard' })).not.toBeInTheDocument();
    expect(screen.getByText('Payment settings body')).toBeInTheDocument();
    // Active states: sidebar section and the Payment Settings tab.
    const sidebar = screen.getByRole('navigation', { name: 'Dashboard' });
    expect(within(sidebar).getByRole('link', { name: /Organizer Settings/ }).className).toContain('active');
    const tabs = screen.getByRole('navigation', { name: 'Organizer settings' });
    expect(within(tabs).getByRole('link', { name: /Payment Settings/ })).toHaveAttribute('aria-current', 'page');
    expect(within(tabs).getByRole('link', { name: /Overview/ })).not.toHaveAttribute('aria-current', 'page');
  });

  it('renders /organizer/settings overview inside the shell with Overview tab active', () => {
    mockUser = { name: 'Ada Organizer', email: 'ada@example.com', roles: [{ name: 'organizer' }] };
    renderSettings('/organizer/settings');
    expect(screen.getAllByText('eventIQ').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('heading', { level: 1, name: 'Dashboard' })).not.toBeInTheDocument();
    const tabs = screen.getByRole('navigation', { name: 'Organizer settings' });
    expect(within(tabs).getByRole('link', { name: /Overview/ })).toHaveAttribute('aria-current', 'page');
  });

  it('renders /organizer/profile/settings inside the shell, own title only, My Profile active', () => {
    mockUser = { name: 'Ada Organizer', email: 'ada@example.com', roles: [{ name: 'organizer' }] };
    renderSettings('/organizer/profile/settings');
    expect(screen.getAllByText('eventIQ').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('heading', { level: 1, name: 'Organizer profile settings' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Dashboard' })).not.toBeInTheDocument();
    const sidebar = screen.getByRole('navigation', { name: 'Dashboard' });
    expect(within(sidebar).getByRole('link', { name: /My Profile/ }).className).toContain('active');
  });
});

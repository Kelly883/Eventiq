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

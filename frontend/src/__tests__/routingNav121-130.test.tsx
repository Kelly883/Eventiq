import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';

const authState = vi.hoisted(() => ({
  user: { id: 'u1', name: 'Vera Venue', roles: [{ name: 'venue_staff' }] } as any,
}));
vi.mock('../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: authState.user, loading: false, logout: vi.fn(), checkAdminAccess: () => false }),
}));
vi.mock('../features/payouts/hooks', () => ({
  usePayouts: () => ({ payouts: [], summary: null, loading: false, error: null }),
  useDeepLinkPayout: () => ({ deepLinkPayout: null, deepLinkError: null, deepLinkLoading: false }),
  withDeepLinkPayout: (rows: unknown[]) => rows,
}));
vi.mock('../lib/api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ data: { data: [] } })), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));

// @ts-ignore JSX components
import AdminSettingsPage from '../features/admin/pages/AdminSettingsPage';
// @ts-ignore
import MyTicketsLayout from '../features/tickets/components/MyTicketsLayout';
// @ts-ignore
import OrganizerPayoutDashboardPage from '../features/payouts/pages/OrganizerPayoutDashboardPage';
// @ts-ignore
import AttendeeLayout from '../features/dashboard/components/AttendeeLayout';

describe('PRD 121-130 navigation behaviour', () => {
  it('126/130 unknown admin-settings path renders not-found with a way back', () => {
    render(
      <MemoryRouter initialEntries={['/admin/settings/nope']}>
        <Routes>
          <Route path="/admin/settings/*" element={<AdminSettingsPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('Settings page not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Settings' })).toHaveAttribute('href', '/admin/settings');
  });

  it('128 refund-status is titled Refund Status, not Ticket Status', () => {
    render(
      <MemoryRouter initialEntries={['/my-tickets/42/refund-status']}>
        <Routes>
          <Route path="/my-tickets" element={<MyTicketsLayout />}>
            <Route path=":ticketId/refund-status" element={<div>refund body</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Refund Status' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Ticket Status' })).toBeNull();
  });

  it('129 organizer payouts page links back into the organizer area', () => {
    render(
      <MemoryRouter initialEntries={['/organizer/payouts']}>
        <OrganizerPayoutDashboardPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Organizer Dashboard' })).toHaveAttribute('href', '/dashboard/organizer');
    expect(screen.getByRole('link', { name: 'Payouts' })).toHaveAttribute('aria-current', 'page');
  });

  it('125 venue staff see a Check-In link in the account menu; attendees do not', () => {
    authState.user = { id: 'u1', name: 'Vera Venue', roles: [{ name: 'venue_staff' }] };
    const { unmount } = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AttendeeLayout><div>body</div></AttendeeLayout>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.getByRole('menuitem', { name: /Check-In/ })).toHaveAttribute('href', '/check-in');
    unmount();

    authState.user = { id: 'u2', name: 'Ada Attendee', roles: [{ name: 'attendee' }] };
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AttendeeLayout><div>body</div></AttendeeLayout>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link', { name: 'Check-In' })).toBeNull();
  });

  it('246 organizers see a My Events link in the account menu; attendees do not', () => {
    authState.user = { id: 'u3', name: 'Ola Organizer', roles: [{ name: 'organizer' }] };
    const { unmount } = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AttendeeLayout><div>body</div></AttendeeLayout>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.getByRole('menuitem', { name: /My Events/ })).toHaveAttribute('href', '/organizer/events');
    unmount();

    authState.user = { id: 'u2', name: 'Ada Attendee', roles: [{ name: 'attendee' }] };
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AttendeeLayout><div>body</div></AttendeeLayout>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link', { name: 'My Events' })).toBeNull();
  });
});

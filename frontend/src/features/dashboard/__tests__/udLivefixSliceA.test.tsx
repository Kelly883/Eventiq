import React from 'react';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 1, name: 'Ada', roles: ['attendee'] }, logout: vi.fn() }),
}));
vi.mock('../../notifications/notificationsApi', () => ({
  fetchUnreadCount: () => Promise.resolve(0),
  NOTIFICATIONS_CHANGED_EVENT: 'notifications-changed',
}));

// @ts-expect-error plain JSX
import AttendeeBottomNav from '../components/AttendeeBottomNav';
// @ts-expect-error plain JSX
import MyTicketsLayout from '../../tickets/components/MyTicketsLayout';
// @ts-expect-error plain JSX
import ToastContainer from '../../notifications/components/ToastContainer';
import { showToast } from '../../../lib/api';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('user-dashboard live-fix slice A', () => {
  it('guest bottom nav shows only public destinations', () => {
    render(<MemoryRouter initialEntries={['/events']}><AttendeeBottomNav user={null} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: /browse/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /sign in/i })).not.toBeInTheDocument(); // header owns the single Sign in
    expect(screen.queryByRole('link', { name: /tickets/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /settings/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /home/i })).toHaveAttribute('href', '/');
  });

  it('Tickets tab is active on /offline-tickets; Browse (not Calendar) on event detail', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/offline-tickets']}><AttendeeBottomNav user={{ id: 1 }} /></MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /tickets/i })).toHaveClass('active');
    expect(screen.getByRole('link', { name: /tickets/i })).toHaveAttribute('aria-current', 'page');
    unmount();
    render(<MemoryRouter initialEntries={['/events/13']}><AttendeeBottomNav user={{ id: 1 }} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: /browse/i })).toHaveClass('active');
    expect(screen.getByRole('link', { name: /calendar/i })).not.toHaveClass('active');
  });

  it('/offline-tickets renders inside AttendeeLayout and is excluded from the global header', () => {
    const app = src('src/App.jsx');
    expect(app).toContain('<AttendeeLayout><OfflineTicketsPage /></AttendeeLayout>');
    expect(app).toContain("!location.pathname.startsWith('/offline-tickets')");
  });

  it('my-tickets list view has no duplicate lone breadcrumb; detail view keeps it', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/my-tickets']}>
        <Routes><Route path="/my-tickets" element={<MyTicketsLayout />}><Route index element={<p>list</p>} /></Route></Routes>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('navigation', { name: /breadcrumb/i })).not.toBeInTheDocument();
    unmount();
    render(
      <MemoryRouter initialEntries={['/my-tickets/9']}>
        <Routes><Route path="/my-tickets" element={<MyTicketsLayout />}><Route path=":ticketId" element={<p>detail</p>} /></Route></Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('navigation', { name: /breadcrumb/i })).toBeInTheDocument();
  });

  it('toast stack is capped at three newest (no covering header/bottom nav)', () => {
    render(<ToastContainer />);
    act(() => {
      ['One', 'Two', 'Three', 'Four', 'Five'].forEach((t) => showToast(t, '', 'info'));
    });
    expect(screen.queryByText('One')).not.toBeInTheDocument();
    expect(screen.queryByText('Two')).not.toBeInTheDocument();
    expect(screen.getByText('Five')).toBeInTheDocument();
    expect(document.querySelectorAll('.toast-item')).toHaveLength(3);
    const css = src('src/features/notifications/components/ToastContainer.css');
    expect(css).toContain('env(safe-area-inset-bottom');
  });

  it('settings shell does not nest a second <main>; dashboard hero sticks below attendee header', () => {
    expect(src('src/features/settings/components/SettingsLayout.jsx')).not.toContain('<main');
    expect(src('src/features/dashboard/components/dashboard/DashboardHeader.tsx')).toContain('md:top-[76px]'); // sticky hero clears attendee header
  });

  it('cart/checkout verify and bell refresh guard against stale responses', () => {
    expect(src('src/features/checkout/pages/CartPage.jsx')).toContain('verifySeqRef');
    expect(src('src/features/checkout/pages/CheckoutPage.jsx')).toContain('verifySeqRef');
    expect(src('src/features/notifications/components/NotificationBell.jsx')).toContain('refreshQueued');
  });
});

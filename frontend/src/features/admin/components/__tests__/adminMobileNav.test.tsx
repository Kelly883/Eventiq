import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, Link } from 'react-router-dom';

vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: 1, name: 'Admin', roles: [{ name: 'admin' }] },
    sessionExpired: false,
    logout: vi.fn(),
  }),
}));
vi.mock('../../../fraud/services/fraudApi', () => ({
  fraudApi: { getStats: vi.fn().mockResolvedValue({ pending: 0, escalated: 0 }) },
}));
vi.mock('../../../notifications/components/NotificationBell', () => ({ default: () => null }));

// @ts-ignore plain JSX
import AdminLayout from '../AdminLayout';

function renderAdmin(initialEntry = '/admin/users') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<div>Admin home</div>} />
          <Route path="users" element={<div>Users page</div>} />
          <Route path="events" element={<div>Events page</div>} />
          <Route path="notifications" element={<div>Notifications page</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('admin mobile navigation', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('renders a mobile menu toggle showing the current section, nav hidden by default on mobile', () => {
    renderAdmin('/admin/users');
    const toggle = screen.getByRole('button', { name: /admin menu/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'admin-nav');
    // Current section is visible on the toggle itself.
    expect(toggle).toHaveTextContent('Users');
    // Toggle is mobile-only; 44px+ tap target.
    expect(toggle.className).toContain('md:hidden');
    expect(toggle.className).toContain('min-h-[44px]');
    // Toggle lives in the attendee-style white header bar (right side,
    // after the logo); search moved to the toolbar below the header.
    const header = toggle.closest('header');
    expect(header).not.toBeNull();
    expect(header!.className).toContain('bg-white');
    expect(header!.className).not.toContain('bg-gradient');
    const logo = screen.getByAltText(/eventIQ — Tickets, Events, Experiences/);
    expect(header).toContainElement(logo);
    expect(logo.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const search = screen.getByLabelText(/Search users, events or orders/);
    expect(header!.contains(search)).toBe(false);
    expect(header!.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Current-section icon is inline SVG, never an emoji.
    expect(toggle.querySelector('svg')).not.toBeNull();
    expect(toggle.textContent).not.toMatch(/📊|👥|☰/);
    // Expanded nav drops down below the header band.
    const navEl = document.getElementById('admin-nav')!;
    expect(header!.contains(navEl)).toBe(false);
    expect(header!.compareDocumentPosition(navEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const nav = document.getElementById('admin-nav');
    expect(nav).not.toBeNull();
    // Hidden below md by default, always shown as the desktop sidebar.
    expect(nav!.className).toContain('hidden');
    expect(nav!.className).toContain('md:block');
    expect(nav!.className).toContain('md:w-64');
  });

  it('opens and closes the nav, flipping aria-expanded', () => {
    renderAdmin('/admin/users');
    const toggle = screen.getByRole('button', { name: /admin menu/i });
    const nav = document.getElementById('admin-nav')!;

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(nav.className).toContain('block');
    expect(nav.className).not.toContain('hidden');
    expect(nav.className).toContain('md:block');
    // All groups/items remain available when open.
    expect(screen.getByRole('link', { name: /Fraud Detection/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Audit Logs/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Email Templates/ })).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(nav.className).toContain('hidden');
  });

  it('closes on Escape', () => {
    renderAdmin('/admin/users');
    const toggle = screen.getByRole('button', { name: /admin menu/i });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('admin-nav')!.className).toContain('hidden');
  });

  it('closes when navigating via a nav link', () => {
    renderAdmin('/admin/users');
    const toggle = screen.getByRole('button', { name: /admin menu/i });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('link', { name: /Events Platform event moderation/ }));
    expect(screen.getByText('Events page')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /admin menu/i }))
      .toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('admin-nav')!.className).toContain('hidden');
  });

  it('dashboard toggle labels the Dashboard section', () => {
    renderAdmin('/admin');
    const toggle = screen.getByRole('button', { name: /admin menu/i });
    expect(toggle).toHaveTextContent('Dashboard');
  });

  it('notifications toggle labels Notifications, not Dashboard; long labels ellipsize inside the toggle', () => {
    renderAdmin('/admin/notifications');
    const toggle = screen.getByRole('button', { name: /admin menu, current section Notifications/i });
    expect(toggle).toHaveTextContent('Notifications');
    expect(toggle).not.toHaveTextContent('Dashboard');
    expect(toggle.className).toContain('flex-1');
    expect(toggle.className).toContain('min-w-0');
    // Long section labels (Compliance Reports) must ellipsize within
    // the toggle, never overflow under the bell; no hard max-w cap.
    const labelSpans = [...toggle.querySelectorAll('span')].filter((s) => s.textContent === 'Notifications');
    const label = labelSpans[labelSpans.length - 1];
    expect(label?.className).toContain('truncate');
    expect(label?.className).toContain('min-w-0');
    expect(toggle.innerHTML).not.toContain('max-w-[4.5rem]');
    expect(toggle.innerHTML).not.toContain('whitespace-nowrap');
    const logo = screen.getByAltText(/eventIQ — Tickets, Events, Experiences/);
    expect(logo.className).toContain('w-[86px]');
    expect(logo.className).toContain('shrink-0');
    expect(logo.className).toContain('min-[480px]:w-[118px]');
  });
});

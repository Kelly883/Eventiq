import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: 1, name: 'kelechi', roles: [{ name: 'admin' }] },
    sessionExpired: false,
    logout: vi.fn(),
    refreshAuth: vi.fn(),
  }),
}));
vi.mock('../../../fraud/services/fraudApi', () => ({
  fraudApi: { getStats: vi.fn().mockResolvedValue({ pending: 0, escalated: 0 }) },
}));
vi.mock('../../../notifications/components/NotificationBell', () => ({
  default: () => <a href="/notifications" aria-label="Notifications, no unread">bell</a>,
}));

// @ts-ignore plain JSX
import AdminLayout from '../AdminLayout';
// @ts-ignore plain JSX
import { AdminHeader } from '../common/AdminHeader';
// @ts-ignore plain JSX
import { AdminPageHeader } from '../common/AdminPageHeader';

function renderAdmin(initialEntry: string, page: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={page} />
          <Route path="roles" element={page} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('admin chrome UI', () => {
  it('subpage chrome is the attendee-style white header, no gradient band or giant Admin Panel block', () => {
    renderAdmin(
      '/admin/roles',
      <AdminPageHeader icon="🛡️" title="Role Management" subtitle="Manage user roles." />,
    );
    expect(screen.queryByRole('heading', { name: 'Admin Panel' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Role Management' })).toBeInTheDocument();
    // Same header family as AttendeeLayout: white bar, slate border,
    // logo left; the bespoke gradient band is gone.
    const header = screen.getByRole('link', { name: /EventIQ admin home/ }).closest('header')!;
    expect(header.className).toContain('bg-white');
    expect(header.className).toContain('border-b');
    expect(header.className).toContain('border-slate-200');
    expect(header.className).not.toContain('bg-gradient');
    expect(header.className).not.toContain('rounded-3xl');
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(screen.queryByText('Eventiq Admin')).toBeNull();
    // Search + date range live in a toolbar below the header, not in it.
    const search = screen.getByLabelText(/Search users, events or orders/);
    expect(header.contains(search)).toBe(false);
    expect(header.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header.contains(screen.getByLabelText('Start date'))).toBe(false);
    // Current section is named in the chrome, bell integrated.
    expect(screen.getAllByText('Roles').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /Notifications/ })).toBeInTheDocument();
    // Mobile menu toggle preserved exactly.
    const toggle = screen.getByRole('button', { name: /admin menu/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.className).toContain('md:hidden');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('dashboard keeps a single hero heading (no duplicate chrome title)', () => {
    renderAdmin('/admin', <h1>Admin Dashboard</h1>);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Admin Dashboard' })).toBeInTheDocument();
  });

  it('date range labels are visible text, not sr-only', () => {
    render(
      <MemoryRouter>
        <AdminHeader user={{ name: 'kelechi' }} sectionLabel="Roles" onSearch={() => {}} onDateRangeChange={() => {}} onLogout={() => {}} />
      </MemoryRouter>,
    );
    for (const label of ['Start date', 'End date']) {
      const el = screen.getByText(label);
      expect(el.className).not.toContain('sr-only');
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
    expect(screen.getByText('Date range')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /EventIQ admin home/ })).toBeInTheDocument();
  });

  it('header logo matches the attendee header: real BrandLogo left at attendee size, no pill or E tile', () => {
    render(
      <MemoryRouter>
        <AdminHeader user={{ name: 'kelechi' }} sectionLabel="Dashboard" onSearch={() => {}} onDateRangeChange={() => {}} onLogout={() => {}} />
      </MemoryRouter>,
    );
    const logo = screen.getByAltText(/eventIQ — Tickets, Events, Experiences/);
    expect(logo).toHaveAttribute('src', '/brand/eventiq-logo-light.svg');
    // Exactly the AttendeeLayout logo sizing.
    expect(logo.className).toContain('w-[86px]');
    expect(logo.className).toContain('shrink-0');
    expect(logo.className).toContain('min-[480px]:w-[118px]');
    expect(logo.className).toContain('lg:w-[160px]');
    const home = screen.getByRole('link', { name: /EventIQ admin home/ });
    expect(home).toContainElement(logo);
    // No white pill wrapper around the logo on the white bar.
    expect(logo.parentElement).toBe(home);
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(screen.getByText('Dashboard')).toBeInTheDocument();
    expect(home.textContent).not.toMatch(/^E/);
  });

  it('shared page header renders icon chip, subtitle and actions', () => {
    render(
      <AdminPageHeader
        icon="👥"
        title="User Management"
        subtitle="Platform accounts."
        actions={<button type="button">Export</button>}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'User Management' })).toBeInTheDocument();
    expect(screen.getByText('Platform accounts.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
  });
});

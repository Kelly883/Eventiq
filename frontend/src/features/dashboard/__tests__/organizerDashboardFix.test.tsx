import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { name: 'Ada Organizer', email: 'ada@example.com', roles: [{ name: 'organizer' }, { name: 'admin' }] },
    logout: vi.fn(async () => {}),
  }),
}));
vi.mock('../../notifications/components/NotificationBell', () => ({ default: () => null }));
vi.mock('../components/dashboard/AccountDropdown', () => ({ default: () => null }));
vi.mock('../../checkout/components/CartNavLink', () => ({
  default: () => <a href="/cart" aria-label="Cart, 0 items">cart</a>,
}));

import DashboardLayout from '../components/DashboardLayout';

const src = (p: string) => fs.readFileSync(path.resolve(__dirname, p), 'utf8');

describe('organizer dashboard fix', () => {
  it('one nav set, single active, cart+logo in header, no layout H1 on organizer route', () => {
    render(
      <MemoryRouter initialEntries={['/dashboard/organizer']}>
        <Routes>
          <Route path="/dashboard/organizer" element={<DashboardLayout />}>
            <Route index element={<h1>Good morning, Ada</h1>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    // pill tabs gone: Organizer Dashboard link appears once in sidebar (+drawer hidden)
    expect(screen.queryByRole('navigation', { name: 'Dashboard sections' })).not.toBeInTheDocument();
    const sidebar = screen.getByRole('navigation', { name: 'Dashboard' });
    const active = within(sidebar).getAllByRole('link').filter((a) => a.className.includes('active'));
    expect(active).toHaveLength(1);
    expect(active[0]).toHaveTextContent('Organizer Dashboard');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: /Cart/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByAltText(/EventIQ/).length).toBeGreaterThan(0);
  });

  it('page: one date control, one create CTA in hero, honest inventory empty, gradient hero', () => {
    const page = src('../pages/OrganizerDashboardPage.tsx');
    expect(page).not.toContain('Metrics Date Range');
    expect(page).not.toContain('All Dates');
    expect(page).not.toContain('Create New Event');
    expect(page).toContain('No events yet');
    expect(page).toContain('dateRangeValue');
    const header = src('../components/dashboard/DashboardHeader.tsx');
    expect(header).toContain('from-indigo-700');
    expect(header).toContain('min-h-[44px]');
  });

  it('stat tiles have SVG icons and honest zero copy', () => {
    const metric = src('../components/MetricCard.tsx');
    expect(metric).toContain('data-metric-icon');
    expect(metric).toContain('No sales yet');
    expect(metric).toContain('rounded-3xl');
  });

  it('fresh login does not dispatch session-extended; login has skeleton', () => {
    const login = src('../../auth/pages/LoginPage.jsx');
    expect(login).not.toContain("dispatchEvent(new CustomEvent('session-extended'))");
    const app = src('../../../App.jsx');
    expect(app).toContain('aria-busy');
  });

  it('brand logo alt casing EventIQ, no tagline in alt', () => {
    const logo = src('../../common/components/BrandLogo.jsx');
    expect(logo).toContain('alt="EventIQ"');
  });
});

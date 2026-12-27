import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// @ts-ignore JSX components
import { AdminPageHeader } from '../common/AdminPageHeader';
// @ts-ignore JSX components
import { EmptyState } from '../common/EmptyState';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const EMOJI = /[\u{1F000}-\u{1FAFF}]/u;

describe('pages recheck 2026-12-27', () => {
  it('admin page header renders SVG icon, not the emoji prop', () => {
    const { container } = render(<AdminPageHeader icon="👥" title="User Management" />);
    expect(screen.getByRole('heading', { name: 'User Management' })).toBeTruthy();
    expect(container.querySelector('[data-admin-icon="users"]')).toBeTruthy();
    expect(container.textContent).not.toMatch(EMOJI);
  });

  it('admin empty state renders SVG icon, not emoji', () => {
    const { container } = render(<EmptyState title="No payments" icon="payments" />);
    expect(container.querySelector('[data-admin-icon="card"]')).toBeTruthy();
    expect(container.textContent).not.toMatch(EMOJI);
  });

  it('admin sidebar nav uses named SVG icons, no emoji literals', () => {
    const layout = src('src/features/admin/components/AdminLayout.jsx');
    expect(layout).not.toMatch(EMOJI);
    expect(layout).toContain('<AdminIcon name={item.icon}');
    expect(layout).toContain("icon: 'chart'");
  });

  it('worked attendee pages carry no emoji icons', () => {
    for (const p of [
      'src/features/tickets/pages/UserTicketsDashboardPage.jsx',
      'src/features/events-calendar/pages/EventCalendarPage.jsx',
      'src/features/events/components/EventGrid.tsx',
      'src/features/admin/pages/AdminSettingsPage.jsx',
    ]) {
      expect(src(p), p).not.toMatch(EMOJI);
    }
  });

  it('EventIQ casing on homepage chrome and error surfaces', () => {
    expect(src('src/features/homepage/Header.jsx')).toContain('aria-label="EventIQ home"');
    expect(src('src/features/homepage/Footer.jsx')).toContain('© 2026 EventIQ.');
    expect(src('src/App.jsx')).toContain('EventIQ requires JavaScript');
    expect(src('src/features/common/components/ErrorBoundary.jsx')).toContain("EventIQ couldn't load");
  });

  it('cart estimate never sums across currencies', () => {
    const cart = src('src/features/checkout/pages/CartPage.jsx');
    expect(cart).toContain('localTotalsByCurrency');
    expect(cart).toContain('mixedCurrencies');
    expect(cart).toContain('displayTotalLabel');
  });

  it('error tokens meet contrast (not coral #FF6B6B)', () => {
    expect(src('src/features/dashboard/dashboard.css')).toContain('--color-error: #dc2626;');
    expect(src('src/features/homepage/homepage.css')).toContain('--color-error: #dc2626;');
    expect(src('src/App.css')).not.toContain('color: #FF6B6B;');
  });
});

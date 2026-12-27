import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-ignore JSX component under test
import { ReconciliationReport } from '../components/payments/ReconciliationReport';
// @ts-ignore JSX component under test
import { PaginationControls } from '../components/common/PaginationControls';
// @ts-ignore JSX component under test
import { AdminHeader } from '../components/common/AdminHeader';
import CheckInTicketCard from '../../check-in/components/CheckInTicketCard';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

/**
 * Mobile horizontal-overflow regressions for the admin + venue/check-in
 * surfaces. jsdom has no layout, so these pin the structural guards that
 * keep a 320px viewport from being widened: scrollable table wrappers
 * with a min-width, wrapping flex rows, min-w-0 grid/flex children and
 * breakable long identifiers (emails, references, ticket codes).
 */
describe('admin + venue mobile overflow', () => {
  it('reconciliation report table scrolls inside its card instead of widening it', () => {
    const { container } = render(
      <ReconciliationReport
        loading={false}
        report={{ byStatus: { completed: { count: 3, gross: 'NGN 1,000,000', fees: 'NGN 15,000', net: 'NGN 985,000' } } }}
      />,
    );
    const table = container.querySelector('table') as HTMLElement;
    expect(table.className).toContain('min-w-[480px]');
    expect(table.parentElement?.className).toContain('overflow-x-auto');
  });

  it('pagination page buttons wrap instead of forcing one wide row', () => {
    const { container } = render(
      <PaginationControls page={5} lastPage={40} perPage={20} total={800} onPageChange={() => {}} onPerPageChange={() => {}} />,
    );
    const prev = screen.getByRole('button', { name: 'Previous page' });
    expect(prev.parentElement?.className).toContain('flex-wrap');
    expect(container.querySelector('nav')?.className).toContain('flex-wrap');
  });

  it('admin header date range and user menu shrink/wrap on a phone', () => {
    render(
      <MemoryRouter>
        <AdminHeader user={{ name: 'a.very.long.admin.email.address@example-company.com' }} onSearch={() => {}} onDateRangeChange={() => {}} onLogout={() => {}} />
      </MemoryRouter>,
    );
    const start = screen.getByLabelText('Start date');
    expect(start.className).toContain('min-w-0');
    // date field wrapper shrinks inside the wrapping date-range row
    expect(start.parentElement?.className).toContain('min-w-0');
    expect(start.parentElement?.parentElement?.className).toContain('flex-wrap');
    const menuButton = screen.getByRole('button', { name: /very\.long\.admin/ });
    expect(menuButton.className).toContain('max-w-full');
    expect(menuButton.className).toContain('truncate');
  });

  it('check-in ticket card breaks long emails/codes instead of widening', () => {
    const { container } = render(
      <CheckInTicketCard
        ticket={{
          id: 1,
          attendeeName: 'Attendee',
          attendeeEmail: 'a.very.long.attendee.email.address@example-company.com',
          ticketId: 'TCK-1234567890-ABCDEFGHIJ',
          status: 'valid',
        }}
        onCheckIn={() => {}}
      />,
    );
    const card = container.firstElementChild as HTMLElement;
    expect(card.className).toContain('flex-wrap');
    expect(screen.getByText(/very\.long\.attendee/).className).toContain('[overflow-wrap:anywhere]');
  });

  it('dashboard/users grids do not span 2 columns in the 1-column mobile grid', () => {
    for (const page of [
      'src/features/admin/pages/AdminDashboardPage.jsx',
      'src/features/admin/pages/AdminUserManagementPage.jsx',
    ]) {
      const text = src(page);
      expect(text).not.toContain("gridColumn: 'span 2'");
      // the dashboard is now a single column; only the users grid spans
      if (page.includes('UserManagement')) expect(text).toContain('md:col-span-2');
    }
  });

  it('wide admin tables keep a min-width inside an overflow-x-auto wrapper', () => {
    const expectations: Array<[string, string]> = [
      ['src/features/fraud/components/FraudTransactionTable.tsx', 'min-w-[760px]'],
      ['src/features/ticket-delivery/pages/AdminDeliveryDashboardPage.jsx', 'min-w-[760px]'],
      ['src/features/refunds/components/AdminRefundTable.jsx', 'min-w-[760px]'],
      ['src/features/roles/pages/AdminRoleManagementPage.jsx', 'min-w-[640px]'],
      ['src/features/roles/components/UserRoleTable.jsx', 'min-w-[640px]'],
    ];
    for (const [file, cls] of expectations) {
      const text = src(file);
      expect(text).toContain(cls);
      expect(text).toContain('overflow-x-auto');
    }
    // ActivityFeed is a stacked list now (no wide table at all):
    // rows truncate inside min-w-0 instead of forcing horizontal scroll.
    const feed = src('src/features/admin/components/dashboard/ActivityFeed.jsx');
    expect(feed).not.toContain('min-w-[560px]');
    expect(feed).toContain('min-w-0 flex-1');
    expect(feed).toContain('truncate');
    const rolesCss = src('src/features/roles/components/RolesComponents.css');
    expect(rolesCss).toMatch(/\.role-table \{[^}]*min-width: 640px/);
    expect(rolesCss).toMatch(/\.audit-log-viewer__table \{[^}]*min-width: 720px/);
  });

  it('check-in desk grid columns cannot be widened by scanner/queue content', () => {
    const page = src('src/features/check-in/pages/CheckInDashboardPage.jsx');
    expect(page).toContain("gridTemplateColumns: 'minmax(0, 1fr)'");
    expect(page).toContain("'minmax(0, 2fr) minmax(0, 1fr)'");
    expect(page).not.toContain('<div style={{ flexShrink: 0 }}>');
  });

  it('fixed min-widths that exceeded nested card content are capped at 100%', () => {
    expect(src('src/features/venue-staff/components/VenueStaffManager.jsx')).toContain('min-w-[min(220px,100%)]');
    expect(src('src/features/roles/components/UserRoleTable.jsx')).toContain('min-w-[min(200px,100%)]');
    expect(src('src/features/compliance/components/FilterPanel.jsx')).toContain('min-w-[min(200px,100%)]');
  });

  it('template editor headers and push rows wrap their action buttons', () => {
    const email = src('src/features/email-notifications/pages/AdminEmailTemplateManagementPage.jsx');
    expect(email).toContain('flex flex-wrap items-center gap-2');
    expect(email).toContain('max-w-[calc(100vw-2rem)]');
    const push = src('src/features/push-notifications/components/AdminPushTemplateManagementPage.jsx');
    expect(push).toContain('flex flex-wrap items-center justify-between gap-4 p-4');
    expect(push).not.toContain('flex items-center gap-2 shrink-0');
  });
});

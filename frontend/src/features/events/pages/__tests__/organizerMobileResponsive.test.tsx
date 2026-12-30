import React from 'react';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error jsx component without types
import PricingWindowCard from '../../../pricing/components/PricingWindowCard.jsx';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('organizer pages mobile horizontal overflow', () => {
  it('pricing window card stacks actions below text on small screens', () => {
    const { container } = render(
      <PricingWindowCard
        window={{
          id: 1,
          window_name: 'AVeryLongUnbrokenPricingWindowNameThatMustNotWidenTheViewport',
          price: 5000,
          is_active: true,
          start_date_time: '2026-12-01T00:00:00Z',
          end_date_time: '2026-12-31T00:00:00Z',
        }}
        tiers={[]}
        onEdit={() => {}}
        onToggleActive={() => {}}
        onDelete={() => {}}
      />,
    );
    const card = container.firstElementChild as HTMLElement;
    expect(card.className).toContain('flex-col');
    expect(card.className).toContain('sm:flex-row');
    expect(screen.getByText(/AVeryLongUnbroken/).className).toContain('break-words');
  });

  it('create-event stepper wraps and nested event pages drop duplicate mobile padding', () => {
    expect(src('src/features/events/pages/EventCreatePage.jsx')).toContain(
      'flex flex-wrap items-center gap-2 text-xs font-semibold',
    );
    for (const page of [
      'src/features/events/pages/EventEditPage.jsx',
      'src/features/ticketing/pages/TicketTierManagementPage.jsx',
      'src/features/ticket-inventory/pages/TicketInventoryDashboardPage.jsx',
      'src/features/analytics/pages/SalesAnalyticsDashboardPage.tsx',
      'src/features/analytics/pages/DetailedAnalyticsPage.tsx',
    ]) {
      // These render inside OrganizerEventLayout (which already pads);
      // a second p-6 squeezed content to ~264px on a 360px phone.
      expect(src(page)).toContain('px-0 py-2 sm:p-6');
      expect(src(page)).not.toContain('min-h-screen bg-[#F7F8FA] p-6 md:p-10');
    }
  });

  it('inventory header actions and analytics tables cannot widen the viewport', () => {
    expect(src('src/features/ticket-inventory/pages/TicketInventoryDashboardPage.jsx'))
      .toContain('flex flex-wrap gap-2');
    expect(src('src/features/ticket-inventory/components/InventoryTable.jsx'))
      .toContain('max-w-full overflow-x-auto');
    expect(src('src/features/analytics/components/AnalyticsShared.tsx'))
      .toContain('max-w-full overflow-x-auto');
    expect(src('src/features/payouts/components/PayoutTable.jsx'))
      .toContain('max-w-full overflow-x-auto');
  });

  it('payouts page sits in the dashboard shell container and profile form collapses to one column', () => {
    // DashboardLayout owns horizontal padding/max-width now; the page
    // itself must stay min-w-0 so cards/tables cannot widen mobile.
    expect(src('src/features/payouts/pages/OrganizerPayoutDashboardPage.jsx'))
      .toContain('min-w-0 space-y-5 py-5');
    expect(src('src/App.jsx')).toContain('path="/organizer/payouts" element={<ProtectedRoute requiredRole="organizer"><DashboardLayout /></ProtectedRoute>}>');
    const edit = src('src/features/organizer-profile/pages/OrganizerProfileEditPage.jsx');
    expect(edit).toContain('grid grid-cols-1 gap-4 sm:grid-cols-2');
    expect(edit).not.toContain("gridTemplateColumns: 'repeat(2, 1fr)'");
  });

  it('public organizer profile breaks long names, emails and websites', () => {
    const view = src('src/features/organizer-profile/components/OrganizerProfileView.jsx');
    expect(view).toContain('tracking-tight break-words');
    expect(view).toContain('hover:underline break-all');
    expect(view).toContain('shrink-0 rounded-full');
  });

  it('rich text editor toolbar wraps instead of clipping', () => {
    const css = src('src/features/events/components/EventsComponents.css');
    expect(css).toMatch(/\.rich-text-editor__toolbar \{\n {2}display: flex;\n {2}flex-wrap: wrap;/);
    expect(css).toContain('.rich-text-editor__link-row');
  });
});

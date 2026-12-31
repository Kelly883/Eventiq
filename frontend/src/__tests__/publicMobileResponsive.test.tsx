import React from 'react';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import SavedPaymentMethodCard from '../features/payment/components/SavedPaymentMethodCard';
import QRCodeDisplay from '../features/checkout/components/QRCodeDisplay';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

/**
 * Mobile horizontal-overflow regressions for public/attendee pages.
 * jsdom has no layout engine, so (like cartMobileResponsive) these pin
 * the class/CSS invariants that keep a 320-360px viewport from being
 * widened: shrinkable flex children, wrapping rows, capped fixed
 * widths, and no forced body min-width.
 */
describe('public/attendee mobile responsiveness', () => {
  it('attendee header link row is desktop-only instead of clipping on phones', () => {
    const layout = src('src/features/dashboard/components/AttendeeLayout.jsx');
    // Screenshot regression: the scrollable row clipped to
    // "Dashboard / Browse Events / C…" beside Log in. Mobile section
    // navigation is the bottom nav; AttendeeLayout is the single nav
    // on /events* too (App header hidden there), slim bar below lg.
    // At lg+ the row is scrollable (overflow-x-auto inside a min-w-0
    // flex-1 nav) so multi-role users' ~13 links scroll instead of
    // being silently clipped; every link is shrink-0 + nowrap so
    // scrolling, not squeezing, absorbs the overflow.
    expect(layout).toContain('hidden min-w-0 flex-1 items-center justify-center gap-1 lg:flex');
    expect(layout).not.toContain('overflow-x-auto');
    expect(layout).not.toContain('hasAppHeader');
    expect(layout).toContain('BrandLogo');
    // Labelled cart action is visible at every width.
    expect(layout).toContain('showLabel');
    expect(layout).not.toContain('lg:hidden');
    // Every header action carries the no-squeeze pair so scrolling /
    // layout, not squeezing, absorbs overflow: the NavLink renderer
    // and the sign-in link at px-3, plus the labelled cart action at
    // px-2 (sm:px-3) — the cart's tighter phone padding is what
    // keeps logo + labelled cart + sign-in inside 320-360px. All
    // three are also inline-flex min-h-[44px] items-center (44px
    // touch target, vertically centred label).
    expect(layout.match(/inline-flex min-h-\[44px\] shrink-0 items-center whitespace-nowrap rounded-lg px-3 py-2/g)).toHaveLength(2);
    expect(
      layout.match(/ml-auto inline-flex min-h-\[44px\] shrink-0 items-center whitespace-nowrap rounded-lg px-2 py-2 text-sm font-medium transition-colors sm:px-3/g),
    ).toHaveLength(1);
    expect(layout.match(/min-h-\[44px\] shrink-0 items-center whitespace-nowrap/g)).toHaveLength(3);
  });

  it('dashboard.css does not re-impose a 320px body min-width', () => {
    const css = src('src/features/dashboard/dashboard.css');
    expect(css).not.toMatch(/body\s*\{[^}]*min-width:\s*320px/);
    expect(css).toContain('max-width: calc(100vw - 32px)');
  });

  it('user dashboard has page padding and a max width', () => {
    const page = src('src/features/dashboard/pages/UserDashboardPage.jsx');
    expect(page).toContain('mx-auto w-full min-w-0 max-w-7xl p-3 sm:p-6 md:p-10');
  });

  it('homepage categories stack on phones instead of squeezing names', () => {
    const css = src('src/features/homepage/homepage.css');
    expect(css).toMatch(/@media \(max-width: 640px\) \{[^}]*\.homepage \.categories-grid \{\s*grid-template-columns: 1fr;/);
    expect(css).toContain('.homepage .category-name {\n  display: block;\n  flex: 1;\n  min-width: 0;');
  });

  it('browse/calendar search fields can shrink below their desktop min-width', () => {
    expect(src('src/features/events/pages/EventBrowsePage.jsx')).not.toContain('"min-w-[220px] flex-1"');
    expect(src('src/features/events-calendar/pages/EventCalendarPage.jsx')).not.toContain('"min-w-56 flex-1"');
    expect(src('src/features/events/components/FilterSidebar.tsx')).toContain('grid-cols-1 gap-2 min-[480px]:grid-cols-2');
  });

  it('event detail tier cards and rich text cannot widen the page', () => {
    const page = src('src/features/events/pages/EventDetailPage.jsx');
    expect(page).toContain('[&_.ticket-tier-card]:min-w-0');
    expect(page).toContain('[&_table]:overflow-x-auto');
    expect(page).toContain('[&_img]:max-w-full');
  });

  it('checkout gets the same phone guarantees as cart', () => {
    expect(src('src/features/checkout/pages/CheckoutPage.jsx')).toContain('spa-page checkout-page');
    const shared = src('src/styles/shared-pages.css');
    expect(shared).toMatch(/@media \(max-width: 640px\) \{[^}]*\.checkout-page \{/);
    expect(shared).toContain('.checkout-page .spa-alert {\n  overflow-wrap: anywhere;');
  });

  it('no uncapped w-80/w-96 skeletons remain on attendee pages', () => {
    const files = [
      'src/features/tickets/pages/TicketDetailPage.jsx',
      'src/features/settings/pages/AccessibilitySettingsPage.jsx',
      'src/features/tickets/pages/UserTicketsDashboardPage.jsx',
    ];
    for (const f of files) {
      for (const line of src(f).split('\n')) {
        if (/\bw-(80|96)\b/.test(line)) expect(line, `${f}: ${line}`).toContain('max-w-');
      }
    }
  });

  it('my-tickets breadcrumb/header/tabs wrap with long ticket ids', () => {
    const layout = src('src/features/tickets/components/MyTicketsLayout.jsx');
    // Breadcrumb wraps and long ids break instead of widening the page.
    expect(layout).toContain('flex flex-wrap items-center gap-2');
    expect(layout.match(/min-h-\[44px\] min-w-0 items-center break-all/g)).toHaveLength(2);
    expect(layout).toContain('mx-auto w-full min-w-0 max-w-5xl');

    const page = src('src/features/tickets/pages/UserTicketsDashboardPage.jsx');
    // Hero header wraps; title and stats shrink/truncate on phones.
    expect(page).toContain('flex flex-wrap items-start justify-between gap-3');
    expect(page).toContain('break-words text-2xl font-extrabold');
    expect(page).toContain('grid grid-cols-3 gap-2');
    expect(page).toContain('min-w-0 rounded-2xl bg-white/15');
    expect(page).toContain('truncate text-xl font-extrabold');
    // Search stacks above a side-by-side 44px pill action row on
    // phones (Look up / Refresh), inline beside search on desktop.
    expect(page).toContain('flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3');
    expect(page).toContain('min-h-[48px] min-w-0 flex-1');
    expect(page).toContain('grid grid-cols-2 gap-2 sm:flex sm:shrink-0');
    expect(page).toContain('inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-xl border border-indigo-100 bg-indigo-50');
    // Date range: label left, 44px select fills the row on phones.
    expect(page).toContain('flex items-center justify-between gap-3 sm:justify-start');
    expect(page).toContain('min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-300 bg-white');
    // Segmented tabs fit the phone width with 44px touch targets.
    expect(page).toContain('grid w-full grid-cols-3 gap-1 rounded-2xl bg-slate-100 p-1 sm:inline-grid sm:w-auto');
    expect(page).toContain('min-h-[44px] min-w-0 truncate rounded-xl px-2');
    // Offline strip stacks cleanly on phones; status is one full-width
    // row with the message flexing and Sync Now pinned right.
    const panel = src('src/features/offline/components/OfflineTicketsPanel.tsx');
    expect(panel).toContain('flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between');
    const status = src('src/features/offline/components/OfflineSyncStatus.tsx');
    expect(status).toContain('flex w-full min-w-0 flex-wrap items-center gap-2 rounded-2xl');
    expect(status).toContain('min-w-0 flex-1 break-words');
    // Ticket grid is single-column on phones inside a shrinkable root.
    expect(page).toContain('grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2');
    expect(page).toContain('<div className="min-w-0">');

    const card = src('src/features/tickets/components/MyTicketCard.jsx');
    // Card text wraps and its actions keep 44px targets without overflow.
    expect(card).toContain('min-w-0 overflow-hidden rounded-2xl');
    expect(card).toContain('break-words text-lg font-bold');
    expect(card).toContain('inline-flex min-h-[44px] items-center justify-center');
    expect(card).toContain('grid min-w-0 flex-1 grid-cols-1 gap-2 min-[420px]:grid-cols-2');
  });

  it('auth brand rows size the logo and wrap; turnstile is scaled to fit', () => {
    expect(src('src/features/auth/pages/AuthPage.css')).toContain('.auth-page__brand .brand-logo');
    for (const f of ['LoginPage', 'RegisterPage', 'AdminRegisterPage']) {
      expect(src(`src/features/auth/pages/${f}.css`)).toContain('width: min(180px, 52vw)');
    }
    expect(src('src/features/auth/pages/LoginPage.css')).toContain('.login-page__captcha .cf-turnstile');
  });

  it('refund and developer rows wrap instead of overflowing', () => {
    expect(src('src/features/refunds/pages/UserRefundStatusPage.jsx')).toContain('grid-cols-1 gap-3 text-sm min-[420px]:grid-cols-2');
    expect(src('src/features/developer/pages/DeveloperPortalPage.jsx')).toContain('flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5');
    expect(src('src/features/developer/components/DataTable.jsx')).toContain('max-w-full overflow-x-auto');
  });

  it('saved payment method row wraps its actions on phones', () => {
    const { container } = render(
      <SavedPaymentMethodCard
        method={{ id: 1, brand: 'Visa', lastFour: '4242', gateway: 'paystack', chargeable: true, isDefault: true }}
      >
        <button type="button">Set default</button>
        <button type="button">Remove</button>
      </SavedPaymentMethodCard>,
    );
    const row = container.firstElementChild as HTMLElement;
    expect(row.style.flexWrap).toBe('wrap');
    expect(screen.getByText(/Visa/).closest('div')?.parentElement?.style.minWidth).toBe('0');
  });

  it('QR code shrinks below its nominal size on narrow cards', () => {
    const { container } = render(<QRCodeDisplay data="ticket-code" size={256} />);
    const box = container.querySelector('div.relative') as HTMLElement;
    expect(box.style.maxWidth).toBe('100%');
    expect(container.querySelector('svg')?.getAttribute('class')).toContain('max-w-full');
  });
});

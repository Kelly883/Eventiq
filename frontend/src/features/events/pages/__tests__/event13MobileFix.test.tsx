import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('/events/13 mobile screenshot fixes (2026-12-28)', () => {
  it('hero title stacks full-width above Share/Save on mobile', () => {
    const page = src('src/features/events/pages/EventDetailPage.jsx');
    expect(page).toContain('flex flex-col items-start gap-3 sm:flex-row');
    expect(page).toContain('w-full min-w-0 break-words text-[1.65rem]');
    expect(page).not.toContain('min-w-0 flex-1 break-words text-2xl');
  });

  it('tier card secondary text uses theme tokens, not fixed slate', () => {
    const card = src('src/features/events/components/TicketTierCard.tsx');
    expect(card).not.toMatch(/text-slate-(500|600|800)/);
    expect(card).toContain('ticket-tier-card__quantity-label');
    const css = src('src/features/events/components/EventsComponents.css');
    expect(css).toMatch(/\.ticket-tier-card__remaining,[\s\S]*?color: var\(--color-text-secondary\)/);
    expect(css).toContain('.ticket-tier-card__quantity-input');
  });

  it('Add to cart is indigo, not coral primary', () => {
    const css = src('src/features/events/components/EventsComponents.css');
    const block = css.slice(css.lastIndexOf('.ticket-tier-card__select-button {'));
    expect(block).toContain('linear-gradient(90deg, #4f46e5, #7c3aed)');
    expect(block).toContain('min-height: 44px');
  });

  it('cart count badge overlays the ticket icon corner, never the label', () => {
    const cart = src('src/features/checkout/components/CartNavLink.jsx');
    // 3D cart (2026-12-28) superseded the inline badge: the count now
    // sits absolute on the ticket-stub stage's top-right corner, so it
    // cannot cover or clip the "Cart" word (the "Ca" screenshot bug).
    expect(cart).toContain('data-testid="cart-count-badge"');
    expect(cart).toContain(
      'cart-3d-badge absolute -right-2 -top-2 inline-flex min-w-[1.25rem] items-center justify-center rounded-full',
    );
    expect(cart).not.toContain("showLabel ? 'relative ml-1.5 self-center'");
    // Label renders after the icon stage, unshrinkable and unwrapped,
    // and only when showLabel is set; the count is also in the
    // accessible name so the aria-hidden badge is not the only signal.
    expect(cart).toContain(
      '{showLabel && <span className="ml-2 shrink-0 whitespace-nowrap text-sm font-semibold">{cartLabel}</span>}',
    );
    expect(cart).toContain('aria-label={count > 0 ? `${cartLabel}, ${count} item');
    expect(cart.indexOf('cart-3d-stage')).toBeLessThan(cart.indexOf('cart-count-badge'));
    expect(cart.indexOf('cart-count-badge')).toBeLessThan(cart.indexOf('{showLabel &&'));
    const layout = src('src/features/dashboard/components/AttendeeLayout.jsx');
    expect(layout).toContain('w-[96px] sm:w-[118px]');
  });
});

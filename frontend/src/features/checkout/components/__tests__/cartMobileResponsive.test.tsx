import React from 'react';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import CartItemRow from '../CartItemRow';

const css = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('cart mobile responsiveness', () => {
  it('cart row wraps instead of forcing one wide flex line', () => {
    const { container } = render(
      <CartItemRow
        item={{
          ticketTierId: 't1', quantity: 2, unitPrice: 5000,
          eventTitle: 'A very long event title that must not widen the phone viewport',
          eventDate: '2026-11-20', eventVenue: 'A very long venue name, Lagos, Nigeria',
          tierName: 'General Admission', currency: 'NGN',
        }}
        quantity={2} onQuantityChange={() => {}} onRemove={() => {}}
      />,
    );
    const row = container.firstElementChild as HTMLElement;
    expect(row.className).toContain('flex-wrap');
    expect(row.className).toContain('min-w-0');
    expect(screen.getByText(/very long event title/).closest('div')?.className).toContain('min-w-0');
  });

  it('header has a mobile menu instead of hiding links past the second', () => {
    const app = css('src/App.jsx');
    const appCss = css('src/App.css');
    expect(app).toContain('app-header-menu-toggle');
    expect(app).toContain('aria-expanded={mobileMenuOpen}');
    expect(appCss).not.toContain('nth-child(-n+2)');
    expect(appCss).toContain('.app-header-menu.is-open');
    expect(appCss).toContain('overflow-x: clip');
  });

  it('cart page stacks actions and summary on small screens', () => {
    const page = css('src/features/checkout/pages/CartPage.jsx');
    const shared = css('src/styles/shared-pages.css');
    expect(page).toContain('cart-page');
    expect(shared).toContain('.cart-page .spa-btn');
    expect(shared).toMatch(/@media \(max-width: 640px\)[\s\S]*\.cart-summary/);
  });
});

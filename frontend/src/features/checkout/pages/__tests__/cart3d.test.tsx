import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
// @ts-ignore plain JSX
import CartNavLink from '../../components/CartNavLink';
import { CartContext } from '../../context/CartContext';
// Vitest empties .css?raw imports; read the scoped stylesheet from disk.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const cartCss = readFileSync(
  join(process.cwd(), 'src/features/checkout/components/CartNavLink.css'),
  'utf8',
);

const renderCart = (cart: unknown[]) =>
  render(
    <MemoryRouter>
      <CartContext.Provider value={{ cart } as any}>
        <CartNavLink />
      </CartContext.Provider>
    </MemoryRouter>,
  );

describe('3D cart ticket icon', () => {
  it('renders layered ticket: extruded back edge, gradient face, gloss highlight', () => {
    renderCart([{ quantity: 2 }]);
    const icon = screen.getByTestId('cart-ticket-icon');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('cart-ticket-depth')).toBeInTheDocument();
    expect(screen.getByTestId('cart-ticket-face')).toBeInTheDocument();
    expect(screen.getByTestId('cart-ticket-gloss')).toBeInTheDocument();
    // Face is painted with a gradient, not flat currentColor stroke.
    const gradient = icon.querySelector('linearGradient');
    expect(gradient).not.toBeNull();
    expect(gradient?.querySelectorAll('stop').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByTestId('cart-ticket-face').getAttribute('fill')).toMatch(/^url\(#/);
  });

  it('keeps aria name, 44px target, and depth-styled badge', () => {
    renderCart([{ quantity: 3 }]);
    const link = screen.getByRole('link', { name: 'Cart, 3 items' });
    expect(link).toHaveAttribute('href', '/cart');
    expect(link.className).toContain('min-h-[44px]');
    expect(link.className).toContain('min-w-[44px]');
    expect(link.className).toContain('cart-3d-link');
    const badge = screen.getByTestId('cart-count-badge');
    expect(badge).toHaveTextContent('3');
    expect(badge.className).toContain('cart-3d-badge');
  });

  it('stylesheet carries perspective, depth shadow, hover lift and reduced-motion guard', () => {
    expect(cartCss).toContain('perspective');
    expect(cartCss).toContain('preserve-3d');
    expect(cartCss).toContain('drop-shadow');
    expect(cartCss).toContain(':hover');
    expect(cartCss).toContain('translateY(-2px)');
    expect(cartCss).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('two instances get distinct gradient ids (no duplicate-id collision)', () => {
    render(
      <MemoryRouter>
        <CartContext.Provider value={{ cart: [] } as any}>
          <CartNavLink />
          <CartNavLink />
        </CartContext.Provider>
      </MemoryRouter>,
    );
    const ids = screen
      .getAllByTestId('cart-ticket-icon')
      .map((svg) => svg.querySelector('linearGradient')?.id);
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).not.toEqual(ids[1]);
  });
});

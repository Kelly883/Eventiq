import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
// @ts-ignore plain JSX
import CartNavLink from '../../components/CartNavLink';
import { CartContext } from '../../context/CartContext';
// @ts-ignore raw source checks for wiring that needs the full app shell
import checkoutSource from '../CheckoutPage.jsx?raw';
// @ts-ignore
import appSource from '../../../../App.jsx?raw';
// @ts-ignore
import attendeeSource from '../../../dashboard/components/AttendeeLayout.jsx?raw';

const renderCart = (cart: unknown[]) =>
  render(
    <MemoryRouter>
      <CartContext.Provider value={{ cart } as any}>
        <CartNavLink />
      </CartContext.Provider>
    </MemoryRouter>,
  );

describe('PRD 257 checkout wiring', () => {
  it('cart header link shows total quantity badge and links to /cart', () => {
    renderCart([{ quantity: 2 }, { quantity: 3 }, {}]);
    const link = screen.getByRole('link', { name: 'Cart, 6 items' });
    expect(link).toHaveAttribute('href', '/cart');
    expect(screen.getByTestId('cart-count-badge')).toHaveTextContent('6');
  });

  it('empty cart shows no badge', () => {
    renderCart([]);
    expect(screen.getByRole('link', { name: 'Cart' })).toHaveAttribute('href', '/cart');
    expect(screen.queryByTestId('cart-count-badge')).not.toBeInTheDocument();
  });

  it('renders ticket icon + badge with no visible "Cart" word; aria-label carries the name', () => {
    renderCart([{ quantity: 2 }]);
    const link = screen.getByRole('link', { name: 'Cart, 2 items' });
    // Icon present and decorative; the word Cart is not visible text.
    expect(screen.getByTestId('cart-ticket-icon')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByText('Cart')).not.toBeInTheDocument();
    expect(link.textContent).not.toContain('Cart');
    expect(screen.getByTestId('cart-count-badge')).toHaveTextContent('2');
    // >=44px tap target invariant.
    expect(link.className).toContain('min-h-[44px]');
    expect(link.className).toContain('min-w-[44px]');
  });

  it('singular item aria-label and label prop override still work', () => {
    render(
      <MemoryRouter>
        <CartContext.Provider value={{ cart: [{ quantity: 1 }] } as any}>
          <CartNavLink label="Basket" />
        </CartContext.Provider>
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Basket, 1 item' })).toHaveAttribute('href', '/cart');
    expect(screen.queryByText('Basket')).not.toBeInTheDocument();
  });

  it('paid checkout replaces history so Back cannot return to checkout', () => {
    expect(checkoutSource).toContain(
      "navigate(`/order/${encodeURIComponent(orderId)}/confirmation`, { replace: true })",
    );
  });

  it('cart badge is wired into app and attendee headers; protected routes stay guarded', () => {
    expect(appSource).toContain('<CartNavLink');
    expect(attendeeSource).toContain('<CartNavLink');
    expect(appSource).toContain('path="/checkout" element={<ProtectedRoute><AttendeeLayout><CheckoutPage /></AttendeeLayout></ProtectedRoute>}');
    expect(appSource).toContain('path="/order/:orderId/confirmation" element={<ProtectedRoute><AttendeeLayout><OrderConfirmationPage /></AttendeeLayout></ProtectedRoute>}');
    expect(appSource).toContain('path="/cart" element={<AttendeeLayout><CartPage /></AttendeeLayout>}');
    expect(appSource).toContain('path="/checkout/callback" element={<ProtectedRoute><AttendeeLayout><CheckoutCallbackPage /></AttendeeLayout></ProtectedRoute>}');
    // Legacy App header excluded on AttendeeLayout checkout routes.
    expect(appSource).toContain("!location.pathname.startsWith('/cart')");
    expect(appSource).toContain("!location.pathname.startsWith('/checkout')");
    expect(appSource).toContain("!location.pathname.startsWith('/order')");
  });

  it('caller display utilities are not overridden by merged inline-flex', () => {
    const { rerender } = render(
      <MemoryRouter>
        <CartContext.Provider value={{ cart: [] } as any}>
          <CartNavLink className="lg:hidden" />
        </CartContext.Provider>
      </MemoryRouter>,
    );
    let link = screen.getByRole('link', { name: 'Cart' });
    expect(link.className).toContain('lg:hidden');
    expect(link.className.split(/\s+/)).not.toContain('inline-flex');
    rerender(
      <MemoryRouter>
        <CartContext.Provider value={{ cart: [] } as any}>
          <CartNavLink className={({ isActive }: any) => `app-header-link app-header-cart-mobile ${isActive ? 'active' : ''}`} />
        </CartContext.Provider>
      </MemoryRouter>,
    );
    link = screen.getByRole('link', { name: 'Cart' });
    expect(link.className.split(/\s+/)).not.toContain('inline-flex');
  });
});

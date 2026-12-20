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

  it('paid checkout replaces history so Back cannot return to checkout', () => {
    expect(checkoutSource).toContain(
      "navigate(`/order/${encodeURIComponent(orderId)}/confirmation`, { replace: true })",
    );
  });

  it('cart badge is wired into app and attendee headers; protected routes stay guarded', () => {
    expect(appSource).toContain('<CartNavLink');
    expect(attendeeSource).toContain('<CartNavLink');
    expect(appSource).toContain('path="/checkout" element={<ProtectedRoute><CheckoutPage /></ProtectedRoute>}');
    expect(appSource).toContain('path="/order/:orderId/confirmation" element={<ProtectedRoute><OrderConfirmationPage /></ProtectedRoute>}');
  });
});

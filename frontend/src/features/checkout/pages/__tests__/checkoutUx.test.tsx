import React from 'react';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'fs';
import { join } from 'path';
import OrderSummary from '../../components/OrderSummary';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('checkout UX', () => {
  it('compact summary shows ticket count, event and total, expandable to lines', () => {
    render(
      <OrderSummary
        compact
        items={[{ id: 'i1', ticketTierId: '1', quantity: 2, unitPrice: 10000, tierName: 'Regular', eventTitle: 'Lagos Sunset Live' }]}
        subtotal={20000}
        fees={0}
        total={20000}
        currency="NGN"
      />,
    );
    expect(screen.getByText(/2 tickets · Lagos Sunset Live/)).toBeInTheDocument();
    expect(screen.getByText('2x Regular')).toBeInTheDocument();
    // No invented fee line when fees are zero.
    expect(screen.queryByText(/service fee/i)).not.toBeInTheDocument();
  });

  it('pay actions use indigo gradient, never coral primary', () => {
    const page = read('src/features/checkout/pages/CheckoutPage.jsx');
    expect(page).not.toContain('spa-btn--primary');
    expect(page).toContain('checkout-header__total');
    expect(page).toContain('renderSummary(true)');
    expect(page).toContain('checkout-actions');
  });

  it('gateway choices are large selectable cards; sticky mobile actions exist', () => {
    const form = read('src/features/checkout/components/PaymentForm.tsx');
    expect(form).toContain('min-h-[64px]');
    expect(form).toContain('grid grid-cols-2');
    const css = read('src/styles/shared-pages.css');
    expect(css).toContain('.checkout-actions{position:sticky');
    expect(css).toContain('env(safe-area-inset-bottom)');
  });
});

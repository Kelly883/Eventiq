import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const navigateMock = vi.fn();
const searchParams = vi.hoisted(() => ({ value: new URLSearchParams() }));
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useParams: () => ({ orderId: 'ord-1' }),
  useSearchParams: () => [searchParams.value],
  Link: ({ to, children, ...props }: any) => (
    <a href={typeof to === 'string' ? to : '#'} {...props}>{children}</a>
  ),
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'u-1', name: 'Amina', email: 'a@example.com' } }),
}));

const cartState = vi.hoisted(() => ({
  cart: [] as any[],
  clearCart: vi.fn(async () => {}),
}));
vi.mock('../../context/CartContext', () => ({
  useCartContext: () => ({
    cart: cartState.cart,
    clearCart: cartState.clearCart,
    removeFromCart: vi.fn(),
    updateQuantity: vi.fn(),
    cartCorrupted: false,
    cartSyncError: null,
    retryCartSync: vi.fn(),
  }),
}));
vi.mock('../../services/checkoutService', () => ({
  checkoutService: {
    verifyCart: vi.fn(),
    createPaymentIntent: vi.fn(),
    getOrder: vi.fn(),
  },
}));
vi.mock('../../../payment/services/savedMethodCharge', () => ({
  listPaymentMethods: vi.fn(async () => []),
  isChargeableMethod: (m: any) => m.chargeable === true,
  chargeResponseFromError: () => null,
  paymentApiError: (_e: any, fallback: string) => fallback,
  submitChargeAction: vi.fn(),
}));
vi.mock('../../../payment/components/SavedPaymentMethodCard', () => ({
  default: () => null,
}));

// @ts-ignore -- JS module without declarations
import { checkoutService } from '../../services/checkoutService';
// @ts-ignore -- JS module without declarations
import CartPage from '../CartPage';
// @ts-ignore -- JS module without declarations
import CheckoutPage from '../CheckoutPage';
// @ts-ignore -- JS module without declarations
import CheckoutCallbackPage from '../CheckoutCallbackPage';
import OrderSummary from '../../components/OrderSummary';
import { isEmailVerified } from '../../../settings/services/accountApi';

const svc = checkoutService as unknown as Record<string, ReturnType<typeof vi.fn>>;
const ITEM = {
  id: 'event-7-tier-3', event_id: 7, ticket_tier_id: 3, quantity: 2,
  unitPrice: 5000, currency: 'NGN', eventTitle: 'Lagos Live', tierName: 'GA',
};
const verifyOk = {
  valid: true, currency: 'NGN', total: 10000,
  items: [{ ticketTierId: 3, eventId: 7, tierName: 'GA', quantity: 2, unitPrice: 5000, lineTotal: 10000, valid: true, reason: null }],
};

describe('user dashboard slice B regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cartState.cart = [ITEM];
    cartState.clearCart.mockResolvedValue(undefined);
    svc.verifyCart.mockResolvedValue(verifyOk);
    searchParams.value = new URLSearchParams();
  });

  it('isEmailVerified accepts either backend signal', () => {
    expect(isEmailVerified({ email_verified_at: '2026-01-01', email_verified: false })).toBe(true);
    expect(isEmailVerified({ email_verified_at: null, email_verified: true })).toBe(true);
    expect(isEmailVerified({ email_verified_at: null, email_verified: false })).toBe(false);
    expect(isEmailVerified(null)).toBe(false);
  });

  it('cart clear requires inline confirmation', async () => {
    render(<CartPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Clear cart' }));
    expect(cartState.clearCart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep tickets' }));
    expect(cartState.clearCart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear cart' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, clear cart' }));
    await waitFor(() => expect(cartState.clearCart).toHaveBeenCalledTimes(1));
  });

  it('checkout details are the read-only account identity, not discarded input', async () => {
    render(<CheckoutPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    const name = await screen.findByLabelText('Full Name');
    const email = screen.getByLabelText('Email');
    expect(name).toHaveValue('Amina');
    expect(email).toHaveValue('a@example.com');
    expect(name).toHaveAttribute('readonly');
    expect(email).toHaveAttribute('readonly');
    expect(screen.getByText(/Tickets and your receipt go to your account email/)).toBeInTheDocument();
  });

  it('callback without an order id offers no futile status check', async () => {
    render(<CheckoutCallbackPage />);
    expect(await screen.findByText(/could not identify the order/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check payment status' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View my tickets' })).toBeInTheDocument();
  });

  it('order summary totals wrap instead of clipping', () => {
    const { container } = render(
      <OrderSummary
        items={[{ id: '1', ticketTierId: '3', quantity: 2, unitPrice: 5000000, tierName: 'GA' }]}
        subtotal={10000000}
        fees={0}
        total={10000000}
        currency="NGN"
      />,
    );
    const totals = screen.getAllByText(/10,000,000/);
    const total = totals[totals.length - 1];
    expect(total?.className).toContain('break-words');
    expect(container.querySelector('.shrink-0')).toBeNull();
  });
});

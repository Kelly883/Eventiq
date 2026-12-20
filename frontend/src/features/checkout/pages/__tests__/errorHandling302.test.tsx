import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ orderId: 'ord-1' }),
  Link: ({ to, children, ...props }: any) => <a href={typeof to === 'string' ? to : '#'} {...props}>{children}</a>,
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'u-1', name: 'Amina', email: 'a@example.com' } }),
}));
const ITEM = {
  id: 'event-7-tier-3', event_id: 7, ticket_tier_id: 3, quantity: 2,
  unitPrice: 5000, currency: 'NGN', eventTitle: 'Lagos Live', tierName: 'GA',
};
vi.mock('../../context/CartContext', () => ({
  useCartContext: () => ({ cart: [ITEM], clearCart: vi.fn(async () => {}), removeFromCart: vi.fn() }),
}));
vi.mock('../../services/checkoutService', () => ({
  checkoutService: { verifyCart: vi.fn(), createPaymentIntent: vi.fn(), getOrder: vi.fn() },
}));
vi.mock('../../../payment/services/savedMethodCharge', () => ({
  listPaymentMethods: vi.fn(async () => []),
  isChargeableMethod: () => false,
  chargeResponseFromError: (err: any) => err?.response?.data?.charge_status ? err.response.data : null,
  paymentApiError: (err: any, fallback: string) => err?.response?.data?.message || fallback,
  submitChargeAction: vi.fn(),
}));
vi.mock('../../../payment/components/SavedPaymentMethodCard', () => ({ default: () => null }));

// @ts-ignore JS module
import { checkoutService } from '../../services/checkoutService';
// @ts-ignore JSX page
import CheckoutPage from '../CheckoutPage';

const svc = checkoutService as unknown as Record<string, ReturnType<typeof vi.fn>>;
const verifyOk = () => ({
  valid: true, currency: 'NGN', total: 10000,
  items: [{ ticketTierId: 3, eventId: 7, tierName: 'GA', quantity: 2, unitPrice: 5000, lineTotal: 10000, valid: true, reason: null }],
});

async function submitPayment() {
  render(<CheckoutPage />);
  fireEvent.click(await screen.findByRole('button', { name: /Proceed to Checkout/i }));
  fireEvent.click(await screen.findByRole('button', { name: /Continue to Payment/i }));
  fireEvent.click(await screen.findByRole('button', { name: /Pay .*Complete Order/i }));
}

describe('PRD 302 checkout fraud/error mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    svc.verifyCart.mockResolvedValue(verifyOk());
  });

  it('400 shows invalid cart / prices changed', async () => {
    svc.createPaymentIntent.mockRejectedValue({ response: { status: 400, data: { message: 'bad' } } });
    await submitPayment();
    expect(await screen.findByText(/Invalid cart or prices have changed/i)).toBeInTheDocument();
  });

  it('422 shows invalid cart / prices changed', async () => {
    svc.createPaymentIntent.mockRejectedValue({ response: { status: 422, data: { message: 'The items field is required.' } } });
    await submitPayment();
    expect(await screen.findByText(/Invalid cart or prices have changed/i)).toBeInTheDocument();
  });

  it('429 shows too many payment attempts', async () => {
    svc.createPaymentIntent.mockRejectedValue({ response: { status: 429, data: { message: 'Too Many Attempts.' } } });
    await submitPayment();
    expect(await screen.findByText(/Too many payment attempts/i)).toBeInTheDocument();
  });

  it('plain 403 (fraud blocked) shows security message with support link', async () => {
    svc.createPaymentIntent.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden' } } });
    await submitPayment();
    expect(await screen.findByText(/unable to process your payment at this time due to security concerns/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /contact support/i })).toBeInTheDocument();
  });
});

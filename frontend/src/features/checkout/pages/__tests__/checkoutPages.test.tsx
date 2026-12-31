import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const navigateMock = vi.fn();
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useParams: () => ({ orderId: 'ord-1' }),
  Link: ({ to, children, ...props }: any) => <a href={typeof to === 'string' ? to : '#'} {...props}>{children}</a>,
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'u-1', name: 'Amina', email: 'a@example.com' } }),
}));

let mockCart: any[] = [];
const clearCartMock = vi.fn(async () => {});
vi.mock('../../context/CartContext', () => ({
  useCartContext: () => ({ cart: mockCart, clearCart: clearCartMock, removeFromCart: vi.fn() }),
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
  chargeResponseFromError: (err: any) => err?.response?.data?.charge_status ? err.response.data : null,
  paymentApiError: (err: any, fallback: string) => err?.response?.data?.message || fallback,
  submitChargeAction: vi.fn(),
}));
vi.mock('../../../payment/components/SavedPaymentMethodCard', () => ({
  default: ({ method, onSelect }: any) => (
    <button type="button" onClick={() => onSelect(method)}>{method.label || 'Saved card'}</button>
  ),
}));

// @ts-ignore -- JS module without declarations
import { checkoutService } from '../../services/checkoutService';
import { listPaymentMethods } from '../../../payment/services/savedMethodCharge';
// @ts-ignore -- JS module without declarations
import CheckoutPage from '../CheckoutPage';
// @ts-ignore -- JS module without declarations
import CartPage from '../CartPage';
// @ts-ignore -- JS module without declarations
import OrderConfirmationPage from '../OrderConfirmationPage';
// @ts-ignore -- JS module without declarations
import { recordPendingCheckout } from '../../utils/checkoutFlow';

const svc = checkoutService as unknown as {
  verifyCart: ReturnType<typeof vi.fn>;
  createPaymentIntent: ReturnType<typeof vi.fn>;
  getOrder: ReturnType<typeof vi.fn>;
};
const mockedListMethods = listPaymentMethods as unknown as ReturnType<typeof vi.fn>;

const ITEM = {
  id: 'event-7-tier-3', event_id: 7, ticket_tier_id: 3, quantity: 2,
  unitPrice: 5000, currency: 'NGN', eventTitle: 'Lagos Live', tierName: 'GA',
};
const verifyOk = (unitPrice = 5000) => ({
  valid: true, currency: 'NGN', total: unitPrice * 2,
  items: [{ ticketTierId: 3, eventId: 7, tierName: 'GA', quantity: 2, unitPrice, lineTotal: unitPrice * 2, valid: true, reason: null }],
});

async function goToPaymentStep() {
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
  fireEvent.click(await screen.findByRole('button', { name: /Continue to Payment/i }));
  return screen.findByRole('button', { name: /Pay .*Complete Order/i });
}

describe('CheckoutPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mockCart = [ITEM];
    mockedListMethods.mockResolvedValue([]);
    svc.verifyCart.mockResolvedValue(verifyOk());
    Object.defineProperty(window, 'location', {
      value: { assign: vi.fn() },
      writable: true,
    });
  });

  it('shows items and the server total/currency', async () => {
    render(<CheckoutPage />);
    expect(await screen.findByText(/2x GA/)).toBeInTheDocument();
    expect(screen.getByText('Total')).toBeInTheDocument();
    expect(screen.getAllByText(/10,000/).length).toBeGreaterThan(0);
  });

  it('blocks mixed-event carts with grouping message instead of guessing cart[0]', async () => {
    mockCart = [ITEM, { ...ITEM, id: 'x', event_id: 9, ticket_tier_id: 8, eventTitle: 'Abuja Fest' }];
    render(<CheckoutPage />);
    expect(await screen.findByText(/Checkout is one event at a time/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(svc.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('price change must be explicitly confirmed before Pay enables', async () => {
    svc.verifyCart.mockResolvedValue(verifyOk(5500));
    svc.createPaymentIntent.mockResolvedValue({
      order_id: 'ord-1', total_amount: 11000, currency: 'NGN',
      gateway_data: { authorization_url: 'https://checkout.paystack.com/abc' },
    });
    render(<CheckoutPage />);
    expect(await screen.findByText(/Prices have changed/)).toBeInTheDocument();
    const pay = await goToPaymentStep();
    expect(pay).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/I confirm the new total/));
    expect(pay).not.toBeDisabled();
    fireEvent.click(pay);
    await waitFor(() => expect(svc.createPaymentIntent).toHaveBeenCalledTimes(1));
    expect(svc.createPaymentIntent.mock.calls[0][0]).toMatchObject({ eventId: 7 });
    expect(svc.createPaymentIntent.mock.calls[0][0].idempotencyKey).toBeTruthy();
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith('https://checkout.paystack.com/abc'));
  });

  it('unknown outcome disables repay and the safe check reuses the same idempotency key', async () => {
    svc.createPaymentIntent
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({
        order_id: 'ord-1', gateway_data: { authorization_url: 'https://checkout.paystack.com/abc' },
      });
    render(<CheckoutPage />);
    const pay = await goToPaymentStep();
    await waitFor(() => expect(pay).not.toBeDisabled());
    fireEvent.click(pay);
    expect(await screen.findByText(/Payment outcome unknown/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pay .*Complete Order/i })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Check safely \(same reference\)/i }));
    await waitFor(() => expect(svc.createPaymentIntent).toHaveBeenCalledTimes(2));
    const [first, second] = svc.createPaymentIntent.mock.calls.map((c) => c[0].idempotencyKey);
    expect(second).toBe(first);
  });

  it('saved-method success clears the cart and goes to confirmation', async () => {
    mockedListMethods.mockResolvedValue([
      { id: 'm-1', gateway: 'paystack', chargeable: true, isDefault: true, label: 'Visa •• 4242' },
    ]);
    svc.createPaymentIntent.mockResolvedValue({ order_id: 'ord-9', charge_status: 'success' });
    render(<CheckoutPage />);
    const pay = await goToPaymentStep();
    await waitFor(() => expect(pay).not.toBeDisabled());
    fireEvent.click(pay);
    await waitFor(() => expect(clearCartMock).toHaveBeenCalled());
    expect(navigateMock).toHaveBeenCalledWith('/order/ord-9/confirmation', { replace: true });
  });

  it('PRD 258: high-risk 403 blocks payment and offers a support link', async () => {
    svc.createPaymentIntent.mockRejectedValue({
      response: { status: 403, data: { reason: 'high_risk', message: 'Transaction blocked due to suspicious activity. Please contact support.' } },
    });
    render(<CheckoutPage />);
    const pay = await goToPaymentStep();
    await waitFor(() => expect(pay).not.toBeDisabled());
    fireEvent.click(pay);
    expect(await screen.findByText(/unable to process your payment at this time due to security concerns/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /contact support/i })).toHaveAttribute('href', '/contact');
    expect(screen.getByRole('button', { name: /Pay .*Complete Order/i })).toBeDisabled();
  });

  it('PRD 258: medium-risk verification notice shows while payment proceeds (tickets held)', async () => {
    mockedListMethods.mockResolvedValue([
      { id: 'm-1', gateway: 'paystack', chargeable: true, isDefault: true, label: 'Visa •• 4242' },
    ]);
    svc.createPaymentIntent.mockResolvedValue({
      order_id: 'ord-3', payment_id: 'p-3', charge_status: 'requires_action',
      requires_action: true, action: { type: 'pending' },
      requires_additional_verification: true, message: 'Confirming.',
    });
    render(<CheckoutPage />);
    const pay = await goToPaymentStep();
    await waitFor(() => expect(pay).not.toBeDisabled());
    fireEvent.click(pay);
    expect(await screen.findByText(/requires additional verification/i)).toBeInTheDocument();
    expect(screen.getByText(/tickets will be held until it is approved/i)).toBeInTheDocument();
  });

  it('open_url pending offers status checking, not abandon-and-repay', async () => {
    mockedListMethods.mockResolvedValue([
      { id: 'm-1', gateway: 'flutterwave', chargeable: true, isDefault: true, label: 'Visa •• 4242' },
    ]);
    svc.createPaymentIntent.mockResolvedValue({
      order_id: 'ord-2', payment_id: 'p-1', charge_status: 'requires_action',
      requires_action: true, action: { type: 'open_url', url: 'https://bank.example/auth' },
      message: 'Authorize with your bank.',
    });
    svc.getOrder.mockResolvedValue({
      data: { id: 'ord-2', status: 'completed', total_amount: 10000, currency: 'NGN', items: [], ticket_count: 2 },
    });
    render(<CheckoutPage />);
    const pay = await goToPaymentStep();
    await waitFor(() => expect(pay).not.toBeDisabled());
    fireEvent.click(pay);
    expect(await screen.findByText(/Payment pending/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Complete authorization with your bank/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Use a different method/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay .*Complete Order/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Check status now/i }));
    await waitFor(() => expect(clearCartMock).toHaveBeenCalled());
    expect(navigateMock).toHaveBeenCalledWith('/order/ord-2/confirmation', { replace: true });
  });

  it('mid-checkout 401 preserves the cart and offers login return', async () => {
    svc.createPaymentIntent.mockRejectedValue({ response: { status: 401, data: {} } });
    render(<CheckoutPage />);
    const pay = await goToPaymentStep();
    await waitFor(() => expect(pay).not.toBeDisabled());
    fireEvent.click(pay);
    expect(await screen.findByText(/session expired before payment/i)).toBeInTheDocument();
    expect(clearCartMock).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: /Sign in to continue checkout/i })).toBeInTheDocument();
  });
});

describe('CartPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCart = [ITEM, { ...ITEM, id: 'x', event_id: 9, ticket_tier_id: 8, eventTitle: 'Abuja Fest', tierName: 'GA' }];
    svc.verifyCart.mockResolvedValue({
      valid: true, currency: 'NGN', total: 20000,
      items: [
        { ticketTierId: 3, quantity: 2, unitPrice: 5000, lineTotal: 10000, valid: true },
        { ticketTierId: 8, quantity: 2, unitPrice: 5000, lineTotal: 10000, valid: true },
      ],
    });
  });

  it('groups items by event, shows server total, blocks mixed checkout', async () => {
    render(<CartPage />);
    expect(await screen.findByText(/Checkout is one event at a time/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Lagos Live' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Abuja Fest' })).toBeInTheDocument();
    expect(screen.getByText(/Total \(4 tickets\)/)).toBeInTheDocument();
    expect(screen.getByLabelText('Order summary')).not.toHaveTextContent('Fees');
    expect(screen.getByLabelText('Order summary')).toHaveTextContent('20,000');
    expect(screen.getByRole('button', { name: /Proceed to Checkout/i })).toBeDisabled();
  });
});

describe('OrderConfirmationPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCart = [ITEM];
  });

  it('pending: renders items, polls/checks, and never offers re-buy', async () => {
    svc.getOrder
      .mockResolvedValueOnce({
        data: {
          id: 'ord-1', status: 'pending', total_amount: 10000, currency: 'NGN',
          items: [{ ticket_tier: 'GA', quantity: 2, unit_price: 5000 }],
          ticket_count: 0,
        },
      })
      .mockResolvedValue({
        data: {
          id: 'ord-1', status: 'completed', total_amount: 10000, currency: 'NGN',
          items: [{ ticket_tier: 'GA', quantity: 2, unit_price: 5000 }],
          ticket_count: 2,
          tickets: [{ id: 't1', ticket_id: 'TKT-1', status: 'active', tier_name: 'GA' }],
        },
      });
    // Finding #84: cart clear is bound to the recorded checkout attempt.
    recordPendingCheckout('ord-1', [ITEM]);
    render(<OrderConfirmationPage />);
    expect(await screen.findByText(/Payment pending/)).toBeInTheDocument();
    expect(screen.getByText(/2x GA/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Try again/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Check payment status/i }));
    expect(await screen.findByText(/Order placed/)).toBeInTheDocument();
    expect(screen.getByText(/TKT-1/)).toBeInTheDocument();
    expect(clearCartMock).toHaveBeenCalled();
  });

  it('fake/empty order renders an error, never a success', async () => {
    svc.getOrder.mockResolvedValue({ data: { status: 'completed' } });
    render(<OrderConfirmationPage />);
    expect(await screen.findByText(/Unable to Load Order/)).toBeInTheDocument();
    expect(screen.queryByText(/Order placed/)).not.toBeInTheDocument();
  });
});

describe('Cart/checkout upgrade', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mockedListMethods.mockResolvedValue([]);
  });

  it('empty cart: Browse Events only, no disabled Proceed button, no emoji', async () => {
    mockCart = [];
    const { container } = render(<CartPage />);
    expect(await screen.findByRole('heading', { name: 'Your Cart' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse Events' })).toHaveAttribute('href', '/events');
    expect(screen.queryByRole('button', { name: /Proceed to Checkout/i })).not.toBeInTheDocument();
    expect(container.textContent).not.toContain('🛒');
  });

  it('hero shows real ticket/event counts and verified total label', async () => {
    mockCart = [ITEM];
    svc.verifyCart.mockResolvedValue(verifyOk());
    render(<CartPage />);
    expect(await screen.findByText('Prices verified — ready when you are.')).toBeInTheDocument();
    const stats = screen.getByLabelText('Cart counts');
    expect(stats).toHaveTextContent('Tickets');
    expect(stats).toHaveTextContent('Events');
    expect(screen.getByRole('button', { name: /Clear cart/i })).toBeInTheDocument();
  });

  it('checkout stepper names Summary/Details/Payment and Back labels are honest', async () => {
    mockCart = [ITEM];
    svc.verifyCart.mockResolvedValue(verifyOk());
    render(<CheckoutPage />);
    const stepper = await screen.findByLabelText('Checkout progress');
    expect(stepper).toHaveTextContent('Summary');
    expect(stepper).toHaveTextContent('Details');
    expect(stepper).toHaveTextContent('Payment');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('button', { name: /Back to summary/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Back to Cart/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Continue to Payment/i }));
    expect(await screen.findByRole('button', { name: /Back to details/i })).toBeInTheDocument();
  });
});

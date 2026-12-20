import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const cartState = vi.hoisted(() => ({ current: null as any }));
vi.mock('../../context/CartContext', () => ({
  useCartContext: () => cartState.current,
}));
vi.mock('../../../../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'u-1', name: 'Amina', email: 'a@example.com' } }),
}));
vi.mock('../../services/checkoutService', () => ({
  checkoutService: { verifyCart: vi.fn(), createPaymentIntent: vi.fn(), getOrder: vi.fn(), saveCart: vi.fn(), getCart: vi.fn() },
}));
vi.mock('../../../payment/services/savedMethodCharge', async (importOriginal) => {
  const actual = await importOriginal<any>().catch(() => ({}));
  return {
    ...actual,
    listPaymentMethods: vi.fn(async () => []),
    isChargeableMethod: () => false,
    chargeResponseFromError: (err: any) => err?.response?.data?.charge_status ? err.response.data : null,
    submitChargeAction: vi.fn(),
    // paymentApiError intentionally NOT mocked away below; replaced in
    // the provider-code test by importing the real module directly.
    paymentApiError: actual.paymentApiError ?? ((err: any, fb: string) => err?.response?.data?.message || fb),
  };
});
vi.mock('../../../payment/components/SavedPaymentMethodCard', () => ({ default: () => null }));

// @ts-ignore JS module
import { checkoutService } from '../../services/checkoutService';
// @ts-ignore JSX pages
import CheckoutPage from '../CheckoutPage';
// @ts-ignore JSX page
import CartPage from '../CartPage';
// @ts-ignore JSX page
import OrderConfirmationPage from '../OrderConfirmationPage';

const svc = checkoutService as unknown as Record<string, ReturnType<typeof vi.fn>>;
const ITEM = {
  id: 'event-7-tier-3', event_id: 7, ticket_tier_id: 3, quantity: 2,
  unitPrice: 5000, currency: 'NGN', eventTitle: 'Lagos Live', tierName: 'GA',
};
const verifyOk = () => ({
  valid: true, currency: 'NGN', total: 10000,
  items: [{ ticketTierId: 3, eventId: 7, tierName: 'GA', quantity: 2, unitPrice: 5000, lineTotal: 10000, valid: true, reason: null }],
});

async function toPaymentStep() {
  render(<MemoryRouter><CheckoutPage /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /Proceed to Checkout/i }));
  fireEvent.click(await screen.findByRole('button', { name: /Continue to Payment/i }));
}

describe('PRD 312 checkout error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    cartState.current = {
      cart: [ITEM], clearCart: vi.fn(async () => {}), removeFromCart: vi.fn(async () => {}),
      updateQuantity: vi.fn(async () => {}),
    };
    svc.verifyCart.mockResolvedValue(verifyOk());
  });

  it('CartPage: verify network failure keeps cached cart visible with Retry', async () => {
    svc.verifyCart.mockRejectedValue(new Error('Network Error'));
    render(<MemoryRouter><CartPage /></MemoryRouter>);
    expect(await screen.findByText(/could not verify/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Lagos Live/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('CartPage: corrupted stored cart shows friendly message with Clear Cart', async () => {
    cartState.current = { ...cartState.current, cart: [], cartCorrupted: true };
    render(<MemoryRouter><CartPage /></MemoryRouter>);
    expect(await screen.findByText(/trouble loading your cart/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /clear cart/i }));
    expect(cartState.current.clearCart).toHaveBeenCalled();
  });

  it('CartPage: remove/sync failure shows notification with retry', async () => {
    const retrySync = vi.fn(async () => {});
    cartState.current = { ...cartState.current, cartSyncError: 'sync failed', retryCartSync: retrySync };
    render(<MemoryRouter><CartPage /></MemoryRouter>);
    expect(await screen.findByText(/could not update your cart/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(retrySync).toHaveBeenCalled();
  });

  it('CheckoutPage: verify says items unavailable -> Your cart has changed + Review Cart', async () => {
    svc.verifyCart.mockResolvedValue({
      valid: false, currency: 'NGN', total: 10000,
      items: [{ ticketTierId: 3, eventId: 7, tierName: 'GA', quantity: 2, unitPrice: 5000, lineTotal: 10000, valid: false, reason: 'Sold out' }],
    });
    render(<MemoryRouter><CheckoutPage /></MemoryRouter>);
    expect(await screen.findByText(/your cart has changed/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /review cart/i })).toHaveAttribute('href', '/cart');
  });

  it('CheckoutPage: verify timeout shows Request timed out with retry', async () => {
    svc.verifyCart.mockRejectedValue({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' });
    render(<MemoryRouter><CheckoutPage /></MemoryRouter>);
    expect(await screen.findByText(/request timed out/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('CheckoutPage: create-intent network failure keeps safe same-reference check (no new intent)', async () => {
    svc.createPaymentIntent.mockRejectedValue(new Error('Network Error'));
    await toPaymentStep();
    fireEvent.click(await screen.findByRole('button', { name: /Pay .*Complete Order/i }));
    expect(await screen.findByText(/payment processing failed/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /check safely/i })).toBeInTheDocument();
    expect(svc.createPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it('CheckoutPage: payment timeout shows Request timed out and safe check', async () => {
    svc.createPaymentIntent.mockRejectedValue({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' });
    await toPaymentStep();
    fireEvent.click(await screen.findByRole('button', { name: /Pay .*Complete Order/i }));
    expect(await screen.findByText(/request timed out/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /check safely/i })).toBeInTheDocument();
  });

  it('provider error codes map to friendly messages; 5xx is service unavailable', async () => {
    const { paymentApiError } = await vi.importActual<any>('../../../payment/services/savedMethodCharge');
    const err = (data: any, status = 402) => ({ response: { status, data } });
    expect(paymentApiError(err({ code: 'card_declined', message: 'x' }), 'fb')).toMatch(/card was declined/i);
    expect(paymentApiError(err({ code: 'insufficient_funds' }), 'fb')).toMatch(/insufficient funds/i);
    expect(paymentApiError(err({ code: 'expired_card' }), 'fb')).toMatch(/card has expired/i);
    expect(paymentApiError(err({ code: 'incorrect_cvc' }), 'fb')).toMatch(/incorrect security code/i);
    expect(paymentApiError(err({ code: 'processing_error' }), 'fb')).toMatch(/processing/i);
    expect(paymentApiError(err({ code: 'rate_limit' }), 'fb')).toMatch(/too many|wait/i);
    expect(paymentApiError(err({ message: 'SQLSTATE' }, 503), 'fb')).toMatch(/payment service temporarily unavailable/i);
    expect(paymentApiError({ code: 'ECONNABORTED', message: 'timeout' }, 'fb')).toMatch(/request timed out/i);
  });

  const renderOrder = () => render(
    <MemoryRouter initialEntries={['/order/ord-1/confirmation']}>
      <Routes>
        <Route path="/order/:orderId/confirmation" element={<OrderConfirmationPage />} />
        <Route path="/login" element={<div>Login page</div>} />
      </Routes>
    </MemoryRouter>,
  );

  it('OrderConfirmation: 404 Order not found + my-tickets link; 403 permission message', async () => {
    svc.getOrder.mockRejectedValue({ response: { status: 404, data: {} } });
    const { unmount } = renderOrder();
    expect(await screen.findByText(/order not found/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /my tickets/i })).toHaveAttribute('href', '/my-tickets');
    unmount();
    svc.getOrder.mockRejectedValue({ response: { status: 403, data: {} } });
    renderOrder();
    expect(await screen.findByText(/do not have permission to view this order/i)).toBeInTheDocument();
  });

  it('OrderConfirmation: 500 friendly banner with Retry and support link', async () => {
    svc.getOrder.mockRejectedValue({ response: { status: 500, data: { message: 'SQLSTATE' } } });
    renderOrder();
    expect(await screen.findByText(/something went wrong/i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry|check again/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /contact support/i })).toBeInTheDocument();
  });

  it('OrderConfirmation: 401 redirects to login', async () => {
    svc.getOrder.mockRejectedValue({ response: { status: 401, data: {} } });
    renderOrder();
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('OrderConfirmation: network failure auto-retries once after a delay', async () => {
    vi.useFakeTimers();
    try {
      svc.getOrder
        .mockRejectedValueOnce(new Error('Network Error'))
        .mockResolvedValue({ data: { id: 'ord-1', status: 'success', total_amount: 10000, currency: 'NGN', items: [], tickets: [] } });
      renderOrder();
      await act(async () => { await Promise.resolve(); });
      expect(svc.getOrder).toHaveBeenCalledTimes(1);
      await act(async () => { vi.advanceTimersByTime(3000); });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(svc.getOrder).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

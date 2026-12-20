import { describe, it, expect } from 'vitest';
// @ts-ignore JS utils
import { normalizeOrderStatus, isTerminalOrderStatus, formatMoney, formatEventDate } from '../utils/checkoutFlow';
import { paymentErrorMessage, organizerErrorMessage } from '../../payment/store/paymentStores';

/**
 * Step 337 checkout/payment testing gaps. Already covered elsewhere:
 * cart context + persistence (CartContext.test), verify/price-change/
 * idempotency/order/ticket normalisation incl. fraud-held QR withheld
 * (checkoutFlow.test), pages/components (checkoutPages/257/173,
 * errorHandling302/312), provider-code mapping (errorHandling312),
 * backend cart-verify (guest-safe deviation), payment-intent auth +
 * idempotency, order anti-enumeration 404 for non-owners, Paystack/
 * Flutterwave webhooks + bad-signature rejection (Checkout*Test,
 * WebhookIntegrityTest). Deviations kept: no Stripe/CardElement —
 * Paystack/Flutterwave; non-owner order is 404, not the PRD's 403.
 */
describe('step 337 checkout/payment testing gaps', () => {
  it('order status vocabulary: success/failed terminal, held/unknown stay pending', () => {
    for (const s of ['completed', 'PAID', 'success', 'confirmed']) {
      expect(normalizeOrderStatus(s)).toBe('success');
      expect(isTerminalOrderStatus(s)).toBe(true);
    }
    for (const s of ['failed', 'cancelled', 'expired', 'declined']) {
      expect(normalizeOrderStatus(s)).toBe('failed');
      expect(isTerminalOrderStatus(s)).toBe(true);
    }
    // Fraud-held / in-flight / unrecognised statuses must never render
    // as a finished success or failure on the confirmation page.
    for (const s of ['pending', 'held', 'fraud_review', 'processing', '', null, undefined]) {
      expect(normalizeOrderStatus(s)).toBe('pending');
      expect(isTerminalOrderStatus(s)).toBe(false);
    }
  });

  it('money formats in the server currency and never invents one', () => {
    expect(formatMoney(1500, 'NGN')).toContain('1,500');
    expect(formatMoney(1500, 'ngn')).toContain('1,500');
    // Unknown currency code: explicit code + amount, not a silent swap.
    expect(formatMoney(1500, 'ZZZ')).toContain('ZZZ');
    expect(formatMoney(1500, 'ZZZ')).toContain('1,500');
    // No currency from server: bare amount, no fabricated symbol/code.
    expect(formatMoney(1500, null)).toBe('1,500.00');
    expect(formatMoney('not-a-number', 'NGN')).toContain('0');
  });

  it('event date formatting rejects invalid input instead of "Invalid Date"', () => {
    expect(formatEventDate(null)).toBeNull();
    expect(formatEventDate('')).toBeNull();
    expect(formatEventDate('not a date')).toBeNull();
    expect(formatEventDate('2026-12-20T19:00:00')).toContain('2026');
  });

  it('payment error mapper: auth/rate-limit/5xx/network never leak raw text', () => {
    const err = (status: number, data: unknown = {}) => ({ response: { status, data } });
    expect(paymentErrorMessage(err(401), 'fb')).toMatch(/session expired/i);
    expect(paymentErrorMessage(err(403), 'fb')).toMatch(/access denied/i);
    expect(paymentErrorMessage(err(429), 'fb')).toMatch(/too many requests/i);
    const server = paymentErrorMessage(err(500, { message: 'SQLSTATE[42S02] secret' }), 'fb');
    expect(server).not.toContain('SQLSTATE');
    expect(server).toMatch(/something went wrong/i);
    expect(paymentErrorMessage({ code: 'ECONNABORTED' }, 'fb')).toMatch(/timeout/i);
    expect(paymentErrorMessage(new Error('Network Error'), 'fb')).toMatch(/could not connect/i);
    // User-written validation copy on 422 passes through.
    expect(
      paymentErrorMessage(err(422, { errors: { amount: ['Amount is required'] } }), 'fb'),
    ).toBe('Amount is required');
    // Validation-shaped body on a 5xx must not pass through.
    expect(
      paymentErrorMessage(err(503, { errors: { x: ['raw'] } }), 'fb'),
    ).not.toContain('raw');
  });

  it('organizer error mapper: 403/5xx get organizer-specific copy', () => {
    const err = (status: number, data: unknown = {}) => ({ response: { status, data } });
    expect(organizerErrorMessage(err(403), 'fb')).toMatch(/organizer access/i);
    expect(organizerErrorMessage(err(500, { message: 'gateway raw' }), 'fb'))
      .toMatch(/temporarily unavailable/i);
    expect(organizerErrorMessage(err(401), 'fb')).toMatch(/session expired/i);
    expect(organizerErrorMessage(err(422, { errors: { bank: ['Invalid bank'] } }), 'fb'))
      .toBe('Invalid bank');
  });
});

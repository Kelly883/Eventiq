import { describe, expect, it } from 'vitest';

import { paymentApiError } from '../services/savedMethodCharge';
import { paystackConfig, isPaystackConfigured } from '../utils/paystackConfig';
import { flutterwaveConfig, isFlutterwaveConfigured } from '../utils/flutterwaveConfig';
// @ts-ignore JS util module
import { buildGatewayPayload, buildPaymentStatusUrl } from '../utils/sharedPaymentUtils';

/**
 * Step 345 payment testing gaps. Deviation kept: no Stripe Connect /
 * Stripe Elements — gateways are Paystack + Flutterwave with public
 * keys only, saved methods are backend-captured, and organizer
 * "connect" is payout bank-account onboarding (read-only
 * payment-settings, pinned in Testing341To345GapsTest). Already
 * covered elsewhere: PaymentMethodsPage list/default/remove/empty/
 * error (PaymentMethodsPage.test, errorHandling324), organizer
 * settings + bank account add/verify/delete
 * (OrganizerPaymentSettingsPage.test), stores add/remove/set-default
 * (paymentStores.test), chargeable filter + OTP action + 402 recovery
 * (savedMethodCharge.test), webhook signatures (PrdSteps161To165Test).
 */
describe('step 345 payment error mapping', () => {
  const fallback = 'Something went wrong.';

  it('provider decline codes map to friendly copy, raw text hidden', () => {
    expect(paymentApiError(
      { response: { status: 402, data: { code: 'insufficient_funds', message: 'raw gateway text' } } },
      fallback,
    )).toContain('Insufficient funds');
    expect(paymentApiError(
      { response: { status: 402, data: { error: { code: 'expired_card' } } } }, fallback,
    )).toContain('expired');
  });

  it('transport/server/auth failures map without leaking internals', () => {
    expect(paymentApiError({ code: 'ECONNABORTED' }, fallback)).toContain('timed out');
    expect(paymentApiError(
      { response: { status: 500, data: { message: 'SQLSTATE[42P01] boom' } } }, fallback,
    )).toBe('Payment service temporarily unavailable. Please try again later.');
    expect(paymentApiError({ response: { status: 429 } }, fallback))
      .toContain('Too many payment attempts');
    expect(paymentApiError({ response: { status: 401 } }, fallback))
      .toContain('session expired');
    expect(paymentApiError(new Error('socket hangup'), fallback)).toBe(fallback);
  });

  it('backend validation messages are kept (they are user-written)', () => {
    expect(paymentApiError(
      { response: { status: 422, data: { errors: { last_four: ['Must be exactly the last 4 digits.'] } } } },
      fallback,
    )).toBe('Must be exactly the last 4 digits.');
  });
});

describe('step 345 gateway config (no Stripe)', () => {
  it('only public keys are exposed, in NGN, configured iff key present', () => {
    for (const [config, isConfigured] of [
      [paystackConfig, isPaystackConfigured],
      [flutterwaveConfig, isFlutterwaveConfigured],
    ] as const) {
      expect(Object.keys(config).sort()).toEqual(['currency', 'publicKey']);
      expect(config.currency).toBe('NGN');
      expect(isConfigured()).toBe(Boolean(config.publicKey));
    }
  });

  it('gateway payload/status URL carry reference safely encoded', () => {
    expect(buildGatewayPayload({
      gateway: 'paystack', amount: 5000, currency: 'NGN',
      customer: { email: 'a@b.co' }, reference: 'ref/1',
    })).toEqual({
      gateway: 'paystack', amount: 5000, currency: 'NGN',
      customer: { email: 'a@b.co' }, reference: 'ref/1',
    });
    expect(buildPaymentStatusUrl({ reference: 'ref/1?x=2' }))
      .toBe('/payment/status?reference=ref%2F1%3Fx%3D2');
  });
});

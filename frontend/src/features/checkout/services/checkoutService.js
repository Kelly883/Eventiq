/**
 * Checkout service — thin wrapper over the checkout API.
 *
 * In development / sandbox these resolve against localStorage or a mocked
 * endpoint; in production they hit the real Laravel checkout endpoints.
 */

import { api } from '../../../lib/api';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

async function request(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : null,
    credentials: 'include',
  });
  if (!response.ok) {
    const err = new Error(`Checkout API ${method} ${path} failed (${response.status})`);
    err.status = response.status;
    throw err;
  }
  if (response.status === 204) return null;
  return response.json();
}

/**
 * Payload for POST /checkout/create-payment-intent (CheckoutController).
 * Saved method: send payment_method_id + its gateway (backend rejects a
 * mismatched gateway; amount is derived server-side). New payment: send
 * the chosen gateway and the explicit save consent flag — a method is
 * only captured after success when save_payment_method is true.
 */
export function buildCreatePaymentIntentPayload({
  eventId, items, gateway, paymentMethod = null, savePaymentMethod = false, idempotencyKey,
} = {}) {
  const payload = { event_id: eventId, items };
  if (paymentMethod) {
    payload.payment_method_id = paymentMethod.id;
    payload.gateway = paymentMethod.gateway;
  } else {
    payload.gateway = gateway;
    payload.save_payment_method = Boolean(savePaymentMethod);
  }
  if (idempotencyKey) payload.idempotency_key = idempotencyKey;
  return payload;
}

export const checkoutService = {
  /** Create a payment intent via the authenticated api client (baseURL ends in /api). */
  async createPaymentIntent(options) {
    const res = await api.post('/checkout/create-payment-intent', buildCreatePaymentIntentPayload(options));
    return res.data;
  },

  /** Fetch the current cart from the server. */
  async getCart() {
    return request('/api/cart');
  },

  /** Persist the cart to the server. */
  async saveCart(cart) {
    return request('/api/cart', { method: 'PUT', body: { cart } });
  },

  /** Create a checkout session / payment intent. */
  async createCheckoutSession({ items, total, currency, email, gateway }) {
    return request('/api/checkout/session', {
      method: 'POST',
      body: { items, total, currency, email, gateway },
    });
  },

  /** Verify a payment after the gateway redirect/callback. */
  async verifyPayment({ reference, gateway }) {
    return request(`/api/payment/verify?reference=${encodeURIComponent(reference)}&gateway=${encodeURIComponent(gateway)}`);
  },
};


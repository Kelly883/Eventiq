/**
 * Checkout service — thin wrapper over the checkout API.
 *
 * Everything goes through the shared `api` client (baseURL already ends
 * in /api, and its request interceptor attaches the Bearer token). The
 * previous raw-fetch implementation built `${VITE_API_BASE_URL}/api/cart`
 * — a double /api when the env var already ended in /api — and sent no
 * Authorization header, so server cart sync was silently dead.
 */

import { api } from '../../../lib/api';
import { hasAuthToken } from '../../auth/services/authTokenStorage';
import { normalizeVerifyResponse, verifyResponseFromError } from '../utils/checkoutFlow';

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

/** Minimal item shape the backend validates (extra cart fields are display-only). */
export const toVerifyItems = (cart) =>
  (Array.isArray(cart) ? cart : []).map((item) => ({
    ticket_tier_id: item.ticket_tier_id ?? item.ticketTierId,
    quantity: Number(item.quantity) || 1,
    ...(item.event_id ?? item.eventId
      ? { event_id: item.event_id ?? item.eventId }
      : {}),
  }));

export const checkoutService = {
  /** Create a payment intent via the authenticated api client (baseURL ends in /api). */
  async createPaymentIntent(options) {
    const res = await api.post('/checkout/create-payment-intent', buildCreatePaymentIntentPayload(options));
    return res.data;
  },

  /**
   * POST /cart/verify — server prices/availability/total/currency.
   * Guest-safe: a guest verifying a cart must never trigger the
   * session-expired flow, so unauthenticated calls opt out explicitly
   * (the api interceptor also ignores guest 401s). A 422 carries the
   * same verify body with valid:false — return it instead of throwing
   * so the UI can show per-item reasons. Other errors throw.
   */
  async verifyCart(cart) {
    try {
      const res = await api.post(
        '/cart/verify',
        { items: toVerifyItems(cart) },
        { skipSessionExpired: !hasAuthToken() },
      );
      return normalizeVerifyResponse(res.data);
    } catch (err) {
      const verify = verifyResponseFromError(err);
      if (verify) return verify;
      throw err;
    }
  },

  /** Fetch the current user's persisted cart from the server. */
  async getCart() {
    const res = await api.get('/cart');
    return res.data;
  },

  /** Persist the cart to the server (authenticated users only). */
  async saveCart(cart) {
    const res = await api.put('/cart', { cart });
    return res.data;
  },

  /** GET /orders/:id — confirmation + pending-status polling. */
  async getOrder(orderId) {
    const res = await api.get(`/orders/${encodeURIComponent(orderId)}`);
    return res.data;
  },
};

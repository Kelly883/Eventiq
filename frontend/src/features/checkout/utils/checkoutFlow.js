/**
 * Shared, defensive normalisation for the cart -> checkout -> confirmation
 * -> my-tickets flow.
 *
 * The backend contract is being hardened in parallel (guest-safe cart
 * verify, order items/server total/currency, resumable per-user
 * idempotency, confirmation items/tickets + status polling, my-tickets
 * QR/fields/refund eligibility). Everything here therefore accepts BOTH
 * the shape the current backend returns and the described richer shape,
 * in either a bare body or a `{ data: ... }` envelope, snake_case or
 * camelCase. Assumptions are noted at each function.
 */

import { formatUserDate } from '../../../lib/userPreferences';

export const IDEMPOTENCY_STORAGE_KEY = 'eventiq-checkout-idempotency';
export const CART_STORAGE_KEY = 'cart';

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export const cartItemEventId = (item) => item?.event_id ?? item?.eventId ?? null;
export const cartItemTierId = (item) => item?.ticket_tier_id ?? item?.ticketTierId ?? null;
export const cartItemQuantity = (item) => num(item?.quantity) || 1;
export const cartItemUnitPrice = (item) =>
  num(item?.unitPrice ?? item?.unit_price ?? item?.price);
export const cartItemTitle = (item) =>
  item?.eventTitle || item?.event_title || item?.eventName || item?.event_name ||
  item?.title || item?.name || 'Event';
export const cartItemTierName = (item) =>
  item?.tierName || item?.tier_name || item?.ticket_tier || item?.ticketTierName || null;

/** Group cart lines by event, preserving first-seen order. */
export function groupCartByEvent(cart) {
  const groups = [];
  const byKey = new Map();
  for (const item of Array.isArray(cart) ? cart : []) {
    const eventId = cartItemEventId(item);
    const key = eventId == null ? '__unknown__' : String(eventId);
    if (!byKey.has(key)) {
      const group = { eventId, title: cartItemTitle(item), items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    byKey.get(key).items.push(item);
  }
  return groups;
}

/**
 * An order is for ONE event (backend: orders.event_id is a single FK and
 * create-payment-intent takes one event_id). Returns the single event id,
 * or null when the cart is empty, mixes events, or an item has no event.
 * Callers must block with a clear message instead of guessing cart[0].
 */
export function singleCartEventId(cart) {
  const groups = groupCartByEvent(cart);
  if (groups.length !== 1) return null;
  return groups[0].eventId;
}

export const isMixedEventCart = (cart) => groupCartByEvent(cart).length > 1;

const unwrap = (body) =>
  body && typeof body === 'object' && 'data' in body && body.data != null &&
  typeof body.data === 'object' && !Array.isArray(body.data)
    ? body.data
    : body;

/**
 * Normalise POST /cart/verify. Current backend:
 *   { valid, items: [{ticket_tier_id, valid, quantity, unit_price,
 *     line_total, reason?}], total }   (422 when !valid, same body)
 * Described contract may add currency + per-item event_id/tier_name and
 * wrap in { data }. Returns null when the body carries no usable verify
 * payload (caller then treats verification as unavailable, not as valid).
 */
export function normalizeVerifyResponse(body) {
  const root = unwrap(body);
  if (!root || typeof root !== 'object' || !Array.isArray(root.items)) return null;
  const items = root.items.map((item) => ({
    ticketTierId: item.ticket_tier_id ?? item.ticketTierId ?? null,
    eventId: item.event_id ?? item.eventId ?? null,
    tierName: item.tier_name ?? item.tierName ?? item.ticket_tier ?? null,
    eventTitle: item.event_title ?? item.eventTitle ?? item.event_name ?? null,
    quantity: num(item.quantity) || 1,
    unitPrice: num(item.unit_price ?? item.unitPrice ?? item.price),
    lineTotal: num(item.line_total ?? item.lineTotal),
    currency: item.currency ?? root.currency ?? null,
    valid: item.valid !== false,
    reason: item.reason || item.message || null,
  }));
  const computedTotal = items.reduce(
    (sum, i) => sum + (i.lineTotal ?? (i.unitPrice != null ? i.unitPrice * i.quantity : 0)),
    0,
  );
  return {
    valid: root.valid !== false && items.every((i) => i.valid),
    items,
    total: num(root.total ?? root.total_amount ?? root.amount) ?? computedTotal,
    currency: root.currency ?? items.find((i) => i.currency)?.currency ?? null,
  };
}

/** Extract a verify payload from an axios error (422 carries the body). */
export function verifyResponseFromError(err) {
  return normalizeVerifyResponse(err?.response?.data);
}

/**
 * Compare what the buyer saw in the cart with the server's prices.
 * A change in unit price OR currency must be surfaced and explicitly
 * confirmed before charging — the server total is what will be charged.
 */
export function detectPriceChanges(cart, verify) {
  if (!verify) return [];
  const changes = [];
  for (const serverItem of verify.items) {
    const cartItem = (cart || []).find(
      (i) => String(cartItemTierId(i)) === String(serverItem.ticketTierId),
    );
    if (!cartItem || serverItem.unitPrice == null) continue;
    const cartPrice = cartItemUnitPrice(cartItem);
    const cartCurrency = cartItem.currency || null;
    const priceChanged = cartPrice != null && Math.abs(cartPrice - serverItem.unitPrice) > 0.005;
    const currencyChanged = Boolean(
      cartCurrency && verify.currency && String(cartCurrency).toUpperCase() !== String(verify.currency).toUpperCase(),
    );
    if (priceChanged || currencyChanged) {
      changes.push({
        ticketTierId: serverItem.ticketTierId,
        tierName: serverItem.tierName || cartItemTierName(cartItem),
        eventTitle: serverItem.eventTitle || cartItemTitle(cartItem),
        cartPrice,
        cartCurrency,
        serverPrice: serverItem.unitPrice,
        serverCurrency: verify.currency,
      });
    }
  }
  return changes;
}

/** Stable fingerprint of the purchasable cart (items + event only). */
export function cartFingerprint(cart) {
  const lines = (Array.isArray(cart) ? cart : [])
    .map((i) => `${cartItemEventId(i) ?? '?'}:${cartItemTierId(i) ?? '?'}x${cartItemQuantity(i)}`)
    .sort();
  return lines.join('|');
}

const newKey = () =>
  globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `checkout-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * Stable idempotency key per checkout attempt, persisted in
 * sessionStorage so a retry, double-click, or page reload mid-checkout
 * reuses it (backend resumable idempotency returns/resumes the same
 * order instead of creating a second charge). The key is regenerated
 * only when the cart itself changes (new fingerprint), after success
 * (clearIdempotencyKey), or after a confirmed terminal failure
 * (rotateIdempotencyKey). Switching payment method/gateway keeps the key:
 * it is the same checkout attempt.
 */
export function getOrCreateIdempotencyKey(cart, storage) {
  const store = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
  const fingerprint = cartFingerprint(cart);
  try {
    const raw = store?.getItem(IDEMPOTENCY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.key && parsed?.fingerprint === fingerprint) return parsed.key;
    }
  } catch {
    // Corrupt/unavailable storage: fall through and mint a fresh key.
  }
  const key = newKey();
  try {
    store?.setItem(IDEMPOTENCY_STORAGE_KEY, JSON.stringify({ key, fingerprint }));
  } catch {
    // Storage unavailable (private mode): key still stable for this call
    // chain via the caller's ref; a reload would mint a new one.
  }
  return key;
}

/**
 * Rotate the key after a CONFIRMED terminal failure (declined
 * charge, failed/expired/abandoned order): the next attempt is a
 * new purchase attempt and must not replay the dead order. Never
 * call this on an unknown outcome (network/5xx/timeout) — there the
 * same key is the only protection against a double charge. (The
 * backend also supersedes terminal orders under the same key, so
 * this is belt-and-braces, not the sole defense.)
 */
export function rotateIdempotencyKey(cart, storage) {
  clearIdempotencyKey(storage);
  return getOrCreateIdempotencyKey(cart, storage);
}

export function clearIdempotencyKey(storage) {
  const store = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
  try {
    store?.removeItem(IDEMPOTENCY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export const PENDING_CHECKOUT_STORAGE_KEY = 'eventiq-pending-checkout';

/**
 * Finding #84 (2026-12-30): a successful-order link must not clear an
 * unrelated current cart. When checkout creates an order, record a
 * one-time pending-checkout marker (order id + cart fingerprint) in
 * sessionStorage. The callback/confirmation pages may clear the cart
 * only by claiming that marker for the same order while the cart
 * still matches the fingerprint; merely opening someone else's (or
 * an old) success link has no marker and clears nothing. The marker
 * is consumed on claim either way, so it cannot be replayed after
 * the buyer builds a new cart.
 */
export function recordPendingCheckout(orderId, cart, storage) {
  if (orderId == null || orderId === '') return;
  const store = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
  try {
    store?.setItem(PENDING_CHECKOUT_STORAGE_KEY, JSON.stringify({
      orderId: String(orderId),
      fingerprint: cartFingerprint(cart),
      at: Date.now(),
    }));
  } catch {
    // Storage unavailable: callback/confirmation simply will not
    // auto-clear; the buyer can clear the cart manually.
  }
}

export function claimCartClearForOrder(orderId, cart, storage) {
  if (orderId == null || orderId === '') return false;
  const store = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
  let marker = null;
  try {
    const raw = store?.getItem(PENDING_CHECKOUT_STORAGE_KEY);
    marker = raw ? JSON.parse(raw) : null;
  } catch {
    marker = null;
  }
  if (!marker || String(marker.orderId) !== String(orderId)) return false;
  try {
    store?.removeItem(PENDING_CHECKOUT_STORAGE_KEY);
  } catch {
    // ignore
  }
  return marker.fingerprint === cartFingerprint(cart);
}

const SUCCESS_STATUSES = ['completed', 'complete', 'paid', 'success', 'succeeded', 'confirmed'];
const FAILED_STATUSES = ['failed', 'failure', 'cancelled', 'canceled', 'expired', 'void', 'declined'];

/** Map any order/payment status string to success | failed | pending. */
export function normalizeOrderStatus(status) {
  const s = String(status || '').toLowerCase();
  if (SUCCESS_STATUSES.includes(s)) return 'success';
  if (FAILED_STATUSES.includes(s)) return 'failed';
  return 'pending';
}

export const isTerminalOrderStatus = (status) => normalizeOrderStatus(status) !== 'pending';

/**
 * Normalise GET /orders/:id. Current backend (OrderResource, {data}):
 *   { id, status, total_amount, currency, payment_gateway,
 *     event: {id, title}, items: [{ticket_tier, quantity, unit_price}],
 *     ticket_count, created_at }
 * Described contract adds tickets: [...] (and possibly items with
 * tier_name/line_total/event fields). Returns null for a body with no
 * order id — a fake/empty order must render an error, never a success.
 */
export function normalizeOrder(body) {
  const root = unwrap(body);
  if (!root || typeof root !== 'object') return null;
  const id = root.id ?? root.order_id ?? root.orderId ?? null;
  if (id == null || id === '') return null;
  const rawItems = root.items ?? root.order_items ?? root.orderItems ?? [];
  const items = (Array.isArray(rawItems) ? rawItems : []).map((item, idx) => ({
    id: item.id ?? `${id}-item-${idx}`,
    tierName:
      item.tier_name ?? item.tierName ?? item.ticket_tier ?? item.ticketTier?.name ??
      item.name ?? null,
    eventTitle: item.event_title ?? item.eventTitle ?? item.event?.title ?? root.event?.title ?? null,
    quantity: num(item.quantity) || 1,
    unitPrice: num(item.unit_price ?? item.unitPrice ?? item.price),
    lineTotal: num(item.line_total ?? item.lineTotal),
  }));
  const rawTickets = root.tickets ?? [];
  const tickets = (Array.isArray(rawTickets) ? rawTickets : []).map((t) => normalizeTicket(t));
  return {
    id,
    status: root.status ?? null,
    normalizedStatus: normalizeOrderStatus(root.status),
    total: num(root.total_amount ?? root.total ?? root.amount),
    currency: root.currency ?? null,
    paymentGateway: root.payment_gateway ?? root.paymentGateway ?? root.payment_method ?? null,
    eventTitle: root.event?.title ?? root.event_title ?? null,
    eventDate:
      root.event?.start_datetime ?? root.event?.startDatetime ?? root.event?.start ??
      root.event?.date ?? root.event_date ?? root.eventDate ??
      tickets[0]?.eventStart ?? null,
    eventVenue:
      root.event?.venue_name ?? root.event?.venue ?? root.event_venue ??
      root.venue_name ?? tickets[0]?.eventVenue ?? null,
    eventTimezone:
      root.event?.timezone ?? root.event_timezone ?? root.eventTimezone ??
      tickets[0]?.eventTimezone ?? null,
    // Server price breakdown (subtotal/tax/discount). The confirmation
    // must render THESE lines — never a residual "service fee" derived
    // from total minus item sum, which fabricated a fee the backend
    // does not charge (tax/discount are 0, subtotal == total).
    priceBreakdown: (() => {
      const b = root.price_breakdown ?? root.priceBreakdown ?? null;
      if (!b || typeof b !== 'object') return null;
      return {
        subtotal: num(b.subtotal),
        tax: num(b.tax ?? b.tax_amount) ?? 0,
        discount: num(b.discount ?? b.discount_amount) ?? 0,
      };
    })(),
    items,
    tickets,
    ticketCount: num(root.ticket_count ?? root.ticketCount) ?? (tickets.length || null),
    createdAt: root.created_at ?? root.createdAt ?? null,
    requiresAdditionalVerification:
      root.requires_additional_verification === true ||
      root.requiresAdditionalVerification === true,
    // PRD 270: true only when backend capture actually saved a
    // method for this order (not merely consent).
    paymentMethodSaved:
      root.payment_method_saved === true || root.paymentMethodSaved === true,
    savedPaymentMethodId:
      root.saved_payment_method_id ?? root.savedPaymentMethodId ?? null,
  };
}

/**
 * Normalise a ticket from GET /tickets, GET /tickets/:id,
 * GET /my-tickets, or an order's tickets array.
 *
 * QR: qr_code_data is the ONLY canonical QR payload — render it
 * verbatim, exactly what check-in matches on. qr_verify_url is
 * removed/unreliable (it was identical across tickets and pointed at
 * a nonexistent route), so no verify-URL field is ever preferred, and
 * no QR is ever fabricated from the raw ticket id or code.
 *
 * Fraud hold: fraud_held === true means the ticket is held for review.
 * qrValue is forced to null for held tickets so no surface can render
 * a usable QR by forgetting the check; surfaces show the Held state.
 *
 * Refund: refund_eligible is exact and authoritative — the refund
 * action is offered only when it is literally true. No client-side
 * derivation (it disagreed with the backend). refund_request_id /
 * refund_status identify an existing request. Transfer is
 * intentionally absent — no backend endpoint.
 */
export function normalizeTicket(raw) {
  const t = unwrap(raw) || {};
  const event = t.event && typeof t.event === 'object' ? t.event : {};
  const eventStart =
    t.event_start ?? t.eventStart ?? t.eventDate ?? t.event_date ??
    event.start_datetime ?? event.startDatetime ?? event.start ?? null;
  const eventEnd = t.event_end ?? event.end_datetime ?? event.endDatetime ?? eventStart;
  const status = String(t.status || '').toLowerCase() || null;
  const checkedIn = Boolean(t.checked_in ?? t.checkedIn);
  const refundStatus = t.refund_status ?? t.refundStatus ?? null;
  const refundRequestId = t.refund_request_id ?? t.refundRequestId ?? null;
  const fraudHeld = t.fraud_held === true || t.fraudHeld === true;
  // Exact backend eligibility only — never derived client-side.
  const refundEligible = t.refund_eligible === true || t.refundEligible === true;

  return {
    id: t.id ?? null,
    code: t.code ?? t.ticket_id ?? t.ticketId ?? null,
    status,
    eventTitle: t.event_name ?? t.eventName ?? event.title ?? event.name ?? null,
    eventStart,
    eventVenue: t.event_venue ?? t.venue_name ?? t.venue ?? event.venue_name ?? event.venue ?? null,
    eventImage: t.event_image ?? t.eventImage ?? event.banner_image_url ?? event.image ?? null,
    tierName: t.tier_name ?? t.tierName ?? t.type ?? t.tier ?? t.ticket_tier ?? null,
    attendeeName: t.attendee_name ?? t.attendeeName ?? t.holderName ?? t.holder_name ?? null,
    attendeeEmail: t.attendee_email ?? t.attendeeEmail ?? null,
    // Canonical payload only; held tickets expose no usable QR.
    qrValue: fraudHeld ? null : (t.qr_code_data ?? null),
    fraudHeld,
    eventEnd,
    checkedIn,
    checkedInAt: t.checked_in_at ?? t.checkedInAt ?? null,
    createdAt: t.created_at ?? t.createdAt ?? null,
    refundEligible,
    refundStatus,
    refundRequestId,
    orderId: t.order_id ?? t.orderId ?? null,
    eventId: t.event_id ?? t.eventId ?? event.id ?? null,
    deliveryStatus: t.delivery_status ?? t.deliveryStatus ?? null,
    eventTimezone: t.event_timezone ?? t.eventTimezone ?? event.timezone ?? t.timezone ?? null,
    tierPrice: t.tier_price ?? t.tierPrice ?? null,
    tierCurrency: t.tier_currency ?? t.tierCurrency ?? null,
  };
}

/** Format money with the SERVER currency; never invent a different one. */
export function formatMoney(amount, currency) {
  const value = num(amount) ?? 0;
  if (!currency) return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: String(currency).toUpperCase(),
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${String(currency).toUpperCase()} ${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
}

/**
 * One event date/time string for cart, checkout confirmation, ticket
 * detail and ticket status — the same formatter (and, when the API
 * sends the event timezone, the same event-zone wall time) the
 * dashboard and my-tickets lists use, so an event never shows two
 * different times across attendee pages. Returns null for
 * missing/unparseable values; callers keep their TBA fallback.
 */
export function formatEventDate(value, timeZone) {
  if (!value) return null;
  const formatted = formatUserDate(value, { withTime: true, timeZone: timeZone ?? null });
  return formatted === '—' ? null : formatted;
}

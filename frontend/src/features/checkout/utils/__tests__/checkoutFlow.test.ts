import { describe, it, expect, beforeEach } from 'vitest';
// @ts-ignore -- JS util module
import { groupCartByEvent, singleCartEventId, normalizeVerifyResponse, verifyResponseFromError, detectPriceChanges, getOrCreateIdempotencyKey, clearIdempotencyKey, rotateIdempotencyKey, normalizeOrder, normalizeTicket } from '../checkoutFlow';

const cart = [
  { id: 'a', event_id: 7, ticket_tier_id: 3, quantity: 2, unitPrice: 5000, currency: 'NGN', eventTitle: 'Lagos Live', tierName: 'GA' },
  { id: 'b', event_id: 7, ticket_tier_id: 4, quantity: 1, unitPrice: 10000, currency: 'NGN', eventTitle: 'Lagos Live', tierName: 'VIP' },
];

describe('multi-event cart grouping', () => {
  it('groups by event and refuses a single event id for mixed carts', () => {
    const mixed = [...cart, { id: 'c', event_id: 9, ticket_tier_id: 5, quantity: 1, unitPrice: 100, eventTitle: 'Other' }];
    expect(groupCartByEvent(mixed)).toHaveLength(2);
    expect(singleCartEventId(mixed)).toBeNull();
    expect(singleCartEventId(cart)).toBe(7);
    expect(singleCartEventId([])).toBeNull();
    expect(singleCartEventId([{ ticket_tier_id: 1, quantity: 1 }])).toBeNull();
  });
});

describe('verify normalisation + price changes', () => {
  it('accepts the current backend shape and the enveloped richer shape', () => {
    const current = normalizeVerifyResponse({
      valid: true,
      items: [{ ticket_tier_id: 3, valid: true, quantity: 2, unit_price: 5000, line_total: 10000 }],
      total: 10000,
    });
    expect(current.total).toBe(10000);
    expect(current.currency).toBeNull();

    const richer = normalizeVerifyResponse({
      data: {
        valid: true, currency: 'NGN', total: 21000,
        items: [
          { ticket_tier_id: 3, event_id: 7, tier_name: 'GA', quantity: 2, unit_price: 5500, line_total: 11000 },
          { ticket_tier_id: 4, event_id: 7, tier_name: 'VIP', quantity: 1, unit_price: 10000, line_total: 10000 },
        ],
      },
    });
    expect(richer.currency).toBe('NGN');
    const changes = detectPriceChanges(cart, richer);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ ticketTierId: 3, cartPrice: 5000, serverPrice: 5500 });
  });

  it('flags currency changes and extracts the 422 verify body', () => {
    const verify = verifyResponseFromError({
      response: {
        status: 422,
        data: {
          valid: false, currency: 'USD', total: 0,
          items: [{ ticket_tier_id: 3, valid: false, reason: 'Sold out', quantity: 2, unit_price: 5000 }],
        },
      },
    });
    expect(verify.valid).toBe(false);
    expect(verify.items[0].reason).toBe('Sold out');
    expect(detectPriceChanges(cart, verify)).toHaveLength(1); // NGN -> USD
    expect(normalizeVerifyResponse({ data: { valid: true } })).toBeNull();
  });
});

describe('idempotency key persistence', () => {
  beforeEach(() => sessionStorage.clear());

  it('is stable across retries for the same cart, new after cart change or clear', () => {
    const first = getOrCreateIdempotencyKey(cart);
    expect(getOrCreateIdempotencyKey(cart)).toBe(first);
    expect(getOrCreateIdempotencyKey([...cart].reverse())).toBe(first);
    const changed = getOrCreateIdempotencyKey([{ ...cart[0], quantity: 3 }]);
    expect(changed).not.toBe(first);
    clearIdempotencyKey();
    expect(getOrCreateIdempotencyKey([{ ...cart[0], quantity: 3 }])).not.toBe(changed);
  });

  it('rotates to a fresh key for the same cart after a confirmed terminal failure', () => {
    const first = getOrCreateIdempotencyKey(cart);
    const rotated = rotateIdempotencyKey(cart);
    expect(rotated).not.toBe(first);
    // The rotated key is then stable for the new attempt's retries.
    expect(getOrCreateIdempotencyKey(cart)).toBe(rotated);
  });
});

describe('order normalisation', () => {
  it('reads items/tickets/total/currency from current and richer shapes', () => {
    const order = normalizeOrder({
      data: {
        id: 'ord-1', status: 'completed', total_amount: '21000', currency: 'NGN',
        event: { id: 7, title: 'Lagos Live' },
        items: [{ ticket_tier: 'GA', quantity: 2, unit_price: 5500 }],
        ticket_count: 2,
        tickets: [{ id: 't1', ticket_id: 'TKT-1', status: 'active', qr_code_data: 'payload' }],
      },
    });
    expect(order.normalizedStatus).toBe('success');
    expect(order.total).toBe(21000);
    expect(order.items[0]).toMatchObject({ tierName: 'GA', quantity: 2, unitPrice: 5500 });
    expect(order.tickets[0].qrValue).toBe('payload');
    expect(normalizeOrder({ data: { status: 'pending' } })).toBeNull();
    expect(normalizeOrder(null)).toBeNull();
    expect(normalizeOrder({ id: 'x', status: 'pending' }).normalizedStatus).toBe('pending');
    expect(normalizeOrder({ id: 'x', status: 'failed' }).normalizedStatus).toBe('failed');
    expect(normalizeOrder({ data: { id: 1, status: 'completed', payment_gateway: 'flutterwave' } }).paymentGateway).toBe('flutterwave');
  });
});

describe('ticket normalisation (QR + refund eligibility)', () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  const past = new Date(Date.now() - 86400000).toISOString();

  it('QR is qr_code_data only — verify URLs are ignored, never the raw id/code', () => {
    expect(normalizeTicket({ id: 't1', qr_verify_url: 'https://x/verify/abc', qr_code_data: 'raw' }).qrValue)
      .toBe('raw');
    expect(normalizeTicket({ id: 't1', qr_verify_url: 'https://x/verify/abc' }).qrValue).toBeNull();
    expect(normalizeTicket({ id: 't1', code: 'TKT-9', qr_code: 'legacy' }).qrValue).toBeNull();
    expect(normalizeTicket({ id: 't1', qr_code_data: 'raw-payload' }).qrValue).toBe('raw-payload');
    expect(normalizeTicket({ id: 't1' }).qrValue).toBeNull();
  });

  it('fraud-held tickets expose no usable QR', () => {
    const held = normalizeTicket({ id: 't1', status: 'active', qr_code_data: 'payload', fraud_held: true });
    expect(held.fraudHeld).toBe(true);
    expect(held.qrValue).toBeNull();
    expect(normalizeTicket({ id: 't1', qr_code_data: 'payload', fraud_held: false }).qrValue).toBe('payload');
    expect(normalizeTicket({ id: 't1', qr_code_data: 'payload' }).fraudHeld).toBe(false);
  });

  it('refund eligibility is exact refund_eligible only, never derived', () => {
    expect(normalizeTicket({ id: 't', status: 'active', refund_eligible: true, event_start: future }).refundEligible).toBe(true);
    expect(normalizeTicket({ id: 't', status: 'active', refund_eligible: false, event_start: future }).refundEligible).toBe(false);
    // Absent flag: no refund action, however usable the ticket looks.
    expect(normalizeTicket({ id: 't', status: 'active', event_start: future }).refundEligible).toBe(false);
    expect(normalizeTicket({ id: 't', status: 'active', event_start: past }).refundEligible).toBe(false);
    expect(normalizeTicket({ id: 't', status: 'active', can_refund: true, event_start: future }).refundEligible).toBe(false);
  });

  it('carries refund request id/status through', () => {
    const t = normalizeTicket({ id: 't', refund_request_id: 42, refund_status: 'pending', refund_eligible: false });
    expect(t.refundRequestId).toBe(42);
    expect(t.refundStatus).toBe('pending');
  });

  it('reads real fields from list and detail shapes', () => {
    const t = normalizeTicket({
      id: 't1', ticket_id: 'TKT-9', status: 'active', tier_name: 'VIP',
      event_name: 'Lagos Live', event_start: future, event_venue: 'Eko Hall',
      attendee_name: 'Amina', qr_code_data: 'payload',
    });
    expect(t).toMatchObject({
      code: 'TKT-9', tierName: 'VIP', eventTitle: 'Lagos Live',
      eventVenue: 'Eko Hall', attendeeName: 'Amina',
    });
  });

  it('normalizeOrder exposes event date/venue for confirmation', () => {
    const order = normalizeOrder({
      data: {
        id: 9, status: 'completed', total_amount: 5000, currency: 'NGN',
        created_at: '2026-12-26T10:00:00Z',
        event: { title: 'Lagos Live', start_datetime: '2026-12-30T19:00:00Z', venue_name: 'Eko Hall' },
        items: [],
      },
    });
    expect(order).toMatchObject({
      eventTitle: 'Lagos Live',
      eventDate: '2026-12-30T19:00:00Z',
      eventVenue: 'Eko Hall',
      createdAt: '2026-12-26T10:00:00Z',
    });
  });
});

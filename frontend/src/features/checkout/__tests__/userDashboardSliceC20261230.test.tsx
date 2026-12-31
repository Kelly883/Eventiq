import React from 'react';
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { formatUserDate, parseEventInstant } from '../../../lib/userPreferences';
import {
  formatEventDate,
  normalizeOrder,
  normalizeTicket,
} from '../utils/checkoutFlow';
import OrderConfirmation from '../components/OrderConfirmation';

/**
 * Slice C: money/ticket totals + ticket time mismatch.
 * One Lagos event, 18:00 Africa/Lagos == 17:00Z. Every attendee
 * surface must show the event-zone wall time (6:00 PM GMT+1), not the
 * viewer's-zone conversion, and confirmation must not invent a
 * service fee from the total-minus-items residual.
 */
const LAGOS_START = '2027-01-16T17:00:00+00:00';

describe('event timezone formatting', () => {
  beforeEach(() => localStorage.clear());

  it('renders the event-zone wall time with its zone label', () => {
    const label = formatUserDate(LAGOS_START, { withTime: true, timeZone: 'Africa/Lagos' });
    expect(label).toContain('Jan 16, 2027');
    expect(label).toContain('6:00 PM');
    expect(label).toContain('GMT+1');
  });

  it('formatEventDate matches the dashboard formatter for the same event', () => {
    expect(formatEventDate(LAGOS_START, 'Africa/Lagos')).toBe(
      formatUserDate(LAGOS_START, { withTime: true, timeZone: 'Africa/Lagos' }),
    );
  });

  it('naive legacy datetimes are wall time in the event zone, not the viewer zone', () => {
    const instant = parseEventInstant('2027-01-16T18:00:00', 'Africa/Lagos');
    expect(instant?.toISOString()).toBe('2027-01-16T17:00:00.000Z');
    expect(formatEventDate('2027-01-16T18:00:00', 'Africa/Lagos')).toContain('6:00 PM');
  });

  it('unknown timezone falls back instead of blanking, invalid date is null', () => {
    expect(formatEventDate(LAGOS_START, 'Not/AZone')).toContain('2027');
    expect(formatEventDate('not a date', 'Africa/Lagos')).toBeNull();
    expect(formatEventDate(null, 'Africa/Lagos')).toBeNull();
  });

  it('saved date pattern fields also come from the event zone', () => {
    localStorage.setItem('eventiq-date-format', 'YYYY-MM-DD');
    // 23:30Z is already Jan 17 in Lagos.
    expect(formatUserDate('2027-01-16T23:30:00Z', { timeZone: 'Africa/Lagos' })).toBe('2027-01-17');
  });
});

describe('timezone + breakdown plumbing in normalizers', () => {
  it('normalizeTicket carries eventTimezone from every payload shape', () => {
    expect(normalizeTicket({ id: 1, event_timezone: 'Africa/Lagos' }).eventTimezone).toBe('Africa/Lagos');
    expect(normalizeTicket({ id: 1, event: { timezone: 'Africa/Lagos' } }).eventTimezone).toBe('Africa/Lagos');
    expect(normalizeTicket({ id: 1 }).eventTimezone).toBeNull();
  });

  it('normalizeOrder carries eventTimezone and the server price breakdown', () => {
    const order = normalizeOrder({
      data: {
        id: 9, status: 'completed', total_amount: 30000, currency: 'NGN',
        event: { title: 'Lagos Live', start_datetime: LAGOS_START, timezone: 'Africa/Lagos' },
        price_breakdown: { subtotal: 30000, tax: 0, discount: 0, total: 30000 },
        items: [{ ticket_tier: 'GA', quantity: 2, unit_price: 15000, line_total: 30000 }],
      },
    });
    expect(order.eventTimezone).toBe('Africa/Lagos');
    expect(order.priceBreakdown).toEqual({ subtotal: 30000, tax: 0, discount: 0 });
  });
});

describe('order confirmation totals', () => {
  it('never invents a service fee when item prices are missing', () => {
    render(
      <OrderConfirmation
        orderId="ord-1" total={30000} currency="NGN" status="success"
        eventTitle="Lagos Live" eventDate={LAGOS_START} eventTimezone="Africa/Lagos"
        items={[{ id: 1, tierName: 'GA', quantity: 2, unitPrice: null, lineTotal: null }]}
        onContinueShopping={() => {}} onViewTickets={() => {}}
      />,
    );
    expect(screen.queryByText(/Service fee/)).not.toBeInTheDocument();
    expect(screen.getByText(/6:00 PM/)).toBeInTheDocument();
  });

  it('renders server tax/discount lines from the breakdown, lines sum to total', () => {
    render(
      <OrderConfirmation
        orderId="ord-2" total={28500} currency="NGN" status="success"
        priceBreakdown={{ subtotal: 30000, tax: 0, discount: 1500 }}
        items={[{ id: 1, tierName: 'GA', quantity: 2, unitPrice: 15000, lineTotal: 30000 }]}
        onContinueShopping={() => {}} onViewTickets={() => {}}
      />,
    );
    expect(screen.getByText('Discount')).toBeInTheDocument();
    expect(screen.queryByText(/Service fee/)).not.toBeInTheDocument();
  });
});

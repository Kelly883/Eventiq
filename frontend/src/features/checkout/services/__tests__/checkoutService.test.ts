import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { post: vi.fn(), get: vi.fn(), put: vi.fn() },
}));
vi.mock('../../../auth/services/authTokenStorage', () => ({
  hasAuthToken: vi.fn(() => false),
}));

import { api } from '../../../../lib/api';
// @ts-ignore -- JS service module
import { buildCreatePaymentIntentPayload, checkoutService } from '../checkoutService';

const mockedApi = api as unknown as {
  post: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
};
const items = [{ ticket_tier_id: 3, quantity: 2 }];

describe('buildCreatePaymentIntentPayload', () => {
  it('sends payment_method_id with the saved method gateway', () => {
    expect(buildCreatePaymentIntentPayload({
      eventId: 7, items, gateway: 'paystack',
      paymentMethod: { id: 'm-1', gateway: 'flutterwave' },
      savePaymentMethod: true, idempotencyKey: 'k-1',
    })).toEqual({
      event_id: 7, items, payment_method_id: 'm-1',
      gateway: 'flutterwave', idempotency_key: 'k-1',
    });
  });

  it('sends chosen gateway and explicit save consent for a new payment', () => {
    expect(buildCreatePaymentIntentPayload({
      eventId: 7, items, gateway: 'flutterwave', savePaymentMethod: true,
    })).toEqual({ event_id: 7, items, gateway: 'flutterwave', save_payment_method: true });

    expect(buildCreatePaymentIntentPayload({ eventId: 7, items, gateway: 'paystack' }))
      .toEqual({ event_id: 7, items, gateway: 'paystack', save_payment_method: false });
  });
});

describe('checkoutService.createPaymentIntent', () => {
  beforeEach(() => vi.clearAllMocks());

  it('posts to the real checkout endpoint without a double /api prefix', async () => {
    mockedApi.post.mockResolvedValue({ data: { order_id: 'o-1', charge_status: 'success' } });
    await expect(checkoutService.createPaymentIntent({
      eventId: 7, items, paymentMethod: { id: 'm-1', gateway: 'paystack' },
    })).resolves.toEqual({ order_id: 'o-1', charge_status: 'success' });
    expect(mockedApi.post).toHaveBeenCalledWith('/checkout/create-payment-intent', {
      event_id: 7, items, payment_method_id: 'm-1', gateway: 'paystack',
    });
  });
});

describe('server cart sync + guest verify', () => {
  beforeEach(() => vi.clearAllMocks());

  it('getCart/saveCart use the authenticated api client with a single /api prefix', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: [] } });
    mockedApi.put.mockResolvedValue({ data: { data: items } });
    await checkoutService.getCart();
    await checkoutService.saveCart(items);
    expect(mockedApi.get).toHaveBeenCalledWith('/cart');
    expect(mockedApi.put).toHaveBeenCalledWith('/cart', { cart: items });
  });

  it('guest verify opts out of session-expired and normalises the response', async () => {
    mockedApi.post.mockResolvedValue({
      data: {
        valid: true, currency: 'NGN', total: 10000,
        items: [{ ticket_tier_id: 3, quantity: 2, unit_price: 5000, line_total: 10000, valid: true }],
      },
    });
    const result = await checkoutService.verifyCart([
      { event_id: 7, ticket_tier_id: 3, quantity: 2, unitPrice: 5000 },
    ]);
    expect(mockedApi.post).toHaveBeenCalledWith(
      '/cart/verify',
      { items: [{ ticket_tier_id: 3, quantity: 2, event_id: 7 }] },
      { skipSessionExpired: true },
    );
    expect(result).toMatchObject({ valid: true, total: 10000, currency: 'NGN' });
  });

  it('422 verify body is returned, not thrown', async () => {
    mockedApi.post.mockRejectedValue({
      response: { status: 422, data: { valid: false, total: 0, items: [{ ticket_tier_id: 3, valid: false, reason: 'Sold out' }] } },
    });
    const result = await checkoutService.verifyCart(items);
    expect(result.valid).toBe(false);
    expect(result.items[0].reason).toBe('Sold out');
  });
});

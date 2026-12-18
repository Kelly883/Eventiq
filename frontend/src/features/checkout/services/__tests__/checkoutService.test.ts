import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { post: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-ignore -- JS service module
import { buildCreatePaymentIntentPayload, checkoutService } from '../checkoutService';

const mockedApi = api as unknown as { post: ReturnType<typeof vi.fn> };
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

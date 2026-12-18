import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

import { api } from '../../../../lib/api';
import {
  chargeableMethods, chargeResponseFromError, isChargeableMethod,
  listPaymentMethods, submitChargeAction,
} from '../savedMethodCharge';
import type { PaymentMethod } from '../../types/payment';

const mockedApi = api as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;

const method = (overrides: Partial<PaymentMethod>): PaymentMethod => ({
  id: 'm-1', gateway: 'paystack', gatewayPaymentMethodId: 'AUTH_x', type: 'card',
  status: 'active', reusable: true, chargeable: true, brand: 'visa', lastFour: '4242',
  expiryMonth: 12, expiryYear: 2030, bankName: null, accountName: null,
  accountNumberLast4: null, displayLabel: 'Visa •••• 4242', isDefault: false,
  isExpired: false, lastUsedAt: null, createdAt: '2026-01-01', updatedAt: '2026-01-01',
  ...overrides,
});

describe('savedMethodCharge', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists payment methods from the user endpoint', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: [method({})] } });
    await expect(listPaymentMethods()).resolves.toHaveLength(1);
    expect(mockedApi.get).toHaveBeenCalledWith('/user/payment-methods');
  });

  it('only treats backend-chargeable, unexpired methods as chargeable', () => {
    const ok = method({});
    const displayOnly = method({ id: 'm-2', chargeable: false, reusable: false });
    const expired = method({ id: 'm-3', isExpired: true });
    expect(isChargeableMethod(ok)).toBe(true);
    expect(isChargeableMethod(displayOnly)).toBe(false);
    expect(isChargeableMethod(expired)).toBe(false);
    expect(chargeableMethods([ok, displayOnly, expired])).toEqual([ok]);
  });

  it('submits OTP/PIN/phone/birthday actions to the submit-action endpoint', async () => {
    mockedApi.post.mockResolvedValue({
      data: { order_id: 'o-1', payment_id: 'p-1', charge_status: 'success', requires_action: false, action: null },
    });
    for (const action_type of ['send_otp', 'send_pin', 'send_phone', 'send_birthday'] as const) {
      await submitChargeAction('p-1', { action_type, value: '1234' });
      expect(mockedApi.post).toHaveBeenLastCalledWith(
        '/user/payment-methods/charges/p-1/submit-action', { action_type, value: '1234' },
      );
    }
    await submitChargeAction('p-1', { action_type: 'pending' });
    expect(mockedApi.post).toHaveBeenLastCalledWith(
      '/user/payment-methods/charges/p-1/submit-action', { action_type: 'pending' },
    );
  });

  it('recovers the 402 charge body from a declined charge', () => {
    const body = { charge_status: 'failed', message: 'Declined', payment_id: 'p-1' };
    expect(chargeResponseFromError({ response: { status: 402, data: body } })).toEqual(body);
    expect(chargeResponseFromError({ response: { data: { message: 'nope' } } })).toBeNull();
    expect(chargeResponseFromError(new Error('network'))).toBeNull();
  });
});

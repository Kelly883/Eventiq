import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JS hooks
import { useCheckout } from '../useCheckout.js';
// @ts-expect-error plain JS hooks
import { usePaymentIntent } from '../usePaymentIntent.js';

const post = vi.mocked(api.post);

describe('checkout hooks (PRD step 12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('useCheckout verifies via /cart/verify and carries state', async () => {
    post.mockResolvedValue({
      data: { valid: true, items: [], total: 0, currency: 'NGN' },
    });
    const { result } = renderHook(() => useCheckout());
    let verification: { valid: boolean } | undefined;
    await act(async () => {
      verification = await result.current.verify([]);
    });
    expect(post).toHaveBeenCalledWith(
      '/cart/verify',
      { items: [] },
      expect.anything(),
    );
    expect(verification?.valid).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('usePaymentIntent reuses idempotency key on retry, rotates after success', async () => {
    post
      .mockRejectedValueOnce(new Error('gateway down'))
      .mockResolvedValue({ data: { order_id: 1 } });
    const { result } = renderHook(() => usePaymentIntent());
    const options = { eventId: 1, items: [], gateway: 'paystack' };

    await act(async () => {
      await expect(result.current.createPaymentIntent(options)).rejects.toThrow(
        'gateway down',
      );
    });
    await act(async () => {
      await result.current.createPaymentIntent(options);
    });
    const firstKey = (post.mock.calls[0][1] as { idempotency_key: string }).idempotency_key;
    const retryKey = (post.mock.calls[1][1] as { idempotency_key: string }).idempotency_key;
    expect(firstKey).toBeTruthy();
    expect(retryKey).toBe(firstKey);
    expect(result.current.data).toEqual({ order_id: 1 });

    await act(async () => {
      await result.current.createPaymentIntent(options);
    });
    expect((post.mock.calls[2][1] as { idempotency_key: string }).idempotency_key).not.toBe(firstKey);
  });
});

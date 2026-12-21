import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), patch: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JS hooks
import { useFraudAlerts } from '../useFraudAlerts.js';
// @ts-expect-error plain JS hooks
import { useReviewFraudAlert } from '../useReviewFraudAlert.js';

const get = vi.mocked(api.get);
const patch = vi.mocked(api.patch);

describe('fraud hooks (PRD step 13)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads alerts with meta; failure is an error, not empty success', async () => {
    get.mockResolvedValue({
      data: { data: [{ id: 'a1' }], meta: { current_page: 1, last_page: 1, per_page: 15, total: 1 } },
    });
    const { result } = renderHook(() => useFraudAlerts({ status: 'pending' }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.alerts).toHaveLength(1);
    expect(result.current.error).toBeNull();
    expect(get).toHaveBeenCalledWith('/admin/fraud/alerts', {
      params: { status: 'pending' },
    });

    get.mockRejectedValue({ response: { status: 422, data: { message: 'boom' } } });
    act(() => result.current.refetch());
    await waitFor(() => expect(result.current.error).toBe('boom'));
    expect(result.current.alerts).toEqual([]);
  });

  it('review mutation surfaces errors and clears submitting', async () => {
    patch.mockResolvedValue({ data: { data: { id: 'a1', status: 'approved' } } });
    const { result } = renderHook(() => useReviewFraudAlert());
    let updated: { status: string } | undefined;
    await act(async () => {
      updated = await result.current.reviewAlert('a1', 'approve', 'ok');
    });
    expect(updated?.status).toBe('approved');
    expect(result.current.submitting).toBe(false);

    patch.mockRejectedValue({ response: { status: 422, data: { message: 'nope' } } });
    await act(async () => {
      await expect(result.current.reviewAlert('a1', 'reject')).rejects.toBeTruthy();
    });
    expect(result.current.error).toBe('nope');
    expect(result.current.submitting).toBe(false);
  });
});

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiGet = vi.fn();
const apiPatch = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    patch: (...a: unknown[]) => apiPatch(...a),
    post: vi.fn(), delete: vi.fn(),
  },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-ignore JS service/hooks
import { inventoryErrorMessage } from '../services/inventoryService';
// @ts-ignore
import { useInventoryData } from '../hooks/useInventoryData';
// @ts-ignore
import { useAdjustInventory } from '../hooks/useAdjustInventory';

const wrapper = (client: QueryClient) =>
  function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };

describe('step 327 inventory testing gaps', () => {
  beforeEach(() => { apiGet.mockReset(); apiPatch.mockReset(); });

  it('error handler maps 400/401/403/404/409/429/500 to friendly copy', () => {
    const err = (status: number, data = {}) => ({ response: { status, data } });
    expect(inventoryErrorMessage(err(400, { message: 'Quantity exceeds capacity' }))).toMatch(/exceeds capacity/);
    expect(inventoryErrorMessage(err(401))).toMatch(/Session expired/);
    expect(inventoryErrorMessage(err(403))).toMatch(/Access Denied/);
    expect(inventoryErrorMessage(err(404))).toMatch(/could not find/i);
    expect(inventoryErrorMessage(err(409, { message: 'Allocation conflict' }))).toMatch(/Allocation conflict/);
    expect(inventoryErrorMessage(err(429))).toMatch(/Too many requests/);
    expect(inventoryErrorMessage(err(500, { message: 'SQL boom' }))).not.toMatch(/SQL/);
  });

  it('useInventoryData fetches summary+tiers and caches within staleTime', async () => {
    apiGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('summary')
        ? { totalCapacity: 100, totalSold: 40 }
        : { tiers: [{ id: 1, name: 'GA' }] } }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderHook(() => useInventoryData(9), { wrapper: wrapper(client) });
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    expect(first.result.current.summary.totalCapacity).toBe(100);
    expect(first.result.current.tiers).toHaveLength(1);
    const calls = apiGet.mock.calls.length;
    const second = renderHook(() => useInventoryData(9), { wrapper: wrapper(client) });
    await waitFor(() => expect(second.result.current.tiers).toHaveLength(1));
    expect(apiGet.mock.calls.length).toBe(calls); // served from cache
  });

  it('useAdjustInventory invalidates the inventory query on success only', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useAdjustInventory(9), { wrapper: wrapper(client) });

    apiPatch.mockRejectedValueOnce({ response: { status: 409, data: { message: 'conflict' } } });
    await act(async () => {
      await expect(result.current.adjust({ tierIdOrWindowId: 1, newQuantity: 5 })).rejects.toBeTruthy();
    });
    expect(invalidate).not.toHaveBeenCalled();
    expect(result.current.error).toMatch(/conflict/);

    apiPatch.mockResolvedValue({ data: { ok: true } });
    await act(async () => { await result.current.adjust({ tierIdOrWindowId: 1, newQuantity: 5 }); });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inventory', 9] });
  });
});

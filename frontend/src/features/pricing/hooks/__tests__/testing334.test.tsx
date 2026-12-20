import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const svc = vi.hoisted(() => ({
  getPricingWindows: vi.fn(),
  createPricingWindow: vi.fn(),
  updatePricingWindow: vi.fn(),
  deletePricingWindow: vi.fn(),
  restorePricingWindow: vi.fn(),
}));
vi.mock('../../services/pricingService', () => ({ pricingService: svc }));

// @ts-ignore JS hook
import { usePricingWindows } from '../usePricingWindows';

describe('step 334 pricing testing gaps (usePricingWindows)', () => {
  beforeEach(() => {
    Object.values(svc).forEach((fn) => fn.mockReset());
    svc.getPricingWindows.mockResolvedValue({ windows: [{ id: 1 }], total: 1 });
  });

  it('fetch populates windows/total and resolves loading', async () => {
    const { result } = renderHook(() => usePricingWindows(7));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(svc.getPricingWindows).toHaveBeenCalledWith(7);
    expect(result.current.windows).toEqual([{ id: 1 }]);
    expect(result.current.total).toBe(1);
    expect(result.current.error).toBeNull();
  });

  it('missing event id is an error state, never an empty list masquerade', async () => {
    const { result } = renderHook(() => usePricingWindows(null));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeInstanceOf(Error);
    expect(svc.getPricingWindows).not.toHaveBeenCalled();
  });

  it('fetch failure sets error and refetch recovers', async () => {
    svc.getPricingWindows.mockRejectedValueOnce(new Error('boom'));
    const { result } = renderHook(() => usePricingWindows(7));
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.windows).toEqual([]);

    await act(async () => { await result.current.refetch(); });
    expect(result.current.error).toBeNull();
    expect(result.current.windows).toEqual([{ id: 1 }]);
  });

  it('create/update/delete/restore each sync by refetching', async () => {
    svc.createPricingWindow.mockResolvedValue({ id: 2 });
    svc.updatePricingWindow.mockResolvedValue({ id: 1, price: 900 });
    svc.deletePricingWindow.mockResolvedValue(undefined);
    svc.restorePricingWindow.mockResolvedValue({ id: 1 });

    const { result } = renderHook(() => usePricingWindows(7));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(svc.getPricingWindows).toHaveBeenCalledTimes(1);

    await act(async () => {
      await expect(result.current.createWindow({ price: 500 })).resolves.toEqual({ id: 2 });
    });
    expect(svc.createPricingWindow).toHaveBeenCalledWith(7, { price: 500 });

    await act(async () => { await result.current.updateWindow(1, { price: 900 }); });
    expect(svc.updatePricingWindow).toHaveBeenCalledWith(7, 1, { price: 900 });

    await act(async () => { await result.current.deleteWindow(1); });
    expect(svc.deletePricingWindow).toHaveBeenCalledWith(7, 1);

    await act(async () => { await result.current.restoreWindow(1); });
    expect(svc.restorePricingWindow).toHaveBeenCalledWith(7, 1);

    // Initial load + one refetch per mutation: list is server truth,
    // not an optimistic guess that can drift on failure.
    expect(svc.getPricingWindows).toHaveBeenCalledTimes(5);
  });

  it('a failed mutation rejects and does not refetch over good state', async () => {
    svc.createPricingWindow.mockRejectedValue({ response: { status: 409 } });
    const { result } = renderHook(() => usePricingWindows(7));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.createWindow({ price: 500 })).rejects.toBeTruthy();
    });
    expect(svc.getPricingWindows).toHaveBeenCalledTimes(1);
    expect(result.current.windows).toEqual([{ id: 1 }]);
  });

  it('stale fetch for a previous event cannot overwrite the current list', async () => {
    let resolveOld!: (v: unknown) => void;
    svc.getPricingWindows
      .mockImplementationOnce(() => new Promise((r) => { resolveOld = r; }))
      .mockResolvedValueOnce({ windows: [{ id: 2 }], total: 1 });

    const { result, rerender } = renderHook(({ id }) => usePricingWindows(id), {
      initialProps: { id: 1 },
    });
    rerender({ id: 2 });
    await waitFor(() => expect(result.current.windows).toEqual([{ id: 2 }]));

    await act(async () => { resolveOld({ windows: [{ id: 1 }], total: 1 }); });
    expect(result.current.windows).toEqual([{ id: 2 }]);
  });
});

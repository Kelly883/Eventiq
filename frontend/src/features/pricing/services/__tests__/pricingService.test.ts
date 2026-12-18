import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JS service
import { pricingService } from '../pricingService';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const win = (id: number) => ({
  id,
  window_name: `Window ${id}`,
  ticket_category_id: 7,
  price: 1000 + id,
  is_active: true,
  is_currently_active: false,
  start_date_time: '2026-12-20T10:00:00+01:00',
  end_date_time: '2026-12-25T10:00:00+01:00',
});

describe('pricingService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('fetches all pages instead of truncating at the 50-per-page cap', async () => {
    const page1 = Array.from({ length: 50 }, (_, i) => win(i + 1));
    const page2 = [win(51), win(52)];
    mockedApi.get
      .mockResolvedValueOnce({
        data: { data: page1, current_page: 1, last_page: 2, total: 52 },
      })
      .mockResolvedValueOnce({
        data: { data: page2, current_page: 2, last_page: 2, total: 52 },
      });

    const result = await pricingService.getPricingWindows(5);

    expect(result.windows).toHaveLength(52);
    expect(result.total).toBe(52);
    expect(mockedApi.get).toHaveBeenCalledTimes(2);
    expect(mockedApi.get).toHaveBeenNthCalledWith(
      1,
      '/organizer/events/5/pricing-windows',
      { params: { per_page: 50, page: 1, include_deleted: 1 } },
    );
    expect(mockedApi.get).toHaveBeenNthCalledWith(
      2,
      '/organizer/events/5/pricing-windows',
      { params: { per_page: 50, page: 2, include_deleted: 1 } },
    );
  });

  it('handles a plain (unpaginated) list response', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: [win(1)] } });
    const result = await pricingService.getPricingWindows(5);
    expect(result.windows).toHaveLength(1);
    expect(mockedApi.get).toHaveBeenCalledTimes(1);
  });

  it('propagates fetch failures instead of returning an empty list', async () => {
    mockedApi.get.mockRejectedValue({ response: { status: 500, data: { message: 'boom' } } });
    await expect(pricingService.getPricingWindows(5)).rejects.toMatchObject({
      response: { status: 500 },
    });
  });

  it('uses the update and restore endpoints', async () => {
    mockedApi.put.mockResolvedValue({ data: { data: win(3) } });
    mockedApi.post.mockResolvedValue({ data: { data: win(3) } });

    await pricingService.updatePricingWindow(5, 3, { is_active: false });
    expect(mockedApi.put).toHaveBeenCalledWith('/organizer/events/5/pricing-windows/3', {
      is_active: false,
    });

    await pricingService.restorePricingWindow(5, 3);
    expect(mockedApi.post).toHaveBeenCalledWith('/organizer/events/5/pricing-windows/3/restore');
  });

  it('loads the backend preview endpoint and normalizes windows/tiers', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        data: {
          windows: [win(1)],
          tiers: [{ id: 7, name: 'Regular', price: 5000, effective_price: 1001 }],
        },
      },
    });
    const preview = await pricingService.getPricingPreview(5);
    expect(mockedApi.get).toHaveBeenCalledWith('/organizer/events/5/pricing/preview');
    expect(preview.windows).toHaveLength(1);
    expect(preview.windows[0].window_name).toBe('Window 1');
    expect(preview.tiers[0].effective_price).toBe(1001);
  });
});

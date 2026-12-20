import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-expect-error plain JS service
import { deliveryService } from '../deliveryService.js';
// @ts-expect-error plain JS types
import { DELIVERY_STATUSES, TERMINAL_DELIVERY_STATUSES } from '../../types/index.js';

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

describe('deliveryService (PRD step 14)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('status and resend hit the real ticket delivery routes', async () => {
    get.mockResolvedValue({ data: { data: { status: 'sent' } } });
    await expect(deliveryService.getDeliveryStatus('t 1')).resolves.toEqual({
      status: 'sent',
    });
    expect(get).toHaveBeenCalledWith('/tickets/t%201/delivery-status');

    post.mockResolvedValue({ data: { data: { queued: true } } });
    await deliveryService.resendDelivery('t1');
    expect(post).toHaveBeenCalledWith('/tickets/t1/resend-delivery');
  });

  it('admin list/stats/retry/resend routes', async () => {
    get.mockResolvedValue({ data: { data: [] } });
    await deliveryService.listAdminDeliveryEvents({ status: 'failed' });
    expect(get).toHaveBeenCalledWith('/admin/delivery', {
      params: { status: 'failed' },
    });
    await deliveryService.getAdminDeliveryStats();
    expect(get).toHaveBeenCalledWith('/admin/delivery/stats');

    post.mockResolvedValue({ data: {} });
    await deliveryService.retryAdminDeliveryEvent('e1');
    expect(post).toHaveBeenCalledWith('/admin/delivery/events/e1/retry');
    await deliveryService.resendAdminDeliveryEvent('e1');
    expect(post).toHaveBeenCalledWith('/admin/delivery/events/e1/resend');
  });

  it('status vocabulary matches backend/badge', () => {
    expect(DELIVERY_STATUSES).toContain('delivered');
    expect(TERMINAL_DELIVERY_STATUSES).not.toContain('pending');
  });
});

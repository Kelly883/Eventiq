import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-ignore -- JS service module has no type declarations
import { appealRefund, approveRefund, getRefundStatus, listAdminRefunds, refundApiError, rejectRefund, requestRefund, retryRefund } from '../refundService';

const mockedApi = api as unknown as Record<'get' | 'post' | 'put', ReturnType<typeof vi.fn>>;
const resource = { refundRequestId: 'r-1', status: 'pending', refundAmount: '150.00' };

describe('refundService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requests a refund with snake_case payload and no double /api prefix', async () => {
    mockedApi.post.mockResolvedValue({ data: { data: resource } });
    await expect(requestRefund({
      ticketId: 't-9', reason: 'duplicate_purchase',
      refundMethod: 'original_payment_method', explanation: '  charged twice ',
      idempotencyKey: 'key-1',
    })).resolves.toEqual(resource);
    expect(mockedApi.post).toHaveBeenCalledWith('/refunds/request', {
      ticket_id: 't-9', reason: 'duplicate_purchase',
      refund_method: 'original_payment_method',
      explanation: 'charged twice', idempotency_key: 'key-1',
    });
  });

  it('omits empty optional fields', async () => {
    mockedApi.post.mockResolvedValue({ data: { data: resource } });
    await requestRefund({ ticketId: 't-9', reason: 'other', refundMethod: 'store_credit', explanation: ' ' });
    expect(mockedApi.post).toHaveBeenCalledWith('/refunds/request', {
      ticket_id: 't-9', reason: 'other', refund_method: 'store_credit',
    });
  });

  it('loads status and submits appeals against the real endpoints', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: resource } });
    await expect(getRefundStatus('r-1')).resolves.toEqual(resource);
    expect(mockedApi.get).toHaveBeenCalledWith('/refunds/status/r-1', { params: undefined });

    mockedApi.post.mockResolvedValue({ data: { data: { ...resource, appealCount: 1 } } });
    await appealRefund('r-1', { reason: ' please reconsider ' });
    expect(mockedApi.post).toHaveBeenCalledWith('/refunds/r-1/appeal', { reason: 'please reconsider' });
  });

  it('lists admin refunds with only backend-supported filters and unwraps pagination', async () => {
    mockedApi.get.mockResolvedValue({
      data: { data: [resource], meta: { total: 1, current_page: 2, last_page: 3 }, links: {} },
    });
    await expect(listAdminRefunds({ status: 'pending', eventId: '7', page: 2 }))
      .resolves.toMatchObject({ refunds: [resource], meta: { total: 1 } });
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/refunds', {
      params: { status: 'pending', event_id: '7', page: 2 },
    });

    mockedApi.get.mockResolvedValue({ data: { data: [] } });
    await listAdminRefunds({ status: '', eventId: '' });
    expect(mockedApi.get).toHaveBeenLastCalledWith('/admin/refunds', { params: {} });
  });

  it('approves/rejects/retries with PUT/PUT/POST and trimmed notes', async () => {
    mockedApi.put.mockResolvedValue({ data: { data: resource } });
    await approveRefund('r-1', { adminNotes: ' ok ' });
    expect(mockedApi.put).toHaveBeenCalledWith('/admin/refunds/r-1/approve', { admin_notes: 'ok' });

    await approveRefund('r-1', { approvedAmount: '100' });
    expect(mockedApi.put).toHaveBeenLastCalledWith('/admin/refunds/r-1/approve', { approved_amount: 100 });

    await rejectRefund('r-1', {});
    expect(mockedApi.put).toHaveBeenLastCalledWith('/admin/refunds/r-1/reject', {});

    mockedApi.post.mockResolvedValue({ data: { data: resource } });
    await retryRefund('r-1');
    expect(mockedApi.post).toHaveBeenCalledWith('/admin/refunds/r-1/retry');
  });

  it('surfaces Laravel validation errors', () => {
    const err = { response: { data: { message: 'invalid', errors: { reason: ['Reason is required.'] } } } };
    expect(refundApiError(err, 'fallback')).toBe('Reason is required.');
    expect(refundApiError(new Error('boom'), 'fallback')).toBe('fallback');
  });
});

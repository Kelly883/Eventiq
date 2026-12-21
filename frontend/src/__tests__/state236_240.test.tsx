import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

// ---- service mocks (hoisted) ----
const m = vi.hoisted(() => ({
  getTicketForRefund: vi.fn(), getRefundEligibility: vi.fn(), requestRefund: vi.fn(),
  getRefundStatus: vi.fn(), getLatestRefundForTicket: vi.fn(), appealRefund: vi.fn(),
  getOrganizerPayouts: vi.fn(), getOrganizerPayoutSummary: vi.fn(),
  getAdminSettlements: vi.fn(), getAdminSettlementSummary: vi.fn(), getSettlementPolicies: vi.fn(),
  listUsers: vi.fn(), getUser: vi.fn(), listAuditLogs: vi.fn(), listEvents: vi.fn(), getEvent: vi.fn(),
  getAuditLogs: vi.fn(), getAuditLog: vi.fn(),
  getComplianceReports: vi.fn(), getComplianceChecklist: vi.fn(),
  syncOfflineTickets: vi.fn(),
  store: {
    getTickets: vi.fn(), getEvents: vi.fn(), getTiers: vi.fn(),
    getMetadata: vi.fn(), isCacheStale: vi.fn(), applySyncPayload: vi.fn(), clearAllStores: vi.fn(),
    getCorruptionReport: vi.fn(() => null),
  },
  getDeviceSecret: vi.fn(),
}));

vi.mock('../features/refunds/services/refundService', () => ({
  getTicketForRefund: m.getTicketForRefund,
  getRefundEligibility: m.getRefundEligibility,
  requestRefund: m.requestRefund,
  getRefundStatus: m.getRefundStatus,
  getLatestRefundForTicket: m.getLatestRefundForTicket,
  appealRefund: m.appealRefund,
  refundApiError: (err: any, fallback: string) => err?.response?.data?.message || fallback,
}));
vi.mock('../features/payouts/services', () => ({
  payoutService: {
    getOrganizerPayouts: m.getOrganizerPayouts,
    getOrganizerPayoutSummary: m.getOrganizerPayoutSummary,
    getAdminSettlements: m.getAdminSettlements,
    getAdminSettlementSummary: m.getAdminSettlementSummary,
    getSettlementPolicies: m.getSettlementPolicies,
  },
}));
vi.mock('../features/admin/services/apiClient', () => ({
  adminApi: {
    listUsers: m.listUsers, getUser: m.getUser, listAuditLogs: m.listAuditLogs,
    listEvents: m.listEvents, getEvent: m.getEvent,
    suspendUser: vi.fn(), unsuspendUser: vi.fn(), updateUser: vi.fn(),
    approveEvent: vi.fn(), flagEvent: vi.fn(), unflagEvent: vi.fn(), cancelEvent: vi.fn(),
  },
}));
vi.mock('../features/compliance/services/complianceService', () => ({
  complianceService: {
    getAuditLogs: m.getAuditLogs, getAuditLog: m.getAuditLog,
    getComplianceReports: m.getComplianceReports,
    getComplianceChecklist: m.getComplianceChecklist,
    exportAuditLogs: vi.fn(), bulkTagAuditLogs: vi.fn(),
    generateComplianceReport: vi.fn(), generateComplianceReportByType: vi.fn(),
    downloadComplianceReport: vi.fn(),
  },
}));
vi.mock('../features/offline/services/offlineSyncClient', () => ({
  syncOfflineTickets: m.syncOfflineTickets,
}));
vi.mock('../features/offline/services/offlineTicketStore', () => ({
  offlineTicketStore: m.store,
}));
vi.mock('../features/offline/services/deviceToken', () => ({
  getDeviceSecret: m.getDeviceSecret,
}));

// @ts-ignore JS hook module
import { useRefundRequest, validateRefundRequestForm } from '../features/refunds/hooks/useRefundRequest';
// @ts-ignore JS hook module
import { useRefundDetail, computeRefundTimeline } from '../features/refunds/hooks/useRefundDetail';
// @ts-ignore JS hook module
import { usePayouts } from '../features/payouts/hooks/usePayouts';
// @ts-ignore JS hook module
import { useSettlementData } from '../features/payouts/hooks/useSettlementData';
import { useUserManagement } from '../features/admin/hooks/useUserManagement';
import { useEventModeration } from '../features/admin/hooks/useEventModeration';
import { useAuditLogs } from '../features/compliance/hooks/useAuditLogs';
// @ts-ignore JS hook module
import { useComplianceReports } from '../features/compliance/hooks/useComplianceReports';
import { useOfflineSync } from '../features/offline/hooks/useOfflineSync';

beforeEach(() => {
  vi.clearAllMocks();
  m.getDeviceSecret.mockReturnValue(null);
});
afterEach(() => { vi.useRealTimers(); });

describe('236 refund lifecycle state', () => {
  it('validation: reason, allowed method, explanation cap, terms', () => {
    const eligibility = { allowedRefundMethods: ['wallet_credit'] };
    expect(validateRefundRequestForm(
      { reason: '', refundMethod: 'original_payment_method', explanation: 'x'.repeat(5001), termsAccepted: false },
      eligibility,
    )).toEqual({
      reason: 'Refund reason is required',
      refundMethod: 'Select a refund method allowed for this event',
      explanation: 'Explanation must be 500 characters or fewer', // step 236 cap
      termsAccepted: 'Please confirm you understand the refund terms',
    });
    expect(validateRefundRequestForm(
      { reason: 'other', refundMethod: 'wallet_credit', explanation: 'ok', termsAccepted: true },
      eligibility,
    )).toEqual({});
  });

  it('loads ticket+policy, computes amount, submits with result', async () => {
    m.getTicketForRefund.mockResolvedValue({ eligible: true, reference: 'T1', eventTitle: 'Show' });
    m.getRefundEligibility.mockResolvedValue({
      originalAmount: 10000, refundPercentage: 80,
      allowedRefundMethods: ['original_payment_method'], policy: { processingTimeDays: 5 },
    });
    m.requestRefund.mockResolvedValue({
      refundRequestId: 'r1', status: 'pending', refundAmount: 8000, referenceNumber: 'REF-1',
    });
    const { result } = renderHook(() => useRefundRequest('t1'));
    await waitFor(() => expect(result.current.prefetch.state).toBe('ready'));
    await waitFor(() => expect(result.current.refundAmount).toBe(8000));
    act(() => result.current.updateForm({ reason: 'other', termsAccepted: true }));
    let submitted: any;
    await act(async () => { submitted = await result.current.submit(); });
    expect(submitted).toMatchObject({ refundRequestId: 'r1', referenceNumber: 'REF-1', expectedProcessingDays: 5 });
    expect(m.requestRefund).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 't1', reason: 'other', refundMethod: 'original_payment_method',
      idempotencyKey: expect.any(String),
    }));
  });

  it('submit error mapping: 409 keeps form, surfaces message', async () => {
    m.getTicketForRefund.mockResolvedValue({ eligible: true });
    m.getRefundEligibility.mockResolvedValue({ allowedRefundMethods: ['original_payment_method'] });
    m.requestRefund.mockRejectedValue({ response: { status: 409, data: {} } });
    const { result } = renderHook(() => useRefundRequest('t1'));
    await waitFor(() => expect(result.current.prefetch.state).toBe('ready'));
    act(() => result.current.updateForm({ reason: 'other', termsAccepted: true }));
    await act(async () => { await result.current.submit(); });
    expect(result.current.error).toMatch(/already exists/);
    expect(result.current.submissionResult).toBeNull();
  });

  it('status polls silently every 10s until terminal; timeline computed', async () => {
    vi.useFakeTimers();
    m.getRefundStatus
      .mockResolvedValueOnce({ refundRequestId: 'r1', status: 'pending', createdAt: '2026-12-01T00:00:00Z' })
      .mockResolvedValue({ refundRequestId: 'r1', status: 'completed', createdAt: '2026-12-01T00:00:00Z', completedAt: '2026-12-02T00:00:00Z' });
    const { result } = renderHook(() => useRefundDetail('r1', {}));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.refund.status).toBe('pending');
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(result.current.refund.status).toBe('completed');
    expect(result.current.loading).toBe(false);
    const calls = m.getRefundStatus.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(m.getRefundStatus.mock.calls.length).toBe(calls); // terminal: no more polling
    expect(computeRefundTimeline(result.current.refund).map((s: any) => s.label))
      .toEqual(['Submitted', 'Completed']);
  });
});

describe('237 payout/settlement state', () => {
  it('usePayouts exposes meta/total, surfaces summary error, drops stale responses', async () => {
    let resolveFirst: any;
    m.getOrganizerPayouts
      .mockImplementationOnce(() => new Promise((res) => { resolveFirst = res; }))
      .mockResolvedValue({ data: [{ id: 2 }], meta: { total: 21, current_page: 2, last_page: 2, per_page: 20 } });
    m.getOrganizerPayoutSummary.mockRejectedValue(new Error('summary down'));
    const { result, rerender } = renderHook(({ f }) => usePayouts(f), { initialProps: { f: { page: 1 } } });
    rerender({ f: { page: 2 } });
    await waitFor(() => expect(result.current.payouts).toEqual([{ id: 2 }]));
    expect(result.current.total).toBe(21);
    expect(result.current.summaryError).toBe('summary down');
    // Stale page-1 response arriving late must not overwrite page 2.
    await act(async () => { resolveFirst({ data: [{ id: 1 }], meta: { total: 1 } }); });
    expect(result.current.payouts).toEqual([{ id: 2 }]);
  });

  it('useSettlementData keeps rows + isRefetching on filter change, surfaces summary error', async () => {
    m.getAdminSettlements.mockResolvedValue({ data: [{ id: 1 }], meta: { total: 1 } });
    m.getAdminSettlementSummary.mockRejectedValue(new Error('no summary'));
    m.getSettlementPolicies.mockResolvedValue([]);
    const { result, rerender } = renderHook(({ f }) => useSettlementData(f), { initialProps: { f: { page: 1 } } });
    await waitFor(() => expect(result.current.settlements).toEqual([{ id: 1 }]));
    expect(result.current.loading).toBe(false);
    expect(result.current.summaryError).toBe('Failed to load settlement summary.');
    let resolveNext: any;
    m.getAdminSettlements.mockImplementationOnce(() => new Promise((res) => { resolveNext = res; }));
    rerender({ f: { page: 2 } });
    await waitFor(() => expect(result.current.isRefetching).toBe(true));
    expect(result.current.settlements).toEqual([{ id: 1 }]); // previous rows stay
    await act(async () => { resolveNext({ data: [{ id: 2 }], meta: { total: 2 } }); });
    // Step 237: page 2 appends to page 1 instead of replacing it.
    expect(result.current.settlements).toEqual([{ id: 1 }, { id: 2 }]);
  });
});

describe('238 admin dashboard state', () => {
  it('selected user: audit logs filtered server-side by target_id, detail merged', async () => {
    m.listUsers.mockResolvedValue({ data: [{ id: 'u1', name: 'Ada' }], total: 1, perPage: 20, currentPage: 1, lastPage: 1 });
    m.listAuditLogs.mockResolvedValue({ data: [{ id: 'a1', targetId: 'u1' }] });
    m.getUser.mockResolvedValue({ id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com' });
    const { result } = renderHook(() => useUserManagement({}));
    await waitFor(() => expect(result.current.users).toHaveLength(1));
    act(() => result.current.setSelectedUser(result.current.users[0]));
    await waitFor(() => expect(result.current.auditLogs).toHaveLength(1));
    expect(m.listAuditLogs).toHaveBeenCalledWith(
      expect.objectContaining({ targetType: 'user', target_id: 'u1' }),
    );
    await waitFor(() => expect(result.current.selectedUser?.email).toBe('ada@example.com'));
  });

  it('selected event: detail fetched and merged over list row', async () => {
    m.listEvents.mockResolvedValue({ data: [{ id: 7, title: 'Gig' }], total: 1, perPage: 20, currentPage: 1, lastPage: 1 });
    m.getEvent.mockResolvedValue({ id: 7, title: 'Gig', revenue: 500 });
    const { result } = renderHook(() => useEventModeration({}));
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    act(() => result.current.setSelectedEvent(result.current.events[0]));
    await waitFor(() => expect(result.current.selectedEvent?.revenue).toBe(500));
    expect(m.getEvent).toHaveBeenCalledWith(7);
  });
});

const auditFilters: any = {
  query: '', start: '', end: '', action: '', targetType: '', status: '',
  classification: '', page: 1, perPage: 20,
};

describe('239 audit/compliance state', () => {
  it('search is debounced 300ms; sort params pass through; detail loads on select', async () => {
    vi.useFakeTimers();
    m.getAuditLogs.mockResolvedValue({ data: [{ id: 'l1' }], summary: null, meta: { total: 1, page: 1, perPage: 20 } });
    m.getAuditLog.mockResolvedValue({ id: 'l1', ipAddress: '1.2.3.4' });
    const { result, rerender } = renderHook(({ f }) => useAuditLogs(f), { initialProps: { f: auditFilters } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(m.getAuditLogs).toHaveBeenCalledTimes(1);
    rerender({ f: { ...auditFilters, query: 'a' } });
    rerender({ f: { ...auditFilters, query: 'ad' } });
    rerender({ f: { ...auditFilters, query: 'ada', sortBy: 'action', sortOrder: 'asc' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(299); });
    // sort change rides along but query debounce still gates the fetch
    expect(m.getAuditLogs.mock.calls.some((c: any) => c[0].search === 'ada')).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    const last = m.getAuditLogs.mock.calls[m.getAuditLogs.mock.calls.length - 1][0];
    expect(last).toMatchObject({ search: 'ada', sortBy: 'action', sortOrder: 'asc' });
    act(() => result.current.setSelectedLogId('l1'));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(m.getAuditLog).toHaveBeenCalledWith('l1');
    expect(result.current.selectedLog?.ipAddress).toBe('1.2.3.4');
  });

  it('report generation polls silently until terminal', async () => {
    vi.useFakeTimers();
    m.getComplianceChecklist.mockResolvedValue([]);
    m.getComplianceReports
      .mockResolvedValueOnce({ definitions: [], generations: [{ id: 1, status: 'queued', reportCode: 'x' }], meta: null })
      .mockResolvedValue({ definitions: [], generations: [{ id: 1, status: 'completed', reportCode: 'x' }], meta: null });
    const { result } = renderHook(() => useComplianceReports());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.generationProgress).toMatchObject({ generationId: 1, status: 'queued' });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(result.current.generations[0].status).toBe('completed');
    expect(result.current.generationProgress).toBeNull();
    const calls = m.getComplianceReports.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(m.getComplianceReports.mock.calls.length).toBe(calls);
  });
});

describe('240 offline sync state', () => {
  const seedStore = (stale: boolean) => {
    m.store.getTickets.mockResolvedValue([{ id: 't1' }]);
    m.store.getEvents.mockResolvedValue([]);
    m.store.getTiers.mockResolvedValue([]);
    m.store.getMetadata.mockResolvedValue(null);
    m.store.isCacheStale.mockResolvedValue(stale);
    m.store.applySyncPayload.mockResolvedValue(undefined);
    m.store.clearAllStores.mockResolvedValue(undefined);
  };

  it('stale cache + enabled device + online auto-syncs once; clearCached empties state', async () => {
    seedStore(true);
    m.getDeviceSecret.mockReturnValue('secret');
    m.syncOfflineTickets.mockResolvedValue({
      deletedTicketIds: [], serverTime: 'now', syncVersion: 2,
      lastSyncedAt: '2026-12-20T00:00:00Z', hasMore: false, nextCursor: null,
    });
    const { result } = renderHook(() => useOfflineSync());
    await waitFor(() => expect(m.syncOfflineTickets).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.isStale).toBe(false));
    await act(async () => { await result.current.clearCached(); });
    expect(m.store.clearAllStores).toHaveBeenCalled();
    expect(result.current.tickets).toEqual([]);
    expect(result.current.lastSyncedAt).toBeNull();
  });

  it('fresh cache does not auto-sync; quota failure gets a clear-cache message', async () => {
    seedStore(false);
    m.getDeviceSecret.mockReturnValue('secret');
    const quota = new Error('quota'); quota.name = 'QuotaExceededError';
    m.syncOfflineTickets.mockRejectedValue(quota);
    const { result } = renderHook(() => useOfflineSync());
    await waitFor(() => expect(result.current.tickets).toHaveLength(1));
    expect(m.syncOfflineTickets).not.toHaveBeenCalled();
    await act(async () => { await result.current.sync(); });
    expect(result.current.syncError).toMatch(/out of storage.*Clear cached tickets/);
    expect(result.current.isSyncing).toBe(false);
  });
});

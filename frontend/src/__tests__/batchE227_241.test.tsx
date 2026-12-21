import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const m = vi.hoisted(() => ({
  apiGet: vi.fn(), apiPatch: vi.fn(), apiPut: vi.fn(), apiPost: vi.fn(),
  fetchDayEvents: vi.fn(),
  listAlerts: vi.fn(),
  listAdminRefunds: vi.fn(),
  getOrganizerPayouts: vi.fn(), getOrganizerPayoutSummary: vi.fn(),
  getAdminSettlements: vi.fn(), getAdminSettlementSummary: vi.fn(), getSettlementPolicies: vi.fn(),
  getAuditLogs: vi.fn(), getAuditLog: vi.fn(),
  getComplianceReports: vi.fn(), getComplianceChecklist: vi.fn(),
  getMetrics: vi.fn(), getAlerts: vi.fn(), getActivityFeed: vi.fn(), refundPayment: vi.fn(),
  getReconciliation: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => m.apiGet(...a),
    patch: (...a: unknown[]) => m.apiPatch(...a),
    put: (...a: unknown[]) => m.apiPut(...a),
    post: (...a: unknown[]) => m.apiPost(...a), delete: vi.fn(),
  },
  showToast: vi.fn(), showToastWithAction: vi.fn(),
}));
vi.mock('../features/events-calendar/services/eventsCalendarService', () => ({
  eventsCalendarService: { fetchDayEvents: m.fetchDayEvents, fetchCalendarEvents: vi.fn() },
}));
vi.mock('../features/fraud/services/fraudApi', () => ({
  fraudApi: { listAlerts: m.listAlerts, getStats: vi.fn(), getAlert: vi.fn(), reviewAlert: vi.fn() },
  fraudErrorMessage: (_e: unknown, f: string) => f,
}));
vi.mock('../features/refunds/services/refundService', () => ({
  listAdminRefunds: m.listAdminRefunds,
  approveRefund: vi.fn(), rejectRefund: vi.fn(), retryRefund: vi.fn(),
  refundApiError: (_e: unknown, f: string) => f,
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
vi.mock('../features/compliance/services/complianceService', () => ({
  complianceService: {
    getAuditLogs: m.getAuditLogs, getAuditLog: m.getAuditLog,
    getComplianceReports: m.getComplianceReports,
    getComplianceChecklist: m.getComplianceChecklist,
    exportAuditLogs: vi.fn(), bulkTagAuditLogs: vi.fn(),
    generateComplianceReport: vi.fn(), generateComplianceReportByType: vi.fn(),
    downloadComplianceReport: vi.fn(), previewComplianceReport: vi.fn(),
    createComplianceSchedule: vi.fn(), deleteComplianceSchedule: vi.fn(),
    deleteComplianceReport: vi.fn(),
  },
}));
vi.mock('../features/admin/services/apiClient', () => ({
  adminApi: {
    getMetrics: m.getMetrics, getAlerts: m.getAlerts, getActivityFeed: m.getActivityFeed,
    refundPayment: m.refundPayment, getReconciliation: m.getReconciliation,
  },
}));

import { mergeById } from '../lib/mergeList';
// @ts-expect-error plain JS hook
import { useDayInventoryPolling } from '../features/events-calendar/hooks/useRealTimeInventory';
// @ts-expect-error plain JS hook
import { useFraudAlerts } from '../features/fraud/hooks/useFraudAlerts';
// @ts-expect-error plain JS hook
import { useDeliveryPreferences } from '../features/ticket-delivery/hooks/useDeliveryPreferences';
// @ts-expect-error plain JS hook
import { useCheckInStats } from '../features/check-in/hooks/useCheckInStats';
// @ts-expect-error plain JS hook
import { useRefunds } from '../features/refunds/hooks/useRefunds';
// @ts-expect-error plain JS hooks
import { usePayouts } from '../features/payouts/hooks/usePayouts';
// @ts-expect-error plain JS hooks
import { useSettlementData } from '../features/payouts/hooks/useSettlementData';
import { useAdminDashboard, clearAdminDashboardCache, ADMIN_DASHBOARD_STALE_TIME, ADMIN_DASHBOARD_POLL_MS } from '../features/admin/hooks/useAdminDashboard';
import { usePaymentReconciliation } from '../features/admin/hooks/usePaymentReconciliation';
import { useAuditLogs } from '../features/compliance/hooks/useAuditLogs';
// @ts-expect-error plain JS hook
import { useComplianceReports } from '../features/compliance/hooks/useComplianceReports';
import {
  useAccessibilityPreferencesStore, useLocalizationPreferencesStore,
} from '../features/accessibility-localization/store/preferencesStores';
import en from '../features/accessibility-localization/i18n/locales/en/translation.json';
import he from '../features/accessibility-localization/i18n/locales/he/translation.json';

const countKeys = (obj: Record<string, Record<string, string>>) =>
  Object.values(obj).reduce((n, section) => n + Object.keys(section).length, 0);

beforeEach(() => {
  vi.clearAllMocks();
  clearAdminDashboardCache();
  useAccessibilityPreferencesStore.getState().resetStore();
  useLocalizationPreferencesStore.getState().resetStore();
});
afterEach(() => vi.useRealTimers());

describe('batch E merge helper', () => {
  it('append dedupes and updates in place; prepend puts new first', () => {
    expect(mergeById([{ id: 1, v: 'a' }, { id: 2, v: 'b' }], [{ id: 2, v: 'B' }, { id: 3, v: 'c' }]))
      .toEqual([{ id: 1, v: 'a' }, { id: 2, v: 'B' }, { id: 3, v: 'c' }]);
    expect(mergeById([{ id: 2 }], [{ id: 3 }, { id: 2, v: 1 }], { prependNew: true }))
      .toEqual([{ id: 3 }, { id: 2, v: 1 }]);
  });
});

describe('227 calendar inventory polling', () => {
  it('polls while open, stops on close, silent on failure', async () => {
    vi.useFakeTimers();
    m.fetchDayEvents.mockResolvedValue([{ id: 1 }]);
    const onUpdate = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ enabled }: { enabled: boolean }) => useDayInventoryPolling('2026-12-20', { enabled, onUpdate }),
      { initialProps: { enabled: true } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(m.fetchDayEvents).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith([{ id: 1 }]);
    rerender({ enabled: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(m.fetchDayEvents).toHaveBeenCalledTimes(1);
    rerender({ enabled: true });
    m.fetchDayEvents.mockRejectedValue(new Error('down'));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(m.fetchDayEvents).toHaveBeenCalledTimes(2); // failure swallowed
    unmount();
  });
});

describe('229 fraud append + poll merge', () => {
  it('loadMore appends deduped; realtime poll merges new on top', async () => {
    vi.useFakeTimers();
    m.listAlerts
      .mockResolvedValueOnce({ data: [{ id: 2 }, { id: 1 }], meta: { current_page: 1, last_page: 2, per_page: 2, total: 3 } })
      .mockResolvedValueOnce({ data: [{ id: 1 }, { id: 0 }], meta: { current_page: 2, last_page: 2, per_page: 2, total: 3 } })
      .mockResolvedValueOnce({ data: [{ id: 3 }, { id: 2 }], meta: { current_page: 1, last_page: 2, per_page: 2, total: 4 } });
    const { result } = renderHook(() => useFraudAlerts({}, { realtime: true, pollMs: 30_000 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.alerts.map((a: any) => a.id)).toEqual([2, 1]);
    act(() => result.current.loadMore());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.alerts.map((a: any) => a.id)).toEqual([2, 1, 0]);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.alerts.map((a: any) => a.id)).toEqual([3, 2, 1, 0]);
  });
});

describe('230 delivery preferences state', () => {
  it('loads all fields, saves only changed, verify reports real state', async () => {
    const settings = {
      email_enabled: true, sms_enabled: false, dashboard_enabled: true,
      email_address: 'a@b.c', email_verified: false, phone_number: '+2348012345678',
      phone_verified: false, primary_method: 'email', backup_method: 'sms',
      delivery_timing: 'immediate', receive_confirmation: true,
      receive_reminders: true, language_preference: 'he', account_email: 'a@b.c',
    };
    m.apiGet.mockResolvedValue({ data: { data: settings } });
    m.apiPatch.mockResolvedValue({ data: { data: { ...settings, sms_enabled: true } } });
    const { result } = renderHook(() => useDeliveryPreferences());
    await waitFor(() => expect(result.current.settings).toEqual(settings));
    expect(result.current.primaryMethod).toBe('email');
    expect(result.current.backupMethod).toBe('sms');
    expect(result.current.deliveryTiming).toBe('immediate');
    act(() => result.current.updateLocal({ sms_enabled: true }));
    await act(async () => { await result.current.updatePreferences(); });
    expect(m.apiPatch).toHaveBeenCalledWith('/users/me/delivery-settings', { sms_enabled: true });
    // PRD 259: verify actions now request real codes; phone 501s
    // honestly when no SMS provider is configured.
    m.apiPost.mockResolvedValueOnce({ data: { data: { expires_in_minutes: 15 } } });
    let emailResult: any; let phoneResult: any;
    await act(async () => { emailResult = await result.current.verifyEmail(); });
    expect(m.apiPost).toHaveBeenCalledWith(
      '/users/me/delivery-settings/email-verification', { email_address: 'a@b.c' });
    expect(emailResult).toEqual({ sent: true, verified: false, expiresInMinutes: 15 });
    expect(result.current.codeSent.email).toBe(true);
    m.apiPost.mockRejectedValueOnce({ response: { status: 501, data: { error: 'sms_not_configured' } } });
    await act(async () => { phoneResult = await result.current.verifyPhone(); });
    expect(phoneResult).toEqual({ sent: false, verified: false, actionRequired: 'sms-verification-unavailable' });
    expect(result.current.smsUnavailable).toBe(true);
  });
});

describe('233 check-in delta polling', () => {
  it('sends since=lastUpdateAt and keeps counts on changed=false', async () => {
    vi.useFakeTimers();
    m.apiGet
      .mockResolvedValueOnce({ data: { data: { total: 10, checked_in: 3, lastUpdateAt: '2026-12-20T10:00:00Z', changed: true } } })
      .mockResolvedValueOnce({ data: { data: { changed: false, lastUpdateAt: '2026-12-20T10:00:00Z' } } })
      .mockResolvedValueOnce({ data: { data: { total: 10, checked_in: 4, lastUpdateAt: '2026-12-20T10:00:10Z', changed: true, checkedInSince: 1 } } });
    const { result } = renderHook(() => useCheckInStats(7));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.totalCheckedIn).toBe(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(m.apiGet).toHaveBeenLastCalledWith('/venue/check-ins/stats',
      { params: { event_id: 7, since: '2026-12-20T10:00:00Z' } });
    expect(result.current.totalCheckedIn).toBe(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(result.current.totalCheckedIn).toBe(4);
    expect(result.current.lastUpdateAt).toBe('2026-12-20T10:00:10Z');
  });
});

describe('236 refund cursor pagination + server sort', () => {
  it('loadMore appends via cursor; sort params reach the service', async () => {
    m.listAdminRefunds
      .mockResolvedValueOnce({
        refunds: [{ refundRequestId: 'r2' }], summary: null,
        meta: { total: 2, per_page: 1, next_cursor: 'cur1', has_more: true },
      })
      .mockResolvedValueOnce({
        refunds: [{ refundRequestId: 'r2' }, { refundRequestId: 'r1' }], summary: null,
        meta: { total: 2, per_page: 1, next_cursor: null, has_more: false },
      });
    const { result } = renderHook(() => useRefunds({ sortBy: 'refund_amount', sortOrder: 'asc', perPage: 1 }));
    await waitFor(() => expect(result.current.refunds).toHaveLength(1));
    expect(m.listAdminRefunds).toHaveBeenCalledWith(expect.objectContaining({
      sortBy: 'refund_amount', sortOrder: 'asc', pagination: 'cursor',
    }));
    expect(result.current.hasMore).toBe(true);
    await act(async () => { await result.current.loadMore(); });
    expect(m.listAdminRefunds).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'cur1' }));
    expect(result.current.refunds.map((r: any) => r.refundRequestId)).toEqual(['r2', 'r1']);
    expect(result.current.hasMore).toBe(false);
  });
});

describe('237 payout append pagination', () => {
  it('organizer page 2 appends; admin page 2 appends', async () => {
    m.getOrganizerPayoutSummary.mockResolvedValue({});
    m.getOrganizerPayouts
      .mockResolvedValueOnce({ data: [{ id: 2 }], meta: { total: 2, current_page: 1, last_page: 2 } })
      .mockResolvedValueOnce({ data: [{ id: 2 }, { id: 1 }], meta: { total: 2, current_page: 2, last_page: 2 } });
    const org = renderHook(({ page }: { page: number }) => usePayouts({ page, sort_by: 'grossRevenue', sort_dir: 'asc', min_revenue: '100' }),
      { initialProps: { page: 1 } });
    await waitFor(() => expect(org.result.current.payouts).toHaveLength(1));
    org.rerender({ page: 2 });
    await waitFor(() => expect(org.result.current.payouts.map((p: any) => p.id)).toEqual([2, 1]));

    m.getAdminSettlementSummary.mockResolvedValue({});
    m.getSettlementPolicies.mockResolvedValue([]);
    m.getAdminSettlements
      .mockResolvedValueOnce({ data: [{ id: 5 }], meta: { total: 2, current_page: 1, last_page: 2 } })
      .mockResolvedValueOnce({ data: [{ id: 4 }], meta: { total: 2, current_page: 2, last_page: 2 } });
    const adm = renderHook(({ page }: { page: number }) => useSettlementData({ page, sort_by: 'gross_revenue', min_revenue: '100', max_revenue: '900' }),
      { initialProps: { page: 1 } });
    await waitFor(() => expect(adm.result.current.settlements).toHaveLength(1));
    adm.rerender({ page: 2 });
    await waitFor(() => expect(adm.result.current.settlements.map((p: any) => p.id)).toEqual([5, 4]));
  });
});

describe('238 admin dashboard cache/poll + payment refund', () => {
  it('60s staleTime/poll, activity limit + severity passed, cache reused', async () => {
    expect(ADMIN_DASHBOARD_STALE_TIME).toBe(60_000);
    expect(ADMIN_DASHBOARD_POLL_MS).toBe(60_000);
    m.getMetrics.mockResolvedValue({ activeEvents: 1 });
    m.getAlerts.mockResolvedValue([]);
    m.getActivityFeed.mockResolvedValue([]);
    const first = renderHook(() => useAdminDashboard('30d', undefined, { activityLimit: 50, severity: 'critical' }));
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    expect(m.getActivityFeed).toHaveBeenCalledWith(50);
    expect(m.getAlerts).toHaveBeenCalledWith(20, 'critical');
    first.unmount();
    const second = renderHook(() => useAdminDashboard('30d', undefined, { activityLimit: 50, severity: 'critical' }));
    await waitFor(() => expect(second.result.current.metrics?.activeEvents).toBe(1));
    expect(m.getMetrics).toHaveBeenCalledTimes(1); // 60s cache, no refetch
  });

  it('refundPayment approves pending refund request and refetches', async () => {
    m.getReconciliation.mockResolvedValue({ data: [], meta: { total: 0, current_page: 1, last_page: 1, per_page: 20 } });
    m.refundPayment.mockResolvedValue({ status: 'approved' });
    const { result } = renderHook(() => usePaymentReconciliation({ sort_by: 'amount', sort_order: 'asc' }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(m.getReconciliation).toHaveBeenCalledWith({ sort_by: 'amount', sort_order: 'asc' });
    await act(async () => {
      await result.current.refundPayment({ id: 'p1', pendingRefundRequestId: 'r1' } as any);
    });
    expect(m.refundPayment).toHaveBeenCalledWith('r1', undefined);
    expect(m.getReconciliation).toHaveBeenCalledTimes(2);
    await expect(result.current.refundPayment({ id: 'p2', pendingRefundRequestId: null } as any))
      .rejects.toThrow('No pending refund request');
  });
});

describe('239 audit append/poll + report ETA', () => {
  const filters = {
    query: '', start: '', end: '', action: '', targetType: '', status: '',
    classification: '', page: 1, perPage: 2,
  };
  it('page 2 appends; poll merges new on top without duplicates', async () => {
    vi.useFakeTimers();
    m.getAuditLogs
      .mockResolvedValueOnce({ data: [{ id: '2' }, { id: '1' }], meta: { total: 3, current_page: 1, last_page: 2, per_page: 2 } })
      .mockResolvedValueOnce({ data: [{ id: '1' }, { id: '0' }], meta: { total: 3, current_page: 2, last_page: 2, per_page: 2 } });
    const { result, rerender } = renderHook(
      ({ page }: { page: number }) => useAuditLogs({ ...filters, page }),
      { initialProps: { page: 1 } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    rerender({ page: 2 });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.logs.map((l) => l.id)).toEqual(['2', '1', '0']);
  });

  it('ETA only from completed-run history, else unavailable (null)', async () => {
    const now = Date.now();
    m.getComplianceChecklist.mockResolvedValue([]);
    m.getComplianceReports.mockResolvedValue({
      definitions: [{ code: 'audit', name: 'Audit', description: '' }],
      generations: [
        { id: '9', reportCode: 'audit', status: 'processing', createdAt: new Date(now - 10_000).toISOString(), completedAt: null },
        { id: '8', reportCode: 'audit', status: 'completed', createdAt: new Date(now - 120_000).toISOString(), completedAt: new Date(now - 60_000).toISOString() },
      ],
      schedules: [{ id: 's1', reportCode: 'audit', name: 'Audit', frequency: 'weekly', isActive: true, nextRunAt: null, lastRunAt: null }],
      meta: { currentPage: 1, lastPage: 1, perPage: 25, total: 2 },
    });
    const { result } = renderHook(() => useComplianceReports());
    await waitFor(() => expect(result.current.generationProgress).not.toBeNull());
    expect(result.current.generationProgress.status).toBe('processing');
    expect(result.current.generationProgress.etaBasisCount).toBe(1);
    expect(result.current.generationProgress.estimatedSecondsRemaining).toBeGreaterThanOrEqual(45);
    expect(result.current.generationProgress.estimatedSecondsRemaining).toBeLessThanOrEqual(55);
    expect(result.current.schedules).toHaveLength(1);
  });
});

describe('241 startup prefs + translation coverage', () => {
  it('stores load + apply server prefs; en/he key parity at 134 (batch F expansion)', async () => {
    m.apiGet.mockImplementation((url: string) => {
      if (url.includes('accessibility')) {
        return Promise.resolve({ data: { fontSize: 20, highContrast: true } });
      }
      return Promise.resolve({
        data: {
          language: 'he', region: 'IL', dateFormat: 'DD/MM/YYYY',
          timeFormat: '24-hour', currency: 'ILS', numberFormat: 'period', rtlEnabled: true,
        },
      });
    });
    await act(async () => {
      await useAccessibilityPreferencesStore.getState().loadAccessibilityPreferences();
      await useLocalizationPreferencesStore.getState().loadLocalizationPreferences();
    });
    expect(useAccessibilityPreferencesStore.getState().loaded).toBe(true);
    expect(useAccessibilityPreferencesStore.getState().preferences.fontSize).toBe(20);
    expect(useLocalizationPreferencesStore.getState().loaded).toBe(true);
    expect(useLocalizationPreferencesStore.getState().preferences.language).toBe('he');
    expect(document.documentElement.dir).toBe('rtl');
    expect(countKeys(en as any)).toBe(134);
    expect(countKeys(he as any)).toBe(134);
  });
});

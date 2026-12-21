import { api } from '../../../lib/api';
import type {
  AdminEvent,
  AdminEventCancelRequest,
  AdminEventFlagRequest,
  AdminPayment,
  AdminSettings,
  AdminUser,
  AdminUserSuspendRequest,
  AdminUserUpdate,
  AuditLog,
  DashboardAlert,
  DashboardMetrics,
} from '../types/admin.types';
import type {
  AdminEventsResponse,
  AdminPaymentsResponse,
  AdminReconciliationResponse,
  AdminSettingsResponse,
  AdminUsersResponse,
  ApiResponse,
  AuditLogsResponse,
} from '../types/api-responses.types';

/**
 * Real admin API client. Reuses the shared axios instance (base URL,
 * Sanctum CSRF, Bearer token from sessionStorage) — same pattern as
 * payoutService and other features.
 */

export interface AdminListFilters {
  sort_by?: string;
  sort_order?: string;
  search?: string;
  role?: string;
  status?: string;
  category?: string;
  paymentMethod?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  perPage?: number;
}

const cleanParams = (filters: AdminListFilters = {}): Record<string, string | number> => {
  const params: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && value !== '') {
      params[key] = value as string | number;
    }
  }
  return params;
};

export const adminApi = {
  // Dashboard
  getMetrics: async (period = '30d', range?: { start?: string; end?: string }): Promise<DashboardMetrics> => {
    const response = await api.get<ApiResponse<DashboardMetrics & { revenue_by_currency?: unknown }>>(
      '/admin/dashboard/metrics',
      { params: range?.start && range?.end ? { start_date: range.start, end_date: range.end } : { period } },
    );
    const data = response.data.data;
    // Backend sends revenue_by_currency (snake) alongside camelCase
    // fields; normalize so the UI never sums across currencies.
    const rawByCurrency = (data.revenueByCurrency ?? data.revenue_by_currency ?? []) as Array<
      Record<string, unknown>
    >;
    return {
      ...data,
      revenueByCurrency: rawByCurrency.map((row) => ({
        currency: String(row.currency ?? 'NGN'),
        gross: String(row.gross ?? row.total ?? '0.00'),
        refunds: row.refunds !== undefined ? String(row.refunds) : undefined,
        net: row.net !== undefined ? String(row.net) : undefined,
        orders: row.orders !== undefined ? Number(row.orders) : undefined,
      })),
    };
  },
  getAlerts: async (limit = 20, severity?: string, offset = 0): Promise<DashboardAlert[]> => {
    const response = await api.get<{ data: DashboardAlert[] }>('/admin/dashboard/alerts', {
      params: { limit, offset, ...(severity ? { severity } : {}) },
    });
    return response.data.data ?? [];
  },
  getActivityFeed: async (limit = 20, offset = 0): Promise<AuditLog[]> => {
    // Step 238: real activity-feed endpoint with limit/offset
    // pagination (was audit-logs with a fixed page size).
    const response = await api.get<AuditLogsResponse>('/admin/dashboard/activity-feed', {
      params: { limit, offset },
    });
    const rows = (response.data.data ?? []) as unknown as Array<Record<string, any>>;
    return rows.map((row) => ({
      ...row,
      userId: row.user?.id ?? row.userId ?? null,
      performedByName: row.performedBy ?? row.user?.name ?? row.performedByName ?? null,
      targetName: row.targetName ?? null,
      complianceClassification: row.complianceClassification ?? null,
      metadata: row.metadata ?? {},
      changedFields: row.changedFields ?? null,
    })) as AuditLog[];
  },

  // Users
  listUsers: async (filters: AdminListFilters = {}): Promise<AdminUsersResponse> => {
    const response = await api.get<AdminUsersResponse>('/admin/users', { params: cleanParams(filters) });
    return response.data;
  },
  getUser: async (id: string): Promise<AdminUser> => {
    const response = await api.get<ApiResponse<AdminUser>>(`/admin/users/${id}`);
    return response.data.data;
  },
  updateUser: async (id: string, payload: AdminUserUpdate): Promise<AdminUser> => {
    const response = await api.patch<ApiResponse<AdminUser>>(`/admin/users/${id}`, payload);
    return response.data.data;
  },
  suspendUser: async (id: string, payload: AdminUserSuspendRequest): Promise<AdminUser> => {
    const response = await api.post<ApiResponse<AdminUser>>(`/admin/users/${id}/suspend`, payload);
    return response.data.data;
  },
  unsuspendUser: async (id: string): Promise<AdminUser> => {
    const response = await api.post<ApiResponse<AdminUser>>(`/admin/users/${id}/unsuspend`);
    return response.data.data;
  },
  bulkUsers: async (payload: { action: 'suspend' | 'unsuspend'; ids: string[]; reason?: string }) => {
    const response = await api.post('/admin/users/bulk', payload);
    return response.data.data as {
      action: string; succeeded: number; failed: number;
      results: Array<{ id: string; ok: boolean; status: number; message?: string | null }>;
    };
  },

  // Events
  listEvents: async (filters: AdminListFilters = {}): Promise<AdminEventsResponse> => {
    const response = await api.get<AdminEventsResponse>('/admin/events', { params: cleanParams(filters) });
    return response.data;
  },
  getEvent: async (id: number): Promise<AdminEvent> => {
    const response = await api.get<ApiResponse<AdminEvent>>(`/admin/events/${id}`);
    return response.data.data;
  },
  /**
   * Approve a pending (draft) event for publication.
   * Assumed contract (parallel backend): POST /admin/events/{id}/approve
   * { reason? } -> { data: AdminEvent }, mirroring flag/unflag/cancel.
   */
  approveEvent: async (id: number, reason?: string): Promise<AdminEvent> => {
    const response = await api.post<ApiResponse<AdminEvent>>(`/admin/events/${id}/approve`, { reason });
    return response.data.data;
  },
  flagEvent: async (id: number, payload: AdminEventFlagRequest): Promise<AdminEvent> => {
    const response = await api.post<ApiResponse<AdminEvent>>(`/admin/events/${id}/flag`, payload);
    return response.data.data;
  },
  unflagEvent: async (id: number, reason?: string): Promise<AdminEvent> => {
    const response = await api.post<ApiResponse<AdminEvent>>(`/admin/events/${id}/unflag`, { reason });
    return response.data.data;
  },
  /**
   * Cancelling an event with paid sales is maker-checker: the API
   * answers 202 {requires_second_approval, approval} and the event is
   * NOT cancelled until a second admin approves. That shape is
   * returned as { pendingApproval: true, message }.
   */
  cancelEvent: async (
    id: number,
    payload: AdminEventCancelRequest,
  ): Promise<AdminEvent | { pendingApproval: true; message: string }> => {
    const response = await api.post<any>(`/admin/events/${id}/cancel`, payload);
    if (response.data?.requires_second_approval) {
      return { pendingApproval: true, message: response.data.message ?? 'Cancellation requires second admin approval.' };
    }
    return response.data.data;
  },

  bulkEvents: async (payload: { action: 'approve' | 'flag' | 'cancel'; ids: number[]; reason?: string }) => {
    const response = await api.post('/admin/events/bulk', payload);
    return response.data.data as {
      action: string; succeeded: number; failed: number;
      results: Array<{ id: number; ok: boolean; pending_approval: boolean; status: number; message?: string | null }>;
    };
  },

  // Payments
  listPayments: async (filters: AdminListFilters = {}): Promise<AdminPaymentsResponse> => {
    const response = await api.get<AdminPaymentsResponse>('/admin/payments', { params: cleanParams(filters) });
    return response.data;
  },
  /**
   * Step 238 payment-refund mutation: approves the payment's real
   * pending refund request via PUT /admin/refunds/{id}/approve.
   * Maker-checker (requester cannot approve) is enforced server-side
   * in RefundService and surfaces as an error here.
   */
  refundPayment: async (pendingRefundRequestId: string, adminNotes?: string) => {
    const response = await api.put(
      `/admin/refunds/${encodeURIComponent(pendingRefundRequestId)}/approve`,
      adminNotes?.trim() ? { admin_notes: adminNotes.trim() } : {},
    );
    return response.data?.data ?? response.data;
  },
  getReconciliation: async (filters: AdminListFilters = {}): Promise<AdminReconciliationResponse> => {
    const response = await api.get<AdminReconciliationResponse>('/admin/payments/reconciliation', {
      params: cleanParams(filters),
    });
    return response.data;
  },

  // Settings
  listSettings: async (filters: AdminListFilters = {}): Promise<AdminSettingsResponse> => {
    const response = await api.get<AdminSettingsResponse>('/admin/settings', { params: cleanParams(filters) });
    return response.data;
  },
  /**
   * Destructive setting changes (e.g. maintenance mode on) are
   * maker-checker: 202 {requires_second_approval, approval}, value
   * unchanged until approved. Returned as { pendingApproval, message }.
   */
  updateSetting: async (
    key: string,
    settingValue: AdminSettings['settingValue'],
  ): Promise<AdminSettings | { pendingApproval: true; message: string }> => {
    const response = await api.put<any>(`/admin/settings/${encodeURIComponent(key)}`, {
      settingValue,
    });
    if (response.data?.requires_second_approval) {
      return { pendingApproval: true, message: response.data.message ?? 'This setting change requires second admin approval.' };
    }
    return response.data.data;
  },

  // Audit
  listAuditLogs: async (filters: AdminListFilters & { action?: string; targetType?: string; target_id?: string } = {}): Promise<AuditLogsResponse> => {
    const response = await api.get<AuditLogsResponse>('/admin/audit-logs', { params: cleanParams(filters) });
    return response.data;
  },

  /**
   * Server-side CSV export. Assumed contract (parallel backend):
   * GET /admin/{users|events|payments}/export?format=csv&<filters>
   * -> text/csv attachment. Callers fall back to paging the list
   * endpoint and building CSV client-side on 404/405/501, so export
   * works whether or not the endpoint has landed.
   */
  exportCsv: async (
    resource: 'users' | 'events' | 'payments',
    filters: AdminListFilters = {},
  ): Promise<{ data: Blob; headers: Record<string, string> }> => {
    const { page: _page, perPage: _perPage, ...rest } = filters;
    const response = await api.get(`/admin/${resource}/export`, {
      params: { ...cleanParams(rest), format: 'csv' },
      responseType: 'blob',
    });
    return response as { data: Blob; headers: Record<string, string> };
  },
};

/** Back-compat thin wrapper used by useAdminAccess. */
export const apiClient = {
  get: async <T = unknown>(url: string): Promise<{ data: T }> => {
    const response = await api.get<T>(url);
    return { data: response.data };
  },
  post: async <T = unknown>(url: string, payload?: unknown): Promise<{ data: T }> => {
    const response = await api.post<T>(url, payload);
    return { data: response.data };
  },
};

export type { AdminPayment };

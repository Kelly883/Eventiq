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
  getMetrics: async (period = '30d'): Promise<DashboardMetrics> => {
    const response = await api.get<ApiResponse<DashboardMetrics>>('/admin/dashboard/metrics', {
      params: { period },
    });
    return response.data.data;
  },
  getAlerts: async (limit = 20): Promise<DashboardAlert[]> => {
    const response = await api.get<{ data: DashboardAlert[] }>('/admin/dashboard/alerts', {
      params: { limit },
    });
    return response.data.data ?? [];
  },
  getActivityFeed: async (limit = 20): Promise<AuditLog[]> => {
    const response = await api.get<AuditLogsResponse>('/admin/audit-logs', {
      params: { perPage: limit },
    });
    return response.data.data ?? [];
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

  // Events
  listEvents: async (filters: AdminListFilters = {}): Promise<AdminEventsResponse> => {
    const response = await api.get<AdminEventsResponse>('/admin/events', { params: cleanParams(filters) });
    return response.data;
  },
  flagEvent: async (id: number, payload: AdminEventFlagRequest): Promise<AdminEvent> => {
    const response = await api.post<ApiResponse<AdminEvent>>(`/admin/events/${id}/flag`, payload);
    return response.data.data;
  },
  unflagEvent: async (id: number, reason?: string): Promise<AdminEvent> => {
    const response = await api.post<ApiResponse<AdminEvent>>(`/admin/events/${id}/unflag`, { reason });
    return response.data.data;
  },
  cancelEvent: async (id: number, payload: AdminEventCancelRequest): Promise<AdminEvent> => {
    const response = await api.post<ApiResponse<AdminEvent>>(`/admin/events/${id}/cancel`, payload);
    return response.data.data;
  },

  // Payments
  listPayments: async (filters: AdminListFilters = {}): Promise<AdminPaymentsResponse> => {
    const response = await api.get<AdminPaymentsResponse>('/admin/payments', { params: cleanParams(filters) });
    return response.data;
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
  updateSetting: async (key: string, settingValue: AdminSettings['settingValue']): Promise<AdminSettings> => {
    const response = await api.put<ApiResponse<AdminSettings>>(`/admin/settings/${encodeURIComponent(key)}`, {
      settingValue,
    });
    return response.data.data;
  },

  // Audit
  listAuditLogs: async (filters: AdminListFilters & { action?: string; targetType?: string } = {}): Promise<AuditLogsResponse> => {
    const response = await api.get<AuditLogsResponse>('/admin/audit-logs', { params: cleanParams(filters) });
    return response.data;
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

import { api } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import type {
  FraudAlert,
  FraudAlertFilters,
  FraudAlertListResponse,
  FraudReviewAction,
  FraudStats,
} from '../types/fraud';

/**
 * The one fraud service for the admin dashboard, built on the shared
 * axios client (auth header, base URL, session-expired handling).
 * The client's baseURL already ends in /api, so paths here start at
 * /admin/... and resolve to /api/admin/fraud/...
 */

export interface ListFraudAlertsParams extends FraudAlertFilters {
  page?: number;
  per_page?: number;
}

function cleanParams(params: ListFraudAlertsParams): Record<string, string | number> {
  const cleaned: Record<string, string | number> = {};
  if (params.search?.trim()) cleaned.search = params.search.trim();
  if (params.status) cleaned.status = params.status;
  if (params.risk_level) cleaned.risk_level = params.risk_level;
  if (params.start_date) cleaned.start_date = params.start_date;
  if (params.end_date) cleaned.end_date = params.end_date;
  if (params.gateway) cleaned.gateway = params.gateway;
  if (params.reason) cleaned.reason = params.reason;
  if (params.sort_by) cleaned.sort_by = params.sort_by;
  if (params.sort_order) cleaned.sort_order = params.sort_order;
  if (params.page) cleaned.page = params.page;
  if (params.per_page) cleaned.per_page = params.per_page;
  return cleaned;
}

export const fraudApi = {
  async listAlerts(params: ListFraudAlertsParams = {}): Promise<FraudAlertListResponse> {
    const response = await api.get<FraudAlertListResponse>('/admin/fraud/alerts', {
      params: cleanParams(params),
    });
    const body = response.data;
    return {
      data: Array.isArray(body?.data) ? body.data : [],
      meta: {
        current_page: body?.meta?.current_page ?? params.page ?? 1,
        last_page: body?.meta?.last_page ?? 1,
        per_page: body?.meta?.per_page ?? params.per_page ?? 15,
        total: body?.meta?.total ?? (Array.isArray(body?.data) ? body.data.length : 0),
      },
    };
  },

  async getAlert(alertId: string | number): Promise<FraudAlert> {
    const response = await api.get<{ data: FraudAlert }>(
      `/admin/fraud/alerts/${encodeURIComponent(String(alertId))}`,
    );
    return response.data.data;
  },

  async getStats(): Promise<FraudStats> {
    const response = await api.get<{ data: FraudStats }>('/admin/fraud/stats');
    return response.data.data;
  },

  async reviewAlert(
    alertId: string | number,
    action: FraudReviewAction,
    note?: string,
  ): Promise<FraudAlert> {
    const payload: { action: FraudReviewAction; note?: string } = { action };
    if (note?.trim()) payload.note = note.trim();
    const response = await api.patch<{ data: FraudAlert }>(
      `/admin/fraud/alerts/${encodeURIComponent(String(alertId))}/review`,
      payload,
    );
    return response.data.data;
  },
};

/**
 * Human-readable message from an API failure, for error states.
 * PRD 302: server 5xx text is never leaked; 403/404/429 map to friendly
 * copy; validation (422) field messages are shown as-is.
 */
export function fraudErrorMessage(error: unknown, fallback: string): string {
  return friendlyErrorMessage(error as never, fallback, {
    403: 'Access Denied. Only admins can view the fraud dashboard.',
    404: 'Transaction not found.',
    429: 'Too many requests. Please wait a moment and try again.',
  });
}

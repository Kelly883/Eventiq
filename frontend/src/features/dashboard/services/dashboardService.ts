import { api } from '../../../lib/api';

/**
 * Organizer dashboard API client — the single place dashboard hooks
 * talk to the backend, so endpoint paths/params live in one file
 * instead of being scattered across hooks.
 *
 * Contract (backend: App\Features\Dashboard\Controllers\DashboardController,
 * bearer-authenticated, throttled per user):
 *   GET   /organizer/dashboard/metrics        (legacy alias of overview)
 *   GET   /organizer/dashboard/events         (paginated, filterable)
 *   GET   /organizer/dashboard/events/{id}    (detail + tier breakdown)
 *   GET   /organizer/dashboard/activity-feed  (paid-order sales activity)
 *   GET   /organizer/dashboard/preferences
 *   PATCH /organizer/dashboard/preferences
 * Money is grouped per currency (`revenueByCurrency`); currencies are
 * never summed into a single-currency total by consumers.
 *
 * Functions return the raw response payload; shape normalization stays
 * in the hooks that own the UI vocabulary.
 */

export interface DashboardMetricsParams {
  dateRange?: string;
  category?: string;
}

export interface DashboardEventsParams {
  status?: string;
  category?: string;
  search?: string;
  page: number;
  perPage: number;
}

export interface DashboardActivityParams {
  eventId?: string;
  tierId?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
}

/** Snake-case payload the preferences endpoint validates. */
export interface DashboardPreferencesPayload {
  default_event_filter?: 'all' | 'upcoming' | 'past' | 'published' | 'draft';
  default_date_range?: 'last_7_days' | 'last_30_days' | 'last_90_days' | 'all_time';
  expanded_event_id?: number | null;
  show_activity_feed?: boolean;
  auto_refresh_enabled?: boolean;
}

export async function fetchDashboardMetrics(params: DashboardMetricsParams) {
  const res = await api.get('/organizer/dashboard/metrics', { params, timeout: 10_000 });
  return res.data;
}

export async function fetchDashboardEvents(params: DashboardEventsParams) {
  const res = await api.get('/organizer/dashboard/events', { params, timeout: 10_000 });
  return res.data;
}

export async function fetchDashboardEventDetail(eventId: string | number) {
  const res = await api.get(
    `/organizer/dashboard/events/${encodeURIComponent(String(eventId))}`,
    { timeout: 10_000 },
  );
  return res.data;
}

export async function fetchDashboardActivityFeed(params: DashboardActivityParams) {
  const res = await api.get('/organizer/dashboard/activity-feed', { params, timeout: 10_000 });
  return res.data;
}

export async function fetchDashboardPreferences() {
  const res = await api.get('/organizer/dashboard/preferences', { timeout: 10_000 });
  return res.data;
}

export async function updateDashboardPreferences(
  payload: DashboardPreferencesPayload,
) {
  const res = await api.patch('/organizer/dashboard/preferences', payload);
  return res.data;
}

/** Organizer event CRUD used by the dashboard mutations. */
export async function fetchOrganizerEvents() {
  const res = await api.get('/organizer/events');
  return res.data;
}

export async function createOrganizerEvent(data: Record<string, unknown>) {
  const res = await api.post('/organizer/events', data);
  return res.data;
}

export async function updateOrganizerEvent(
  id: string | number,
  data: Record<string, unknown>,
) {
  const res = await api.put(
    `/organizer/events/${encodeURIComponent(String(id))}`,
    data,
  );
  return res.data;
}

export async function deleteOrganizerEvent(id: string | number) {
  const res = await api.delete(
    `/organizer/events/${encodeURIComponent(String(id))}`,
  );
  return res.data;
}

export const dashboardService = {
  fetchDashboardMetrics,
  fetchDashboardEvents,
  fetchDashboardEventDetail,
  fetchDashboardActivityFeed,
  fetchDashboardPreferences,
  updateDashboardPreferences,
  fetchOrganizerEvents,
  createOrganizerEvent,
  updateOrganizerEvent,
  deleteOrganizerEvent,
};

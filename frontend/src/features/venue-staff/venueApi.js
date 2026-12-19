import { api } from '../../lib/api';

/**
 * Canonical venue door-staff contract (shared client baseURL ends in
 * /api). Venue is door staff only — there is no venue marketplace.
 *   GET    /venue/events
 *          -> { data: [{id,title,starts_at,ends_at,venue_name,status,
 *                       visibility,tickets_sold,checked_in,access}],
 *               summary: {total_events,upcoming_events,today_events,
 *                         total_checked_in,total_expected}, meta }
 *   GET    /venue/events/{id}            scoped detail (private works)
 *   GET    /venue/events/{eventId}/staff
 *   POST   /venue/events/{eventId}/staff { email }
 *   DELETE /venue/events/{eventId}/staff/{userId}
 * Scoped = events the user owns, is assigned to as door staff, or (for
 * admins) any event — including private and draft events.
 */

export async function fetchVenueEvents({ page = 1, perPage = 50 } = {}) {
  const res = await api.get('/venue/events', { params: { page, per_page: perPage } });
  const rows = res.data?.data ?? res.data?.events ?? [];
  const meta = res.data?.meta ?? {};
  return {
    events: Array.isArray(rows) ? rows : [],
    summary: res.data?.summary ?? null,
    currentPage: Number(meta.current_page ?? page),
    lastPage: Number(meta.last_page ?? 1),
    total: Number(meta.total ?? (Array.isArray(rows) ? rows.length : 0)),
  };
}

export async function fetchVenueEvent(eventId) {
  const res = await api.get(`/venue/events/${eventId}`);
  return res.data?.data ?? res.data;
}

export async function fetchEventStaff(eventId) {
  const res = await api.get(`/venue/events/${eventId}/staff`);
  const rows = res.data?.data ?? res.data?.staff ?? res.data ?? [];
  return Array.isArray(rows) ? rows : [];
}

export async function assignEventStaff(eventId, email) {
  const res = await api.post(`/venue/events/${eventId}/staff`, { email });
  return res.data?.data ?? res.data;
}

export async function removeEventStaff(eventId, userId) {
  await api.delete(`/venue/events/${eventId}/staff/${userId}`);
}

/** Whether this access value lets the user manage door staff. */
export function canManageStaff(access) {
  if (!access) return false;
  if (typeof access === 'string') {
    return /owner|own|organizer|admin|manage/i.test(access);
  }
  if (typeof access === 'object') {
    return Boolean(
      access.can_manage_staff ?? access.can_manage ?? access.is_owner ?? access.is_admin,
    );
  }
  return false;
}

export function accessLabel(access) {
  if (!access) return null;
  if (typeof access === 'string') return access.replace(/_/g, ' ');
  if (access.is_owner) return 'owner';
  if (access.is_admin) return 'admin';
  return access.role || access.type || 'door staff';
}

/** Map an API error to a user-facing message, 422 field errors first. */
export function venueErrorMessage(err, fallback) {
  const data = err?.response?.data;
  const fieldErrors = data?.errors;
  if (fieldErrors && typeof fieldErrors === 'object') {
    const first = Object.values(fieldErrors).flat().find(Boolean);
    if (first) return String(first);
  }
  return data?.message || fallback;
}

import { api } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';

/**
 * Organizer profile API (custom bearer token, handled by lib/api).
 * Profile: GET /organizers/me, PATCH /organizers/me/update.
 * Settings: GET/PUT /organizers/me/profile-settings — only settings that
 * are enforced server-side (visibility flags + ticket-sale notifications).
 */
export const organizerService = {
  getProfile: async () => {
    const res = await api.get('/organizers/me');
    return res.data?.data ?? res.data;
  },

  updateProfile: async (payload) => {
    const res = await api.patch('/organizers/me/update', payload);
    return res.data?.data ?? res.data;
  },

  getProfileSettings: async () => {
    const res = await api.get('/organizers/me/profile-settings');
    return res.data?.data ?? res.data;
  },

  updateProfileSettings: async (payload) => {
    const res = await api.put('/organizers/me/profile-settings', payload);
    return res.data?.data ?? res.data;
  },

  /**
   * Public events for /o/:id (published+public only, server-enforced).
   * Returns the pagination envelope {events, total, limit, offset} so
   * callers can load more (append) instead of capping at the first 20.
   */
  getPublicEvents: async (organizerId, status = 'upcoming', offset = 0, limit = 20, filters = {}) => {
    const res = await api.get(`/organizers/${encodeURIComponent(String(organizerId))}/events`, {
      params: {
        status, limit, offset,
        ...(filters.category ? { category: filters.category } : {}),
        ...(filters.from ? { from: filters.from } : {}),
        ...(filters.to ? { to: filters.to } : {}),
      },
    });
    return {
      events: res.data?.events ?? [],
      total: res.data?.total ?? (res.data?.events?.length ?? 0),
      limit: res.data?.limit ?? limit,
      offset: res.data?.offset ?? offset,
    };
  },

  /** Step 192: follow/unfollow (authenticated, idempotent server-side). */
  followOrganizer: async (organizerId) => {
    const res = await api.post(`/organizers/${encodeURIComponent(String(organizerId))}/follow`);
    return res.data?.data ?? res.data;
  },

  unfollowOrganizer: async (organizerId) => {
    const res = await api.delete(`/organizers/${encodeURIComponent(String(organizerId))}/follow`);
    return res.data?.data ?? res.data;
  },

  /** Step 192: contact form; server mails the organizer, address stays private. */
  contactOrganizer: async (organizerId, { subject, message }) => {
    const res = await api.post(
      `/organizers/${encodeURIComponent(String(organizerId))}/contact`,
      { subject, message },
    );
    return res.data;
  },

  /** Avatar upload (jpeg/png/webp, 5MB; server resizes to 400px). */
  uploadAvatar: async (file) => {
    const fd = new FormData();
    fd.append('avatar', file);
    const res = await api.post('/organizers/me/upload-avatar', fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data?.avatarUrl ?? res.data?.data?.avatarUrl ?? null;
  },

  /**
   * PRD 306: delete the organizer profile only (account stays).
   * Server refuses with 409 + blockers while published upcoming
   * events or pending payouts exist; typed confirmation required.
   */
  deleteProfile: async (confirmation) => {
    const res = await api.delete('/organizers/me/profile', { data: { confirmation } });
    return res.data;
  },

  /** Own profile change history. */
  getProfileAuditLog: async () => {
    const res = await api.get('/organizer/profile/audit-log', {
      params: { per_page: 10 },
    });
    return res.data?.data ?? [];
  },
};

/** Human-readable message from an axios/Laravel error response.
 * PRD 306: raw server 5xx text never leaks; 403/429 map to friendly
 * copy; validation (422) field messages show as-is. */
export function organizerApiError(err, fallback) {
  return friendlyErrorMessage(err, fallback, {
    403: 'Access Denied. You do not have permission to do that.',
    429: 'Too many requests. Please wait a moment and try again.',
    500: 'Something went wrong. Please try again later.',
  });
}

export default organizerService;

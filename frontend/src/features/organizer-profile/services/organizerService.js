import { api } from '../../../lib/api';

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

  /** Public events for /o/:id (published+public only, server-enforced). */
  getPublicEvents: async (organizerId, status = 'upcoming') => {
    const res = await api.get(`/organizers/${organizerId}/events`, {
      params: { status, limit: 20, offset: 0 },
    });
    return res.data?.events ?? [];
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

  /** Own profile change history. */
  getProfileAuditLog: async () => {
    const res = await api.get('/organizer/profile/audit-log', {
      params: { per_page: 10 },
    });
    return res.data?.data ?? [];
  },
};

/** Human-readable message from an axios/Laravel error response. */
export function organizerApiError(err, fallback) {
  const data = err?.response?.data;
  const firstFieldError = data?.errors ? Object.values(data.errors).flat()[0] : null;
  return firstFieldError || data?.message || fallback;
}

export default organizerService;

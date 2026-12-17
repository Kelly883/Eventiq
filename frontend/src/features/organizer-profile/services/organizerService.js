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
};

/** Human-readable message from an axios/Laravel error response. */
export function organizerApiError(err, fallback) {
  const data = err?.response?.data;
  const firstFieldError = data?.errors ? Object.values(data.errors).flat()[0] : null;
  return firstFieldError || data?.message || fallback;
}

export default organizerService;

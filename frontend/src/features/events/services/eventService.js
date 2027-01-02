import { api } from '../../../lib/api';

/**
 * Event discovery + organizer event API client.
 *
 * Public endpoints (no auth, throttle:discovery on the backend):
 *   GET /events                 browse (search/category/sort/page/per_page)
 *   GET /events/{id}            detail
 *   GET /events/{id}/related    related events
 *   GET /categories             discovery categories
 * Organizer endpoints (auth required):
 *   GET    /organizer/events
 *   GET    /organizer/events/{id}
 *   POST   /organizer/events
 *   PATCH  /organizer/events/{id}
 *   DELETE /organizer/events/{id}
 *   POST   /organizer/events/{id}/upload-banner
 *
 * Every method resolves to the response body (Laravel resource envelope,
 * e.g. { data, meta }) and rejects on HTTP/network error so callers can
 * surface failures instead of silently rendering empty state.
 */
export const eventService = {
  // Public discovery
  getPublicEvents: async (params = {}) => {
    const res = await api.get('/events', { params });
    return res.data;
  },
  getPublicEvent: async (eventId) => {
    const res = await api.get(`/events/${encodeURIComponent(String(eventId))}`);
    return res.data;
  },
  getRelatedEvents: async (eventId) => {
    const res = await api.get(
      `/events/${encodeURIComponent(String(eventId))}/related`,
    );
    return res.data;
  },
  getCategories: async () => {
    const res = await api.get('/categories');
    return res.data;
  },

  // Organizer events
  getList: async (params = {}) => {
    const res = await api.get('/organizer/events', { params });
    return res.data;
  },
  getById: async (eventId) => {
    const res = await api.get(
      `/organizer/events/${encodeURIComponent(String(eventId))}`,
    );
    return res.data;
  },
  create: async (payload) => {
    const res = await api.post('/organizer/events', payload);
    return res.data;
  },
  update: async (eventId, payload) => {
    const res = await api.patch(
      `/organizer/events/${encodeURIComponent(String(eventId))}`,
      payload,
    );
    return res.data;
  },
  delete: async (eventId) => {
    const res = await api.delete(
      `/organizer/events/${encodeURIComponent(String(eventId))}`,
    );
    return res.data;
  },
  uploadBanner: async (eventId, formData) => {
    const res = await api.post(
      `/organizer/events/${encodeURIComponent(String(eventId))}/upload-banner`,
      formData,
      // Banner uploads outlast the shared 30s client timeout on a
      // cold free-tier backend (wake + re-encode + DB store).
      { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120_000 },
    );
    return res.data;
  },
};

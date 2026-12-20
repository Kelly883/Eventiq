import { api } from '../../../lib/api';

/**
 * Ticket-delivery transport (backend Features/Delivery):
 *   GET  /tickets/{id}/delivery-status   (throttle:delivery-status)
 *   POST /tickets/{id}/resend-delivery   (throttle:delivery-resend)
 *   GET  /admin/delivery, /admin/delivery/stats
 *   POST /admin/delivery/events/{id}/retry|resend
 * Errors propagate — callers render error states, never fake success.
 */
const enc = (id) => encodeURIComponent(String(id));

export const deliveryService = {
  async getDeliveryStatus(ticketId) {
    const res = await api.get(`/tickets/${enc(ticketId)}/delivery-status`);
    return res.data?.data ?? res.data;
  },

  async resendDelivery(ticketId) {
    const res = await api.post(`/tickets/${enc(ticketId)}/resend-delivery`);
    return res.data?.data ?? res.data;
  },

  async listAdminDeliveryEvents(params = {}) {
    const res = await api.get('/admin/delivery', { params });
    return res.data;
  },

  async getAdminDeliveryStats() {
    const res = await api.get('/admin/delivery/stats');
    return res.data?.data ?? res.data;
  },

  async retryAdminDeliveryEvent(eventId) {
    const res = await api.post(`/admin/delivery/events/${enc(eventId)}/retry`);
    return res.data?.data ?? res.data;
  },

  async resendAdminDeliveryEvent(eventId) {
    const res = await api.post(`/admin/delivery/events/${enc(eventId)}/resend`);
    return res.data?.data ?? res.data;
  },
};

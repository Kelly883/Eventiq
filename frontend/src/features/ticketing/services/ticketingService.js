import { api } from '../../../lib/api';
import { localInputToIso } from '../../pricing/utils';

const numOrNull = (v) => (v === '' || v == null ? null : Number(v));

export const ticketingService = {
  getTicketTiers: async (eventId) => {
    const res = await api.get(`/organizer/events/${eventId}`);
    const data = res.data?.event || res.data?.data || res.data;
    const tiers = data?.ticket_tiers || data?.ticketTiers || data?.tiers || [];
    return { event: data, tiers };
  },
  /**
   * PUT /organizer/events/{event}/ticketing — full tier sync.
   * Every loaded field round-trips: dropping max_per_customer /
   * min_purchase / max_purchase here used to wipe them on an unrelated save.
   * Existing tiers omit quantity (Inventory tab owns stock; backend keeps
   * the stored value when the key is absent).
   */
  updateTicketTiers: async (eventId, tiers, { confirmDeleteSoldTiers = false } = {}) => {
    const payload = {
      confirm_delete_sold_tiers: confirmDeleteSoldTiers,
      tiers: tiers.map((t, idx) => ({
        id: t.id || null,
        event_id: Number(eventId),
        name: t.name,
        // Description is optional (backend: nullable, max 2000); blank
        // clears it instead of failing validation.
        description: t.description?.trim() ? t.description : null,
        benefits_description: t.description?.trim() ? t.description : null,
        price: Number(t.price),
        ...(t.id ? {} : { quantity: numOrNull(t.quantity) }),
        sales_start_date: localInputToIso(t.sales_start_date),
        sales_end_date: localInputToIso(t.sales_end_date),
        is_active: t.is_active ?? true,
        tier_order: idx,
        status: t.status || 'published',
        currency: t.currency || 'NGN',
        max_per_customer: numOrNull(t.max_per_customer),
        min_purchase: numOrNull(t.min_purchase) ?? 1,
        max_purchase: numOrNull(t.max_purchase),
        // Explicit nulls, not omitted keys: omitting meant the backend
        // preserved the stored value, so early-bird pricing / tier image
        // could never be cleared once set.
        early_bird_price: numOrNull(t.early_bird_price),
        early_bird_end_date: localInputToIso(t.early_bird_end_date),
        tier_image_url: t.tier_image_url || null,
      })),
    };
    const res = await api.put(`/organizer/events/${eventId}/ticketing`, payload);
    return res.data;
  },
};

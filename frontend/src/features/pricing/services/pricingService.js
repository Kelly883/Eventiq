import { api } from '../../../lib/api';

/**
 * Pricing windows API (organizer).
 *
 * Contract:
 * - GET    /organizer/events/{id}/pricing-windows        (paginated, cap 50/page)
 * - POST   /organizer/events/{id}/pricing-windows
 * - PUT    /organizer/events/{id}/pricing-windows/{wid}  (full update; also
 *          used for deactivate/reactivate so required-field validation on
 *          the update endpoint is always satisfied)
 * - DELETE /organizer/events/{id}/pricing-windows/{wid}  (soft delete)
 * - POST   /organizer/events/{id}/pricing-windows/{wid}/restore
 * - GET    /organizer/events/{id}/pricing/preview
 *
 * Window fields: window_name, ticket_category_id (+ tier relation),
 * start_date_time, end_date_time, price (> 0), quantity_limit,
 * quantity_sold, is_active, is_currently_active, priority.
 */

const PER_PAGE = 50; // backend list cap
const MAX_PAGES = 100; // safety stop; 5,000 windows is far beyond real use

function extractPage(body) {
  // Laravel paginator: { data: [...], current_page, last_page, total, ... }
  // Resource collection: { data: [...], meta: { current_page, last_page, total } }
  // Plain array / { data: [...] } without pagination metadata.
  if (Array.isArray(body)) return { items: body, lastPage: 1, total: body.length };
  const items = Array.isArray(body?.data) ? body.data : [];
  const meta = body?.meta || body || {};
  const lastPage = Number(meta.last_page) || 1;
  const total = meta.total != null ? Number(meta.total) : items.length;
  return { items, lastPage, total };
}

export const pricingService = {
  /**
   * Fetch every pricing window, following pagination honestly instead of
   * silently truncating at the backend's 50-per-page cap.
   * Returns { windows, total }.
   */
  async getPricingWindows(eventId) {
    const windows = [];
    const seen = new Set();
    let total = 0;
    let page = 1;
    let lastPage = 1;
    do {
      const res = await api.get(`/organizer/events/${eventId}/pricing-windows`, {
        // include_deleted so soft-deleted windows are visible/restorable.
        params: { per_page: PER_PAGE, page, include_deleted: 1 },
      });
      const extracted = extractPage(res.data);
      total = extracted.total;
      lastPage = Math.min(extracted.lastPage, MAX_PAGES);
      for (const win of extracted.items) {
        const key = win?.id ?? JSON.stringify(win);
        if (!seen.has(key)) {
          seen.add(key);
          windows.push(win);
        }
      }
      // Stop if the server returned an empty page before last_page
      // (defends against inconsistent pagination metadata looping).
      if (extracted.items.length === 0) break;
      page += 1;
    } while (page <= lastPage);
    return { windows, total: Math.max(total, windows.length) };
  },

  async createPricingWindow(eventId, payload) {
    const res = await api.post(`/organizer/events/${eventId}/pricing-windows`, payload);
    return res.data?.data || res.data;
  },

  async updatePricingWindow(eventId, windowId, payload) {
    const res = await api.put(
      `/organizer/events/${eventId}/pricing-windows/${windowId}`,
      payload,
    );
    return res.data?.data || res.data;
  },

  async deletePricingWindow(eventId, windowId) {
    const res = await api.delete(`/organizer/events/${eventId}/pricing-windows/${windowId}`);
    return res.data;
  },

  async restorePricingWindow(eventId, windowId) {
    const res = await api.post(
      `/organizer/events/${eventId}/pricing-windows/${windowId}/restore`,
    );
    return res.data?.data || res.data;
  },

  /**
   * Buyer-facing pricing preview from the backend preview endpoint.
   * Normalizes the payload to { windows, tiers, raw } where tiers carry
   * whatever effective-price fields the backend supplies
   * (effective_price / price_source / applied window) and windows use the
   * real API field names. Either list may be empty depending on payload;
   * the preview page derives precedence from windows + event tiers when
   * the backend does not annotate tiers.
   */
  async getPricingPreview(eventId) {
    const res = await api.get(`/organizer/events/${eventId}/pricing/preview`);
    const body = res.data?.data ?? res.data ?? {};

    let windows = [];
    let tiers = [];
    if (Array.isArray(body)) {
      windows = body;
    } else {
      windows =
        body.windows || body.pricing_windows || body.pricingWindows || [];
      tiers =
        body.tiers || body.ticket_tiers || body.ticketTiers || body.categories || [];
      // Some shapes nest windows under each tier.
      if (!windows.length && tiers.length) {
        windows = tiers.flatMap((t) =>
          (t.windows || t.pricing_windows || []).map((w) => ({
            ticket_category_id: t.id,
            ...w,
          })),
        );
      }
    }
    return {
      windows: Array.isArray(windows) ? windows : [],
      tiers: Array.isArray(tiers) ? tiers : [],
      raw: body,
    };
  },
};

export default pricingService;

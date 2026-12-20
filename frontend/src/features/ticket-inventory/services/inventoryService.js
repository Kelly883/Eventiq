import { api } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';

/**
 * Ticket-inventory API — contract verified against the backend
 * (backend/app/Features/Inventory/Routes/api.php + InventoryController):
 *
 *   GET   /organizer/events/{eventId}/inventory/summary
 *         -> { totalCapacity, totalSold, totalAvailable,
 *              utilizationPercentage, lowStockTierCount,
 *              tiers: [{ tierId, tierName, allocated, sold, available, isLowStock }] }
 *   GET   /organizer/events/{eventId}/inventory
 *         -> { tiers: [{ tierId, tierName, basePrice, totalAllocated, totalSold,
 *              totalAvailable, utilizationPercentage, isLowStock,
 *              lowStockThreshold, pricingWindows: [{ windowId, windowName,
 *              quantityLimit, quantitySold, quantityAvailable, isActive, ... }] }] }
 *   PATCH /organizer/events/{eventId}/inventory/adjust
 *         body { tierIdOrWindowId: string, newQuantity: int >= 0, reason?: string <= 500 }
 *         -> { tierId, tierName, newQuantity, previousQuantity, quantityDelta, message }
 *         400 { message, errors: { newQuantity: [...] } } when below sold count
 *         or above event capacity; 403/404 as usual.
 *   GET   /organizer/events/{eventId}/inventory/export?format=csv|json&includeHistory=
 *   GET   /organizer/events/{eventId}/inventory/audit-log?page=&limit=
 *         -> { adjustments: [...], total, page, limit }
 *
 * Errors are NOT swallowed: callers surface the server message. The previous
 * implementation caught failures and returned [] / { success: false }, which
 * made a broken endpoint look like empty inventory.
 */
export const inventoryService = {
  getSummary: async (eventId) => {
    const res = await api.get(`/organizer/events/${eventId}/inventory/summary`);
    return res.data;
  },
  getInventory: async (eventId, params = {}) => {
    const res = await api.get(`/organizer/events/${eventId}/inventory`, { params });
    return res.data;
  },
  adjustInventory: async (eventId, { tierIdOrWindowId, newQuantity, reason } = {}) => {
    const body = { tierIdOrWindowId: String(tierIdOrWindowId), newQuantity };
    if (reason) body.reason = reason;
    const res = await api.patch(`/organizer/events/${eventId}/inventory/adjust`, body);
    return res.data;
  },
  getAuditLogs: async (eventId, params = {}) => {
    const res = await api.get(`/organizer/events/${eventId}/inventory/audit-log`, { params });
    return res.data;
  },
  /** Raw blob response so the caller can save it with the server filename. */
  exportInventory: async (eventId, { format = 'csv', includeHistory = false } = {}) => {
    return api.get(`/organizer/events/${eventId}/inventory/export`, {
      params: { format, includeHistory: includeHistory ? 'true' : 'false' },
      responseType: 'blob',
    });
  },
};

/** Human-readable message from an axios/Laravel error envelope.
 * PRD 300: never surface raw axios/server-5xx text. */
export function inventoryErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  const status = err?.response?.status;
  const data = err?.response?.data;
  if ((status === 400 || status === 422) && data?.errors) {
    const fieldErrors = Object.values(data.errors).flat();
    if (fieldErrors.length) return fieldErrors.join(' ');
  }
  return friendlyErrorMessage(err, fallback);
}

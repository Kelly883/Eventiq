/**
 * Delivery vocabulary shared with backend Features/Delivery
 * (DeliveryEvent statuses) and DeliveryStatusBadge.
 */
export const DELIVERY_STATUSES = Object.freeze([
  'pending',
  'sent',
  'delivered',
  'viewed',
  'failed',
  'bounced',
]);

export const TERMINAL_DELIVERY_STATUSES = Object.freeze([
  'delivered',
  'viewed',
  'bounced',
]);

/**
 * @typedef {Object} DeliveryEvent
 * @property {string} id
 * @property {string} ticket_id
 * @property {string} channel - email | sms | push | wallet
 * @property {string} status - one of DELIVERY_STATUSES
 * @property {string|null} sent_at
 * @property {string|null} delivered_at
 * @property {string|null} failure_reason
 */

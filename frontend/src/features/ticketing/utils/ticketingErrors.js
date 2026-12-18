/**
 * Map Laravel 422 errors from PUT /organizer/events/:id/ticketing onto
 * TicketTierManagementPage field errors (`<field>-<index>`), returning the
 * first message for the toast — never raw JSON.
 * Backend keys: ticketTiers.<i>.<field> (tiers.<i>.<field> tolerated).
 */
const FIELD_MAP = {
  name: 'name',
  description: 'description',
  benefits_description: 'description',
  price: 'price',
  quantity: 'quantity',
  max_per_customer: 'max_per_customer',
  min_purchase: 'min_purchase',
  max_purchase: 'max_purchase',
};

export function mapTicketingErrors(err) {
  const apiErrors = err?.response?.data?.errors;
  const fieldErrors = {};
  let firstMessage = null;

  if (apiErrors && typeof apiErrors === 'object') {
    for (const [key, messages] of Object.entries(apiErrors)) {
      const message = Array.isArray(messages) ? messages[0] : String(messages);
      if (!message) continue;
      if (!firstMessage) firstMessage = message;
      const match = key.match(/^(?:ticketTiers|tiers|ticket_tiers)\.(\d+)\.(\w+)$/);
      if (match && FIELD_MAP[match[2]]) {
        fieldErrors[`${FIELD_MAP[match[2]]}-${match[1]}`] = message;
      }
    }
  }

  return {
    fieldErrors,
    message: firstMessage || err?.response?.data?.message || null,
  };
}

export const MAX_TICKET_TIERS = 10;

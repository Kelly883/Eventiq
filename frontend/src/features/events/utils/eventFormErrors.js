/**
 * Map Laravel 422 validation errors onto EventCreate/EventEdit form fields.
 *
 * Backend keys are snake_case (start_datetime, venue_name, ticket_tiers.0.name);
 * form state is camelCase with tier errors keyed tierName-<i> etc.
 * Returns { fieldErrors, message } where message is the first error overall
 * (for the toast) and fieldErrors is ready to merge into form error state.
 */
const FIELD_MAP = {
  title: 'title',
  description: 'description',
  category: 'category',
  capacity: 'capacity',
  venue_name: 'venueName',
  venue_address: 'venueAddress',
  start_datetime: 'startDate',
  end_datetime: 'endDate',
};

const TIER_FIELD_MAP = {
  name: 'tierName',
  price: 'tierPrice',
  quantity: 'tierQuantity',
};

export function mapEventFormErrors(err) {
  const apiErrors = err?.response?.data?.errors;
  const fieldErrors = {};
  let firstMessage = null;

  if (apiErrors && typeof apiErrors === 'object') {
    for (const [key, messages] of Object.entries(apiErrors)) {
      const message = Array.isArray(messages) ? messages[0] : String(messages);
      if (!message) continue;
      if (!firstMessage) firstMessage = message;

      const tierMatch = key.match(/^ticket_tiers\.(\d+)\.(\w+)$/);
      if (tierMatch && TIER_FIELD_MAP[tierMatch[2]]) {
        fieldErrors[`${TIER_FIELD_MAP[tierMatch[2]]}-${tierMatch[1]}`] = message;
      } else if (FIELD_MAP[key]) {
        fieldErrors[FIELD_MAP[key]] = message;
      }
      // Unmapped keys still surface via `message` in the toast.
    }
  }

  return {
    fieldErrors,
    message: firstMessage || err?.response?.data?.message || null,
  };
}

/**
 * Human label for an organizer event card, from raw status + dates.
 * API maps published->live and archived->past in `status`, raw in `raw_status`.
 */
export function eventStatusLabel(event, now = new Date()) {
  const raw = event?.raw_status || event?.status;
  // Tier 0 first event: submitted, not on sale until an admin approves.
  if (raw === 'pending_review') return 'Pending admin review';
  if (raw === 'draft') return 'Draft';
  if (raw === 'cancelled') return 'Cancelled';
  if (raw === 'archived' || raw === 'past') return 'Past';
  if (raw === 'flagged') return 'Flagged';

  const start = event?.start_datetime ? new Date(event.start_datetime) : null;
  const end = event?.end_datetime ? new Date(event.end_datetime) : null;
  if (end && end < now) return 'Past';
  if (!end && start && start < now) return 'Past';
  if (start && start <= now) return 'Live now';
  return 'Upcoming';
}

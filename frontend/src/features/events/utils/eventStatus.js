/**
 * Organizer event status helpers.
 *
 * The API (EventResource) maps the stored status for display:
 * published -> "live", archived -> "past", and exposes the stored value in
 * `raw_status`. Writes (Store/UpdateEventRequest) only accept the stored
 * values `draft` | `published` — sending "live" is a 422. Always normalize
 * through here before putting a status in a payload or a form control.
 */
export function rawEventStatus(event) {
  const raw = event?.raw_status || event?.status || '';
  if (raw === 'live') return 'published';
  if (raw === 'past') return 'archived';
  return raw;
}

/** Status value safe for a draft/published form control, else ''. */
export function editableEventStatus(event) {
  const raw = rawEventStatus(event);
  return raw === 'draft' || raw === 'published' ? raw : '';
}

/**
 * The status a publish/unpublish toggle should send, or null when the
 * event is in a terminal/other state (archived, cancelled, flagged)
 * that must not be silently resurrected to draft/published.
 */
export function publishToggleStatus(event) {
  const raw = rawEventStatus(event);
  if (raw === 'draft') return 'published';
  if (raw === 'published') return 'draft';
  return null;
}

/** Tier 0 first event awaiting admin approval — not on sale yet. */
export function isPendingReview(event) {
  return rawEventStatus(event) === 'pending_review';
}

/** Display label for a raw status badge; pending_review reads honestly. */
export function eventStatusDisplayLabel(event) {
  const raw = rawEventStatus(event);
  const labels = {
    pending_review: 'Pending admin review',
    published: 'Published',
    draft: 'Draft',
    flagged: 'Flagged',
    cancelled: 'Cancelled',
    archived: 'Archived',
  };
  if (!raw) return 'Unknown status';
  return labels[raw] ?? raw.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

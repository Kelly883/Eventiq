/**
 * Account-bound ticketing draft (audit 2026-12-30 #92).
 *
 * Unsaved tier edits preserved across a session-expiry login redirect
 * live in sessionStorage. The record carries the owning account id
 * and is only restored for that same account: a second organizer
 * signing in in the same tab must never see (or save) the first
 * organizer's unsaved tiers. Legacy unbound drafts (a bare tiers
 * array written before this binding) are discarded, not restored.
 */

export function ticketingDraftKey(eventId) {
  return `ticketing-draft-${eventId}`;
}

/** Persist tiers for `userId`. No user id = no draft (fail closed). */
export function saveTicketingDraft(storage, eventId, userId, tiers) {
  if (userId == null || userId === '' || !Array.isArray(tiers)) return false;
  try {
    storage.setItem(
      ticketingDraftKey(eventId),
      JSON.stringify({ userId: String(userId), tiers }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Read + consume the draft for `userId`. Returns the tiers array only
 * when the stored record belongs to this account; a foreign or legacy
 * unbound record is removed and null is returned. When the current
 * account is not known yet (auth still resolving) the record is left
 * in place for a later read rather than destroyed.
 */
export function consumeTicketingDraft(storage, eventId, userId) {
  let raw;
  try {
    raw = storage.getItem(ticketingDraftKey(eventId));
  } catch {
    return null;
  }
  if (!raw) return null;
  if (userId == null || userId === '') return null;

  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }

  try {
    storage.removeItem(ticketingDraftKey(eventId));
  } catch {
    // Removal failure must not resurrect a foreign draft below.
  }

  if (
    parsed
    && !Array.isArray(parsed)
    && String(parsed.userId ?? '') === String(userId)
    && Array.isArray(parsed.tiers)
  ) {
    return parsed.tiers;
  }
  return null;
}

export function clearTicketingDraft(storage, eventId) {
  try {
    storage.removeItem(ticketingDraftKey(eventId));
  } catch {
    // ignore — nothing else can be done about a throwing store
  }
}

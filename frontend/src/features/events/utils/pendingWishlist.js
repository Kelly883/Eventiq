/**
 * PRD 301: a guest (or expired-session) wishlist click persists the
 * intended action so it can be retried automatically after sign-in,
 * instead of being lost when the sign-in modal redirects to /login.
 * sessionStorage (tab-scoped, survives the login round-trip, never
 * sent anywhere) with a 30-minute TTL so a stale intent cannot fire
 * on a much later, unrelated login.
 */
const KEY = 'eventiq:pending-wishlist';
const TTL_MS = 30 * 60 * 1000;

export function savePendingWishlist(eventId, returnPath) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({
      eventId: Number(eventId),
      action: 'add',
      returnPath: returnPath || null,
      createdAt: Date.now(),
    }));
  } catch { /* storage unavailable: modal still explains sign-in */ }
}

export function peekPendingWishlist() {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Number.isInteger(parsed.eventId) || parsed.eventId <= 0) return null;
    if (Date.now() - (parsed.createdAt || 0) > TTL_MS) {
      sessionStorage.removeItem(KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Read-and-clear: the retry must fire exactly once. */
export function consumePendingWishlist() {
  const pending = peekPendingWishlist();
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
  return pending;
}

export function clearPendingWishlist() {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}

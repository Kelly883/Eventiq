/**
 * Cart ownership binding (session-expiry cart preservation).
 *
 * Session expiry deliberately preserves the cart so a mid-checkout
 * expiry returns to /checkout after login. Without an owner binding,
 * a DIFFERENT user signing in next on this browser would inherit
 * that cart (and it would be pushed to their server cart). The
 * preserved cart is therefore bound to the expiring user's id:
 * the same user logging back in keeps it, a guest cart (no owner)
 * is adopted by whoever signs in next, and a different user
 * starts from their own server cart instead.
 */
export const CART_OWNER_STORAGE_KEY = 'eventiq-cart-owner';

export function getCartOwnerId() {
  try {
    return localStorage.getItem(CART_OWNER_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function setCartOwnerId(userId) {
  if (userId == null || userId === '') return;
  try {
    localStorage.setItem(CART_OWNER_STORAGE_KEY, String(userId));
  } catch {
    // Storage unavailable: the in-memory cart still works for this
    // tab; ownership simply cannot be enforced across the expiry.
  }
}

export function clearCartOwnerId() {
  try {
    localStorage.removeItem(CART_OWNER_STORAGE_KEY);
  } catch {
    // ignore — nothing else can be done about a throwing store
  }
}

/** True when a preserved cart belongs to someone other than `userId`. */
export function cartBelongsToOtherUser(userId) {
  if (userId == null || userId === '') return false;
  const owner = getCartOwnerId();
  return Boolean(owner) && owner !== String(userId);
}

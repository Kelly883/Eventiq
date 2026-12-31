import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { checkoutService } from '../services/checkoutService';
import { useAuthContext } from '../../auth/context/AuthContext';
import { hasAuthToken } from '../../auth/services/authTokenStorage';
import { CART_STORAGE_KEY, clearIdempotencyKey } from '../utils/checkoutFlow';
import { cartBelongsToOtherUser, clearCartOwnerId, setCartOwnerId } from '../utils/cartOwnership';

const CartContext = createContext({
  cart: [],
  loading: false,
  addToCart: (item) => {},
  removeFromCart: (id) => {},
  updateQuantity: (item, quantity) => {},
  clearCart: () => {},
  cartCorrupted: false,
  cartSyncError: null,
  retryCartSync: () => {},
  syncCart: () => {},
  loadCartFromServer: () => {},
});

const readCart = () => {
  try {
    const storedCart = JSON.parse(localStorage.getItem(CART_STORAGE_KEY) || '[]');
    return Array.isArray(storedCart) ? storedCart : [];
  } catch {
    return [];
  }
};

/** PRD 312: distinguish a corrupted stored cart from an empty one. */
const readCartWithStatus = () => {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    if (raw == null) return { cart: [], corrupted: false };
    const storedCart = JSON.parse(raw);
    return Array.isArray(storedCart)
      ? { cart: storedCart, corrupted: false }
      : { cart: [], corrupted: true };
  } catch {
    return { cart: [], corrupted: true };
  }
};

/** Guarded cart persistence: throwing storage must not crash the cart. */
const persistCart = (nextCart) => {
  try {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(nextCart));
  } catch {
    // In-memory cart remains usable for this tab.
  }
};

/** Same event + tier lines merge into one line with summed quantity. */
const mergeCartItem = (cart, item) => {
  const tierId = item.ticket_tier_id ?? item.ticketTierId;
  const index = cart.findIndex((existing) => {
    const existingTierId = existing.ticket_tier_id ?? existing.ticketTierId;
    return (
      tierId != null &&
      Number(existingTierId) === Number(tierId) &&
      Number(existing.event_id ?? existing.eventId ?? item.event_id ?? item.eventId) ===
        Number(item.event_id ?? item.eventId ?? existing.event_id ?? existing.eventId)
    );
  });
  if (index === -1) return [...cart, item];
  return cart.map((existing, i) =>
    i === index
      ? { ...existing, ...item, quantity: (Number(existing.quantity) || 0) + (Number(item.quantity) || 0) }
      : existing,
  );
};

export const CartProvider = ({ children }) => {
  const { user } = useAuthContext() || {};
  const [initialCart] = useState(readCartWithStatus);
  const [cart, setCart] = useState(initialCart.cart);
  const [cartCorrupted, setCartCorrupted] = useState(initialCart.corrupted);
  const [cartSyncError, setCartSyncError] = useState(null);
  const [loading, setLoading] = useState(false);
  const cartRef = useRef(cart);
  cartRef.current = cart;
  const prevUserIdRef = useRef(null);

  // Persist cart to localStorage on every change. This is what lets a
  // guest add tickets, sign in (checkout is auth-gated), and land back on
  // /checkout with the same cart.
  useEffect(() => {
    persistCart(cart);
  }, [cart]);

  const persistToServer = useCallback(async (nextCart) => {
    // Server cart is per authenticated user. Guests keep the cart in
    // localStorage only — syncing as a guest just 401s (and must never
    // look like a session expiry).
    if (!hasAuthToken()) return;
    try {
      await checkoutService.saveCart(nextCart);
      setCartSyncError(null);
    } catch {
      // Server sync failures are non-fatal; localStorage keeps the cart,
      // but PRD 312 surfaces them with a retry instead of hiding them.
      setCartSyncError('sync failed');
    }
  }, []);

  const applyCart = useCallback(
    (nextCart) => {
      setCartCorrupted(false);
      cartRef.current = nextCart;
      setCart(nextCart);
      persistCart(nextCart);
      // Sync the cart we just computed, not the stale pre-update state.
      void persistToServer(nextCart);
    },
    [persistToServer],
  );

  const loadCartFromServer = useCallback(async () => {
    if (!hasAuthToken()) return;
    setLoading(true);
    try {
      const serverCart = await checkoutService.getCart();
      const rows = Array.isArray(serverCart) ? serverCart : serverCart?.data;
      if (cartRef.current.length > 0) {
        // A guest cart built before signing in is the buyer's most
        // recent intent: preserve it and push it up, rather than
        // letting a stale server cart overwrite (or merge-double) it.
        await persistToServer(cartRef.current);
      } else if (Array.isArray(rows) && rows.length > 0) {
        cartRef.current = rows;
        setCart(rows);
        persistCart(rows);
      }
    } catch {
      // Fall back to localStorage cart if the server is unreachable.
      const local = readCart();
      cartRef.current = local;
      setCart(local);
    } finally {
      setLoading(false);
    }
  }, [persistToServer]);

  // Guest -> login: preserve the local cart and reconcile with the
  // server copy. (Logout clears the cart via 'eventiq:cart-cleared'
  // from AuthContext; session expiry deliberately does not, but binds
  // the preserved cart to the expiring user — a different user signing
  // in next must not inherit it or push it to their server cart.)
  useEffect(() => {
    const userId = user?.id ?? null;
    const prevUserId = prevUserIdRef.current;
    prevUserIdRef.current = userId;
    if (userId && userId !== prevUserId) {
      if (cartBelongsToOtherUser(userId)) {
        cartRef.current = [];
        setCart([]);
        persistCart([]);
        clearIdempotencyKey();
      }
      // Guest/same-user cart is now this user's cart.
      setCartOwnerId(userId);
      void loadCartFromServer();
    }
  }, [user?.id, loadCartFromServer]);

  // Explicit logout (this tab or another): drop the in-memory cart so
  // the next user does not inherit it. Storage is already cleared by
  // AuthContext; do not re-sync to the server (token is gone).
  useEffect(() => {
    const handleCartCleared = () => {
      cartRef.current = [];
      setCart([]);
      clearCartOwnerId();
      persistCart([]);
    };
    window.addEventListener('eventiq:cart-cleared', handleCartCleared);
    return () => window.removeEventListener('eventiq:cart-cleared', handleCartCleared);
  }, []);

  const syncCart = useCallback(async () => {
    setLoading(true);
    try {
      await persistToServer(cartRef.current);
    } finally {
      setLoading(false);
    }
  }, [persistToServer]);

  const retryCartSync = useCallback(async () => {
    await persistToServer(cartRef.current);
  }, [persistToServer]);

  const addToCart = useCallback(
    async (item) => {
      applyCart(mergeCartItem(cartRef.current, item));
    },
    [applyCart],
  );

  const removeFromCart = useCallback(
    async (idOrItem) => {
      // Accept a cart line (preferred) or a bare id. Lines restored
      // from the server may have no id — match those by event+tier so
      // removing one line never removes every id-less line.
      const matches = (item) => {
        if (idOrItem && typeof idOrItem === 'object') {
          if (idOrItem.id != null && item.id != null) return item.id === idOrItem.id;
          return (
            String(item.event_id ?? item.eventId ?? '') ===
              String(idOrItem.event_id ?? idOrItem.eventId ?? '') &&
            String(item.ticket_tier_id ?? item.ticketTierId ?? '') ===
              String(idOrItem.ticket_tier_id ?? idOrItem.ticketTierId ?? '')
          );
        }
        return item.id === idOrItem;
      };
      applyCart(cartRef.current.filter((item) => !matches(item)));
    },
    [applyCart],
  );

  const updateQuantity = useCallback(
    async (idOrItem, quantity) => {
      const next = Math.max(1, Math.min(99, Math.floor(Number(quantity) || 1)));
      const matches = (item) => {
        if (idOrItem && typeof idOrItem === 'object') {
          if (idOrItem.id != null && item.id != null) return item.id === idOrItem.id;
          return (
            String(item.event_id ?? item.eventId ?? '') ===
              String(idOrItem.event_id ?? idOrItem.eventId ?? '') &&
            String(item.ticket_tier_id ?? item.ticketTierId ?? '') ===
              String(idOrItem.ticket_tier_id ?? idOrItem.ticketTierId ?? '')
          );
        }
        return item.id === idOrItem;
      };
      applyCart(
        cartRef.current.map((item) =>
          matches(item) ? { ...item, quantity: next } : item,
        ),
      );
    },
    [applyCart],
  );

  const clearCart = useCallback(async () => {
    // A completed purchase ends the checkout attempt: the next cart
    // must mint a fresh idempotency key.
    clearIdempotencyKey();
    applyCart([]);
  }, [applyCart]);

  return (
    <CartContext.Provider
      value={{ cart, loading, addToCart, removeFromCart, updateQuantity, clearCart, cartCorrupted, cartSyncError, retryCartSync, syncCart, loadCartFromServer }}
    >
      {children}
    </CartContext.Provider>
  );
};

export const useCartContext = () => useContext(CartContext);

export { CartContext };

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { checkoutService } from '../services/checkoutService';

const CART_STORAGE_KEY = 'cart';

const CartContext = createContext({
  cart: [],
  loading: false,
  addToCart: (item) => {},
  removeFromCart: (id) => {},
  clearCart: () => {},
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
  const [cart, setCart] = useState(readCart);
  const [loading, setLoading] = useState(false);
  const cartRef = useRef(cart);
  cartRef.current = cart;

  // Persist cart to localStorage on every change. This is what lets a
  // guest add tickets, sign in (checkout is auth-gated), and land back on
  // /checkout with the same cart.
  useEffect(() => {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
  }, [cart]);

  const persistToServer = useCallback(async (nextCart) => {
    try {
      await checkoutService.saveCart(nextCart);
    } catch {
      // Server sync failures are non-fatal; localStorage keeps the cart.
    }
  }, []);

  const applyCart = useCallback(
    (nextCart) => {
      cartRef.current = nextCart;
      setCart(nextCart);
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(nextCart));
      // Sync the cart we just computed, not the stale pre-update state.
      void persistToServer(nextCart);
    },
    [persistToServer],
  );

  const loadCartFromServer = useCallback(async () => {
    setLoading(true);
    try {
      const serverCart = await checkoutService.getCart();
      const rows = Array.isArray(serverCart) ? serverCart : serverCart?.data;
      if (Array.isArray(rows) && rows.length > 0) {
        cartRef.current = rows;
        setCart(rows);
        localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(rows));
      } else if (cartRef.current.length > 0) {
        // Empty server cart must not wipe tickets a guest added before
        // signing in; push the local cart up instead.
        await persistToServer(cartRef.current);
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

  const syncCart = useCallback(async () => {
    setLoading(true);
    try {
      await persistToServer(cartRef.current);
    } finally {
      setLoading(false);
    }
  }, [persistToServer]);

  const addToCart = useCallback(
    async (item) => {
      applyCart(mergeCartItem(cartRef.current, item));
    },
    [applyCart],
  );

  const removeFromCart = useCallback(
    async (id) => {
      applyCart(cartRef.current.filter((item) => item.id !== id));
    },
    [applyCart],
  );

  const clearCart = useCallback(async () => {
    applyCart([]);
  }, [applyCart]);

  return (
    <CartContext.Provider
      value={{ cart, loading, addToCart, removeFromCart, clearCart, syncCart, loadCartFromServer }}
    >
      {children}
    </CartContext.Provider>
  );
};

export const useCartContext = () => useContext(CartContext);

export { CartContext };

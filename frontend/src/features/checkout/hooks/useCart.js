import { useCartContext } from '../context/CartContext';

/**
 * Cart state lives in CartContext (guest localStorage + server sync,
 * single-event rule). This hook is the feature-barrel entry point —
 * it must not fork a second cart.
 */
export function useCart() {
  return useCartContext();
}

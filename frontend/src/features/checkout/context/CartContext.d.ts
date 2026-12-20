import type { Context, ReactElement, ReactNode } from 'react';

/** Cart line as stored by CartContext (localStorage + server sync). */
export interface CartItem {
  id?: string | number;
  ticketTierId: string | number;
  quantity: number;
  unitPrice: number;
  eventTitle: string;
  eventDate: string;
  eventVenue: string;
  tierName: string;
  currency?: string | null;
}

export interface CartContextValue {
  cart: CartItem[];
  loading: boolean;
  addToCart: (item: CartItem) => Promise<void>;
  removeFromCart: (idOrItem: string | number | CartItem) => Promise<void>;
  updateQuantity: (idOrItem: string | number | CartItem, quantity: number) => Promise<void>;
  clearCart: () => Promise<void>;
  cartCorrupted: boolean;
  cartSyncError: string | null;
  retryCartSync: () => Promise<void>;
  syncCart: () => Promise<void>;
  loadCartFromServer: () => Promise<void>;
}

export declare const CartProvider: (props: { children: ReactNode }) => ReactElement;
export declare function useCartContext(): CartContextValue;
export declare const CartContext: Context<CartContextValue>;

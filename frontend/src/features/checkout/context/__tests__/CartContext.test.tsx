import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';

let mockUser: any = null;
vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: mockUser }),
}));
vi.mock('../../../auth/services/authTokenStorage', () => ({
  hasAuthToken: vi.fn(() => false),
}));
vi.mock('../../services/checkoutService', () => ({
  checkoutService: { getCart: vi.fn(), saveCart: vi.fn(async () => ({})) },
}));

import { hasAuthToken } from '../../../auth/services/authTokenStorage';
// @ts-ignore -- JS module without declarations
import { checkoutService } from '../../services/checkoutService';
import { CartProvider, useCartContext } from '../CartContext';

const mockedHasToken = hasAuthToken as unknown as ReturnType<typeof vi.fn>;
const mockedService = checkoutService as unknown as {
  getCart: ReturnType<typeof vi.fn>;
  saveCart: ReturnType<typeof vi.fn>;
};

const ITEM = {
  id: 'event-7-tier-3', event_id: 7, ticket_tier_id: 3, quantity: 2,
  unitPrice: 5000, currency: 'NGN', eventTitle: 'Lagos Live', tierName: 'GA',
};

let ctx: any;
const Capture = () => {
  ctx = useCartContext();
  return <div>{ctx.cart.length}</div>;
};

describe('CartContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    mockUser = null;
    mockedHasToken.mockReturnValue(false);
    mockedService.saveCart.mockResolvedValue({});
    ctx = null;
  });

  it('guest cart is local-only: no server sync attempts', async () => {
    render(<CartProvider><Capture /></CartProvider>);
    await act(async () => { await ctx.addToCart(ITEM); });
    expect(ctx.cart).toHaveLength(1);
    expect(mockedService.saveCart).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('cart') || '[]')).toHaveLength(1);
  });

  it('logout event clears the in-memory and stored cart', async () => {
    localStorage.setItem('cart', JSON.stringify([ITEM]));
    render(<CartProvider><Capture /></CartProvider>);
    expect(ctx.cart).toHaveLength(1);
    await act(async () => {
      window.dispatchEvent(new CustomEvent('eventiq:cart-cleared'));
    });
    expect(ctx.cart).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem('cart') || '[]')).toHaveLength(0);
  });

  it('guest -> login preserves the guest cart and pushes it to the server', async () => {
    localStorage.setItem('cart', JSON.stringify([ITEM]));
    mockedService.getCart.mockResolvedValue({
      data: [{ id: 'stale', event_id: 1, ticket_tier_id: 1, quantity: 1 }],
    });
    const { rerender } = render(<CartProvider><Capture /></CartProvider>);
    expect(ctx.cart).toHaveLength(1);

    mockUser = { id: 'u-1' };
    mockedHasToken.mockReturnValue(true);
    rerender(<CartProvider><Capture /></CartProvider>);

    await waitFor(() => expect(mockedService.saveCart).toHaveBeenCalled());
    // Guest cart wins over the stale server cart (no overwrite, no merge-double).
    expect(ctx.cart).toEqual([ITEM]);
    expect(mockedService.saveCart).toHaveBeenCalledWith([ITEM]);
  });

  it('login with an empty local cart adopts the server cart', async () => {
    mockedService.getCart.mockResolvedValue({ data: [ITEM] });
    const { rerender } = render(<CartProvider><Capture /></CartProvider>);
    mockUser = { id: 'u-1' };
    mockedHasToken.mockReturnValue(true);
    rerender(<CartProvider><Capture /></CartProvider>);
    await waitFor(() => expect(ctx.cart).toEqual([ITEM]));
  });

  it('preserved cart bound to another user is dropped on login, not pushed to their server cart', async () => {
    localStorage.setItem('cart', JSON.stringify([ITEM]));
    localStorage.setItem('eventiq-cart-owner', 'u-previous');
    sessionStorage.setItem('eventiq-checkout-idempotency', JSON.stringify({ key: 'k', fingerprint: 'f' }));
    mockedService.getCart.mockResolvedValue({ data: [] });
    const { rerender } = render(<CartProvider><Capture /></CartProvider>);
    expect(ctx.cart).toHaveLength(1);

    mockUser = { id: 'u-next' };
    mockedHasToken.mockReturnValue(true);
    rerender(<CartProvider><Capture /></CartProvider>);

    await waitFor(() => expect(ctx.cart).toEqual([]));
    expect(JSON.parse(localStorage.getItem('cart') || '[]')).toEqual([]);
    expect(localStorage.getItem('eventiq-cart-owner')).toBe('u-next');
    expect(sessionStorage.getItem('eventiq-checkout-idempotency')).toBeNull();
    expect(mockedService.saveCart).not.toHaveBeenCalledWith([ITEM]);
  });

  it('preserved cart bound to the same user survives login and syncs', async () => {
    localStorage.setItem('cart', JSON.stringify([ITEM]));
    localStorage.setItem('eventiq-cart-owner', 'u-1');
    mockedService.getCart.mockResolvedValue({ data: [] });
    const { rerender } = render(<CartProvider><Capture /></CartProvider>);

    mockUser = { id: 'u-1' };
    mockedHasToken.mockReturnValue(true);
    rerender(<CartProvider><Capture /></CartProvider>);

    await waitFor(() => expect(mockedService.saveCart).toHaveBeenCalledWith([ITEM]));
    expect(ctx.cart).toEqual([ITEM]);
  });

  it('clearCart also clears the idempotency key', async () => {
    localStorage.setItem('cart', JSON.stringify([ITEM]));
    sessionStorage.setItem('eventiq-checkout-idempotency', JSON.stringify({ key: 'k', fingerprint: 'f' }));
    render(<CartProvider><Capture /></CartProvider>);
    await act(async () => { await ctx.clearCart(); });
    expect(ctx.cart).toHaveLength(0);
    expect(sessionStorage.getItem('eventiq-checkout-idempotency')).toBeNull();
  });
});

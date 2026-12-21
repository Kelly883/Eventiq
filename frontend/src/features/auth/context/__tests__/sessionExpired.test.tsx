import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  refreshCsrf: vi.fn(async () => {}),
  showToast: vi.fn(),
}));
vi.mock('../../../../lib/authRoles', () => ({ getUserRoles: () => [], isAdminUser: () => false }));
vi.mock('../../../../lib/userPreferences', () => ({
  loadAndApplyUserPreferences: vi.fn(async () => {}),
  clearUserPreferencesCache: vi.fn(),
  ACCESSIBILITY_DEFAULTS: {
    fontSize: 16, highContrast: false, screenReaderOptimized: false,
    focusIndicatorEnhanced: false, motionReduced: false, lineHeight: 1.5,
    letterSpacing: 0, wordSpacing: 0, colorBlindnessMode: 'none',
  },
}));
vi.mock('../../../offline/services/deviceToken', () => ({
  clearStoredDeviceToken: vi.fn(async () => {}),
}));
const tokenState = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('../../services/authTokenStorage', () => ({
  getAuthToken: vi.fn(() => tokenState.value),
  hasAuthToken: vi.fn(() => Boolean(tokenState.value)),
  setAuthToken: vi.fn(),
  clearAuthToken: vi.fn(),
  isRememberedSession: vi.fn(() => false),
}));

import { api } from '../../../../lib/api';
import { hasAuthToken, clearAuthToken } from '../../services/authTokenStorage';
import { AuthProvider, useAuthContext } from '../AuthContext';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
const mockedHasToken = hasAuthToken as unknown as ReturnType<typeof vi.fn>;
const mockedClearToken = clearAuthToken as unknown as ReturnType<typeof vi.fn>;
const USER = { id: 'u-1', email: 'a@example.com', name: 'Amina', roles: [] };

let ctx: any;
const Capture = () => {
  ctx = useAuthContext();
  return <div>{ctx.user ? ctx.user.email : 'guest'}</div>;
};

describe('session-expired handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    tokenState.value = null;
    mockedHasToken.mockImplementation(() => Boolean(tokenState.value));
    // Clearing the token really clears it.
    mockedClearToken.mockImplementation(() => { tokenState.value = null; });
    mockedApi.get.mockRejectedValue({ response: { status: 401 } });
    ctx = null;
  });

  it('guest session-expired is ignored: no redirect, no recursion crash', async () => {
    const redirects = vi.fn();
    window.addEventListener('eventiq:redirect-login', redirects);
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => {
      // Previously the handler re-dispatched this event and recursed
      // synchronously until the tab died (guest cart verify crash).
      window.dispatchEvent(new CustomEvent('session-expired'));
    });
    expect(redirects).not.toHaveBeenCalled();
    expect(ctx.user).toBeNull();
    window.removeEventListener('eventiq:redirect-login', redirects);
  });

  it('logged-in expiry clears the user once, redirects once, preserves the cart', async () => {
    tokenState.value = 'stored-token';
    mockedApi.get.mockImplementation(async (url: string) => {
      if (url === '/auth/me') return { data: USER };
      throw { response: { status: 404 } };
    });
    localStorage.setItem('cart', JSON.stringify([{ ticket_tier_id: 3, quantity: 1 }]));
    const redirects = vi.fn();
    window.addEventListener('eventiq:redirect-login', redirects);
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => {});
    expect(ctx.user?.email).toBe(USER.email);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-expired'));
      window.dispatchEvent(new CustomEvent('session-expired'));
    });
    expect(ctx.user).toBeNull();
    expect(redirects).toHaveBeenCalledTimes(1);
    // Mid-checkout expiry must not wipe the cart.
    expect(JSON.parse(localStorage.getItem('cart') || '[]')).toHaveLength(1);
    window.removeEventListener('eventiq:redirect-login', redirects);
  });

  it('explicit logout clears the cart so the next user does not inherit it', async () => {
    tokenState.value = 'stored-token';
    mockedApi.get.mockImplementation(async (url: string) => {
      if (url === '/auth/me') return { data: USER };
      throw { response: { status: 404 } };
    });
    mockedApi.post.mockResolvedValue({ data: {} });
    // Push-token unregister fails: logout must still complete.
    mockedApi.delete.mockRejectedValue(new Error('offline'));
    localStorage.setItem('fcm_token', 'push-token-1');
    localStorage.setItem('cart', JSON.stringify([{ ticket_tier_id: 3, quantity: 1 }]));
    sessionStorage.setItem('eventiq-checkout-idempotency', JSON.stringify({ key: 'k', fingerprint: 'f' }));
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => {});
    await act(async () => { await ctx.logout(); });
    expect(mockedApi.delete).toHaveBeenCalledWith('/users/me/push-tokens', {
      data: { token: 'push-token-1' },
    });
    expect(localStorage.getItem('fcm_token')).toBeNull();
    expect(localStorage.getItem('cart')).toBeNull();
    expect(sessionStorage.getItem('eventiq-checkout-idempotency')).toBeNull();
    expect(ctx.user).toBeNull();
  });
});

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  refreshCsrf: vi.fn(async () => true),
  showToast: vi.fn(),
}));
vi.mock('../../../../lib/authRoles', () => ({ getUserRoles: () => [], isAdminUser: () => false }));
vi.mock('../../../../lib/userPreferences', () => ({
  loadAndApplyUserPreferences: vi.fn(async () => {}),
  clearUserPreferencesCache: vi.fn(),
  applyAccessibilityPreferences: vi.fn(),
  applyLanguagePreference: vi.fn(async () => {}),
  cacheDateTimeFormats: vi.fn(),
  ACCESSIBILITY_DEFAULTS: {
    fontSize: 16, highContrast: false, screenReaderOptimized: false,
    focusIndicatorEnhanced: false, motionReduced: false, lineHeight: 1.5,
    letterSpacing: 0, wordSpacing: 0, colorBlindnessMode: 'none',
  },
}));
const tokenState = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('../../services/authTokenStorage', () => ({
  getAuthToken: vi.fn(() => tokenState.value),
  hasAuthToken: vi.fn(() => Boolean(tokenState.value)),
  setAuthToken: vi.fn((token: string) => { tokenState.value = token; }),
  clearAuthToken: vi.fn(() => { tokenState.value = null; }),
  isRememberedSession: vi.fn(() => false),
}));

import { api, showToast } from '../../../../lib/api';
import { clearUserPreferencesCache } from '../../../../lib/userPreferences';
import {
  clearAuthToken,
  setAuthToken,
} from '../../services/authTokenStorage';
import { AuthProvider, useAuthContext } from '../AuthContext';

const mockedApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
};
const mockedShowToast = showToast as unknown as ReturnType<typeof vi.fn>;
const mockedClearPrefs = clearUserPreferencesCache as unknown as ReturnType<typeof vi.fn>;
const mockedSetToken = setAuthToken as unknown as ReturnType<typeof vi.fn>;
const mockedClearToken = clearAuthToken as unknown as ReturnType<typeof vi.fn>;

const USER = { id: 'u-1', email: 'a@example.com', name: 'Amina', roles: [] };
const USER2 = { id: 'u-2', email: 'b@example.com', name: 'Bello', roles: [] };
const CART = [{ ticket_tier_id: 3, quantity: 1 }];

let ctx: any;
const Capture = () => {
  ctx = useAuthContext();
  return <div>{ctx.user ? ctx.user.email : 'guest'}</div>;
};

function mockMe(user: any = USER) {
  mockedApi.get.mockImplementation(async (url: string) => {
    if (url === '/auth/me') return { data: { ...user } };
    throw { response: { status: 404 } };
  });
}

async function renderLoggedIn() {
  tokenState.value = 'stored-token';
  mockMe();
  render(<AuthProvider><Capture /></AuthProvider>);
  await act(async () => {});
  expect(ctx.user?.id).toBe(USER.id);
}

describe('sessions/cookies frontend fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    tokenState.value = null;
    mockedSetToken.mockImplementation((token: string) => { tokenState.value = token; });
    mockedClearToken.mockImplementation(() => { tokenState.value = null; });
    mockedApi.post.mockResolvedValue({ data: {} });
    mockedApi.patch.mockResolvedValue({ data: {} });
    mockedApi.delete.mockResolvedValue({ data: {} });
    ctx = null;
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  it('H1: the 60s /auth/me poll does not reset the idle deadline (warning, then logout)', async () => {
    vi.useFakeTimers();
    tokenState.value = 'stored-token';
    mockMe();
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(ctx.user?.id).toBe(USER.id);

    // 28 minutes of polls, zero user activity: warning must fire.
    await act(async () => { await vi.advanceTimersByTimeAsync(28 * 60 * 1000); });
    expect(mockedApi.get.mock.calls.filter(([u]) => u === '/auth/me').length)
      .toBeGreaterThan(20);
    expect(mockedShowToast).toHaveBeenCalledWith(
      'Session expiring soon', expect.any(String), 'warning',
    );
    expect(mockedApi.post).not.toHaveBeenCalledWith(
      '/auth/logout', null, { skipDeviceToken: true },
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(2 * 60 * 1000); });
    vi.useRealTimers();
    await waitFor(() => expect(ctx.user).toBeNull());
    expect(mockedApi.post).toHaveBeenCalledWith(
      '/auth/logout', null, { skipDeviceToken: true },
    );
  });

  it('H1: real activity resets the idle deadline', async () => {
    vi.useFakeTimers();
    tokenState.value = 'stored-token';
    mockMe();
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60 * 1000); });
    await act(async () => { window.dispatchEvent(new Event('click')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60 * 1000); });
    // 40 min since login, 20 since activity: no warning, no logout.
    expect(mockedShowToast).not.toHaveBeenCalledWith(
      'Session expiring soon', expect.any(String), 'warning',
    );
    expect(ctx.user?.id).toBe(USER.id);

    await act(async () => { await vi.advanceTimersByTimeAsync(8 * 60 * 1000); });
    expect(mockedShowToast).toHaveBeenCalledWith(
      'Session expiring soon', expect.any(String), 'warning',
    );
  });

  it('H1: a hidden tab past the deadline logs out on visibility return', async () => {
    vi.useFakeTimers();
    tokenState.value = 'stored-token';
    mockMe();
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(ctx.user?.id).toBe(USER.id);

    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(31 * 60 * 1000); });
    // Still signed in while hidden — expiry is deferred, not dropped.
    expect(ctx.user?.id).toBe(USER.id);
    expect(mockedApi.post).not.toHaveBeenCalledWith(
      '/auth/logout', null, { skipDeviceToken: true },
    );

    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    vi.useRealTimers();
    await waitFor(() => expect(ctx.user).toBeNull());
    expect(mockedApi.post).toHaveBeenCalledWith(
      '/auth/logout', null, { skipDeviceToken: true },
    );
  });

  it('M4: login clears the stale token first so the fallback cannot resurrect it', async () => {
    tokenState.value = 'stale-token';
    localStorage.setItem('rememberMe', 'true');
    mockedApi.post.mockResolvedValue({ data: {} }); // no user/token -> fallback
    mockedApi.get.mockImplementation(async (url: string) => {
      if (url === '/auth/me') {
        // Backend would happily return the OLD user if the stale
        // bearer were still attached.
        if (tokenState.value === 'stale-token') return { data: USER };
        throw { response: { status: 401 } };
      }
      throw { response: { status: 404 } };
    });
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => {});

    await act(async () => {
      await expect(ctx.login('b@example.com', 'password123')).rejects.toBeTruthy();
    });
    expect(ctx.user).toBeNull();
    expect(tokenState.value).toBeNull();
    expect(localStorage.getItem('rememberMe')).toBeNull();
    // Token cleared before the login POST was dispatched.
    expect(mockedClearToken.mock.invocationCallOrder[0])
      .toBeLessThan(mockedApi.post.mock.invocationCallOrder[0]);
  });

  it('M4: remember-me flag is written only after the token is stored', async () => {
    let flagAtTokenWrite: string | null = 'unset';
    mockedSetToken.mockImplementation((token: string) => {
      flagAtTokenWrite = localStorage.getItem('rememberMe');
      tokenState.value = token;
    });
    mockedApi.post.mockResolvedValue({ data: { user: USER, token: 'tok-1' } });
    mockMe();
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => {});
    await act(async () => { await ctx.login(USER.email, 'password123', true); });
    expect(flagAtTokenWrite).toBeNull();
    expect(localStorage.getItem('rememberMe')).toBe('true');
    expect(ctx.user?.id).toBe(USER.id);
  });

  it('M4: throwing token storage gives a clean error with no partial state', async () => {
    mockedSetToken.mockImplementation(() => {
      throw new Error('Unable to store your session securely in this browser.');
    });
    mockedApi.post.mockResolvedValue({ data: { user: USER, token: 'tok-1' } });
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => {});
    await act(async () => {
      await expect(ctx.login(USER.email, 'password123', true))
        .rejects.toThrow(/Unable to store your session/);
    });
    expect(ctx.user).toBeNull();
    expect(tokenState.value).toBeNull();
    expect(localStorage.getItem('rememberMe')).toBeNull();
  });

  it('M4: throwing remember-me write rolls the token back', async () => {
    const original = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(
      function (this: Storage, key: string, value: string) {
        if (key === 'rememberMe') throw new Error('quota');
        return original.call(this, key, value);
      },
    );
    mockedApi.post.mockResolvedValue({ data: { user: USER, token: 'tok-1' } });
    render(<AuthProvider><Capture /></AuthProvider>);
    await act(async () => {});
    await act(async () => {
      await expect(ctx.login(USER.email, 'password123', true))
        .rejects.toThrow(/Unable to store your session/);
    });
    spy.mockRestore();
    expect(ctx.user).toBeNull();
    expect(tokenState.value).toBeNull();
  });

  it('M1/M2: expiry clears remember-me + prefs, broadcasts cross-tab, preserves cart bound to the user', async () => {
    localStorage.setItem('cart', JSON.stringify(CART));
    localStorage.setItem('rememberMe', 'true');
    const redirects = vi.fn();
    window.addEventListener('eventiq:redirect-login', redirects);
    await renderLoggedIn();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-expired'));
    });

    expect(ctx.user).toBeNull();
    expect(ctx.sessionExpired).toBe(true);
    expect(tokenState.value).toBeNull();
    expect(localStorage.getItem('rememberMe')).toBeNull();
    expect(mockedClearPrefs).toHaveBeenCalled();
    expect(redirects).toHaveBeenCalledTimes(1);
    // Cart preserved, but bound to the expiring user.
    expect(JSON.parse(localStorage.getItem('cart') || '[]')).toEqual(CART);
    expect(localStorage.getItem('eventiq-cart-owner')).toBe(USER.id);
    // Cross-tab broadcast (storage fallback payload).
    const broadcast = JSON.parse(localStorage.getItem('eventiq-session-event') || '{}');
    expect(broadcast.type).toBe('session-expired');
    expect(broadcast.userId).toBe(USER.id);
    window.removeEventListener('eventiq:redirect-login', redirects);
  });

  it('M1: another tab acts on the expiry broadcast (cleanup + modal event + redirect, cart preserved)', async () => {
    localStorage.setItem('cart', JSON.stringify(CART));
    localStorage.setItem('rememberMe', 'true');
    const redirects = vi.fn();
    const modalEvents = vi.fn();
    window.addEventListener('eventiq:redirect-login', redirects);
    window.addEventListener('session-expired', modalEvents);
    await renderLoggedIn();

    const payload = JSON.stringify({
      type: 'session-expired', tabId: 'other-tab', ts: 12345, userId: USER.id,
    });
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event('storage'), {
        key: 'eventiq-session-event', newValue: payload,
      }));
      // BroadcastChannel + storage double delivery of the same event.
      window.dispatchEvent(Object.assign(new Event('storage'), {
        key: 'eventiq-session-event', newValue: payload,
      }));
    });

    expect(ctx.user).toBeNull();
    expect(ctx.sessionExpired).toBe(true);
    expect(localStorage.getItem('rememberMe')).toBeNull();
    expect(mockedClearPrefs).toHaveBeenCalled();
    expect(redirects).toHaveBeenCalledTimes(1);
    // Modal parity: App.jsx listens for this window event.
    expect(modalEvents).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem('cart') || '[]')).toEqual(CART);
    expect(localStorage.getItem('eventiq-cart-owner')).toBe(USER.id);
    window.removeEventListener('eventiq:redirect-login', redirects);
    window.removeEventListener('session-expired', modalEvents);
  });

  it('M2: a different next user does not inherit the preserved cart; the same user keeps it', async () => {
    localStorage.setItem('cart', JSON.stringify(CART));
    await renderLoggedIn();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-expired'));
    });
    expect(JSON.parse(localStorage.getItem('cart') || '[]')).toEqual(CART);

    // Different user signs in: preserved cart is dropped.
    mockedApi.post.mockResolvedValue({ data: { user: USER2, token: 'tok-2' } });
    mockMe(USER2);
    await act(async () => { await ctx.login(USER2.email, 'password123'); });
    expect(ctx.user?.id).toBe(USER2.id);
    expect(localStorage.getItem('cart')).toBeNull();
    expect(localStorage.getItem('eventiq-cart-owner')).toBe(USER2.id);
  });

  it('M2: the same user logging back in keeps the preserved cart', async () => {
    localStorage.setItem('cart', JSON.stringify(CART));
    await renderLoggedIn();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('session-expired'));
    });
    mockedApi.post.mockResolvedValue({ data: { user: USER, token: 'tok-1b' } });
    mockMe(USER);
    await act(async () => { await ctx.login(USER.email, 'password123'); });
    expect(ctx.user?.id).toBe(USER.id);
    expect(JSON.parse(localStorage.getItem('cart') || '[]')).toEqual(CART);
    expect(localStorage.getItem('eventiq-cart-owner')).toBe(USER.id);
  });

  it('M3: server logout runs before the offline wipe and suppresses device-token minting', async () => {
    localStorage.setItem('eventiqDeviceToken', 'device-token-1');
    localStorage.setItem('cart', JSON.stringify(CART));
    let deviceTokenAtLogout: string | null = 'unset';
    mockedApi.post.mockImplementation(async (url: string) => {
      if (url === '/auth/logout') {
        deviceTokenAtLogout = localStorage.getItem('eventiqDeviceToken');
      }
      return { data: {} };
    });
    await renderLoggedIn();
    await act(async () => { await ctx.logout(); });

    expect(mockedApi.post).toHaveBeenCalledWith(
      '/auth/logout', null, { skipDeviceToken: true },
    );
    // Wipe had not run yet when the server logout was dispatched...
    expect(deviceTokenAtLogout).toBe('device-token-1');
    // ...and afterwards the device identity is gone, not resurrected.
    expect(localStorage.getItem('eventiqDeviceToken')).toBeNull();
    expect(localStorage.getItem('cart')).toBeNull();
    expect(localStorage.getItem('eventiq-cart-owner')).toBeNull();
    expect(ctx.user).toBeNull();
  });
});

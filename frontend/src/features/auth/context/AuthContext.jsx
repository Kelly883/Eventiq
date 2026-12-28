import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { api, refreshCsrf, showToast } from '../../../lib/api';
import { getUserRoles, isAdminUser } from '../../../lib/authRoles';
import { getAuthToken, hasAuthToken, setAuthToken, clearAuthToken, isRememberedSession } from '../services/authTokenStorage';
import { clearUserPreferencesCache } from '../../../lib/userPreferences';
import {
  useAccessibilityPreferencesStore,
  useLocalizationPreferencesStore,
} from '../../accessibility-localization/store/preferencesStores';

// Step 241: on startup/login load server accessibility + language
// prefs into their stores (which apply them globally). Failures are
// non-fatal: cached prefs already applied at boot.
const loadStartupPreferences = () => Promise.allSettled([
  useAccessibilityPreferencesStore.getState().loadAccessibilityPreferences(),
  useLocalizationPreferencesStore.getState().loadLocalizationPreferences(),
]);
import { resetAuthScopedStores } from '../services/resetAuthScopedStores';
import { queryClient } from '../../../lib/queryClient';

const AuthContext = createContext(null);

const REMEMBER_ME_KEY = 'rememberMe';
const SESSION_EVENT_KEY = 'eventiq-session-event';

// Unique id per tab, so messages broadcast by this tab are NOT re-treated as if
// they came from another tab. Guards against a self-inflicted hard-reload loop
// when an unauthenticated /auth/me 401 broadcasts 'session-ended'.
const TAB_ID = (() => {
  try {
    return typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  } catch {
    return `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
})();

// Dispatches a same-document event that App.jsx (inside <Router>) listens for to
// perform SPA navigation, avoiding a full page reload / reload loop.
function emitRedirectToLogin({ source }) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('eventiq:redirect-login', { detail: { source: source || 'unknown' } })
  );
}

/**
 * Explicit logout must not leak the cart to the next user on this
 * browser. Session EXPIRY deliberately does not clear it (mid-checkout
 * expiry preserves the cart for the login return). CartProvider listens
 * for 'eventiq:cart-cleared' to drop its in-memory copy too.
 */
export function clearCartStorage() {
  try {
    localStorage.removeItem('cart');
    sessionStorage.removeItem('eventiq-checkout-idempotency');
  } catch {
    // storage unavailable — nothing to clear
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('eventiq:cart-cleared'));
  }
}

/**
 * Wipe offline caches/queue/device identity so the next user on this
 * browser inherits nothing. Dynamic import keeps the offline store
 * out of the auth bundle path; never throws.
 */
async function clearOfflineDataSafe() {
  try {
    const { clearOfflineData } = await import('../../offline/services/clearOfflineData');
    await clearOfflineData();
  } catch {
    // local cleanup must never block logout/redirect
  }
}

function broadcastAuthEvent(type) {
  const payload = JSON.stringify({ type, tabId: TAB_ID, ts: Date.now() });

  // BroadcastChannel API — works across tabs and windows.
  // NOTE: the originating tab's own listener (handleBroadcastMessage) ALSO
  // receives this message, so receivers guard on `tabId !== TAB_ID` for
  // actions that must only affect *other* tabs.
  if ('BroadcastChannel' in window) {
    try {
      const channel = new BroadcastChannel('auth-sync');
      channel.postMessage({ type, tabId: TAB_ID, ts: Date.now() });
      channel.close();
    } catch {
      // Fallback to storage event
    }
  }

  // Fallback / additional sync: localStorage storage event fires on other tabs
  // (not the tab that wrote it — that tab uses window.dispatchEvent instead)
  try {
    localStorage.setItem(SESSION_EVENT_KEY, payload);
    setTimeout(() => {
      try { localStorage.removeItem(SESSION_EVENT_KEY); } catch { /* ignore */ }
    }, 1000);
  } catch {
    // Storage unavailable (private mode): BroadcastChannel above is the
    // remaining cross-tab channel; never let sync break auth actions.
  }
}

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [organizerId, setOrganizerId] = useState(null);
  // Latest user for event handlers registered once (session-expired).
  const userRef = useRef(null);
  userRef.current = user;
  // Re-entrancy guard: handling an expiry must never trigger another.
  const handlingExpiryRef = useRef(false);

  // The organizer row id (bigint) is NOT the user id (UUID) — resolving it
  // via GET /organizers/{userId} 404s / finds the wrong row, which left
  // /my/profile permanently empty. /organizers/me resolves the caller's
  // own organizer profile from the bearer token. Attendees (403) and
  // organizers without a profile row yet (404) simply have no organizerId;
  // a transient failure keeps any previously resolved id.
  const resolveOrganizerId = useCallback(async () => {
    try {
      const res = await api.get('/organizers/me');
      setOrganizerId(res.data?.data?.id ?? res.data?.id ?? null);
    } catch (e) {
      const status = e?.response?.status;
      if (status === 403 || status === 404) {
        setOrganizerId(null);
      }
    }
  }, []);

  const refreshAuth = useCallback(async () => {
    // NOTE: this is a background poll. It must NOT touch `loading` —
    // `loading` gates ProtectedRoute. Setting it true here would hide the
    // dashboard behind a spinner every 60s, and a transient failure would
    // setUser(null) → redirect to login.
    const tokenAtDispatch = getAuthToken();
    const hadTokenAtDispatch = Boolean(tokenAtDispatch);
    try {
      const res = await api.get('/auth/me');
      setUser(res.data);
      setSessionExpired(false);
      await resolveOrganizerId();
    } catch (e) {
      const status = e?.response?.status;
      const hasTokenNow = hasAuthToken();
      if (status === 401 && (!hasTokenNow || hadTokenAtDispatch)) {
        // Only a confirmed 401 means the session is truly expired/invalid.
        // Guard against a stale race: a /auth/me dispatched BEFORE login
        // (no token) that resolves AFTER login stored the token is not a
        // session expiry — ignore it.
        if (tokenAtDispatch && getAuthToken() === tokenAtDispatch) clearAuthToken();
        setUser(null);
        setOrganizerId(null);
        setSessionExpired(true);
      }
      // Any other error (network, timeout, 5xx) is transient — keep the
      // user logged in. The next poll or the next focus/visibility check
      // will re-evaluate.
    }
  }, [resolveOrganizerId]);

  useEffect(() => {
    if (!user) return; // start polling only after authentication
    const interval = setInterval(refreshAuth, 60000);
    return () => clearInterval(interval);
  }, [refreshAuth, user]);

  const fetchCurrentUser = useCallback(async () => {
    const tokenAtDispatch = getAuthToken();
    if (!tokenAtDispatch) { setLoading(false); return; }
    try {
      const res = await api.get('/auth/me');
      const fetchedUser = res.data;
      setUser((prev) => {
        const prevRoles = prev?.roles?.map((r) => r.name).sort().join(',') || '';
        const newRoles = (fetchedUser?.roles || []).map((r) => r.name).sort().join(',') || '';
        if (prev && prevRoles !== newRoles) {
          // Dispatch within same document
          window.dispatchEvent(new Event('role-change'));
          // Broadcast role-change to all tabs
          if ('BroadcastChannel' in window) {
            broadcastAuthEvent('role-change');
          }
        }
        return fetchedUser;
      });
      // Boot/session-restore: apply saved accessibility + language prefs.
      void loadStartupPreferences();
      await resolveOrganizerId();
    } catch (err) {
      const status = err?.response?.status;
      if (status === 401) {
        // Session invalid: drop the dead token (only if it is still the
        // stored one — a fresh login during this request must not be
        // cleared) so reloads don't retry it and later guest requests
        // aren't mistaken for an expired session. No logout broadcast:
        // other tabs may hold a newer session.
        if (getAuthToken() === tokenAtDispatch) clearAuthToken();
        setUser(null);
        setOrganizerId(null);
        // If we HAD a session (focus/visibility/role-change re-check),
        // surface expiry through the usual modal+redirect path. At boot
        // userRef is null, so a dead stored token clears silently.
        if (userRef.current && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('session-expired', {
            detail: { reason: 'auth-me-rejected' },
          }));
        }
        return;
      }
      // Non-401 errors: propagate so UI can handle (e.g., network issues).
      throw err;
    }
  }, [resolveOrganizerId]);

  const logout = useCallback(async () => {
    // Unregister this device's push token first (while still
    // authenticated) so the next user on this browser does not receive
    // this account's pushes. Best-effort: never blocks logout.
    try {
      const pushToken = localStorage.getItem('fcm_token');
      if (pushToken) {
        await api.delete('/users/me/push-tokens', { data: { token: pushToken } });
      }
    } catch {
      // ignore — logout proceeds regardless
    } finally {
      try { localStorage.removeItem('fcm_token'); } catch { /* ignore */ }
    }

    try {
      const deviceToken = typeof window !== 'undefined' && window.EventiqDevice?.getDeviceToken
        ? window.EventiqDevice.getDeviceToken()
        : null;
      if (deviceToken) {
        await api.patch(`/notifications/device-tokens/${deviceToken}/offline-status`, {
          offline_enabled: false,
        });
      }
    } catch {
      // logout must not fail because device-token cleanup did
    }

    // Cached tickets/queue/device identity must not leak to the next
    // user on this browser (includes clearing the device token).
    await clearOfflineDataSafe();

    try {
      await api.post('/auth/logout');
    } catch {
      // Offline / 5xx: the server session may survive until expiry, but the
      // local token MUST still be cleared — otherwise the user stays logged
      // in locally with a live token after clicking Sign Out.
    } finally {
      localStorage.removeItem(REMEMBER_ME_KEY);
      clearAuthToken();
      // Next user on this browser must not inherit this cart.
      clearCartStorage();
      // Nor this user's cached accessibility/language/date-format prefs.
      clearUserPreferencesCache();
      // Nor auth-scoped store data (developer keys/webhooks, payment
      // methods, preferences — PRD 241-243 stores, wired in 249).
      await resetAuthScopedStores();
      setUser(null);
      setSessionExpired(false);
      setOrganizerId(null);
      broadcastAuthEvent('session-ended');
    }
  }, []);

  // Boot/session-restore runs ONCE. It must not live in the effect below:
  // that effect depends on `user`, and fetchCurrentUser() setUser()s a
  // fresh object, which would retrigger the effect and loop /auth/me.
  useEffect(() => {
    fetchCurrentUser()
      .catch((error) => {
        if (error?.response?.status !== 401) {
          console.error('[auth] Unable to restore the current session.', error);
        }
      })
      .finally(() => setLoading(false));
  }, [fetchCurrentUser]);

  useEffect(() => {
    let idleTimer;

    const scheduleRefresh = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(async () => {
        if (!document.hidden) {
          try {
            await fetchCurrentUser();
          } catch {
            // Background refresh failure is non-critical; next cycle will retry.
          }
        }
      }, 300000);
    };

    // IDLE TIMEOUT: Check if user has been inactive for too long.
    // This is a UX convenience — the backend enforces the actual timeout.
    // We clear local state so the user doesn't see stale data.
    let idleLogoutTimer;
    // Matches backend idle limits: 30 minutes normally, 7 days for
    // remember-me sessions (SESSION_REMEMBER_IDLE_TIMEOUT_MINUTES).
    const IDLE_TIMEOUT_MS = isRememberedSession()
      ? 7 * 24 * 60 * 60 * 1000
      : 30 * 60 * 1000;

    let idleWarningTimer;
    const resetIdleTimer = () => {
      if (!user) return;
      clearTimeout(idleLogoutTimer);
      clearTimeout(idleWarningTimer);
      // PRD step 293: warn before the idle logout fires so work is not
      // lost silently; any activity reschedules both timers.
      idleWarningTimer = setTimeout(() => {
        if (!document.hidden) {
          showToast(
            'Session expiring soon',
            'You will be logged out in 2 minutes due to inactivity. Interact with the page to stay signed in.',
            'warning',
          );
        }
      }, Math.max(IDLE_TIMEOUT_MS - 2 * 60 * 1000, 0));
      idleLogoutTimer = setTimeout(() => {
        if (!document.hidden) {
          showToast('Session expired', 'You were logged out due to inactivity.', 'warning');
          logout();
        }
      }, IDLE_TIMEOUT_MS);
    };

    // Track user activity to reset idle timer
    const handleUserActivity = () => {
      resetIdleTimer();
    };

    // Immediate session check when tab gains focus — catches expired sessions
    // from logout in another tab or server-side session expiry.
    // Guard: only fire the toast if we actually HAD a session. Otherwise a
    // guest landing on /login gets spammed on every tab switch.
    const handleFocus = async () => {
      if (!user) return;
      try {
        await fetchCurrentUser();
      } catch (err) {
        const status = err?.response?.status;
        if (status === 401) {
          window.dispatchEvent(new CustomEvent('session-expired'));
        }
      }
    };

    const handleVisibility = async () => {
      if (!user || document.hidden) return;
      try {
        await fetchCurrentUser();
      } catch (err) {
        const status = err?.response?.status;
        if (status === 401) {
          window.dispatchEvent(new CustomEvent('session-expired'));
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('mousemove', scheduleRefresh);
    // Idle timeout: track user activity to reset the idle timer
    window.addEventListener('mousemove', handleUserActivity);
    window.addEventListener('keydown', handleUserActivity);
    window.addEventListener('click', handleUserActivity);
    window.addEventListener('scroll', handleUserActivity, true);
    window.addEventListener('touchstart', handleUserActivity);

    scheduleRefresh();
    resetIdleTimer();

    return () => {
      clearTimeout(idleTimer);
      clearTimeout(idleLogoutTimer);
      clearTimeout(idleWarningTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('mousemove', scheduleRefresh);
      window.removeEventListener('mousemove', handleUserActivity);
      window.removeEventListener('keydown', handleUserActivity);
      window.removeEventListener('click', handleUserActivity);
      window.removeEventListener('scroll', handleUserActivity, true);
      window.removeEventListener('touchstart', handleUserActivity);
    };
  }, [fetchCurrentUser, user, logout]);

  // Listen for session/role changes across tabs (full cross-tab sync)
  useEffect(() => {
    const handleBroadcastMessage = (event) => {
      const fromOtherTab = event?.data?.tabId !== TAB_ID;
      if (event?.data?.type === 'role-change') {
        fetchCurrentUser().catch(() => {
          // Background sync failure is non-critical; user will see updated
          // roles on next focus/visibility check or manual refresh.
        });
      } else if (event?.data?.type === 'session-ended') {
        // Only react to sessions ended in ANOTHER tab. The current tab's own
        // /auth/me 401 already handled local session clearing; self-broadcasts
        // must not trigger a redirect (prevents an infinite reload loop).
        if (!fromOtherTab) return;
        clearAuthToken();
        clearCartStorage();
        clearUserPreferencesCache();
        void resetAuthScopedStores();
        void clearOfflineDataSafe();
        setUser(null);
        setOrganizerId(null);
        showToast('Session ended', 'Your session was terminated in another tab.', 'info');
        emitRedirectToLogin({ source: 'broadcast-session-ended' });
      } else if (event?.data?.type === 'session-established') {
        fetchCurrentUser().catch(() => {
          // Background sync failure is non-critical.
        });
      }
    };

    const handleStorageEvent = (e) => {
      if (e.key === SESSION_EVENT_KEY && e.newValue) {
        try {
          const eventData = JSON.parse(e.newValue);
          // storage events never fire in the tab that wrote them, so this is
          // always from another tab.
          if (eventData.type === 'role-change') {
            fetchCurrentUser().catch(() => {
              // Background sync failure is non-critical.
            });
          } else if (eventData.type === 'session-ended') {
            clearAuthToken();
            clearCartStorage();
            clearUserPreferencesCache();
            void resetAuthScopedStores();
            void clearOfflineDataSafe();
            setUser(null);
            setOrganizerId(null);
            showToast('Session ended', 'Your session was terminated in another tab.', 'info');
            emitRedirectToLogin({ source: 'storage-session-ended' });
          } else if (eventData.type === 'session-established') {
            fetchCurrentUser().catch(() => {
              // Background sync failure is non-critical.
            });
          }
        } catch {
          // ignore parse errors
        }
      } else if (e.key === 'eventiqDeviceToken' && e.newValue) {
        // Sync device token across tabs when it changes in another tab.
        try {
          const newToken = e.newValue;
          if (typeof window !== 'undefined' && window.EventiqDevice?.getDeviceToken) {
            const currentToken = window.EventiqDevice.getDeviceToken();
            if (currentToken !== newToken) {
              localStorage.setItem('eventiqDeviceToken', newToken);
            }
          }
        } catch {
          // ignore token sync failures
        }
      }
    };

    const handleRoleChange = () => {
      fetchCurrentUser().catch(() => {
        // Background sync failure is non-critical.
      });
    };

    const handleSessionExpired = () => {
      // Fired by api.ts when an authenticated 401 survives the CSRF
      // refresh. NEVER re-dispatch 'session-expired' from here: this
      // handler is itself a listener for that event, so re-dispatching
      // recursed synchronously until the tab crashed (the guest-cart
      // verify crash). App.jsx listens for the original event to show
      // the modal; here we only clear auth state and route to login.
      // Guests (never signed in, no token) have no session to expire —
      // ignore the event entirely so guest cart/checkout browsing is
      // never interrupted. The cart is deliberately preserved so a
      // mid-checkout expiry returns to /checkout after login.
      if (handlingExpiryRef.current) return;
      if (!userRef.current && !hasAuthToken()) return;
      handlingExpiryRef.current = true;
      try {
        clearAuthToken();
        setUser(null);
        setOrganizerId(null);
        setSessionExpired(true);
        // Auth-scoped stores belong to the expired session's user too.
        void resetAuthScopedStores();
        // Offline cache/queue belong to the expired session's user.
        void clearOfflineDataSafe();
        emitRedirectToLogin({ source: 'session-expired' });
      } finally {
        // Release on the next tick so a burst of concurrent 401s is
        // handled once, but a later genuine expiry still works.
        setTimeout(() => { handlingExpiryRef.current = false; }, 0);
      }
    };

    window.addEventListener('role-change', handleRoleChange);
    window.addEventListener('session-expired', handleSessionExpired);
    window.addEventListener('storage', handleStorageEvent);

    if ('BroadcastChannel' in window) {
      const channel = new BroadcastChannel('auth-sync');
      channel.addEventListener('message', handleBroadcastMessage);
      return () => {
        channel.close();
        window.removeEventListener('storage', handleStorageEvent);
        window.removeEventListener('role-change', handleRoleChange);
        window.removeEventListener('session-expired', handleSessionExpired);
      };
    }

    return () => {
      window.removeEventListener('storage', handleStorageEvent);
      window.removeEventListener('role-change', handleRoleChange);
      window.removeEventListener('session-expired', handleSessionExpired);
    };
  }, [fetchCurrentUser]);

  const login = useCallback(async (email, password, rememberMe = false, captchaToken = null, twoFactorCode = null) => {
    await refreshCsrf();
    const payload = { email, password, remember_me: rememberMe };
    if (captchaToken) payload.captcha_token = captchaToken;
    // Admin 2FA resubmit after 428 { two_factor_required: true }.
    if (twoFactorCode) payload.two_factor_code = twoFactorCode;
    const response = await api.post('/auth/login', payload);

    localStorage.setItem(REMEMBER_ME_KEY, rememberMe ? 'true' : '');

    const user = response.data?.user;
    const token = response.data?.token;
    // Never carry a previous user's cached queries into this session.
    queryClient.clear();
    if (user && token) {
      // Store the Bearer token so api.ts can attach it to protected requests.
      // Remember-me: localStorage (survives tabs/restarts; server caps at
      // 30d absolute / 7d idle). Otherwise sessionStorage (tab-scoped;
      // 7d absolute / 30min idle). See authTokenStorage for the tradeoff.
      setAuthToken(token, Boolean(rememberMe));
      setUser(user);
      setSessionExpired(false);
      setOrganizerId(null);
      await resolveOrganizerId();
      broadcastAuthEvent('session-established');
      // Login: apply saved accessibility + language prefs immediately.
      void loadStartupPreferences();
      return { user, remember_me: response.data?.remember_me ?? false, token };
    }

    // Fallback: token missing (should not happen with current backend contract)
    // — fall back to /auth/me which may still work if backend sets a session cookie.
    const res = await api.get('/auth/me');
    setUser(res.data);
    setSessionExpired(false);
    setOrganizerId(null);
    await resolveOrganizerId();
    broadcastAuthEvent('session-established');
    return { user: res.data, remember_me: response.data?.remember_me ?? false };
  }, [resolveOrganizerId]);

  const register = useCallback(async (email, password, name, passwordConfirmation = null, options = {}) => {
    await refreshCsrf();
    const res = await api.post('/auth/register', {
      email,
      password,
      password_confirmation: passwordConfirmation ?? password,
      name,
      terms_accepted: options.termsAccepted === true,
      ...(options.captchaToken ? { captcha_token: options.captchaToken } : {}),
    });
    // Register now returns generic 200 to avoid email enumeration (same
    // response whether email existed or was created). Do not auto-login;
    // caller should redirect to /login with the generic message.
    localStorage.removeItem(REMEMBER_ME_KEY);
    return res.data;
  }, []);

  const adminSetup = useCallback(async (name, email, password, passwordConfirmation) => {
    await refreshCsrf();
    const res = await api.post('/auth/admin-setup', {
      name,
      email,
      password,
      password_confirmation: passwordConfirmation,
    });
    return res.data;
  }, []);

  const forgotPassword = useCallback(async (email) => {
    await api.post('/auth/forgot-password', { email });
  }, []);

  // Backend contract (AuthController::resetPassword): token + newPassword
  // only — no email, no password_confirmation. The page already checks the
  // confirmation matches before calling this; extra positional args are
  // accepted for caller compatibility and intentionally not sent.
  // Accepts both (token, newPassword) (PRD step 110) and the legacy
  // (token, email, password) caller shape; email is never sent.
  const resetPassword = useCallback(async (token, emailOrPassword, maybePassword) => {
    const password = maybePassword ?? emailOrPassword;
    await refreshCsrf();
    await api.post('/auth/reset-password', {
      token,
      newPassword: password,
    });
    localStorage.removeItem(REMEMBER_ME_KEY);
    clearAuthToken();
    void resetAuthScopedStores();
    setUser(null);
    setOrganizerId(null);
    // Broadcast session invalidation to all tabs
    broadcastAuthEvent('session-ended');
  }, []);

  const checkAdminAccess = useCallback(() => {
    // Tolerant check via getUserRoles() — accepts legacy `role` string,
    // `roleRelation.name`, and the `roles` pivot (lowercased, deduped).
    // Matches defaultRedirect()/safeRedirectPath() used at login time, so
    // an admin whose pivot row was missing can't get bounced to /dashboard.
    return isAdminUser(user);
  }, [user]);

  const hasRole = useCallback(
    (role) => getUserRoles(user).includes(String(role).toLowerCase()),
    [user],
  );

  const value = useMemo(
    () => ({
      user,
      isAuthenticated: Boolean(user) && !sessionExpired,
      loading,
      checkAdminAccess,
      hasRole,
      login,
      register,
      logout,
      forgotPassword,
      resetPassword,
      refreshAuth,
      sessionExpired,
      setSessionExpired,
      organizerId,
      adminSetup,
    }),
    [user, sessionExpired, loading, checkAdminAccess, hasRole, login, register, logout, forgotPassword, resetPassword, refreshAuth, organizerId, adminSetup],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuthContext = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuthContext must be used within an AuthProvider');
  }
  return ctx;
};

/** PRD step 218 name for the auth hook (alias of useAuthContext). */
export const useAuth = useAuthContext;

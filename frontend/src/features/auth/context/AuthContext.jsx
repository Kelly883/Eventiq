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
import {
  cartBelongsToOtherUser,
  clearCartOwnerId,
  setCartOwnerId,
} from '../../checkout/utils/cartOwnership';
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
  clearCartOwnerId();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('eventiq:cart-cleared'));
  }
}

/** Guarded remember-me flag removal: throwing storage must not break logout/expiry. */
function clearRememberMeFlag() {
  try {
    localStorage.removeItem(REMEMBER_ME_KEY);
  } catch {
    // The token itself is cleared/denylisted separately; a surviving
    // flag alone cannot resurrect a session.
  }
}

/**
 * A cart preserved across session expiry is bound to the expiring
 * user. When a (possibly different) user becomes authenticated, a
 * cart owned by someone else is dropped before it can be shown or
 * pushed to the new user's server cart; a guest/same-user cart is
 * adopted by binding it to this user.
 */
function reconcileCartForUser(userId) {
  if (userId == null || userId === '') return;
  if (cartBelongsToOtherUser(userId)) {
    clearCartStorage();
  }
  setCartOwnerId(userId);
}

function bindPreservedCartToUser(userId) {
  if (userId == null || userId === '') return;
  setCartOwnerId(userId);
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

function broadcastAuthEvent(type, extra = {}) {
  const ts = Date.now();
  const payload = JSON.stringify({ ...extra, type, tabId: TAB_ID, ts });

  // BroadcastChannel API — works across tabs and windows.
  // NOTE: the originating tab's own listener (handleBroadcastMessage) ALSO
  // receives this message, so receivers guard on `tabId !== TAB_ID` for
  // actions that must only affect *other* tabs.
  if ('BroadcastChannel' in window) {
    try {
      const channel = new BroadcastChannel('auth-sync');
      channel.postMessage({ ...extra, type, tabId: TAB_ID, ts });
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
      try {
        // Only remove our own payload — a newer broadcast within the
        // window must not be deleted by this timer.
        if (localStorage.getItem(SESSION_EVENT_KEY) === payload) {
          localStorage.removeItem(SESSION_EVENT_KEY);
        }
      } catch { /* ignore */ }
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
  // Real user activity only (input events / tab return). The 60s
  // /auth/me poll replacing the user object must never move this:
  // idle logout is measured from here, not from effect re-runs.
  const lastActivityRef = useRef(Date.now());
  // BroadcastChannel + storage fallback deliver the same cross-tab
  // event twice; dedupe on the shared tabId+ts.
  const seenBroadcastsRef = useRef(new Set());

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

  // Audit 2026-12-30 #24/#29: identity transitions must reset
  // auth-scoped state, not only logout/expiry. A second user
  // signing in (same tab or another tab, via session-established)
  // previously inherited the first user's Zustand stores
  // (developer keys/webhooks, payment/payout, roles, wishlist,
  // dashboard), React Query cache, offline data and cached prefs
  // until refetches overwrote them. resetAuthScopedStores also
  // clears the query cache. The cart is deliberately preserved
  // here; reconcileCartForUser drops it if it belongs to someone
  // else and adopts it otherwise.
  const resetForIdentityChange = useCallback(async () => {
    clearUserPreferencesCache();
    await Promise.allSettled([resetAuthScopedStores(), clearOfflineDataSafe()]);
  }, []);

  const identityChanged = useCallback((nextUserId) => {
    const prevId = userRef.current?.id;
    return prevId != null && nextUserId != null && String(prevId) !== String(nextUserId);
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
      // NOTE: a successful poll is NOT user activity — it must not
      // move lastActivityRef or the idle timeout can never fire.
      if (identityChanged(res.data?.id)) {
        await resetForIdentityChange();
        setOrganizerId(null);
      }
      reconcileCartForUser(res.data?.id);
      setUser(res.data);
      setSessionExpired(false);
      await resolveOrganizerId();
    } catch (e) {
      const status = e?.response?.status;
      if (status === 401) {
        // Only a confirmed 401 means the session is truly expired/invalid.
        // Guard against stale races: a /auth/me dispatched before a
        // login/logout that resolves after the stored token changed
        // says nothing about the current session — ignore it.
        const tokenNow = getAuthToken();
        const sessionChanged = hadTokenAtDispatch
          ? tokenNow !== tokenAtDispatch
          : Boolean(tokenNow);
        if (!sessionChanged && typeof window !== 'undefined') {
          // Full expiry cleanup (remember-me, prefs, stores, offline,
          // cart binding, cross-tab broadcast, modal + redirect)
          // lives in the session-expired handler — one path for
          // every expiry source, no partial poll-only cleanup.
          window.dispatchEvent(new CustomEvent('session-expired', {
            detail: { reason: 'auth-me-poll-rejected' },
          }));
        }
      }
      // Any other error (network, timeout, 5xx) is transient — keep the
      // user logged in. The next poll or the next focus/visibility check
      // will re-evaluate.
    }
  }, [resolveOrganizerId, identityChanged, resetForIdentityChange]);

  useEffect(() => {
    if (!user) return; // start polling only after authentication
    const interval = setInterval(refreshAuth, 60000);
    return () => clearInterval(interval);
  }, [refreshAuth, user]);

  const fetchCurrentUser = useCallback(async () => {
    const tokenAtDispatch = getAuthToken();
    if (!tokenAtDispatch) {
      // Audit 2026-12-30 #29: token removed in another tab must
      // not leave a stale signed-in user (and their auth-scoped
      // stores) in this tab.
      if (userRef.current) {
        setUser(null);
        setOrganizerId(null);
        void resetForIdentityChange();
      }
      setLoading(false);
      return;
    }
    try {
      const res = await api.get('/auth/me');
      const fetchedUser = res.data;
      // Cross-tab session-established for a DIFFERENT user: wipe
      // the previous identity's stores/cache/offline/prefs BEFORE
      // the new user is set, so nothing of theirs renders.
      if (identityChanged(fetchedUser?.id)) {
        await resetForIdentityChange();
        setOrganizerId(null);
      }
      reconcileCartForUser(fetchedUser?.id);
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
        // A fresh login during this request must not be expired by a
        // stale 401 for the previous token.
        if (getAuthToken() !== tokenAtDispatch) return;
        // If we HAD a session (focus/visibility/role-change re-check),
        // surface expiry through the usual full-cleanup modal+redirect
        // path (which also broadcasts to other tabs).
        if (userRef.current && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('session-expired', {
            detail: { reason: 'auth-me-rejected' },
          }));
          return;
        }
        // Boot with a dead stored token: clear silently (no modal /
        // redirect for a guest landing), but with the same cleanup
        // parity — remember-me flag, cached prefs, auth-scoped
        // stores and offline data must not leak to the next user.
        // The cart is preserved; its owner binding (set at expiry /
        // login) decides whether the next user may inherit it.
        clearAuthToken();
        clearRememberMeFlag();
        clearUserPreferencesCache();
        void resetAuthScopedStores();
        void clearOfflineDataSafe();
        setUser(null);
        setOrganizerId(null);
        return;
      }
      // Non-401 errors: propagate so UI can handle (e.g., network issues).
      throw err;
    }
  }, [resolveOrganizerId, identityChanged, resetForIdentityChange]);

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
      // Read the stored token directly (no window global, and no
      // minting a fresh identity just to mark it offline).
      const deviceToken = localStorage.getItem('eventiqDeviceToken');
      if (deviceToken) {
        await api.patch(`/notifications/device-tokens/${deviceToken}/offline-status`, {
          offline_enabled: false,
        });
      }
    } catch {
      // logout must not fail because device-token cleanup did
    }

    // Server logout BEFORE the offline wipe, and with device-token
    // minting suppressed: previously the wipe cleared the device
    // identity and then the logout request's interceptor minted a
    // fresh one (localStorage + IndexedDB), resurrecting it for the
    // next user on this browser. Either ordering or suppression
    // alone would fix it; both together also cover a logout request
    // issued after any future wipe.
    try {
      await api.post('/auth/logout', null, { skipDeviceToken: true });
    } catch {
      // Offline / 5xx: the server session may survive until expiry, but the
      // local token MUST still be cleared — otherwise the user stays logged
      // in locally with a live token after clicking Sign Out.
    }

    // Cached tickets/queue/device identity must not leak to the next
    // user on this browser (includes clearing the device token).
    try {
      await clearOfflineDataSafe();
    } finally {
      clearRememberMeFlag();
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

  // IDLE TIMEOUT + activity tracking.
  //
  // The deadline is computed from lastActivityRef, which ONLY real
  // user activity moves (input events, tab return). This effect is
  // keyed on the authenticated user's id — NOT the user object — so
  // the 60s /auth/me poll replacing the user object cannot reset
  // the idle clock (previously every poll re-ran this effect and
  // rescheduled the logout, so idle logout never fired while the
  // tab stayed open). Backend poll activity is the backend slice's
  // concern; the frontend deadline here is independent of it.
  const authSessionKey = user ? (user.id ?? 'authenticated') : null;
  useEffect(() => {
    if (!authSessionKey) return undefined;

    // A new authenticated session (login/restore/user switch) starts
    // its idle clock now. Same-user poll refreshes do not re-run
    // this effect, so they cannot move the deadline.
    lastActivityRef.current = Date.now();
    let warnedForDeadline = null;
    let refreshTimer;
    let idleWarningTimer;
    let idleLogoutTimer;
    let disposed = false;
    let idleExpiryFired = false;

    // Matches backend idle limits: 30 minutes normally, 7 days for
    // remember-me sessions (SESSION_REMEMBER_IDLE_TIMEOUT_MINUTES).
    const idleTimeoutMs = () => (isRememberedSession()
      ? 7 * 24 * 60 * 60 * 1000
      : 30 * 60 * 1000);
    const idleDeadline = () => lastActivityRef.current + idleTimeoutMs();

    const scheduleRefresh = () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(async () => {
        if (!document.hidden) {
          try {
            await fetchCurrentUser();
          } catch {
            // Background refresh failure is non-critical; next cycle will retry.
          }
        }
      }, 300000);
    };

    const expireIdleSession = () => {
      // focus + visibilitychange both fire on tab return.
      if (disposed || idleExpiryFired) return;
      idleExpiryFired = true;
      showToast('Session expired', 'You were logged out due to inactivity.', 'warning');
      void logout();
    };

    const showIdleWarning = (deadline) => {
      if (document.hidden || warnedForDeadline === deadline) return;
      warnedForDeadline = deadline;
      showToast(
        'Session expiring soon',
        'You will be logged out in 2 minutes due to inactivity. Interact with the page to stay signed in.',
        'warning',
      );
    };

    // Schedule warning + logout from the activity-based deadline,
    // however far in the future/past that deadline now is.
    const scheduleIdleTimers = () => {
      clearTimeout(idleWarningTimer);
      clearTimeout(idleLogoutTimer);
      const deadline = idleDeadline();
      const now = Date.now();
      if (now >= deadline) {
        // Past the deadline: a visible tab logs out now; a hidden
        // tab defers to visibility return (below) instead of
        // silently dropping the expiry, which is what the old
        // `if (!document.hidden)` timer callback did.
        if (!document.hidden) expireIdleSession();
        return;
      }
      const warningAt = deadline - 2 * 60 * 1000;
      if (now >= warningAt) {
        showIdleWarning(deadline);
      } else {
        idleWarningTimer = setTimeout(() => showIdleWarning(deadline), warningAt - now);
      }
      idleLogoutTimer = setTimeout(() => {
        if (!document.hidden) {
          expireIdleSession();
        }
        // Hidden: do nothing now — handleVisibility enforces the
        // deadline the moment the tab returns, even if this timer
        // was throttled and never fired while hidden.
      }, deadline - now);
    };

    const handleUserActivity = () => {
      // First interaction AFTER the deadline must not resurrect the
      // session (e.g. timers throttled in a hidden/background tab).
      if (Date.now() >= idleDeadline()) {
        if (!document.hidden) expireIdleSession();
        return;
      }
      lastActivityRef.current = Date.now();
      warnedForDeadline = null;
      scheduleIdleTimers();
    };

    // Returning to the tab: enforce a deadline that passed while
    // hidden BEFORE any session re-check or activity reset, then
    // treat the return itself as activity and re-check the session
    // (catches logout/expiry in another tab or server-side).
    const handleReturnToTab = async () => {
      if (document.hidden) return;
      if (Date.now() >= idleDeadline()) {
        expireIdleSession();
        return;
      }
      lastActivityRef.current = Date.now();
      warnedForDeadline = null;
      scheduleIdleTimers();
      try {
        await fetchCurrentUser();
      } catch (err) {
        const status = err?.response?.status;
        if (status === 401 && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('session-expired'));
        }
      }
    };
    const handleVisibility = () => { void handleReturnToTab(); };
    const handleFocus = () => { void handleReturnToTab(); };
    const handleMouseMove = () => {
      scheduleRefresh();
      handleUserActivity();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('keydown', handleUserActivity);
    window.addEventListener('click', handleUserActivity);
    window.addEventListener('scroll', handleUserActivity, true);
    window.addEventListener('touchstart', handleUserActivity);

    scheduleRefresh();
    scheduleIdleTimers();

    return () => {
      disposed = true;
      clearTimeout(refreshTimer);
      clearTimeout(idleWarningTimer);
      clearTimeout(idleLogoutTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('keydown', handleUserActivity);
      window.removeEventListener('click', handleUserActivity);
      window.removeEventListener('scroll', handleUserActivity, true);
      window.removeEventListener('touchstart', handleUserActivity);
    };
  }, [fetchCurrentUser, authSessionKey, logout]);

  // Listen for session/role changes across tabs (full cross-tab sync)
  useEffect(() => {
    /**
     * THE session-expiry cleanup path, identical whichever source
     * detected the expiry (api 401, /auth/me poll/focus re-check, or
     * another tab's broadcast): token, remember-me flag, cached
     * user preferences, auth-scoped stores (incl. wishlist/dashboard),
     * offline data, cart bound to the expiring user (preserved, not
     * cleared), modal + redirect, and — for a locally detected
     * expiry — a cross-tab broadcast so other tabs clean up too
     * instead of sitting on a dead session until their next poll.
     */
    const handleExpiry = ({ source, expiringUserId = null, broadcast = false }) => {
      if (handlingExpiryRef.current) return;
      // Guests (never signed in, no token) have no session to expire —
      // ignore entirely so guest cart/checkout browsing is never
      // interrupted. This also dedupes the BroadcastChannel+storage
      // double delivery: the second copy finds no user and no token.
      if (!userRef.current && !hasAuthToken()) return;
      handlingExpiryRef.current = true;
      try {
        const userId = expiringUserId ?? userRef.current?.id ?? null;
        // Preserve the cart for the login return, bound to this user
        // so a different next user does not inherit it.
        bindPreservedCartToUser(userId);
        clearAuthToken();
        clearRememberMeFlag();
        clearUserPreferencesCache();
        setUser(null);
        setOrganizerId(null);
        setSessionExpired(true);
        void resetAuthScopedStores();
        void clearOfflineDataSafe();
        if (broadcast) {
          broadcastAuthEvent('session-expired', { userId });
        }
        if (source === 'cross-tab') {
          // App.jsx shows the expiry modal off the window event;
          // dispatch it so this tab gets the same modal as the tab
          // that detected the expiry. Safe from recursion: the
          // handlingExpiryRef guard above is still held, so our own
          // listener ignores this dispatch.
          window.dispatchEvent(new CustomEvent('session-expired', {
            detail: { reason: 'cross-tab-session-expired' },
          }));
        }
        emitRedirectToLogin({ source });
      } finally {
        // Release on the next tick so a burst of concurrent 401s is
        // handled once, but a later genuine expiry still works.
        setTimeout(() => { handlingExpiryRef.current = false; }, 0);
      }
    };

    const handleSessionEndedCrossTab = (source) => {
      if (!userRef.current && !hasAuthToken()) return;
      // Explicit logout elsewhere: full cleanup including the cart
      // (unlike expiry, which preserves it bound to its owner).
      clearAuthToken();
      clearRememberMeFlag();
      clearCartStorage();
      clearUserPreferencesCache();
      void resetAuthScopedStores();
      void clearOfflineDataSafe();
      setUser(null);
      setOrganizerId(null);
      setSessionExpired(false);
      showToast('Session ended', 'Your session was terminated in another tab.', 'info');
      emitRedirectToLogin({ source });
    };

    const handleCrossTabEvent = (eventData, source) => {
      if (!eventData?.type) return;
      // Only react to events from ANOTHER tab. Self-broadcasts must
      // not trigger a redirect (prevents an infinite reload loop).
      if (eventData.tabId === TAB_ID) return;
      // BroadcastChannel and the storage fallback both deliver the
      // same event; handle each broadcast once.
      const dedupeKey = `${eventData.tabId}:${eventData.ts}:${eventData.type}`;
      if (seenBroadcastsRef.current.has(dedupeKey)) return;
      seenBroadcastsRef.current.add(dedupeKey);
      if (seenBroadcastsRef.current.size > 50) {
        seenBroadcastsRef.current.delete(seenBroadcastsRef.current.values().next().value);
      }

      if (eventData.type === 'role-change' || eventData.type === 'session-established') {
        fetchCurrentUser().catch(() => {
          // Background sync failure is non-critical; user will see updated
          // roles on next focus/visibility check or manual refresh.
        });
      } else if (eventData.type === 'session-ended') {
        handleSessionEndedCrossTab(source);
      } else if (eventData.type === 'session-expired') {
        handleExpiry({
          source: 'cross-tab',
          expiringUserId: eventData.userId ?? null,
          broadcast: false,
        });
      }
    };

    const handleBroadcastMessage = (event) => {
      handleCrossTabEvent(event?.data, 'broadcast-session-ended');
    };

    const handleStorageEvent = (e) => {
      if (e.key === SESSION_EVENT_KEY && e.newValue) {
        try {
          // storage events never fire in the tab that wrote them, so
          // this is always from another tab.
          handleCrossTabEvent(JSON.parse(e.newValue), 'storage-session-ended');
        } catch {
          // ignore parse errors
        }
      } else if (e.key === 'eventiqDeviceToken' && e.newValue) {
        // Sync device token across tabs when it changes in another tab.
        try {
          const newToken = e.newValue;
          if (localStorage.getItem('eventiqDeviceToken') !== newToken) {
            localStorage.setItem('eventiqDeviceToken', newToken);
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
      // Fired by api.ts on an authenticated bearer 401, and by the
      // /auth/me poll/focus re-checks above. NEVER re-dispatch
      // 'session-expired' from here for a local expiry: this handler
      // is itself a listener for that event, so re-dispatching
      // recursed synchronously until the tab crashed (the guest-cart
      // verify crash). App.jsx listens for the original event to
      // show the modal.
      handleExpiry({ source: 'session-expired', broadcast: true });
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
    // Clear any previous session BEFORE the attempt: the login
    // request must not carry a stale bearer, and the token-missing
    // fallback below must not resurrect the previous user via
    // /auth/me if this login does not itself establish a session.
    // clearAuthToken denylists a token whose removal throws, so it
    // cannot be attached again even then.
    clearAuthToken();
    clearRememberMeFlag();
    setUser(null);
    setOrganizerId(null);
    setSessionExpired(false);
    // Never carry a previous user's cached queries into this session.
    queryClient.clear();
    // Audit 2026-12-30 #24/#29: nor their auth-scoped stores,
    // offline data or cached preferences. Awaited before the
    // attempt so a failed login cannot leave the previous
    // identity's data on screen either; the cart is preserved
    // and reconciled against the new user below.
    await resetForIdentityChange();

    await refreshCsrf();
    const payload = { email, password, remember_me: rememberMe };
    if (captchaToken) payload.captcha_token = captchaToken;
    // Admin 2FA resubmit after 428 { two_factor_required: true }.
    if (twoFactorCode) payload.two_factor_code = twoFactorCode;
    const response = await api.post('/auth/login', payload);

    const user = response.data?.user;
    const token = response.data?.token;
    if (user && token) {
      // Store the Bearer token FIRST (throws a clean error and
      // leaves no usable token if storage rejects it), and only
      // then the remember-me flag: a throwing store must produce a
      // clean login error with no partial state — no flag without
      // a token, no signed-in user without a stored session.
      // Remember-me: localStorage (survives tabs/restarts; server caps at
      // 30d absolute / 7d idle). Otherwise sessionStorage (tab-scoped;
      // 7d absolute / 30min idle). See authTokenStorage for the tradeoff.
      setAuthToken(token, Boolean(rememberMe));
      try {
        localStorage.setItem(REMEMBER_ME_KEY, rememberMe ? 'true' : '');
      } catch {
        clearAuthToken();
        throw new Error(
          'Unable to store your session securely in this browser. Enable site storage/cookies and try signing in again.',
        );
      }
      reconcileCartForUser(user.id);
      lastActivityRef.current = Date.now();
      setUser(user);
      setSessionExpired(false);
      setOrganizerId(null);
      await resolveOrganizerId();
      broadcastAuthEvent('session-established');
      // Login: apply saved accessibility + language prefs immediately.
      void loadStartupPreferences();
      return { user, remember_me: response.data?.remember_me ?? false, token };
    }

    // Fallback: token missing (should not happen with current backend
    // contract) — /auth/me may still work if the backend set a session
    // cookie for THIS login. The previous token was cleared above, so
    // this can only ever return the newly authenticated user, never
    // a resurrected stale session. No token means no remember-me flag.
    const res = await api.get('/auth/me');
    if (!res.data || (res.data.id == null && !res.data.email)) {
      throw new Error('Sign-in did not establish a session. Please try again.');
    }
    reconcileCartForUser(res.data.id);
    lastActivityRef.current = Date.now();
    setUser(res.data);
    setSessionExpired(false);
    setOrganizerId(null);
    await resolveOrganizerId();
    broadcastAuthEvent('session-established');
    void loadStartupPreferences();
    return { user: res.data, remember_me: response.data?.remember_me ?? false };
  }, [resolveOrganizerId, resetForIdentityChange]);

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
    clearRememberMeFlag();
    return res.data;
  }, []);

  const adminSetup = useCallback(async (name, email, password, passwordConfirmation, setupToken = '') => {
    await refreshCsrf();
    // Audit 2026-12-30 #19: bootstrap requires the operator's
    // ADMIN_SETUP_TOKEN in every environment; send it as a header
    // (never persisted) so the fail-closed backend accepts setup.
    const res = await api.post('/auth/admin-setup', {
      name,
      email,
      password,
      password_confirmation: passwordConfirmation,
    }, {
      headers: setupToken ? { 'X-Admin-Setup-Token': setupToken } : {},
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
    clearRememberMeFlag();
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

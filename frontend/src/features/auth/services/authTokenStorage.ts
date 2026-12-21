/**
 * Auth token storage (PRD step 218).
 * ACCEPTED-DEVIATION: the PRD checklist says the token is always in
 * localStorage and closing/reopening keeps the user logged in. That is
 * deliberately NOT the default here for security: localStorage only
 * with explicit remember-me; sessionStorage otherwise. All other 218
 * items (AuthProvider wraps app, loading, login/register/logout,
 * Authorization header, 401 logout+redirect, useAuth) are implemented
 * in AuthContext.jsx / lib/api.ts.
 *
 * Two modes, chosen at login by the "remember me" checkbox:
 * - remember me ON:  token in localStorage — survives new tabs and browser
 *   restarts. Tradeoff (explicit): localStorage is readable by any XSS on
 *   the origin for as long as the token lives (server caps remember-me
 *   sessions at 30 days absolute / 7 days idle).
 * - remember me OFF: token in sessionStorage — tab-scoped, cleared when the
 *   tab closes (server caps these at 7 days absolute / 30 minutes idle).
 *
 * Precedence: a sessionStorage token wins over a localStorage one — it is
 * the most recent explicit login in this tab. setAuthToken() always clears
 * the other store, so both being present only happens with legacy/manual
 * state; getAuthToken() then drops the stale localStorage copy.
 */

const AUTH_TOKEN_KEY = 'auth_token';

function safeGet(storage: Storage): string | null {
  try {
    return storage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

function safeRemove(storage: Storage): void {
  try {
    storage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // Storage unavailable (private mode quotas etc.) — nothing to clear.
  }
}

export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  const sessionToken = safeGet(sessionStorage);
  if (sessionToken) {
    // Tab-scoped login wins; a localStorage copy is stale.
    if (safeGet(localStorage)) safeRemove(localStorage);
    return sessionToken;
  }
  return safeGet(localStorage);
}

export function hasAuthToken(): boolean {
  return Boolean(getAuthToken());
}

/** True when the current token is a remember-me (localStorage) token. */
export function isRememberedSession(): boolean {
  if (typeof window === 'undefined') return false;
  return !safeGet(sessionStorage) && Boolean(safeGet(localStorage));
}

export function setAuthToken(token: string, rememberMe: boolean): void {
  if (typeof window === 'undefined') return;
  if (rememberMe) {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    safeRemove(sessionStorage);
  } else {
    sessionStorage.setItem(AUTH_TOKEN_KEY, token);
    safeRemove(localStorage);
  }
}

/** Clear the token from BOTH stores (logout, 401, session end). */
export function clearAuthToken(): void {
  if (typeof window === 'undefined') return;
  safeRemove(sessionStorage);
  safeRemove(localStorage);
}

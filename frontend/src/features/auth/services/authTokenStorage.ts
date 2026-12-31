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

/**
 * Tokens whose removal from storage FAILED (throwing store). A stale
 * token that cannot be physically removed must still never be sent
 * again — e.g. a login attempt clears the previous token first, and
 * its /auth/me fallback must not resurrect that session just because
 * removeItem threw. Denylisted values are treated as absent (and
 * removal is retried on every read). Bounded: only failures land here.
 */
const invalidatedTokens = new Set<string>();

function invalidate(token: string | null): void {
  if (!token) return;
  invalidatedTokens.add(token);
  // Keep the set tiny; the newest failures are the ones that matter.
  while (invalidatedTokens.size > 10) {
    const oldest = invalidatedTokens.values().next().value;
    if (oldest === undefined) break;
    invalidatedTokens.delete(oldest);
  }
}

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
    // Storage unavailable (private mode quotas etc.) — callers verify
    // and denylist anything that survives.
  }
}

/** Read a store, treating denylisted (un-removable) tokens as absent. */
function liveToken(storage: Storage): string | null {
  const token = safeGet(storage);
  if (token && invalidatedTokens.has(token)) {
    safeRemove(storage);
    return null;
  }
  return token;
}

export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  const sessionToken = liveToken(sessionStorage);
  if (sessionToken) {
    // Tab-scoped login wins; a localStorage copy is stale.
    if (safeGet(localStorage)) safeRemove(localStorage);
    return sessionToken;
  }
  return liveToken(localStorage);
}

export function hasAuthToken(): boolean {
  return Boolean(getAuthToken());
}

/** True when the current token is a remember-me (localStorage) token. */
export function isRememberedSession(): boolean {
  if (typeof window === 'undefined') return false;
  return !liveToken(sessionStorage) && Boolean(liveToken(localStorage));
}

/**
 * Store the token in exactly one store. Throws a clean error (and
 * leaves no usable token behind) when storage rejects the write or
 * the stale copy in the other store cannot be removed — a login
 * must never report success with a half-stored session, and a
 * remember-me token must never be shadowed by a stale session token
 * that getAuthToken() would prefer.
 */
export function setAuthToken(token: string, rememberMe: boolean): void {
  if (typeof window === 'undefined') return;
  const target = rememberMe ? localStorage : sessionStorage;
  const other = rememberMe ? sessionStorage : localStorage;
  try {
    target.setItem(AUTH_TOKEN_KEY, token);
  } catch {
    // Roll back any partial write; denylist whatever survives.
    safeRemove(target);
    safeRemove(other);
    if (safeGet(target) === token || safeGet(other) === token) invalidate(token);
    throw new Error(
      'Unable to store your session securely in this browser. Enable site storage/cookies and try signing in again.',
    );
  }
  safeRemove(other);
  if (safeGet(target) !== token || safeGet(other) !== null) {
    safeRemove(target);
    safeRemove(other);
    if (safeGet(target) === token || safeGet(other) === token) invalidate(token);
    // A surviving stale copy in the other store is just as unusable.
    invalidate(safeGet(other));
    throw new Error(
      'Unable to store your session securely in this browser. Enable site storage/cookies and try signing in again.',
    );
  }
  invalidatedTokens.delete(token);
}

/** Clear the token from BOTH stores (logout, 401, session end). */
export function clearAuthToken(): void {
  if (typeof window === 'undefined') return;
  safeRemove(sessionStorage);
  safeRemove(localStorage);
  // Removal is guarded, so verify: anything that survived a throwing
  // store is denylisted and will never be attached to a request again.
  invalidate(safeGet(sessionStorage));
  invalidate(safeGet(localStorage));
}

import axios, {
  type AxiosError,
  type InternalAxiosRequestConfig,
  type AxiosRequestConfig,
  type AxiosResponse,
} from 'axios';
import { getDeviceToken, restoreDeviceToken } from '../features/offline/services/deviceToken';
import { getAuthToken, clearAuthToken } from '../features/auth/services/authTokenStorage';

/* -------------------------------------------------------------------------- */
/*                              Toast System                                  */
/* -------------------------------------------------------------------------- */

type Toast = {
  id: number; title: string; description: string; type: string; duration?: number;
  actionLabel?: string; onAction?: () => void;
};
type ToastListener = (toast: Toast) => void;

let _toastId = 0;
const _toastListeners = new Set<ToastListener>();

export function addToastListener(listener: ToastListener): () => void {
  _toastListeners.add(listener);
  return () => { _toastListeners.delete(listener); };
}

export function showToast(title: string, description: string, type: string = 'info', duration?: number) {
  const toast: Toast = { id: ++_toastId, title, description, type, duration };
  if (_toastListeners.size > 0) {
    _toastListeners.forEach((fn) => fn(toast));
  } else if (typeof window !== 'undefined') {
    console.warn(`[toast:${type}] ${title}: ${description}`);
  }
}

/** PRD 298-300: error toast with a Retry (or other) action button. */
export function showToastWithAction(
  title: string,
  description: string,
  type: string,
  actionLabel: string,
  onAction: () => void,
) {
  const toast: Toast = {
    id: ++_toastId, title, description, type,
    duration: type === 'success' ? 5000 : 8000,
    actionLabel, onAction,
  };
  if (_toastListeners.size > 0) {
    _toastListeners.forEach((fn) => fn(toast));
  } else if (typeof window !== 'undefined') {
    console.warn(`[toast:${type}] ${title}: ${description}`);
  }
}

/**
 * Clear all visible toasts. Useful when navigating to auth pages to prevent
 * stale toasts (e.g., "Session Expired" from a protected route) from persisting.
 */
export function clearToasts() {
  if (_toastListeners.size > 0) {
    _toastListeners.forEach((fn) => fn({ id: -1, title: '', description: '', type: 'clear' }));
  }
}

type Env = {
  VITE_API_BASE_URL?: string;
};

function isAuthenticationRequest(url?: string): boolean {
  return Boolean(url?.includes('/auth/'));
}

/**
 * Whether a 401 should be treated as a session expiry (modal + redirect
 * to login). It must NOT when:
 *  - the request opted out (`skipSessionExpired`), e.g. guest cart verify;
 *  - it is an auth endpoint (expected 401 for guests/bad credentials);
 *  - there is no auth token: a guest was never signed in, so nothing
 *    expired. This was the guest-cart crash path — a guest's
 *    POST /cart/verify 401 dispatched 'session-expired', whose handler
 *    re-dispatched it, recursing until the tab died.
 */
export function shouldDispatchSessionExpired(
  config: { url?: string; skipSessionExpired?: boolean } | undefined | null,
  hasToken: boolean,
): boolean {
  if (!hasToken) return false;
  if (config?.skipSessionExpired) return false;
  if (isAuthenticationRequest(config?.url)) return false;
  return true;
}

const rawBaseURL = (
  ((import.meta as unknown) as { env: Env }).env.VITE_API_BASE_URL ?? 'http://localhost:8000/api'
).replace(/\/+$/, '');

// Ensure the axios baseURL always ends with /api so requests like
// `/auth/register` resolve to `/api/auth/register`, which is where
// Laravel's api.php routes are mounted. The previous "use as-is"
// approach broke production where RENDER_EXTERNAL_URL has no /api
// suffix (e.g. https://eventiq-qvh2.onrender.com → 404 on
// /auth/register, CORS missing → browser reports Network Error).
// The CSRF cookie itself lives outside /api at /sanctum/csrf-cookie,
// so strip that prefix back off for the token fetch.
const normalizedBaseURL = rawBaseURL.endsWith('/api') ? rawBaseURL : `${rawBaseURL}/api`;
const csrfCookieUrl = rawBaseURL.replace(/\/api$/, '') + '/sanctum/csrf-cookie';

export const api = axios.create({
  baseURL: normalizedBaseURL,
  withCredentials: true,
  // A hung request must not spin forever (offline sync isSyncing,
  // checkout, ...). Callers may override per-request; uploads that
  // legitimately run longer pass their own timeout.
  timeout: 30_000,
  // Sanctum's stateful middleware requires the X-XSRF-TOKEN header on cross-
  // origin requests from the SPA (the vite proxy is not used for the absolute
  // baseURL). axios' default withXSRFToken filter only attaches the token for
  // SAME-ORIGIN requests, so login always returned 419 against the real
  // backend. We still only send it when the XSRF-TOKEN cookie is present —
  // which is only set by refreshCsrf()/auth flows — so the CSRF guarantee
  // (header must match cookie) is preserved.
  xsrfCookieName: 'XSRF-TOKEN',
  xsrfHeaderName: 'X-XSRF-TOKEN',
  withXSRFToken: true,
});

/* -------------------------------------------------------------------------- */
/*                               Refresh State                                */
/* -------------------------------------------------------------------------- */

// Single-flight CSRF refresh for the (rare) non-bearer 401 path:
// concurrent requests share one refresh and each retries once.
// There is deliberately no request queue — a queued request whose
// callbacks are no-ops is a dead promise for its caller.
let csrfRefreshPromise: Promise<boolean> | null = null;

// Expiry is dispatched at most once per bearer token. Concurrent
// 401s carrying the same dead token must not stack modals/redirects;
// a successful response (session alive again, e.g. after re-login)
// re-arms the guard.
let expiryDispatchedForToken: string | null = null;

type ApiRequestExtras = {
  _retry?: boolean;
  skipSessionExpired?: boolean;
  /**
   * Do not restore/mint/attach the device identity for this request.
   * Logout sets this: minting a fresh device token on the logout
   * request would resurrect the identity the offline wipe just
   * cleared, leaking it to the next user on this browser.
   */
  skipDeviceToken?: boolean;
};

function dispatchSessionExpiredOnce(reason: string): void {
  if (typeof window === 'undefined') return;
  const token = getAuthToken();
  // Suppress repeats for the same token, and also when a concurrent
  // handler already cleared it (token now null, guard still armed).
  if (expiryDispatchedForToken !== null
    && (token === null || token === expiryDispatchedForToken)) return;
  expiryDispatchedForToken = token ?? '';
  // Clear the stored Bearer token from both stores — it is no longer
  // valid, and the next login must not resend it.
  clearAuthToken();
  window.dispatchEvent(new CustomEvent('session-expired', { detail: { reason } }));
}

function bearerTokenFromConfig(
  config: { headers?: unknown } | undefined | null,
): string | null {
  const headers = config?.headers as
    | { get?: (name: string) => unknown; [key: string]: unknown }
    | undefined;
  if (!headers) return null;
  let value: unknown;
  if (typeof headers.get === 'function') {
    try { value = headers.get('Authorization'); } catch { value = undefined; }
  }
  if (value == null) value = headers.Authorization ?? headers.authorization;
  if (typeof value !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match ? match[1] : null;
}

/* -------------------------------------------------------------------------- */
/*                       Refresh CSRF Cookie (Sanctum)                        */
/* -------------------------------------------------------------------------- */

export async function refreshCsrf(): Promise<boolean> {
  try {
    await axios.get(csrfCookieUrl, {
      withCredentials: true,
    });
    return true;
  } catch {
    return false;
  }
}

function refreshCsrfSingleFlight(): Promise<boolean> {
  if (!csrfRefreshPromise) {
    csrfRefreshPromise = refreshCsrf().finally(() => {
      csrfRefreshPromise = null;
    });
  }
  return csrfRefreshPromise;
}

/* -------------------------------------------------------------------------- */
/*                               Request Interceptor                          */
/* -------------------------------------------------------------------------- */

api.interceptors.request.use(async (config) => {
    if (typeof window !== 'undefined') {
    // Credentials only ever go to the configured API origin: an
    // absolute third-party URL passed to api.* must not receive the
    // bearer/device tokens.
    const requestUrl = String(config.url ?? '');
    // Resolve the EFFECTIVE url (baseURL override + url): a foreign
    // baseURL must not receive credentials either.
    const effectiveBase = String(config.baseURL ?? normalizedBaseURL);
    try {
      const apiOrigin = new URL(normalizedBaseURL, window.location.origin).origin;
      const effective = /^https?:\/\//i.test(requestUrl)
        ? new URL(requestUrl)
        : new URL(requestUrl.replace(/^\//, ''), effectiveBase.endsWith('/') ? effectiveBase : `${effectiveBase}/`);
      if (effective.origin !== apiOrigin) {
        return config;
      }
    } catch {
      return config;
    }
    const extras = config as InternalAxiosRequestConfig & ApiRequestExtras;
    if (!extras.skipDeviceToken) {
      // Await the IDB→localStorage recovery BEFORE minting a token: the request
      // header must carry the persisted device identity, not a fresh one, when
      // localStorage was evicted but IndexedDB still holds the token.
      await restoreDeviceToken();
      // Minting fails closed without WebCrypto (insecure context): omit
      // the header rather than breaking every request; offline sync
      // registration will surface the failure when actually used.
      let deviceToken: string | null = null;
      try {
        deviceToken = getDeviceToken();
      } catch {
        deviceToken = null;
      }
      if (deviceToken) {
        config.headers = config.headers ?? {};
        config.headers['X-Device-Token'] = deviceToken;
      }
    }

    // Attach the Bearer token issued by POST /api/auth/login. Storage mode
    // depends on remember-me (sessionStorage vs localStorage — see
    // authTokenStorage). Backend expects "Authorization: Bearer <token>".
    const authToken = getAuthToken();
    if (authToken) {
      config.headers = config.headers ?? {};
      config.headers['Authorization'] = `Bearer ${authToken}`;
    }
  }
  return config;
});

/* -------------------------------------------------------------------------- */
/*                         Response Interceptor                               */
/* -------------------------------------------------------------------------- */

api.interceptors.response.use(
  (response: AxiosResponse) => {
    // A live session re-arms the once-per-token expiry guard.
    expiryDispatchedForToken = null;
    return response;
  },

  async (error: AxiosError) => {
    const originalConfig = error.config as
      | (InternalAxiosRequestConfig & ApiRequestExtras)
      | undefined;
    const status = error.response?.status;

    // PRD 267: a 403 from an admin endpoint may mean the admin role was
    // revoked mid-session. Notify the admin shell to re-check auth
    // immediately instead of waiting for the 60s role poll. (A mere
    // permission-scoped 403 keeps the admin in place after re-check.)
    if (status === 403 && typeof window !== 'undefined'
      && String(originalConfig?.url ?? '').includes('/admin/')) {
      window.dispatchEvent(new CustomEvent('eventiq:forbidden', {
        detail: { url: originalConfig?.url },
      }));
    }

    if (status !== 401 || !originalConfig) {
      return Promise.reject(error);
    }

    // Authentication endpoints deliberately return 401 for guests and invalid
    // credentials. Treating those expected responses as a session expiry makes
    // the login page flash a misleading toast on every fresh visit. The same
    // applies to any guest request (no token — nothing to expire, e.g. guest
    // cart verify) and to requests that explicitly opt out.
    const storedToken = getAuthToken();
    if (!shouldDispatchSessionExpired(originalConfig, Boolean(storedToken))) {
      return Promise.reject(error);
    }

    // A bearer 401 cannot be renewed by refreshing the CSRF cookie:
    // the token itself is dead (expired/revoked/idle-timed-out).
    // Retrying would replay the same dead bearer, delay the expiry
    // redirect, and — for non-idempotent requests — risk a duplicate
    // submission if the first attempt actually landed. Expire now,
    // exactly once however many concurrent requests 401 together.
    const bearer = bearerTokenFromConfig(originalConfig);
    if (bearer && storedToken && bearer !== storedToken) {
      // Stale request from a previous session resolving after a
      // re-login: its 401 says nothing about the current session.
      return Promise.reject(error);
    }
    if (bearer || originalConfig._retry) {
      dispatchSessionExpiredOnce('authenticated-request-rejected');
      return Promise.reject(error);
    }

    // Non-bearer (cookie-session) 401 with a stored token: a stale
    // CSRF cookie is the one recoverable cause, so refresh it
    // single-flight and retry this request exactly once. Concurrent
    // requests share the refresh; none is parked in a dead queue.
    originalConfig._retry = true;
    const csrfRefreshed = await refreshCsrfSingleFlight();
    if (csrfRefreshed) {
      return api(originalConfig);
    }
    dispatchSessionExpiredOnce('csrf-refresh-failed');
    return Promise.reject(error);
  }
);

/* -------------------------------------------------------------------------- */
/*                         Export Type Helpers                                */
/* -------------------------------------------------------------------------- */

export type ApiResponse<T = any> = {
  data: T;
  status: number;
  statusText: string;
  headers: any;
  config: any;
};

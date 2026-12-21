import { friendlyErrorMessage } from '../../../lib/friendlyError';
import { captureUnexpected } from '../../../lib/monitoring';

/**
 * PRD 320: one plain-language mapping for admin pages. Validation
 * (400/422) field text is shown inline/toast as-is; 5xx bodies and
 * raw network errors never reach the UI. 401 is handled globally by
 * the api interceptor (CSRF refresh, then session-expired redirect
 * storing the return URL); this is the message if it surfaces here.
 */
export function adminErrorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  const e = err as {
    response?: { status?: number; data?: { message?: string; errors?: Record<string, unknown> } };
    message?: string;
  } | null;
  const status = e?.response?.status;
  if ((status === 400 || status === 422) && e?.response?.data?.errors) {
    const first = Object.values(e.response.data.errors).flat()[0];
    if (typeof first === 'string' && first) return first;
  }
  if (!e?.response) {
    return 'Network error. Check your connection and try again.';
  }
  return friendlyErrorMessage(err as never, fallback, {
    401: 'Session expired. Please log in again.',
    403: 'Access Denied — only admins can view this page',
    500: 'Something went wrong. Please try again.',
  });
}

/** HTTP status of an admin API error, when it has one. */
export function adminErrorStatus(err: unknown): number | null {
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  return typeof status === 'number' ? status : null;
}

export function isAdminAccessDenied(err: unknown): boolean {
  return adminErrorStatus(err) === 403;
}

/**
 * PRD 320: report unexpected admin failures (5xx / network) to
 * monitoring. captureUnexpected already ignores expected client
 * errors (401/403/404/422/429) and is a no-op without a Sentry DSN —
 * this never claims the error was logged when monitoring is off.
 */
export function reportAdminError(err: unknown, area: string): boolean {
  return captureUnexpected(err, { area: `admin-${area}` });
}

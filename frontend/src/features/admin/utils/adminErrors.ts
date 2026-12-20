import { friendlyErrorMessage } from '../../../lib/friendlyError';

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

import { friendlyErrorMessage } from '../../../lib/friendlyError';

/**
 * PRD 321: plain-language compliance errors. Validation (400/422)
 * details are shown; 5xx bodies and raw network errors never reach
 * the UI. 401/403 routing is handled by the api interceptor + admin
 * shell; these are the messages if they surface in-page.
 */
export function complianceErrorMessage(
  err: unknown,
  fallback = 'Something went wrong. Please try again later.',
): string {
  const e = err as {
    code?: string; message?: string;
    response?: { status?: number; data?: { message?: string; errors?: Record<string, unknown> } };
  } | null;
  if (!e?.response && (e?.code === 'ECONNABORTED' || /timeout/i.test(e?.message ?? ''))) {
    return 'Report generation is taking longer than expected. Check the generations list for its status before trying again.';
  }
  const status = e?.response?.status;
  if ((status === 400 || status === 422) && e?.response?.data?.errors) {
    const first = Object.values(e.response.data.errors).flat()[0];
    if (typeof first === 'string' && first) return first;
  }
  return friendlyErrorMessage(err as never, fallback, {
    401: 'Your session expired. Please sign in again.',
    403: 'You no longer have permission to access this page.',
    500: 'Something went wrong. Please try again later.',
  });
}

/**
 * PRD 298-300: one user-friendly error mapping for role, event and
 * inventory pages. Raw axios messages ("Network Error", "Request failed
 * with status code 500") and server 5xx bodies are technical jargon and
 * must never reach the UI; validation (400/422) messages are written for
 * users and are shown as-is.
 */
type ApiErrorLike = {
  response?: { status?: number; data?: { message?: string; errors?: Record<string, unknown> } };
  code?: string;
  message?: string;
} | null | undefined;

export function errorStatus(err: ApiErrorLike): number | null {
  return err?.response?.status ?? null;
}

export function friendlyErrorMessage(
  err: ApiErrorLike,
  fallback = 'Something went wrong. Please try again.',
  overrides: Partial<Record<number, string>> = {},
): string {
  const status = errorStatus(err);
  if (status !== null && overrides[status]) return overrides[status] as string;
  if (status === 401) return 'Session expired. Please log in again.';
  if (status === 403) return 'Access Denied. You do not have permission to do that.';
  if (status === 404) return 'We could not find what you were looking for.';
  if (status === 413) return 'File too large. Please choose a smaller file.';
  if (status === 429) return 'Too many requests, try again in a minute';
  if (status !== null && status >= 500) return 'Something went wrong. Please try again.';
  if (status === 400 || status === 409 || status === 422) {
    const errors = err?.response?.data?.errors;
    if (errors && typeof errors === 'object') {
      const first = Object.values(errors).flat()[0];
      if (typeof first === 'string' && first) return first;
    }
    return err?.response?.data?.message || fallback;
  }
  if (status !== null) return err?.response?.data?.message || fallback;
  // No response: timeout vs plain network failure.
  if (err?.code === 'ECONNABORTED' || /timeout/i.test(err?.message ?? '')) {
    return 'Request timed out, check your connection';
  }
  return fallback;
}

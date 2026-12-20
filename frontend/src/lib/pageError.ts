import { errorStatus, friendlyErrorMessage } from './friendlyError';

/**
 * PRD 314: dashboard/ticket page errors — specific and helpful, no
 * technical jargon or error codes. Validation (400) messages from the
 * backend are shown as-is; everything else is mapped.
 */
export function pageErrorMessage(err: unknown, fallback: string): string {
  const e = err as { code?: string; message?: string } | null;
  if (e?.code === 'ECONNABORTED' || /timeout/i.test(e?.message ?? '')) {
    return 'Connection timeout. Check your internet.';
  }
  return friendlyErrorMessage(err as never, fallback, {
    403: 'Access Denied',
    429: 'Too many requests. Please wait a moment and try again.',
  });
}

export function isUnauthorized(err: unknown): boolean {
  return errorStatus(err as never) === 401;
}

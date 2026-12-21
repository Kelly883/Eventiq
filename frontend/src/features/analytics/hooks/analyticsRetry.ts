/**
 * PRD step 225 — network failures retry with exponential backoff;
 * auth/permission/not-found/validation failures never retry (retrying
 * a 401/403 only delays the redirect/access-denied state).
 */
export function analyticsRetry(failureCount: number, error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  if (status !== undefined && status < 500 && status !== 429) return false;
  return failureCount < 3;
}

export function analyticsRetryDelay(attemptIndex: number): number {
  return Math.min(1000 * 2 ** attemptIndex, 30000);
}

export const analyticsQueryOptions = {
  retry: analyticsRetry,
  retryDelay: analyticsRetryDelay,
} as const;

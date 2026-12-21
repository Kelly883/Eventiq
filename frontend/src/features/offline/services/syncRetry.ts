/**
 * PRD 322: transient offline-sync auto-retry with exponential backoff,
 * cap and jitter. Only transient failures retry (network/timeout, 429,
 * 5xx); permanent errors (401/403/404/422, offline_disabled, quota)
 * fail immediately so the UI can act on them. Retrying a sync page or
 * a queued check-in is safe: ticket upserts are idempotent and queued
 * check-ins carry a client_mutation_id the server applies once.
 */

export const SYNC_RETRY_BASE_MS = 1000;

/** Parse a Retry-After header (delta-seconds or HTTP-date) to ms. */
export function parseRetryAfterMs(
  headers: Record<string, unknown> | undefined,
  now: number = Date.now(),
): number | null {
  const raw = headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (raw === undefined || raw === null) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(String(raw));
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}
export const SYNC_RETRY_CAP_MS = 30_000;
export const SYNC_MAX_RETRIES = 3;

type SyncErrorLike = {
  name?: string;
  code?: string;
  message?: string;
  response?: {
    status?: number;
    headers?: Record<string, unknown>;
    data?: { reason?: string };
  };
} | null | undefined;

export function isTransientSyncError(err: unknown): boolean {
  const e = err as SyncErrorLike;
  if (!e) return false;
  if (e.name === 'QuotaExceededError') return false;
  if (e.name === 'AbortError' || e.code === 'ERR_CANCELED') return false;
  if (e.response?.data?.reason === 'offline_disabled') return false;
  const status = e.response?.status;
  if (status === undefined) return true; // network error / timeout: no response
  return status === 429 || status >= 500;
}

/**
 * Delay before retry `attempt` (0-based): base * 2^attempt, capped,
 * plus full jitter in [0, base). A 429 Retry-After wins (also capped
 * at 60s so a hostile header cannot park sync forever).
 */
export function syncBackoffDelayMs(
  attempt: number,
  err?: unknown,
  { baseMs = SYNC_RETRY_BASE_MS, capMs = SYNC_RETRY_CAP_MS, random = Math.random } = {},
): number {
  const e = err as SyncErrorLike;
  if (e?.response?.status === 429) {
    const retryAfter = parseRetryAfterMs(e.response.headers);
    if (retryAfter !== null) return Math.min(retryAfter, 60_000);
  }
  const exponential = Math.min(baseMs * 2 ** Math.max(0, attempt), capMs);
  return exponential + Math.floor(random() * baseMs);
}

export interface SyncRetryOptions {
  maxRetries?: number;
  baseMs?: number;
  capMs?: number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Called before each retry wait (attempt is 1-based retry number). */
  onRetry?: (attempt: number, delayMs: number, err: unknown) => void;
  /** Stop retrying (e.g. went offline again); the last error throws. */
  shouldContinue?: () => boolean;
}

export async function withSyncRetry<T>(
  fn: () => Promise<T>,
  options: SyncRetryOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? SYNC_MAX_RETRIES;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !isTransientSyncError(err)) throw err;
      if (options.shouldContinue && !options.shouldContinue()) throw err;
      const delay = syncBackoffDelayMs(attempt, err, options);
      attempt += 1;
      options.onRetry?.(attempt, delay, err);
      await sleep(delay);
      if (options.shouldContinue && !options.shouldContinue()) throw err;
    }
  }
}

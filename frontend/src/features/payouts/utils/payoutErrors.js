import { friendlyErrorMessage } from '../../../lib/friendlyError';

/**
 * PRD 319: plain-language payout/settlement errors. Validation
 * (400/422) field text is shown; 5xx bodies and raw network errors
 * never reach the UI.
 */
export function payoutErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  const status = err?.response?.status;
  const errors = err?.response?.data?.errors;
  if ((status === 400 || status === 422) && errors) {
    const first = Object.values(errors).flat()[0];
    if (typeof first === 'string' && first) return first;
  }
  return friendlyErrorMessage(err, fallback, {
    403: 'Access Denied',
    429: 'Too many requests — please wait a moment and try again',
    500: 'Something went wrong — our team has been notified. Contact support if this persists.',
  });
}

const isTransient = (err) => {
  const status = err?.response?.status;
  return status === undefined || status === 429 || status >= 500;
};

/**
 * PRD 319 retry logic for idempotent reads: up to 3 retries with
 * exponential backoff (1s, 2s, 4s); 429 waits Retry-After; permanent
 * errors (400/401/403/404/422) fail immediately. Money-moving actions
 * must NOT use this — a blind retry could double-pay.
 */
export async function withTransientRetry(fn, { delays = [1000, 2000, 4000], sleep } = {}) {
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let lastError;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isTransient(err) || attempt === delays.length) throw err;
      const retryAfter = Number(
        err?.response?.headers?.['retry-after'] ?? err?.response?.headers?.['Retry-After'],
      );
      await wait(
        err?.response?.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : delays[attempt],
      );
    }
  }
  throw lastError;
}

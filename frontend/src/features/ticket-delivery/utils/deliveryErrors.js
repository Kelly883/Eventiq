/**
 * PRD 313: one friendly mapping for delivery pages. Raw server bodies
 * (SQLSTATE, provider text) and axios messages never reach the UI.
 */
const statusOf = (err) => err?.response?.status ?? null;
const serverText = (err) =>
  [err?.response?.data?.message, ...Object.values(err?.response?.data?.errors || {}).flat()]
    .filter((v) => typeof v === 'string')
    .join(' ');

export function resendErrorMessage(err) {
  const status = statusOf(err);
  const text = serverText(err);
  if (status === 400 || status === 422) {
    if (/max|attempt|limit/i.test(text)) {
      return 'Maximum resend attempts reached, please try again later';
    }
    return 'Invalid email/phone format';
  }
  if (status === 403) return 'Delivery blocked due to fraud flag';
  if (status === 409) return 'Delivery already in progress, please wait';
  if (status === 429) return 'Too many resend attempts, please wait a minute';
  if (status !== null && status >= 500) {
    return 'Delivery service temporarily unavailable, please try again later';
  }
  if (status === 401) return 'Session expired. Please log in again.';
  return 'Could not resend your ticket. Please try again.';
}

export function deliveryLoadErrorMessage(err, context = 'ticket') {
  const status = statusOf(err);
  if (status === 401) return 'Session expired. Please log in again.';
  if (status === 403) {
    if (context === 'admin') return 'Access Denied — only admins can view delivery dashboard';
    if (context === 'ticket') return "Access Denied — you don't own this ticket";
    return 'Access Denied';
  }
  if (status === 404 && context === 'ticket') return 'Ticket not found';
  if (status === 429) return 'Too many requests, please wait a minute';
  return 'Something went wrong. Please try again.';
}

/** Settings save/verification mapping (PRD 313 DeliverySettingsPage). */
export function deliverySettingsErrorMessage(err, fallback) {
  const status = statusOf(err);
  const text = serverText(err);
  // Offline / network failure: no response at all. Say so plainly
  // instead of a generic failure the user cannot act on.
  if (status === null) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return 'You appear to be offline. Check your connection and try again.';
    }
    if (err?.code === 'ECONNABORTED' || /timeout/i.test(err?.message || '')) {
      return 'The request timed out. Please try again.';
    }
    return 'Could not reach the server. Check your connection and try again.';
  }
  if (status === 429) return 'Too many changes, please wait a minute';
  if (status === 501) return 'SMS verification is not available yet (no SMS provider is configured).';
  if (status === 502) return 'We could not send the SMS code. Please try again later.';
  if ((status === 400 || status === 422) && /already|taken|registered|in use/i.test(text)) {
    return 'This email/phone is already registered';
  }
  // Resend cooldown must be checked BEFORE the generic code mapping:
  // the server's "wait a minute before requesting another code" is not
  // an invalid code.
  if ((status === 400 || status === 422) && /wait|cooldown|too many|minute/i.test(text)) {
    return 'Please wait a minute before requesting another code.';
  }
  if ((status === 400 || status === 422) && /expired/i.test(text)) {
    return 'That code has expired. Request a new one.';
  }
  if ((status === 400 || status === 422) && /attempt/i.test(text)) {
    return 'Too many incorrect attempts. Request a new code.';
  }
  if ((status === 400 || status === 422) && /code|verification/i.test(text)) {
    return 'Invalid verification code';
  }
  if (status === 401) return 'Session expired. Please log in again.';
  if (status === 422) {
    // Surface the first field validation message (e.g. backup must
    // differ from primary) — it is written for users server-side.
    const first = Object.values(err?.response?.data?.errors || {}).flat()[0];
    if (typeof first === 'string' && first) return first;
  }
  return null; // caller falls back to friendly/validation message
}

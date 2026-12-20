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
  if (status === 429) return 'Too many changes, please wait a minute';
  if ((status === 400 || status === 422) && /already|taken|registered|in use/i.test(text)) {
    return 'This email/phone is already registered';
  }
  if ((status === 400 || status === 422) && /code|verification/i.test(text)) {
    return 'Invalid verification code';
  }
  return null; // caller falls back to friendly/validation message
}

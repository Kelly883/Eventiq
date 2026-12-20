/**
 * PRD 315: plain-language QR/check-in verdicts. Server/provider raw
 * text never reaches door staff; each verdict carries a `kind` so the
 * UI can colour-code it (red error, amber warning, gray expired,
 * green success).
 */
const statusOf = (err) => err?.response?.status ?? null;
const textOf = (err) =>
  [err?.response?.data?.message, err?.response?.data?.error, err?.message]
    .filter((v) => typeof v === 'string')
    .join(' ');

function retryAfterSeconds(err) {
  const raw = err?.response?.headers?.['retry-after'] ?? err?.response?.headers?.['Retry-After'];
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : 10;
}

function checkedInTime(text) {
  const iso = /(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(text);
  if (iso) return iso[2];
  const plain = /\b(\d{1,2}:\d{2})\b/.exec(text);
  return plain ? plain[1] : null;
}

export function checkInVerdict(err) {
  const status = statusOf(err);
  const text = textOf(err);
  if (status === 429) {
    return {
      kind: 'rate-limited',
      message: 'Too many scans. Please wait a moment.',
      retryAfterSeconds: retryAfterSeconds(err),
    };
  }
  if (status === 401) {
    return { kind: 'unauthorized', message: 'Your session expired. Please log in again.' };
  }
  if (/fraud|blocked|held/i.test(text)) {
    return { kind: 'fraud', message: 'This ticket is blocked. Please contact support.' };
  }
  if (status === 403) {
    return {
      kind: 'forbidden',
      message: 'You do not have permission to scan tickets. Please contact the organizer.',
    };
  }
  if (/already checked in|already used|duplicate/i.test(text) || status === 409) {
    const at = checkedInTime(text);
    return {
      kind: 'already-checked-in',
      message: at ? `Already checked in at ${at}` : 'Already checked in',
    };
  }
  if (/expired/i.test(text)) {
    return { kind: 'expired', message: 'QR code expired. Please contact the organizer.' };
  }
  if (/void|invalid ticket|cancelled|canceled|refunded/i.test(text)) {
    return { kind: 'void', message: 'This ticket is invalid' };
  }
  if (/sold out/i.test(text)) {
    return { kind: 'sold-out', message: 'Sorry, this ticket just sold out' };
  }
  if (/decrypt|corrupt/i.test(text)) {
    return { kind: 'invalid', message: 'QR code corrupted or invalid. Try manual entry.' };
  }
  if (/malformed|not valid|invalid qr|unreadable/i.test(text)) {
    return { kind: 'invalid', message: 'This QR code is not valid for this event' };
  }
  if (status === 404 || /not found/i.test(text)) {
    return { kind: 'not-found', message: 'Ticket not found. Try searching manually.' };
  }
  if (!err?.response) {
    return { kind: 'network', message: 'Network error. Check your connection.' };
  }
  return { kind: 'failed', message: 'Failed to check in. Please try again.' };
}

export function cameraErrorMessage(err) {
  switch (err?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Please enable camera access in your browser site settings, or use manual entry.';
    case 'NotReadableError':
    case 'AbortError':
      return 'Camera is in use. Please close other apps and try again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
    default:
      return 'Camera not available on this device. Use manual entry instead.';
  }
}

export function voidErrorMessage(err) {
  const status = statusOf(err);
  const text = textOf(err);
  if (status === 403) return 'You do not have permission to void tickets';
  if (/already void/i.test(text) || status === 409) return 'This ticket is already void';
  if (status === 400 || status === 422) return 'Please provide a reason (max 500 characters)';
  if (status === 429) return 'Too many void attempts. Please wait a moment.';
  return 'Failed to void ticket. Please try again.';
}

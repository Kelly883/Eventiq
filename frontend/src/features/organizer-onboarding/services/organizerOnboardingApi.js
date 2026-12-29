import { api } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';

/**
 * Organizer onboarding + verification API (contract agreed with backend).
 * All calls go through the shared `api` axios instance, which attaches the
 * Bearer token and normalizes the base URL to end in /api — so paths here
 * are written without the /api prefix, like every other feature.
 *
 *   POST /organizers/become
 *     -> { message, organizer: { id, displayName, verificationStatus }, roles: [names] }
 *   GET  /organizers/me/verification
 *     -> { verificationStatus, phoneVerified, bankVerified, verifiedAt,
 *          salesCapMinor, currency: 'NGN', payoutEligible, reasons: [] }
 *   POST /organizers/me/verification/phone/request  { phone }
 *   POST /organizers/me/verification/phone/confirm  { phone, code }
 *   POST /organizers/me/verification/bank
 *     { gateway: 'paystack'|'flutterwave', bankCode, accountNumber, accountName }
 *   GET  /admin/organizers
 *   POST /admin/organizers/{id}/verification
 *     { action: 'revoke'|'fraud_hold'|'clear_fraud_hold', reason }
 */

const unwrap = (res) => res?.data?.data ?? res?.data ?? {};

export async function becomeOrganizer() {
  const res = await api.post('/organizers/become');
  return unwrap(res);
}

export async function getMyVerification() {
  const res = await api.get('/organizers/me/verification');
  return unwrap(res);
}

export async function requestPhoneCode(phone) {
  const res = await api.post('/organizers/me/verification/phone/request', { phone });
  return unwrap(res);
}

export async function confirmPhoneCode(phone, code) {
  const res = await api.post('/organizers/me/verification/phone/confirm', { phone, code });
  return unwrap(res);
}

export async function submitBankVerification({ gateway, bankCode, accountNumber, accountName, currentPassword }) {
  const res = await api.post('/organizers/me/verification/bank', {
    gateway,
    bankCode,
    accountNumber,
    accountName,
    // Required by the backend only when replacing an existing payout
    // account (stolen-session guard); omitted for first-time verify.
    ...(currentPassword ? { currentPassword } : {}),
  });
  return unwrap(res);
}

export async function listAdminOrganizers() {
  const res = await api.get('/admin/organizers');
  const data = unwrap(res);
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.organizers)) return data.organizers;
  if (Array.isArray(res?.data?.organizers)) return res.data.organizers;
  return [];
}

export async function adminOrganizerVerificationAction(id, action, reason) {
  const res = await api.post(`/admin/organizers/${id}/verification`, { action, reason });
  return unwrap(res);
}

/**
 * Surface the server's own message where it is written for the user
 * (validation, name mismatch, fraud hold, SMS not configured). Raw 5xx
 * bodies stay hidden behind the friendly mapping, except a 503 that
 * plainly says a dependency (SMS) is not configured/unavailable — the
 * user needs to know retrying will not help right now.
 */
export function onboardingErrorMessage(err, fallback) {
  const status = err?.response?.status;
  const serverMessage = err?.response?.data?.message;
  const fieldErrors = err?.response?.data?.errors;
  if (fieldErrors && typeof fieldErrors === 'object') {
    const first = Object.values(fieldErrors).flat()[0];
    if (typeof first === 'string' && first) return first;
  }
  if (typeof serverMessage === 'string' && serverMessage) {
    if ([400, 403, 409, 422].includes(status)) return serverMessage;
    if ([501, 503].includes(status) && /sms|not configured|unavailable/i.test(serverMessage)) {
      return serverMessage;
    }
  }
  return friendlyErrorMessage(err, fallback);
}

/** Human label for a verificationStatus value; unknown values are humanized, never hidden. */
export function verificationStatusLabel(status) {
  switch (String(status || '').toLowerCase()) {
    case 'unverified':
      return 'Tier 0 — Unverified';
    case 'pending':
    case 'pending_review':
    case 'in_review':
      return 'Verification pending';
    case 'verified':
      return 'Verified';
    case 'fraud_hold':
      return 'On fraud hold';
    case 'revoked':
      return 'Verification revoked';
    case '':
      return 'Unknown';
    default:
      return String(status).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
}

/** salesCapMinor is in kobo; render whole naira with thousands separators. */
export function formatSalesCap(salesCapMinor, currency = 'NGN') {
  if (salesCapMinor == null || Number.isNaN(Number(salesCapMinor))) return null;
  const major = Number(salesCapMinor) / 100;
  const symbol = currency === 'NGN' ? '₦' : `${currency} `;
  return `${symbol}${major.toLocaleString('en-NG', { maximumFractionDigits: 0 })}`;
}

/** Tier 2: BVN/NIN identity. Raw number is sent to the provider via
 * the backend and never stored by EventIQ (last4 + hash only). */
export async function submitIdentityVerification({ type, number, legalName, dateOfBirth }) {
  const res = await api.post('/organizers/me/verification/identity', {
    type, number, legalName, dateOfBirth, consent: true,
  });
  return unwrap(res);
}

/** Tier 3: KYB — CAC + TIN + directors. */
export async function submitBusinessVerification(payload) {
  const res = await api.post('/organizers/me/verification/business', {
    ...payload, consent: true,
  });
  return unwrap(res);
}

export async function listAdminVerificationChecks(status = 'manual_review') {
  const res = await api.get('/admin/organizers/verification-checks', { params: { status } });
  const data = unwrap(res);
  return Array.isArray(data) ? data.filter((c) => c && c.type && c.organizerId != null) : [];
}

export async function reviewAdminVerificationCheck(organizerId, checkId, decision, reason) {
  const res = await api.post(
    `/admin/organizers/${organizerId}/verification-checks/${checkId}/review`,
    { decision, reason },
  );
  return unwrap(res);
}

export function tierLabel(tier) {
  return ['Tier 0 — Unverified', 'Tier 1 — Phone + bank verified',
    'Tier 2 — Identity verified (BVN/NIN)', 'Tier 3 — Business verified (KYB)'][Number(tier) || 0];
}

import { api } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';

// Real backend contract (api baseURL already ends in /api — never prefix
// paths with /api again, that produced /api/api/... 404s):
//   POST /refunds/request            {ticket_id, reason, refund_method, explanation?, guest_email?, idempotency_key?}
//   GET  /refunds/status/{id}        owner (or guest_email match)
//   POST /refunds/{id}/appeal        {reason, guest_email?}
//   GET  /tickets/{identifier}       owner/admin only (403 other owner,
//                                    404 unknown); payload carries
//                                    refund_eligible, refund_eligibility
//                                    {eligible,reason,reason_code,
//                                    refund_status,refund_request_id}
//                                    where refund_request_id is the
//                                    ticket's LATEST refund request.
//   GET  /admin/refunds?status=&event_id=&page=&search=
//                                    (search = reference/user, sent when
//                                    set for the parallel backend; the
//                                    in-tree controller ignores it)
//   GET  /admin/refunds/{id}         detail (defensive: 404/405 falls
//                                    back to the list row in the UI)
//   PUT  /admin/refunds/{id}/approve {approved_amount?, admin_notes?}
//   PUT  /admin/refunds/{id}/reject  {admin_notes?}
//   POST /admin/refunds/{id}/retry
// Responses are RefundRequestResource: single = {data: {...}},
// list = {data: [...], links, meta}.

const unwrap = (res) => res?.data?.data ?? res?.data ?? null;

/**
 * PRD 318: plain-language refund errors. Validation (400/422) field
 * text is shown; 5xx bodies and raw network errors never reach the UI.
 * Local filter-validation errors carry their message directly.
 */
export function refundApiError(err, fallback = 'Something went wrong. Please try again.') {
  if (err?.validationErrors) return err.message || fallback;
  const fieldErrors = err?.response?.data?.errors;
  if (fieldErrors && typeof fieldErrors === 'object') {
    const first = Object.values(fieldErrors).flat()[0];
    if (typeof first === 'string' && first) return first;
  }
  return friendlyErrorMessage(err, fallback, {
    429: 'Too many requests. Please wait a moment and try again.',
  });
}

export async function requestGuestRefundToken({ ticketId, email } = {}) {
  return unwrap(await api.post('/refunds/guest-token', { ticket_id: ticketId, email }));
}

export async function requestRefund({ ticketId, reason, refundMethod, explanation, guestEmail, guestToken, idempotencyKey } = {}) {
  const payload = { ticket_id: ticketId, reason, refund_method: refundMethod };
  if (explanation?.trim()) payload.explanation = explanation.trim();
  if (guestToken) payload.guest_token = guestToken;
  else if (guestEmail) payload.guest_email = guestEmail;
  if (idempotencyKey) payload.idempotency_key = idempotencyKey;
  return unwrap(await api.post('/refunds/request', payload));
}

export async function getRefundStatus(refundRequestId, { guestEmail, guestToken } = {}) {
  const params = guestEmail && !guestToken ? { guest_email: guestEmail } : undefined;
  const headers = guestToken ? { 'X-Guest-Refund-Token': guestToken } : undefined;
  return unwrap(await api.get(`/refunds/status/${encodeURIComponent(refundRequestId)}`, { params, headers }));
}

export async function appealRefund(refundRequestId, { reason, guestEmail, guestToken } = {}) {
  const payload = { reason: reason?.trim() };
  if (guestToken) payload.guest_token = guestToken;
  else if (guestEmail) payload.guest_email = guestEmail;
  return unwrap(await api.post(`/refunds/${encodeURIComponent(refundRequestId)}/appeal`, payload));
}

/**
 * Ownership + eligibility prefetch for the refund-request page.
 * Throws the raw api error so callers can branch on 403 vs 404.
 * eligible is null when the backend does not report it (form allowed;
 * the POST remains authoritative).
 */
export async function getTicketForRefund(ticketId) {
  const ticket = unwrap(await api.get(`/tickets/${encodeURIComponent(ticketId)}`));
  const eligibility = ticket?.refund_eligibility ?? ticket?.refundEligibility ?? {};
  const eligible = ticket?.refund_eligible ?? ticket?.refundEligible ?? eligibility.eligible ?? null;
  return {
    ticket,
    reference: ticket?.code ?? ticket?.ticket_id ?? ticket?.ticketId ?? ticket?.id ?? ticketId,
    eventTitle: ticket?.eventName ?? ticket?.event_name ?? ticket?.event?.title ?? null,
    eligible,
    eligibilityReason: eligibility.reason ?? ticket?.refund_ineligibility_reason ?? null,
    refundStatus: ticket?.refund_status ?? ticket?.refundStatus ?? eligibility.refund_status ?? null,
    latestRefundRequestId: ticket?.refund_request_id ?? ticket?.refundRequestId
      ?? eligibility.refund_request_id ?? eligibility.refundRequestId
      ?? ticket?.latestRefundRequestId ?? ticket?.latest_refund_request_id ?? null,
    embeddedRefund: ticket?.latestRefund ?? ticket?.latest_refund ?? ticket?.refund ?? null,
  };
}

/**
 * Resolve the latest refund for a ticket (bare deep link with no
 * refundRequestId): ticket payload names the latest request, then the
 * status endpoint returns the full resource. Returns null when the
 * ticket has no refund request yet.
 */
export async function getLatestRefundForTicket(ticketId, { guestEmail } = {}) {
  const info = await getTicketForRefund(ticketId);
  if (info.embeddedRefund?.refundRequestId || info.embeddedRefund?.id) {
    return { refund: info.embeddedRefund, ticketInfo: info };
  }
  if (!info.latestRefundRequestId) return { refund: null, ticketInfo: info };
  const refund = await getRefundStatus(info.latestRefundRequestId, { guestEmail });
  return { refund, ticketInfo: info };
}

export const REFUND_STATUSES = ['pending', 'approved', 'rejected', 'processing', 'completed', 'failed'];
export const REFUND_REASONS = ['event_cancelled', 'personal_circumstances', 'duplicate_purchase', 'other', 'payment_issue', 'policy_violation'];

/** GET /refunds/eligibility/{ticketId} — policy, amounts, allowed reasons/methods. */
export async function getRefundEligibility(ticketId, { guestEmail, guestToken } = {}) {
  const params = guestEmail && !guestToken ? { guest_email: guestEmail } : undefined;
  const headers = guestToken ? { 'X-Guest-Refund-Token': guestToken } : undefined;
  return unwrap(await api.get(`/refunds/eligibility/${encodeURIComponent(ticketId)}`, { params, headers }));
}

/** Validate admin list filters before they reach the API. */
export function validateAdminRefundFilters({ status = '', eventId = '', search = '', reason = '', dateFrom = '', dateTo = '', amountMin = '', amountMax = '', page = 1 } = {}) {
  const errors = {};
  if (status && !REFUND_STATUSES.includes(status)) errors.status = 'Unknown refund status.';
  if (eventId !== '' && eventId != null && (!/^\d+$/.test(String(eventId)) || Number(eventId) < 1)) {
    errors.eventId = 'Event ID must be a positive whole number.';
  }
  if (search && String(search).trim().length > 100) errors.search = 'Search must be 100 characters or fewer.';
  if (reason && !REFUND_REASONS.includes(reason)) errors.reason = 'Unknown refund reason.';
  const validDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(v));
  if (dateFrom && !validDate(dateFrom)) errors.dateFrom = 'Enter a valid start date.';
  if (dateTo && !validDate(dateTo)) errors.dateTo = 'Enter a valid end date.';
  if (!errors.dateFrom && !errors.dateTo && dateFrom && dateTo && dateTo < dateFrom) errors.dateTo = 'End date must be on or after the start date.';
  const amount = (v) => v === '' || v == null ? null : Number(v);
  if (amount(amountMin) != null && (!Number.isFinite(amount(amountMin)) || amount(amountMin) < 0)) errors.amountMin = 'Minimum amount must be zero or more.';
  if (amount(amountMax) != null && (!Number.isFinite(amount(amountMax)) || amount(amountMax) < 0)) errors.amountMax = 'Maximum amount must be zero or more.';
  if (!errors.amountMin && !errors.amountMax && amount(amountMin) != null && amount(amountMax) != null && amount(amountMax) < amount(amountMin)) errors.amountMax = 'Maximum amount must be at least the minimum.';
  if (page != null && (!Number.isInteger(Number(page)) || Number(page) < 1)) errors.page = 'Page must be a positive whole number.';
  return errors;
}

export async function listAdminRefunds({ status, eventId, search, reason, dateFrom, dateTo, amountMin, amountMax, page, perPage, sortBy, sortOrder, cursor, pagination } = {}) {
  const errors = validateAdminRefundFilters({ status, eventId, search, reason, dateFrom, dateTo, amountMin, amountMax, page });
  if (Object.keys(errors).length) {
    const err = new Error(Object.values(errors)[0]);
    err.validationErrors = errors;
    throw err;
  }
  const params = {};
  if (status) params.status = status;
  if (eventId !== '' && eventId != null) params.event_id = Number(eventId);
  if (search?.trim()) params.search = search.trim();
  if (reason) params.reason = reason;
  if (dateFrom) params.date_from = dateFrom;
  if (dateTo) params.date_to = dateTo;
  if (amountMin !== '' && amountMin != null) params.amount_min = Number(amountMin);
  if (amountMax !== '' && amountMax != null) params.amount_max = Number(amountMax);
  if (page) params.page = page;
  if (perPage) params.per_page = perPage;
  // Step 236 server sort + keyset cursor (backend 422s unknowns).
  if (sortBy) params.sort_by = sortBy;
  if (sortOrder) params.sort_order = sortOrder;
  if (pagination) params.pagination = pagination;
  if (cursor) params.cursor = cursor;
  const res = await api.get('/admin/refunds', { params });
  return {
    refunds: Array.isArray(res?.data?.data) ? res.data.data : [],
    meta: res?.data?.meta ?? null,
    summary: res?.data?.summary ?? null,
    links: res?.data?.links ?? null,
  };
}

/** Admin detail; callers fall back to the list row on 404/405. */
export async function getAdminRefund(refundRequestId) {
  return unwrap(await api.get(`/admin/refunds/${encodeURIComponent(refundRequestId)}`));
}

export async function approveRefund(refundRequestId, { approvedAmount, adminNotes } = {}) {
  const payload = {};
  if (approvedAmount !== '' && approvedAmount != null) payload.approved_amount = Number(approvedAmount);
  if (adminNotes?.trim()) payload.admin_notes = adminNotes.trim();
  return unwrap(await api.put(`/admin/refunds/${encodeURIComponent(refundRequestId)}/approve`, payload));
}

export async function rejectRefund(refundRequestId, { adminNotes } = {}) {
  const payload = {};
  if (adminNotes?.trim()) payload.admin_notes = adminNotes.trim();
  return unwrap(await api.put(`/admin/refunds/${encodeURIComponent(refundRequestId)}/reject`, payload));
}

export async function retryRefund(refundRequestId) {
  return unwrap(await api.post(`/admin/refunds/${encodeURIComponent(refundRequestId)}/retry`));
}

export const refundService = {
  requestRefund, getRefundStatus, appealRefund, listAdminRefunds,
  approveRefund, rejectRefund, retryRefund,
  getTicketForRefund, getLatestRefundForTicket, getAdminRefund,
  validateAdminRefundFilters, getRefundEligibility, requestGuestRefundToken,
};

/** PRD 209 CSV export of the filtered admin set (server-capped). */
export async function exportAdminRefundsCsv({ status = '', eventId = '', search = '', reason = '', dateFrom = '', dateTo = '', amountMin = '', amountMax = '' } = {}) {
  const params = {};
  if (status) params.status = status;
  if (eventId !== '' && eventId != null) params.event_id = Number(eventId);
  if (search?.trim()) params.search = search.trim();
  if (reason) params.reason = reason;
  if (dateFrom) params.date_from = dateFrom;
  if (dateTo) params.date_to = dateTo;
  if (amountMin !== '' && amountMin != null) params.amount_min = Number(amountMin);
  if (amountMax !== '' && amountMax != null) params.amount_max = Number(amountMax);
  const res = await api.get('/admin/refunds/export', { params, responseType: 'blob' });
  const blob = res.data instanceof Blob ? res.data : new Blob([String(res.data ?? '')], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url; link.download = 'refunds-export.csv';
    document.body.appendChild(link); link.click(); link.remove();
  } finally { URL.revokeObjectURL(url); }
}

/** Minimal valid text PDF receipt from the real refund payload (no dependency). */
export function refundReceiptPdf(refund = {}) {
  const esc = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[^\x20-\x7E]/g, '?');
  const lines = [
    'Eventiq Refund Receipt',
    `Reference: ${refund.referenceNumber || refund.refundRequestId || ''}`,
    `Status: ${refund.status || ''}`,
    `Event: ${refund.ticket?.event?.title || ''}`,
    `Amount: ${refund.currency || 'NGN'} ${refund.approvedAmount ?? refund.refundAmount ?? ''}`,
    `Method: ${refund.refundMethod || ''}`,
    `Reason: ${refund.reason || ''}`,
    `Submitted: ${refund.createdAt || ''}`,
    refund.completedAt ? `Completed: ${refund.completedAt}` : '',
  ].filter(Boolean);
  const stream = ['BT /F1 12 Tf 40 800 Td 16 TL', ...lines.map((l) => `(${esc(l)}) Tj T*`), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n'; const offsets = [];
  objects.forEach((body, i) => { offsets[i] = pdf.length; pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((off) => { pdf += `${String(off).padStart(10, '0')} 00000 n \n`; });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
}

export function downloadRefundReceipt(refund) {
  const url = URL.createObjectURL(new Blob([refundReceiptPdf(refund)], { type: 'application/pdf' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = `refund-receipt-${refund?.referenceNumber || refund?.refundRequestId || 'refund'}.pdf`;
    document.body.appendChild(link); link.click(); link.remove();
  } finally { URL.revokeObjectURL(url); }
}

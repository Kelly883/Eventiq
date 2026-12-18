import { api } from '../../../lib/api';

// Real backend contract (api baseURL already ends in /api — never prefix
// paths with /api again, that produced /api/api/... 404s):
//   POST /refunds/request            {ticket_id, reason, refund_method, explanation?, guest_email?, idempotency_key?}
//   GET  /refunds/status/{id}        owner (or guest_email match)
//   POST /refunds/{id}/appeal        {reason, guest_email?}
//   GET  /admin/refunds?status=&event_id=&page=   (paginated, 20/page)
//   PUT  /admin/refunds/{id}/approve {approved_amount?, admin_notes?}
//   PUT  /admin/refunds/{id}/reject  {admin_notes?}
//   POST /admin/refunds/{id}/retry
// Responses are RefundRequestResource: single = {data: {...}},
// list = {data: [...], links, meta}.

const unwrap = (res) => res?.data?.data ?? res?.data ?? null;

export function refundApiError(err, fallback = 'Something went wrong. Please try again.') {
  const data = err?.response?.data;
  const firstFieldError = data?.errors ? Object.values(data.errors).flat()[0] : null;
  return firstFieldError || data?.message || fallback;
}

export async function requestRefund({ ticketId, reason, refundMethod, explanation, guestEmail, idempotencyKey } = {}) {
  const payload = { ticket_id: ticketId, reason, refund_method: refundMethod };
  if (explanation?.trim()) payload.explanation = explanation.trim();
  if (guestEmail) payload.guest_email = guestEmail;
  if (idempotencyKey) payload.idempotency_key = idempotencyKey;
  return unwrap(await api.post('/refunds/request', payload));
}

export async function getRefundStatus(refundRequestId, { guestEmail } = {}) {
  const params = guestEmail ? { guest_email: guestEmail } : undefined;
  return unwrap(await api.get(`/refunds/status/${encodeURIComponent(refundRequestId)}`, { params }));
}

export async function appealRefund(refundRequestId, { reason, guestEmail } = {}) {
  const payload = { reason: reason?.trim() };
  if (guestEmail) payload.guest_email = guestEmail;
  return unwrap(await api.post(`/refunds/${encodeURIComponent(refundRequestId)}/appeal`, payload));
}

export async function listAdminRefunds({ status, eventId, page } = {}) {
  const params = {};
  if (status) params.status = status;
  if (eventId !== '' && eventId != null) params.event_id = eventId;
  if (page) params.page = page;
  const res = await api.get('/admin/refunds', { params });
  return {
    refunds: Array.isArray(res?.data?.data) ? res.data.data : [],
    meta: res?.data?.meta ?? null,
    links: res?.data?.links ?? null,
  };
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
};

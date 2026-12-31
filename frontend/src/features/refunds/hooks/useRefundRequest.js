import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getRefundEligibility, getTicketForRefund, refundApiError, requestRefund,
} from '../services/refundService';

// PRD 209: explanation capped at 500 chars, mirrored by backend
// StoreRefundRequest validation.
export const REFUND_EXPLANATION_MAX = 500;

export function validateRefundRequestForm(form, eligibility) {
  const errors = {};
  if (!form.reason) errors.reason = 'Refund reason is required';
  if (!form.refundMethod) errors.refundMethod = 'Refund method is required';
  const allowed = eligibility?.allowedRefundMethods;
  if (form.refundMethod && Array.isArray(allowed) && allowed.length && !allowed.includes(form.refundMethod)) {
    errors.refundMethod = 'Select a refund method allowed for this event';
  }
  if ((form.explanation ?? '').length > REFUND_EXPLANATION_MAX) {
    errors.explanation = `Explanation must be ${REFUND_EXPLANATION_MAX} characters or fewer`;
  }
  if (!form.termsAccepted) errors.termsAccepted = 'Please confirm you understand the refund terms';
  return errors;
}

export function refundSubmitErrorMessage(err) {
  const status = err?.response?.status;
  if (status === 401) return 'Your session has expired. Please sign in again to request a refund.';
  if (status === 403) return 'You can only request refunds for tickets you own. Please select your ticket from My Tickets.';
  if (status === 404) return 'Ticket not found. Please verify the ticket ID.';
  if (status === 409) return 'You have already requested a refund for this ticket — a refund request already exists.';
  if (status === 429) return 'Too many refund requests. Please wait a moment and try again.';
  return refundApiError(err, 'Failed to submit refund request. Please try again.');
}

/**
 * Refund-request state (PRD 236): ticket ownership/eligibility prefetch,
 * policy/amounts from GET /refunds/eligibility/{id}, form + validation,
 * real-time refund amount, and submission with one idempotency key per
 * form session so a retried submit replays server-side. The page only
 * renders state and calls submit().
 */
export function useRefundRequest(ticketId) {
  const [form, setForm] = useState({ reason: '', explanation: '', refundMethod: 'original_payment_method', termsAccepted: false });
  const [errors, setErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [submissionResult, setSubmissionResult] = useState(null);
  const [duplicateExisting, setDuplicateExisting] = useState(false);
  const [prefetchNonce, setPrefetchNonce] = useState(0);
  const [prefetch, setPrefetch] = useState({ state: ticketId ? 'loading' : 'missing', info: null, message: null });
  const [eligibility, setEligibility] = useState(null);
  // #64: guest token arrives in the URL fragment; capture + strip it
  // immediately so it never persists in history/Referer.
  const guestTokenRef = useRef(null);
  if (guestTokenRef.current === null && typeof window !== 'undefined') {
    const match = window.location.hash.match(/guest_token=([^&]+)/);
    guestTokenRef.current = match ? decodeURIComponent(match[1]) : '';
    if (match) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  const idempotencyKey = useRef(
    globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `refund-${Date.now()}-${Math.random()}`,
  );

  useEffect(() => {
    if (!ticketId) { setPrefetch({ state: 'missing', info: null, message: null }); return undefined; }
    let cancelled = false;
    setPrefetch({ state: 'loading', info: null, message: null });
    getTicketForRefund(ticketId)
      .then((info) => {
        if (cancelled) return;
        setPrefetch({
          state: info.eligible === false ? 'ineligible' : 'ready',
          info,
          message: info.eligibilityReason,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        const status = err?.response?.status;
        setPrefetch({
          state: status === 403 ? 'forbidden' : status === 404 ? 'not-found' : 'error',
          info: null,
          message: refundApiError(err, 'Failed to load this ticket. Please try again.'),
        });
      });
    return () => { cancelled = true; };
  }, [ticketId, prefetchNonce]);

  useEffect(() => {
    if (prefetch.state !== 'ready' || !ticketId) return undefined;
    let cancelled = false;
    getRefundEligibility(ticketId, { guestToken: guestTokenRef.current || undefined })
      .then((data) => { if (!cancelled && data) setEligibility(data); })
      .catch(() => { /* generic policy card + all options; server validates */ });
    return () => { cancelled = true; };
  }, [prefetch.state, ticketId]);

  // Keep the selected method within the policy's allowed set.
  useEffect(() => {
    const allowed = eligibility?.allowedRefundMethods;
    if (Array.isArray(allowed) && allowed.length) {
      setForm((f) => (allowed.includes(f.refundMethod) ? f : { ...f, refundMethod: allowed[0] }));
    }
  }, [eligibility]);

  const updateForm = useCallback((patch) => {
    setForm((f) => ({ ...f, ...patch }));
  }, []);

  // Real-time amount: server-computed when present, else original × %.
  const refundAmount = useMemo(() => {
    if (eligibility?.refundAmount != null) return Number(eligibility.refundAmount);
    const original = Number(eligibility?.originalAmount);
    const pct = Number(eligibility?.refundPercentage);
    if (!Number.isFinite(original) || !Number.isFinite(pct)) return null;
    return Math.round(original * pct) / 100;
  }, [eligibility]);

  const submittingRef = useRef(false);
  const submit = useCallback(async () => {
    // State-based disabling lags a render; a double Enter/click must
    // not fire two POSTs (idempotency key is the server backstop).
    if (submittingRef.current) return null;
    const newErrors = validateRefundRequestForm(form, eligibility);
    setErrors(newErrors);
    if (Object.keys(newErrors).length) return null;
    submittingRef.current = true;
    setIsSubmitting(true);
    setError(null);
    setDuplicateExisting(false);
    try {
      const refund = await requestRefund({
        ticketId,
        reason: form.reason,
        refundMethod: form.refundMethod,
        explanation: form.explanation,
        guestToken: guestTokenRef.current || undefined,
        idempotencyKey: idempotencyKey.current,
      });
      const result = {
        refundRequestId: refund?.refundRequestId ?? refund?.id ?? null,
        status: refund?.status ?? null,
        refundAmount: refund?.refundAmount ?? refundAmount,
        referenceNumber: refund?.referenceNumber ?? null,
        expectedProcessingDays: refund?.expectedProcessingDays
          ?? eligibility?.policy?.processingTimeDays ?? eligibility?.processingTimeDays ?? null,
      };
      setSubmissionResult(result);
      return result;
    } catch (err) {
      setError(refundSubmitErrorMessage(err));
      if (err?.response?.status === 409) setDuplicateExisting(true);
      return null;
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [form, eligibility, ticketId, refundAmount]);

  const retryPrefetch = useCallback(() => setPrefetchNonce((n) => n + 1), []);

  return {
    form, updateForm, errors, isSubmitting, error, submissionResult,
    duplicateExisting, retryPrefetch,
    prefetch, eligibility, refundAmount, submit,
  };
}

export default useRefundRequest;

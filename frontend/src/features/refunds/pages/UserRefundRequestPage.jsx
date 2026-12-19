import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { LoadingSpinner } from '../../common';
import { getTicketForRefund, refundApiError, requestRefund } from '../services/refundService';

const UserRefundRequestPage = () => {
  const { ticketId } = useParams();
  const { loading } = useAuthContext();
  const navigate = useNavigate();
  const [form, setForm] = useState({ reason: '', explanation: '', refundMethod: 'original_payment_method' });
  const [errors, setErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(null);
  // One idempotency key per form session: a retried submit replays the
  // original request server-side instead of creating a duplicate.
  // Ownership/eligibility prefetch: the form is only shown for a ticket
  // the user owns (403 other owner, 404 unknown) that is refund-eligible.
  const [prefetch, setPrefetch] = useState({ state: ticketId ? 'loading' : 'missing', info: null, message: null });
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
  }, [ticketId]);

  const idempotencyKey = useRef(
    globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `refund-${Date.now()}-${Math.random()}`,
  );

  const handleSubmit = async (e) => {
    e.preventDefault();
    const newErrors = {};
    if (!form.reason) newErrors.reason = 'Refund reason is required';
    if (!form.refundMethod) newErrors.refundMethod = 'Refund method is required';
    setErrors(newErrors);
    if (Object.keys(newErrors).length) return;

    setIsSubmitting(true);
    setError(null);
    try {
      const refund = await requestRefund({
        ticketId,
        reason: form.reason,
        refundMethod: form.refundMethod,
        explanation: form.explanation,
        idempotencyKey: idempotencyKey.current,
      });
      const id = refund?.refundRequestId;
      navigate(
        `/my-tickets/${ticketId}/refund-status${id ? `?refundRequestId=${encodeURIComponent(id)}` : ''}`,
        { state: { refundRequestId: id } },
      );
    } catch (err) {
      const status = err?.response?.status;
      if (status === 403) setError('You can only request refunds for tickets you own. Please select your ticket from My Tickets.');
      else if (status === 404) setError('Ticket not found. Please verify the ticket ID.');
      else setError(refundApiError(err, 'Failed to submit refund request. Please try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading || prefetch.state === 'loading') return <LoadingSpinner message="Loading ticket information..." />;

  const backLink = (
    <Link to={ticketId ? `/my-tickets/${ticketId}` : '/my-tickets'} className="text-sm font-medium text-indigo-600 hover:text-indigo-800">
      ← Back to {ticketId ? 'ticket' : 'My Tickets'}
    </Link>
  );

  if (prefetch.state !== 'ready') {
    const heading = {
      missing: 'No ticket selected',
      'not-found': 'Ticket not found',
      forbidden: 'Not your ticket',
      ineligible: 'Refund not available for this ticket',
      error: 'Could not load this ticket',
    }[prefetch.state] ?? 'Refund unavailable';
    const detail = prefetch.state === 'missing'
      ? 'Please select a ticket from My Tickets to request a refund.'
      : prefetch.state === 'not-found'
        ? 'We could not find that ticket. Please check the link, or select your ticket from My Tickets.'
        : prefetch.state === 'forbidden'
          ? 'You can only request refunds for tickets you own. Please select your ticket from My Tickets.'
          : prefetch.message || 'This ticket is not eligible for a refund.';
    return (
      <div className="mx-auto max-w-2xl p-6">
        {backLink}
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-5" role="alert">
          <h1 className="text-lg font-bold text-slate-900">{heading}</h1>
          <p className="mt-1 text-sm text-slate-600">{detail}</p>
          {prefetch.info?.reference && (
            <p className="mt-2 text-sm text-slate-500">Ticket reference: {prefetch.info.reference}</p>
          )}
          {prefetch.info?.latestRefundRequestId && (
            <p className="mt-3">
              <Link
                to={`/my-tickets/${ticketId}/refund-status?refundRequestId=${encodeURIComponent(prefetch.info.latestRefundRequestId)}`}
                className="text-sm font-medium text-indigo-600 underline"
              >
                View refund status
              </Link>
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl p-6">
      <div className="mb-6 border-b border-slate-200 pb-4">
        {backLink}
        <h1 className="mt-2 text-2xl font-bold text-slate-900">Request a Refund</h1>
        <p className="text-sm text-slate-500">
          Request money back for ticket {prefetch.info?.reference ?? `#${ticketId}`}
          {prefetch.info?.eventTitle ? ` — ${prefetch.info.eventTitle}` : ''}.
        </p>
      </div>

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4" role="alert">
          <p className="text-sm text-red-600">{error}</p>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-2 block text-sm font-medium text-slate-700" htmlFor="refund-reason">
            Refund Reason <span className="text-red-500">*</span>
          </label>
          <select id="refund-reason" value={form.reason}
            onChange={(e) => setForm({ ...form, reason: e.target.value })}
            className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" required>
            <option value="" disabled>Select a reason</option>
            <option value="event_cancelled">Event was cancelled</option>
            <option value="personal_circumstances">Personal circumstances</option>
            <option value="duplicate_purchase">Duplicate purchase</option>
            <option value="payment_issue">Payment issue</option>
            <option value="policy_violation">Policy violation</option>
            <option value="other">Other</option>
          </select>
          {errors.reason && <p className="mt-1 text-xs text-red-600">{errors.reason}</p>}
        </div>

        <div>
          <label className="mb-2 block text-sm font-medium text-slate-700" htmlFor="refund-explanation">
            Explanation (optional)
          </label>
          <textarea id="refund-explanation" value={form.explanation} maxLength={5000}
            onChange={(e) => setForm({ ...form, explanation: e.target.value })}
            className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            rows={3} placeholder="Enter any additional details about your refund request" />
        </div>

        <div>
          <label className="mb-2 block text-sm font-medium text-slate-700" htmlFor="refund-method">Refund Method</label>
          <select id="refund-method" value={form.refundMethod}
            onChange={(e) => setForm({ ...form, refundMethod: e.target.value })}
            className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" required>
            <option value="original_payment_method">Original payment method</option>
            <option value="store_credit">Store credit</option>
            <option value="alternative_payment_method">Alternative payment method</option>
          </select>
          {errors.refundMethod && <p className="mt-1 text-xs text-red-600">{errors.refundMethod}</p>}
        </div>

        <button type="submit" disabled={isSubmitting}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
          {isSubmitting ? 'Submitting...' : 'Request Refund'}
        </button>
      </form>

      <div className="mt-6 rounded-lg border border-slate-200 bg-slate-50 p-4">
        <h3 className="mb-2 font-medium text-slate-800">Refund Policy</h3>
        <p className="text-sm text-slate-500">
          Refunds are subject to the event organizer&apos;s refund policy.{' '}
          <Link to="/refund-policy" className="font-medium text-indigo-600 underline">View full refund policy</Link>
        </p>
      </div>
    </div>
  );
};

export default UserRefundRequestPage;

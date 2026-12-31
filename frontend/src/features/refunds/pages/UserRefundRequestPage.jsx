import React from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { LoadingSpinner } from '../../common';
import { useRefundRequest, validateRefundRequestForm, REFUND_EXPLANATION_MAX } from '../hooks/useRefundRequest';
import RefundCalculationCard from '../components/RefundCalculationCard';
import RefundPolicyInfoCard from '../components/RefundPolicyInfoCard';
import RefundReasonSelect from '../components/RefundReasonSelect';
import RefundMethodRadioGroup from '../components/RefundMethodRadioGroup';
import RefundBreadcrumbs from '../components/RefundBreadcrumbs';
import { showToast } from '../../../lib/api';

// PRD 236: all fetching/form/submission state lives in useRefundRequest;
// this page only renders state and navigates on success.
const UserRefundRequestPage = () => {
  const { ticketId } = useParams();
  const { loading } = useAuthContext();
  const navigate = useNavigate();
  const {
    form, updateForm, errors, isSubmitting, error, duplicateExisting,
    retryPrefetch, prefetch, eligibility, submit,
  } = useRefundRequest(ticketId);

  const [confirmation, setConfirmation] = React.useState(null);
  // Gate the submit on the same validator submit() runs, so an empty
  // form (no reason / terms unchecked) cannot be sent at all.
  const formValid = Object.keys(validateRefundRequestForm(form, eligibility)).length === 0;

  const handleSubmit = async (e) => {
    e.preventDefault();
    const result = await submit();
    if (!result) return;
    // PRD 209: confirmation screen with reference + timeline instead
    // of navigating away immediately; PRD 264 toast kept.
    showToast('Refund request submitted',
      `Reference ${result.referenceNumber || result.refundRequestId || 'pending'} — track it on the status page.`, 'success');
    setConfirmation(result);
  };

  if (loading || prefetch.state === 'loading') return <LoadingSpinner message="Loading ticket information..." />;

  const breadcrumbs = (
    <RefundBreadcrumbs ticketId={ticketId} eventName={prefetch.info?.eventTitle} current="Refund Request" />
  );
  const backLink = (
    <Link to={ticketId ? `/my-tickets/${ticketId}` : '/my-tickets'} className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 hover:text-indigo-800">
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
      <div className="mx-auto max-w-2xl p-4 sm:p-6">
        {breadcrumbs}
        {backLink}
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-5" role="alert">
          <h1 className="text-lg font-bold text-slate-900">{heading}</h1>
          <p className="mt-1 text-sm text-slate-600">{detail}</p>
          {prefetch.info?.reference && (
            <p className="mt-2 break-all text-sm text-slate-500">Ticket reference: {prefetch.info.reference}</p>
          )}
          {prefetch.state === 'error' && (
            <p className="mt-3">
              <button type="button" onClick={retryPrefetch}
                className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
                Retry
              </button>
            </p>
          )}
          {prefetch.info?.latestRefundRequestId && (
            <p className="mt-3">
              <Link
                to={`/my-tickets/${ticketId}/refund-status?refundRequestId=${encodeURIComponent(prefetch.info.latestRefundRequestId)}`}
                className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 underline"
              >
                View refund status
              </Link>
            </p>
          )}
        </div>
      </div>
    );
  }

  if (confirmation) {
    const id = confirmation.refundRequestId;
    return (
      <div className="mx-auto max-w-2xl p-4 sm:p-6">
        {breadcrumbs}
        <section aria-label="Refund request confirmation"
          className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-6">
          <h1 className="text-2xl font-bold text-slate-900">Refund request submitted</h1>
          <dl className="mt-4 space-y-2 text-sm text-slate-700">
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
              <dt className="font-medium">Reference number</dt>
              <dd className="min-w-0 break-all text-right font-mono font-semibold">{confirmation.referenceNumber || id || 'Pending'}</dd>
            </div>
            {confirmation.status && (
              <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                <dt className="font-medium">Status</dt>
                <dd className="capitalize">{String(confirmation.status).replace(/_/g, ' ')}</dd>
              </div>
            )}
            {confirmation.refundAmount != null && (
              <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
                <dt className="font-medium">Refund amount</dt>
                <dd>{eligibility?.currency ?? 'NGN'} {confirmation.refundAmount}</dd>
              </div>
            )}
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
              <dt className="font-medium">Expected processing time</dt>
              <dd>{confirmation.expectedProcessingDays
                ? `${confirmation.expectedProcessingDays} business day(s) after approval`
                : 'Reviewed first; timing is shown on the status page once approved.'}</dd>
            </div>
          </dl>
          <p className="mt-4 text-sm text-slate-600">
            We will notify you when your request is reviewed. Keep your reference
            number for support enquiries.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button"
              onClick={() => navigate(
                `/my-tickets/${ticketId}/refund-status${id ? `?refundRequestId=${encodeURIComponent(id)}` : ''}`,
                { state: { refundRequestId: id } },
              )}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
              View Status
            </button>
            <Link to={ticketId ? `/my-tickets/${ticketId}` : '/my-tickets'}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Back to ticket
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl p-4 sm:p-6">
      <div className="mb-6 border-b border-slate-200 pb-4">
        {breadcrumbs}
        {backLink}
        <h1 className="mt-2 text-2xl font-bold text-slate-900">Request a Refund</h1>
        <p className="text-sm text-slate-500">
          Request money back for ticket {prefetch.info?.reference ?? `#${ticketId}`}
          {prefetch.info?.eventTitle ? ` — ${prefetch.info.eventTitle}` : ''}.
        </p>
      </div>

      <section aria-label="Ticket summary" className="mb-4 rounded-lg border border-slate-200 bg-white p-4 text-sm">
        <h2 className="font-semibold text-slate-900">{prefetch.info?.eventTitle || eligibility?.ticket?.event?.title || 'Your ticket'}</h2>
        <dl className="mt-2 grid grid-cols-1 gap-2 text-slate-600 min-[420px]:grid-cols-2 [&_dd]:min-w-0 [&_dd]:break-words">
          <div><dt className="font-medium">Ticket</dt><dd>{prefetch.info?.reference ?? `#${ticketId}`}</dd></div>
          {(eligibility?.ticket?.event?.startDatetime) && (
            <div><dt className="font-medium">Event date</dt><dd>{new Date(eligibility.ticket.event.startDatetime).toLocaleDateString()}</dd></div>)}
          {eligibility?.originalAmount != null && (
            <div><dt className="font-medium">Original price</dt><dd>{eligibility.currency ?? 'NGN'} {eligibility.originalAmount}</dd></div>)}
          {eligibility?.refundPercentage != null && (
            <div><dt className="font-medium">Refund percentage</dt><dd>{eligibility.refundPercentage}%</dd></div>)}
        </dl>
      </section>

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4" role="alert">
          <p className="text-sm text-red-600">{error}</p>
          {duplicateExisting && (
            <p className="mt-2">
              <Link to={`/my-tickets/${ticketId}/refund-status`}
                className="inline-flex min-h-[44px] items-center text-sm font-semibold text-indigo-600 underline">
                View Existing Request
              </Link>
            </p>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <RefundReasonSelect reasons={eligibility?.allowedReasons} value={form.reason}
          error={errors.reason} onChange={(reason) => updateForm({ reason })} />

        <div>
          <label className="mb-2 block text-sm font-medium text-slate-700" htmlFor="refund-explanation">
            Explanation (optional)
          </label>
          <textarea id="refund-explanation" value={form.explanation} maxLength={REFUND_EXPLANATION_MAX}
            onChange={(e) => updateForm({ explanation: e.target.value })}
            className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
            rows={3} placeholder="Enter any additional details about your refund request" />
          {errors.explanation && <p role="alert" className="mt-1 text-sm text-red-600">{errors.explanation}</p>}
          <p className="mt-1 text-right text-xs text-slate-400">{form.explanation.length}/{REFUND_EXPLANATION_MAX}</p>
        </div>

        <RefundMethodRadioGroup methods={eligibility?.allowedRefundMethods} value={form.refundMethod}
          error={errors.refundMethod} onChange={(refundMethod) => updateForm({ refundMethod })} />

        <div>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={form.termsAccepted}
              onChange={(e) => updateForm({ termsAccepted: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-indigo-600" />
            <span>I understand the refund terms, including the refund percentage and processing time above.</span>
          </label>
          {errors.termsAccepted && <p role="alert" className="mt-1 text-sm text-red-600">{errors.termsAccepted}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={isSubmitting || !formValid}
            className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
            {isSubmitting ? 'Submitting...' : 'Request Refund'}
          </button>
          {!isSubmitting && !formValid && (
            <p className="text-xs text-slate-500">
              Choose a refund reason and confirm you understand the refund terms to enable this button.
            </p>
          )}
        </div>
      </form>

      <div className="mt-6 space-y-4">
        {eligibility?.originalAmount != null && (
          <RefundCalculationCard originalAmount={eligibility.originalAmount}
            refundPercentage={eligibility.refundPercentage} refundMethod={form.refundMethod}
            currency={eligibility.currency ?? 'NGN'} />
        )}
        <RefundPolicyInfoCard policy={eligibility?.policy ?? null} />
        <p className="text-sm text-slate-500">
          <Link to="/refund-policy" className="inline-flex min-h-[44px] items-center font-medium text-indigo-600 underline">View full refund policy</Link>
        </p>
      </div>
    </div>
  );
};

export default UserRefundRequestPage;

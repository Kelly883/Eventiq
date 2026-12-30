import React, { useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { showToast } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { LoadingSpinner } from '../../common';
import { useRefundDetail } from '../hooks/useRefundDetail';
import { downloadRefundReceipt, refundApiError } from '../services/refundService';
import { formatRefundReason, formatRefundStatus } from '../utils/statusFormatter';
import AppealModal from '../components/AppealModal';
import RefundStatusBadge from '../components/RefundStatusBadge';
import RefundMethodBadge from '../components/RefundMethodBadge';
import RefundTimeline from '../components/RefundTimeline';
import RefundHistoryList from '../components/RefundHistoryList';
import RefundBreadcrumbs from '../components/RefundBreadcrumbs';

const fmtDate = (v) => (v ? new Date(v).toLocaleDateString() : null);

const UserRefundStatusPage = () => {
  const { ticketId, refundRequestId: paramId } = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const { loading: authLoading } = useAuthContext();

  // Explicit refund id wins (route param, ?refundRequestId=, nav state);
  // a bare /my-tickets/:ticketId/refund-status deep link resolves the
  // ticket's latest refund request via the ticket payload.
  const refundRequestId = paramId || searchParams.get('refundRequestId') || location.state?.refundRequestId || null;

  const { refund, ticketInfo, noRefund, loading, error, appealing, refetch, appeal, timeline } =
    useRefundDetail(refundRequestId, { ticketId });
  const [showAppeal, setShowAppeal] = useState(false);
  const [appealReason, setAppealReason] = useState('');
  const [appealError, setAppealError] = useState(null);


  const appealingRef = useRef(false);
  const handleAppeal = async () => {
    if (!appealReason.trim() || appealingRef.current) return;
    appealingRef.current = true;
    setAppealError(null);
    try {
      await appeal(appealReason);
      setShowAppeal(false);
      setAppealReason('');
      showToast('Appeal submitted', 'Your refund request is back under review.', 'success');
    } catch (err) {
      setAppealError(refundApiError(err, 'Failed to submit appeal.'));
    } finally {
      appealingRef.current = false;
    }
  };

  if (authLoading || loading) {
    return <LoadingSpinner message="Loading refund status..." />;
  }

  const breadcrumbs = (
    <RefundBreadcrumbs
      ticketId={ticketId}
      eventName={ticketInfo?.eventTitle ?? refund?.ticket?.event?.title}
      current="Refund Status"
    />
  );
  const backLink = (
    <Link to={ticketId ? `/my-tickets/${ticketId}` : '/my-tickets'} className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 hover:text-indigo-800">
      ← Back to {ticketId ? 'ticket' : 'My Tickets'}
    </Link>
  );
  const ticketReference = ticketInfo?.reference ?? refund?.ticket?.id ?? refund?.ticketId ?? ticketId;

  if (!refundRequestId && !ticketId) {
    return (
      <div className="mx-auto max-w-2xl p-4 sm:p-6">
        {breadcrumbs}
        {backLink}
        <h1 className="mt-2 text-2xl font-bold text-slate-900">Refund Status</h1>
        <p className="mt-2 text-sm text-slate-500">
          Select a ticket from My Tickets to see its refund status.
        </p>
      </div>
    );
  }

  if (noRefund) {
    return (
      <div className="mx-auto max-w-2xl p-4 sm:p-6">
        {breadcrumbs}
        {backLink}
        <h1 className="mt-2 text-2xl font-bold text-slate-900">Refund Status</h1>
        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-5">
          <p className="text-sm text-slate-700">
            No refund request has been made for ticket {ticketReference}
            {ticketInfo?.eventTitle ? ` (${ticketInfo.eventTitle})` : ''} yet.
          </p>
          {ticketInfo?.eligible === false && ticketInfo?.eligibilityReason && (
            <p className="mt-1 text-sm text-slate-500">{ticketInfo.eligibilityReason}</p>
          )}
          {ticketInfo?.eligible !== false && (
            <p className="mt-3">
              <Link to={`/my-tickets/${ticketId}/refund-request`} className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 underline">
                Request a refund
              </Link>
            </p>
          )}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-2xl p-4 sm:p-6">
        {breadcrumbs}
        {backLink}
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-5" role="alert">
          <p className="text-sm font-medium text-red-800">{error}</p>
          <button type="button" onClick={refetch}
            className="mt-3 inline-flex min-h-[44px] items-center rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700">
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!refund) return <div className="p-6 text-sm text-slate-500">No refund request found.</div>;

  return (
    <div className="mx-auto max-w-2xl p-4 sm:p-6">
      <div className="mb-6 border-b border-slate-200 pb-4">
        {breadcrumbs}
        {backLink}
        <h1 className="mt-2 text-2xl font-bold text-slate-900">Refund Status</h1>
        {ticketReference && (
          <p className="break-all text-sm text-slate-500">Ticket reference: {ticketReference}</p>
        )}
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <RefundStatusBadge status={refund.status} label={refund.statusLabel} />
        <p className="text-sm text-slate-500">
          Refund {refund.referenceNumber || refund.refundRequestId} — {formatRefundStatus(refund.status)}
        </p>
        <button type="button" onClick={() => downloadRefundReceipt(refund)}
          className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
          Download Receipt
        </button>
        {refund.isEligibleForAppeal && (
          <button type="button" onClick={() => setShowAppeal(true)}
            className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
            Appeal decision
          </button>
        )}
      </div>
      {refund.isEligibleForAppeal && refund.appealDeadline && (
        <p className="mb-4 text-xs text-slate-500">Appeals close on {fmtDate(refund.appealDeadline)}.</p>
      )}

      <dl className="mb-6 grid grid-cols-1 gap-3 text-sm min-[420px]:grid-cols-2 [&_dd]:min-w-0 [&_dd]:break-words [&_dt]:min-w-0">
        <dt className="font-medium text-slate-600">Event</dt>
        <dd>{refund.ticket?.event?.title ?? '—'}</dd>
        <dt className="font-medium text-slate-600">Refund amount</dt>
        <dd>{refund.formattedRefundAmount || `${refund.currency} ${refund.refundAmount}`}</dd>
        {refund.approvedAmount != null && (
          <>
            <dt className="font-medium text-slate-600">Approved amount</dt>
            <dd>{refund.currency} {refund.approvedAmount}</dd>
          </>
        )}
        <dt className="font-medium text-slate-600">Reason</dt>
        <dd>{formatRefundReason(refund.reason)}</dd>
        <dt className="font-medium text-slate-600">Method</dt>
        <dd><RefundMethodBadge method={refund.refundMethod} /></dd>
        <dt className="font-medium text-slate-600">Submitted</dt>
        <dd>{fmtDate(refund.createdAt) ?? '—'}</dd>
        {refund.expectedProcessingDays != null && (
          <>
            <dt className="font-medium text-slate-600">Expected processing</dt>
            <dd>{refund.expectedProcessingDays} business days</dd>
          </>
        )}
        {refund.rejectionReason && (
          <>
            <dt className="font-medium text-slate-600">Rejection reason</dt>
            <dd>{refund.rejectionReason}</dd>
          </>
        )}
        {refund.adminNotes && (
          <>
            <dt className="font-medium text-slate-600">Admin notes</dt>
            <dd>{refund.adminNotes}</dd>
          </>
        )}
      </dl>

      <div className="mb-6 grid gap-6 sm:grid-cols-2">
        <div><h2 className="mb-3 text-sm font-semibold text-slate-800">Progress</h2>
          <RefundTimeline refund={refund} /></div>
        <div><h2 className="mb-3 text-sm font-semibold text-slate-800">History</h2>
          <RefundHistoryList entries={timeline} /></div>
      </div>

      {refund.appeals?.length > 0 && (
        <div className="mb-6">
          <h2 className="mb-2 text-sm font-semibold text-slate-800">Appeals</h2>
          <ul className="space-y-2">
            {refund.appeals.map((a) => (
              <li key={a.id} className="rounded-lg border border-slate-200 p-3 text-sm">
                <span className="font-medium capitalize">{a.status}</span>
                <span className="text-slate-500"> · {fmtDate(a.createdAt) ?? ''}</span>
                <p className="mt-1 text-slate-700">{a.appealReason}</p>
                {a.reviewNotes && <p className="mt-1 text-slate-500">{a.reviewNotes}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <AppealModal
        isOpen={showAppeal}
        onClose={() => setShowAppeal(false)}
        onSubmit={handleAppeal}
        reason={appealReason}
        setReason={setAppealReason}
        submitting={appealing}
        error={appealError}
      />
    </div>
  );
};

export default UserRefundStatusPage;

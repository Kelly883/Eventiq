import React, { useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { showToast } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { LoadingSpinner } from '../../common';
import { useRefundDetail } from '../hooks/useRefundDetail';
import { refundApiError } from '../services/refundService';
import { formatRefundReason, formatRefundStatus } from '../utils/statusFormatter';
import AppealModal from '../components/AppealModal';
import RefundStatusBadge from '../components/RefundStatusBadge';

const fmtDate = (v) => (v ? new Date(v).toLocaleDateString() : null);

const UserRefundStatusPage = () => {
  const { ticketId, refundRequestId: paramId } = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { loading: authLoading } = useAuthContext();

  // The status endpoint is keyed by refund-request id, not ticket id.
  // It arrives via route param, ?refundRequestId= (from the request
  // page), or navigation state; otherwise let the user paste it.
  const refundRequestId = paramId || searchParams.get('refundRequestId') || location.state?.refundRequestId || null;
  const [enteredId, setEnteredId] = useState('');

  const { refund, loading, error, appealing, refetch, appeal } = useRefundDetail(refundRequestId);
  const [showAppeal, setShowAppeal] = useState(false);
  const [appealReason, setAppealReason] = useState('');
  const [appealError, setAppealError] = useState(null);

  const timeline = useMemo(() => {
    if (!refund) return [];
    const steps = [{ label: 'Submitted', date: refund.createdAt }];
    if (refund.reviewedAt) steps.push({ label: 'Reviewed', date: refund.reviewedAt });
    if (refund.approvedAt) steps.push({ label: 'Approved', date: refund.approvedAt });
    if (refund.processingStartedAt) steps.push({ label: 'Processing', date: refund.processingStartedAt });
    if (refund.completedAt) steps.push({ label: 'Completed', date: refund.completedAt });
    if (refund.lastAppealAt) steps.push({ label: 'Appeal submitted', date: refund.lastAppealAt });
    return steps.filter((s) => s.date);
  }, [refund]);

  const handleAppeal = async () => {
    if (!appealReason.trim()) return;
    setAppealError(null);
    try {
      await appeal(appealReason);
      setShowAppeal(false);
      setAppealReason('');
      showToast('Appeal submitted', 'Your refund request is back under review.', 'success');
    } catch (err) {
      setAppealError(refundApiError(err, 'Failed to submit appeal.'));
    }
  };

  if (authLoading || (refundRequestId && loading)) {
    return <LoadingSpinner message="Loading refund status..." />;
  }

  if (!refundRequestId) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        <h1 className="text-2xl font-bold text-slate-900">Refund Status</h1>
        <p className="mt-2 text-sm text-slate-500">
          Enter your refund reference to check its status{ticketId ? ` for ticket #${ticketId}` : ''}.
        </p>
        <form
          className="mt-4 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (enteredId.trim()) {
              navigate(`?refundRequestId=${encodeURIComponent(enteredId.trim())}`, { replace: true });
            }
          }}
        >
          <input value={enteredId} onChange={(e) => setEnteredId(e.target.value)}
            placeholder="Refund reference" aria-label="Refund reference"
            className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          <button type="submit" disabled={!enteredId.trim()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
            Check
          </button>
        </form>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        <div className="rounded-lg border border-red-200 bg-red-50 p-5" role="alert">
          <p className="text-sm font-medium text-red-800">{error}</p>
          <button type="button" onClick={refetch}
            className="mt-3 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!refund) return <div className="p-6 text-sm text-slate-500">No refund request found.</div>;

  return (
    <div className="mx-auto max-w-2xl p-6">
      <div className="mb-6 border-b border-slate-200 pb-4">
        <h1 className="text-2xl font-bold text-slate-900">Refund Status</h1>
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <RefundStatusBadge status={refund.status} label={refund.statusLabel} />
        <p className="text-sm text-slate-500">
          Refund {refund.referenceNumber || refund.refundRequestId} — {formatRefundStatus(refund.status)}
        </p>
        {refund.isEligibleForAppeal && (
          <button type="button" onClick={() => setShowAppeal(true)}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
            Appeal decision
          </button>
        )}
      </div>
      {refund.isEligibleForAppeal && refund.appealDeadline && (
        <p className="mb-4 text-xs text-slate-500">Appeals close on {fmtDate(refund.appealDeadline)}.</p>
      )}

      <dl className="mb-6 grid grid-cols-2 gap-3 text-sm">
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
        <dd>{formatRefundReason(refund.refundMethod)}</dd>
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

      {timeline.length > 0 && (
        <ol className="mb-6 space-y-2 border-l border-slate-200 pl-4">
          {timeline.map((step) => (
            <li key={step.label} className="text-sm">
              <span className="font-medium text-slate-800">{step.label}</span>
              <span className="text-slate-500"> — {fmtDate(step.date)}</span>
            </li>
          ))}
        </ol>
      )}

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

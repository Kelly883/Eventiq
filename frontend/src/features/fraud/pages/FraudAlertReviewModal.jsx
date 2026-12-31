import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fraudApi, fraudErrorMessage } from '../services/fraudApi';
import { showToast } from '../../../lib/api';
import {
  FRAUD_ACTION_LABELS,
  fraudStatusLabel,
  isTerminalFraudStatus,
  reviewActionsForStatus,
} from '../types/fraud';
import { formatFraudAmount, formatFraudDate, formatRiskScore } from '../utils/fraudFormatters';
import { FraudFactorsDisplay } from '../components/FraudFactorsDisplay';
import { RiskBadge } from '../components/RiskBadge';
import { StatusBadge } from '../components/FraudTransactionTable';
import { VelocityMetricsPanel } from '../components/VelocityMetricsPanel';
import { ActionButtons } from '../components/ActionButtons';
import { ConfirmationDialog } from '../components/ConfirmationDialog';

function DetailItem({ label, children }) {
  return (
    // min-w-0: grid items default to min-content width, so a long
    // fingerprint/reference would otherwise blow the column (and the
    // modal) past the viewport instead of wrapping.
    <div className="min-w-0">
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium text-slate-800">{children}</dd>
    </div>
  );
}

/**
 * Review modal for one fraud alert.
 *
 * Props:
 *  - alertId: id to load fresh detail for
 *  - initialAlert: row data shown immediately while detail loads
 *  - onClose: called on Esc / backdrop / X (parent restores focus)
 *  - onReview(action, note): performs the review; must throw on failure
 *    (modal stays open with the error) and resolves on success (parent
 *    closes, refetches and toasts).
 */
const FraudAlertReviewModal = ({ alertId, initialAlert = null, onClose, onReview }) => {
  const [alert, setAlert] = useState(initialAlert);
  const [loading, setLoading] = useState(!initialAlert);
  const [loadError, setLoadError] = useState('');
  const [refreshWarning, setRefreshWarning] = useState('');
  const [note, setNote] = useState('');
  const [submittingAction, setSubmittingAction] = useState(null);
  const [submitError, setSubmitError] = useState('');
  const [confirmAction, setConfirmAction] = useState(null);
  const dialogRef = useRef(null);
  const submitting = submittingAction !== null;

  const loadAlert = useCallback(async () => {
    setLoading((prev) => prev || !initialAlert);
    setLoadError('');
    try {
      const fresh = await fraudApi.getAlert(alertId);
      setAlert(fresh);
      setRefreshWarning('');
    } catch (err) {
      const status = err?.response?.status ?? null;
      if (status === 403) {
        // PRD 302: no permission — close and say so, don't strand the
        // user in a modal they cannot use.
        showToast('Access Denied', 'Access Denied. Only admins can review fraud alerts.', 'error');
        onClose();
        return;
      }
      if (status === 404 && !initialAlert) {
        setLoadError('Transaction not found. It may have been deleted.');
      } else if (initialAlert) {
        setRefreshWarning(
          'Could not refresh this alert — showing the list data. A review may be rejected if it changed.',
        );
      } else {
        setLoadError(fraudErrorMessage(err, 'Unable to load this fraud alert. Please try again.'));
      }
    } finally {
      setLoading(false);
    }
    // initialAlert is the row snapshot at open time; only refetch per id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertId, onClose]);

  useEffect(() => {
    loadAlert();
  }, [loadAlert]);

  // Focus the dialog on open; trap Tab inside; Esc closes (unless a
  // review is in flight — closing then would imply it was cancelled).
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  // Lock background scroll while open: on mobile the page behind the
  // backdrop otherwise scrolls with the modal and the dialog drifts
  // out of the viewport. Restore whatever was there before.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const requestClose = useCallback(() => {
    if (!submitting) onClose();
  }, [onClose, submitting]);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        requestClose();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusables = dialogRef.current.querySelectorAll(
        'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      );
      if (focusables.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!dialogRef.current.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [requestClose]);

  const handleAction = async (action) => {
    if (submitting) return;
    setSubmittingAction(action);
    setSubmitError('');
    try {
      await onReview(action, note);
      // Success: parent closes the modal, refetches and restores focus.
    } catch (err) {
      setSubmitError(
        fraudErrorMessage(err, `Could not ${FRAUD_ACTION_LABELS[action].toLowerCase()} — please try again.`),
      );
      setSubmittingAction(null);
    }
  };

  const actions = alert ? reviewActionsForStatus(alert.status) : [];
  const terminal = alert ? isTerminalFraudStatus(alert.status) : false;

  // Portal to <body>: rendered in place, the modal sits deep inside
  // the admin shell (app-shell > AdminLayout main column > fraud
  // page), and any ancestor that creates a containing block for
  // fixed descendants (transform/filter/contain) or constrains width
  // re-anchors the `fixed inset-0` backdrop to that ancestor instead
  // of the viewport — on Kelechi's phone the dialog started ~42%
  // across the screen and ran off the right edge. At body level the
  // backdrop always anchors to the viewport.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-3 backdrop-blur-sm sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="fraud-review-title"
        aria-busy={submitting || loading}
        tabIndex={-1}
        // 100dvh (not vh) tracks mobile browser chrome, and the calc()
        // subtracts the backdrop padding so the dialog never touches
        // or overflows the viewport edge; content scrolls inside.
        // Width is capped in vw units too (42rem = max-w-2xl on
        // desktop): even if the backdrop were somehow wider than the
        // screen, the dialog itself can never exceed the viewport.
        className="mx-auto max-h-[calc(100dvh-1.5rem)] w-full min-w-0 max-w-[min(42rem,calc(100vw-1.5rem))] overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white p-4 shadow-2xl focus:outline-none sm:max-h-[calc(100dvh-2rem)] sm:p-6"
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          {/* Alert ids are UUIDs: break-all + min-w-0 wraps the title
              instead of pushing the close button off-screen. */}
          <h2 id="fraud-review-title" className="min-w-0 break-all text-lg font-bold text-slate-800">
            Fraud Alert Review{alert ? ` #${alert.id}` : ''}
          </h2>
          <button
            type="button"
            onClick={requestClose}
            disabled={submitting}
            aria-label="Close fraud alert review"
            className="min-h-[44px] inline-flex items-center justify-center shrink-0 rounded px-2 py-1 text-sm text-slate-500 transition-colors hover:text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
          >
            ✕
          </button>
        </div>

        {loading && !alert && (
          <div role="status" aria-label="Loading alert details" className="space-y-3">
            <p className="text-sm text-slate-500">Loading alert details…</p>
            <div className="h-4 animate-pulse rounded bg-slate-200" />
            <div className="h-4 w-2/3 animate-pulse rounded bg-slate-200" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-slate-200" />
          </div>
        )}

        {loadError && !alert && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4">
            <p className="text-sm font-medium text-red-700">{loadError}</p>
            <button
              type="button"
              onClick={loadAlert}
              className="min-h-[44px] inline-flex items-center justify-center mt-3 rounded border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-100 focus:outline-none focus:ring-2 focus:ring-red-400"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={requestClose}
              className="min-h-[44px] inline-flex items-center justify-center ml-2 mt-3 rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              Close
            </button>
          </div>
        )}

        {alert && (
          <>
            {refreshWarning && (
              <p role="alert" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                {refreshWarning}
              </p>
            )}

            <div className="mb-4 flex flex-wrap items-center gap-2">
              <StatusBadge status={alert.status} />
              <RiskBadge riskLevel={alert.risk_level} riskScore={alert.risk_score} />
              <span className="text-sm text-slate-500">
                Risk score {formatRiskScore(alert.risk_score)}
              </span>
            </div>

            <dl className="grid grid-cols-1 gap-4 break-words sm:grid-cols-2">
              <DetailItem label="User">
                {alert.user ? (
                  <>
                    {alert.user.name || 'Unnamed user'}
                    {alert.user.email && (
                      <span className="block text-xs font-normal text-slate-500">{alert.user.email}</span>
                    )}
                    <span className="block text-xs font-normal text-slate-500">ID {alert.user.id}</span>
                  </>
                ) : (
                  'No user recorded'
                )}
              </DetailItem>
              <DetailItem label="Order">
                {alert.order ? (
                  <>
                    #{alert.order.id}
                    {alert.order.reference && (
                      <span className="block text-xs font-normal text-slate-500">{alert.order.reference}</span>
                    )}
                    <span className="block text-xs font-normal text-slate-500">
                      {formatFraudAmount(alert.order.total, alert.order.currency)}
                      {alert.order.status ? ` · ${alert.order.status}` : ''}
                    </span>
                  </>
                ) : (
                  'No order recorded'
                )}
              </DetailItem>
              <DetailItem label="Amount">{formatFraudAmount(alert.amount, alert.currency)}</DetailItem>
              <DetailItem label="Gateway">{alert.gateway || '—'}</DetailItem>
              <DetailItem label="Transaction reference">{alert.transaction_reference || '—'}</DetailItem>
              <DetailItem label="Event type">
                {alert.event_type ? alert.event_type.replace(/_/g, ' ') : '—'}
              </DetailItem>
              <DetailItem label="Flagged at">{formatFraudDate(alert.created_at)}</DetailItem>
              <DetailItem label="IP address">{alert.ip_address || '—'}</DetailItem>
              <DetailItem label="Device fingerprint">{alert.device_fingerprint || '—'}</DetailItem>
              <DetailItem label="Payment method">
                {[alert.payment_method, alert.card_country ? `card country ${alert.card_country}` : null, alert.billing_country ? `billing country ${alert.billing_country}` : null].filter(Boolean).join(' · ') || '—'}
              </DetailItem>
            </dl>

            <div className="mt-5">
              <h3 className="mb-2 text-sm font-bold text-slate-800">Risk factors</h3>
              <FraudFactorsDisplay factors={alert.factors} detectionMethod={alert.detection_method} />
            </div>

            <div className="mt-5">
              <h3 className="mb-2 text-sm font-bold text-slate-800">Velocity metrics</h3>
              <VelocityMetricsPanel velocityMetrics={alert.velocity_metrics} currency={alert.currency || undefined} />
            </div>

            <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <h3 className="mb-1 text-sm font-bold text-slate-800">Review history</h3>
              {alert.reviewed_at || alert.reviewed_by ? (
                <p className="text-sm text-slate-600">
                  {fraudStatusLabel(alert.status)}
                  {alert.reviewed_by?.name ? ` by ${alert.reviewed_by.name}` : ''}
                  {alert.reviewed_at ? ` on ${formatFraudDate(alert.reviewed_at)}` : ''}
                  {alert.review_note && (
                    <span className="mt-1 block text-slate-500">“{alert.review_note}”</span>
                  )}
                </p>
              ) : (
                <p className="text-sm text-slate-500">Not reviewed yet.</p>
              )}
            </div>

            {submitError && (
              <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-700">
                {submitError}
              </p>
            )}

            {terminal ? (
              <p className="mt-5 rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600" role="status">
                This alert is <strong>{fraudStatusLabel(alert.status).toLowerCase()}</strong> — the
                outcome is final and no further review actions are available.
              </p>
            ) : (
              <div className="mt-5">
                <label htmlFor="fraud-review-note" className="mb-1 block text-sm font-medium text-slate-600">
                  Review note <span className="font-normal text-slate-400">(optional)</span>
                </label>
                <textarea
                  id="fraud-review-note"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  disabled={submitting}
                  rows={3}
                  placeholder="Why are you taking this action?"
                  className="w-full rounded border px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
                />
                {/* Negative margins span the dialog padding so scrolled
                    content does not show through beside the sticky bar. */}
                <div className="sticky bottom-0 -mx-4 mt-4 border-t border-slate-100 bg-white px-4 py-2 sm:-mx-6 sm:px-6">
                  <ActionButtons
                    status={alert.status}
                    actions={actions}
                    isLoading={submitting}
                    submittingAction={submittingAction}
                    onAction={(action) => {
                      // PRD 202: final decisions (approve/reject/dismiss)
                      // confirm first; escalate is reversible, applies now.
                      if (action === 'escalate') void handleAction(action);
                      else setConfirmAction(action);
                    }}
                  />
                </div>
                {submitting && (
                  <p role="status" className="mt-2 text-sm text-slate-500">
                    Submitting review…
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
      <ConfirmationDialog
        isOpen={confirmAction !== null}
        title={confirmAction === 'approve' ? 'Allow this transaction?' : confirmAction === 'dismiss' ? 'Dismiss this alert?' : 'Keep the fraud hold?'}
        message={confirmAction === 'approve'
          ? 'Allowing lifts the fraud hold on this transaction. This outcome is final.'
          : confirmAction === 'dismiss'
            ? 'Dismissing clears the fraud hold on this transaction. This outcome is final.'
            : 'Keeping the hold leaves this transaction blocked. This outcome is final.'}
        confirmText={confirmAction ? FRAUD_ACTION_LABELS[confirmAction] : ''}
        isDangerous={confirmAction === 'reject'}
        isLoading={submitting}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          const action = confirmAction;
          setConfirmAction(null);
          if (action) void handleAction(action);
        }}
      />
    </div>,
    document.body,
  );
};

export default FraudAlertReviewModal;

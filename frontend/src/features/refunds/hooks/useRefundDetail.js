import { useCallback, useEffect, useRef, useState } from 'react';
import {
  appealRefund, getLatestRefundForTicket, getRefundStatus, refundApiError,
} from '../services/refundService';

/**
 * Single refund via GET /refunds/status/{id}; appeal via
 * POST /refunds/{id}/appeal. With no refundRequestId but a ticketId
 * (bare /my-tickets/:ticketId/refund-status deep link), resolves the
 * ticket's latest refund request instead. `noRefund` means the ticket
 * exists but has no refund request yet; `ticketInfo` carries its
 * reference/eligibility for display.
 */
const TERMINAL_STATUSES = ['completed', 'rejected', 'failed'];

/** Timeline computed from the refund's status timestamps (never stored). */
export function computeRefundTimeline(refund) {
  if (!refund) return [];
  const steps = [{ label: 'Submitted', date: refund.createdAt }];
  if (refund.reviewedAt) steps.push({ label: 'Reviewed', date: refund.reviewedAt });
  if (refund.approvedAt) steps.push({ label: 'Approved', date: refund.approvedAt });
  if (refund.processingStartedAt) steps.push({ label: 'Processing', date: refund.processingStartedAt });
  if (refund.completedAt) steps.push({ label: 'Completed', date: refund.completedAt });
  if (refund.lastAppealAt) steps.push({ label: 'Appeal submitted', date: refund.lastAppealAt });
  return steps.filter((step) => step.date);
}

export function useRefundDetail(refundRequestId, { guestEmail, ticketId } = {}) {
  const [refund, setRefund] = useState(null);
  const [ticketInfo, setTicketInfo] = useState(null);
  const [noRefund, setNoRefund] = useState(false);
  const [loading, setLoading] = useState(Boolean(refundRequestId || ticketId));
  const [error, setError] = useState(null);
  const [errorStatus, setErrorStatus] = useState(null);
  const [appealing, setAppealing] = useState(false);
  const requestSeq = useRef(0);

  const refetch = useCallback(async ({ silent = false } = {}) => {
    if (!refundRequestId && !ticketId) {
      setRefund(null); setNoRefund(false); setLoading(false); return;
    }
    const seq = ++requestSeq.current;
    if (!silent) {
      setLoading(true);
      setError(null);
      setErrorStatus(null);
    }
    try {
      if (refundRequestId) {
        const result = await getRefundStatus(refundRequestId, { guestEmail });
        if (seq === requestSeq.current) { setRefund(result); setNoRefund(false); }
      } else {
        const { refund: latest, ticketInfo: info } = await getLatestRefundForTicket(ticketId, { guestEmail });
        if (seq === requestSeq.current) {
          setRefund(latest);
          setTicketInfo(info);
          setNoRefund(!latest);
        }
      }
    } catch (err) {
      if (seq !== requestSeq.current) return;
      // A failed background poll keeps the last good status on screen.
      if (silent) return;
      setRefund(null);
      setNoRefund(false);
      setErrorStatus(err?.response?.status ?? null);
      setError(err?.response?.status === 404
        ? (refundRequestId
          ? 'Refund request not found. Check the refund reference, or it may belong to another account.'
          : 'Ticket not found. Please check the ticket link, or select your ticket from My Tickets.')
        : err?.response?.status === 403
          ? 'You can only view refunds for tickets you own. Please select your ticket from My Tickets.'
          : refundApiError(err, 'Failed to load refund status.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [refundRequestId, guestEmail, ticketId]);

  useEffect(() => { refetch(); }, [refetch]);

  // PRD 236: poll every 10s while the refund can still change state;
  // silent so the page never flickers back to a spinner, and stops at
  // terminal statuses (completed/rejected/failed) or when hidden.
  const status = refund?.status;
  useEffect(() => {
    if (!refund || TERMINAL_STATUSES.includes(status)) return undefined;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      refetch({ silent: true });
    }, 10000);
    return () => clearInterval(timer);
  }, [refund, status, refetch]);

  const appeal = useCallback(async (reason) => {
    const id = refundRequestId || refund?.refundRequestId || refund?.id;
    setAppealing(true);
    try {
      const updated = await appealRefund(id, { reason, guestEmail });
      setRefund(updated);
      return updated;
    } finally {
      setAppealing(false);
    }
  }, [refundRequestId, refund, guestEmail]);

  const timeline = computeRefundTimeline(refund);
  const appealHistory = {
    count: refund?.appealCount ?? refund?.appeals?.length ?? 0,
    lastAppealAt: refund?.lastAppealAt ?? null,
  };
  return { refund, ticketInfo, noRefund, loading, error, errorStatus, appealing, refetch, appeal, timeline, appealHistory };
}

export default useRefundDetail;

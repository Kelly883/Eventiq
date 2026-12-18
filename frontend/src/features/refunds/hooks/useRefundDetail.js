import { useCallback, useEffect, useRef, useState } from 'react';
import { appealRefund, getRefundStatus, refundApiError } from '../services/refundService';

/** Single refund via GET /refunds/status/{id}; appeal via POST /refunds/{id}/appeal. */
export function useRefundDetail(refundRequestId, { guestEmail } = {}) {
  const [refund, setRefund] = useState(null);
  const [loading, setLoading] = useState(Boolean(refundRequestId));
  const [error, setError] = useState(null);
  const [appealing, setAppealing] = useState(false);
  const requestSeq = useRef(0);

  const refetch = useCallback(async () => {
    if (!refundRequestId) { setRefund(null); setLoading(false); return; }
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const result = await getRefundStatus(refundRequestId, { guestEmail });
      if (seq === requestSeq.current) setRefund(result);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setRefund(null);
      setError(err?.response?.status === 404
        ? 'Refund request not found. Check the refund reference, or it may belong to another account.'
        : refundApiError(err, 'Failed to load refund status.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [refundRequestId, guestEmail]);

  useEffect(() => { refetch(); }, [refetch]);

  const appeal = useCallback(async (reason) => {
    setAppealing(true);
    try {
      const updated = await appealRefund(refundRequestId, { reason, guestEmail });
      setRefund(updated);
      return updated;
    } finally {
      setAppealing(false);
    }
  }, [refundRequestId, guestEmail]);

  return { refund, loading, error, appealing, refetch, appeal };
}

export default useRefundDetail;

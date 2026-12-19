import { useCallback, useEffect, useRef, useState } from 'react';
import {
  approveRefund, listAdminRefunds, refundApiError, rejectRefund, retryRefund,
} from '../services/refundService';

/**
 * Admin refund list backed by GET /admin/refunds (status/event_id/page,
 * plus search for reference/user when the backend supports it). Approve/reject/retry hit
 * the real endpoints and refetch so the list reflects server state.
 */
export function useRefunds({ status = '', eventId = '', search = '', page = 1, enabled = true } = {}) {
  const [refunds, setRefunds] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState(null);
  const [actingId, setActingId] = useState(null);
  const requestSeq = useRef(0);

  const refetch = useCallback(async () => {
    if (!enabled) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const result = await listAdminRefunds({ status, eventId, search, page });
      if (seq !== requestSeq.current) return;
      setRefunds(result.refunds);
      setMeta(result.meta);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setRefunds([]);
      setMeta(null);
      setError(refundApiError(err, 'Failed to load refund requests.'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [enabled, status, eventId, search, page]);

  useEffect(() => { refetch(); }, [refetch]);

  const act = useCallback(async (id, fn) => {
    setActingId(id);
    try {
      const updated = await fn();
      await refetch();
      return updated;
    } finally {
      setActingId(null);
    }
  }, [refetch]);

  const approve = useCallback((id, options) => act(id, () => approveRefund(id, options)), [act]);
  const reject = useCallback((id, options) => act(id, () => rejectRefund(id, options)), [act]);
  const retry = useCallback((id) => act(id, () => retryRefund(id)), [act]);

  return { refunds, meta, loading, error, actingId, refetch, approve, reject, retry };
}

export default useRefunds;

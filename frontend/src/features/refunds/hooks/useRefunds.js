import { useCallback, useEffect, useRef, useState } from 'react';
import {
  approveRefund, listAdminRefunds, refundApiError, rejectRefund, retryRefund,
} from '../services/refundService';

/**
 * Admin refund list backed by GET /admin/refunds (status/event_id/page,
 * plus search for reference/user when the backend supports it). Approve/reject/retry hit
 * the real endpoints and refetch so the list reflects server state.
 */
export function useRefunds({ status = '', eventId = '', search = '', reason = '', dateFrom = '', dateTo = '', amountMin = '', amountMax = '', page = 1, perPage, enabled = true } = {}) {
  const [refunds, setRefunds] = useState([]);
  const [meta, setMeta] = useState(null);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(enabled);
  const [isRefetching, setIsRefetching] = useState(false);
  const hasDataRef = useRef(false);
  const [error, setError] = useState(null);
  const [actingId, setActingId] = useState(null);
  const requestSeq = useRef(0);

  const refetch = useCallback(async (silent = false) => {
    if (!enabled) return;
    const seq = ++requestSeq.current;
    // Keep previous rows on screen while refetching (no skeleton flash,
    // filter focus preserved); loading is only the first load.
    if (hasDataRef.current) setIsRefetching(true);
    else setLoading(true);
    if (!silent) setError(null);
    try {
      const result = await listAdminRefunds({ status, eventId, search, reason, dateFrom, dateTo, amountMin, amountMax, page, perPage });
      if (seq !== requestSeq.current) return;
      setRefunds(result.refunds);
      setMeta(result.meta);
      setSummary(result.summary ?? null);
      setError(null);
      hasDataRef.current = true;
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (!hasDataRef.current) {
        setRefunds([]);
        setMeta(null);
      }
      // PRD 318: a failed background poll is silent — rows stay put and
      // no error banner replaces a list the admin is working from.
      if (!silent) setError(refundApiError(err, 'Failed to load refund requests.'));
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setIsRefetching(false);
      }
    }
  }, [enabled, status, eventId, search, reason, dateFrom, dateTo, amountMin, amountMax, page, perPage]);

  useEffect(() => { refetch(); }, [refetch]);
  // PRD 209: metrics/list refresh every 30s (silent — rows stay put).
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => { refetch(true); }, 30000);
    return () => clearInterval(timer);
  }, [enabled, refetch]);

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

  return { refunds, meta, summary, loading, isRefetching, error, actingId, refetch, approve, reject, retry };
}

export default useRefunds;

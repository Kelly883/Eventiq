import { useCallback, useEffect, useRef, useState } from 'react';
import { deliveryService } from '../services/deliveryService';
import { mergeById } from '../../../lib/mergeList';

/** Admin delivery event list; error is distinct from empty. */
export function useAdminDeliveryEvents(initialParams = {}, { realtime = false, pollMs = 30_000 } = {}) {
  const [params, setParams] = useState(initialParams);
  const [events, setEvents] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [nonce, setNonce] = useState(0);
  const pollRef = useRef(false);
  const paramsKey = JSON.stringify(params);
  const paramsRef = useRef(params);
  paramsRef.current = params;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    deliveryService
      .listAdminDeliveryEvents(paramsRef.current)
      .then((result) => {
        if (cancelled) return;
        const rows = result?.data?.data ?? result?.data ?? [];
        const list = Array.isArray(rows) ? rows : [];
        // Step 230: paging appends, 30s poll merges; filter load replaces.
        if (pollRef.current) setEvents((prev) => mergeById(prev, list, { prependNew: true }));
        else if ((paramsRef.current.page ?? 1) > 1) setEvents((prev) => mergeById(prev, list));
        else setEvents(list);
        pollRef.current = false;
        setMeta(result?.data?.meta ?? result?.meta ?? null);
      })
      .catch((err) => {
        if (!cancelled) {
          setEvents([]);
          setError(err);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [paramsKey, nonce]);

  const refetch = useCallback(() => setNonce((n) => n + 1), []);
  // Opt-in 30s polling (step 230); cleaned up on unmount/toggle.
  useEffect(() => {
    if (!realtime) return undefined;
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      pollRef.current = true;
      setParams((prev) => ({ ...prev, page: 1 }));
      setNonce((n) => n + 1);
    }, pollMs);
    return () => clearInterval(timer);
  }, [realtime, pollMs]);
  const updateParams = useCallback((next) => {
    setParams((prev) => ({ ...prev, ...next, page: next.page ?? 1 }));
  }, []);

  const loadMore = useCallback(() => {
    setParams((prev) => ({ ...prev, page: (prev.page ?? 1) + 1 }));
  }, []);
  return { events, meta, params, updateParams, loadMore, loading, error, refetch };
}

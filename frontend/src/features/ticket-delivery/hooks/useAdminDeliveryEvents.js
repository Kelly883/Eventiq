import { useCallback, useEffect, useRef, useState } from 'react';
import { deliveryService } from '../services/deliveryService';

/** Admin delivery event list; error is distinct from empty. */
export function useAdminDeliveryEvents(initialParams = {}, { realtime = false, pollMs = 30_000 } = {}) {
  const [params, setParams] = useState(initialParams);
  const [events, setEvents] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [nonce, setNonce] = useState(0);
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
        setEvents(Array.isArray(rows) ? rows : []);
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
    const timer = setInterval(() => setNonce((n) => n + 1), pollMs);
    return () => clearInterval(timer);
  }, [realtime, pollMs]);
  const updateParams = useCallback((next) => {
    setParams((prev) => ({ ...prev, ...next, page: next.page ?? 1 }));
  }, []);

  return { events, meta, params, updateParams, loading, error, refetch };
}

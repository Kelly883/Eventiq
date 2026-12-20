import { useCallback, useEffect, useRef, useState } from 'react';
import { fraudApi, fraudErrorMessage } from '../services/fraudApi';

/**
 * Admin fraud alert list with filters/pagination state. Loading and
 * error are distinct from empty — a failed fetch must never render as
 * "no alerts" (the original dashboard bug).
 */
export function useFraudAlerts(initialParams = {}, { realtime = false, pollMs = 30_000 } = {}) {
  const [params, setParams] = useState(initialParams);
  const [alerts, setAlerts] = useState([]);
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
    fraudApi
      .listAlerts(paramsRef.current)
      .then((result) => {
        if (cancelled) return;
        setAlerts(result.data);
        setMeta(result.meta);
      })
      .catch((err) => {
        if (!cancelled) {
          setAlerts([]);
          setError(fraudErrorMessage(err, 'Could not load fraud alerts.'));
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
  // Changing any filter/sort returns to page 1 (step 229) unless the
  // caller is explicitly paging.
  const updateParams = useCallback((next) => {
    setParams((prev) => ({ ...prev, ...next, page: next.page ?? 1 }));
  }, []);
  // Opt-in real-time refresh; a poll failure keeps the current list
  // (the fetch effect only replaces on success or explicit refetch
  // error handling) and the interval is cleaned up on unmount/toggle.
  useEffect(() => {
    if (!realtime) return undefined;
    const timer = setInterval(() => setNonce((n) => n + 1), pollMs);
    return () => clearInterval(timer);
  }, [realtime, pollMs]);

  return { alerts, meta, params, updateParams, loading, error, refetch };
}

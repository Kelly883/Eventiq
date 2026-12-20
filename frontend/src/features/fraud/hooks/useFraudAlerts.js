import { useCallback, useEffect, useRef, useState } from 'react';
import { fraudApi, fraudErrorMessage } from '../services/fraudApi';

/**
 * Admin fraud alert list with filters/pagination state. Loading and
 * error are distinct from empty — a failed fetch must never render as
 * "no alerts" (the original dashboard bug).
 */
export function useFraudAlerts(initialParams = {}) {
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
  const updateParams = useCallback((next) => {
    setParams((prev) => ({ ...prev, ...next }));
  }, []);

  return { alerts, meta, params, updateParams, loading, error, refetch };
}

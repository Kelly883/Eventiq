import { useCallback, useEffect, useRef, useState } from 'react';
import { pricingService } from '../services/pricingService';

/**
 * Loads all pricing windows for an event (all pages) and exposes the
 * mutations. PRD 223: create/update/delete/restore are optimistic —
 * local state updates first, rolls back to the exact snapshot on
 * backend failure (error rethrown for the page toast), then refetches
 * to reconcile server ids/fields on success.
 */
export function usePricingWindows(eventId) {
  const [windows, setWindows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestRef = useRef(0);

  const refetch = useCallback(async () => {
    if (!eventId) {
      setError(new Error('Missing event ID'));
      setLoading(false);
      return;
    }
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await pricingService.getPricingWindows(eventId);
      if (requestRef.current !== requestId) return;
      setWindows(result.windows);
      setTotal(result.total);
    } catch (err) {
      if (requestRef.current !== requestId) return;
      setError(err);
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  const windowsRef = useRef([]);
  windowsRef.current = windows;
  const totalRef = useRef(0);
  totalRef.current = total;

  const optimistic = useCallback(async (apply, request) => {
    const snapshot = windowsRef.current;
    const snapshotTotal = totalRef.current;
    apply(snapshot);
    try {
      const result = await request();
      await refetch();
      return result;
    } catch (err) {
      setWindows(snapshot);
      setTotal(snapshotTotal);
      throw err;
    }
  }, [refetch]);

  const createWindow = useCallback(
    (payload) => optimistic(
      (prev) => {
        setWindows([...prev, { ...payload, id: `optimistic-${Date.now()}`, optimistic: true }]);
        setTotal((n) => n + 1);
      },
      () => pricingService.createPricingWindow(eventId, payload),
    ),
    [eventId, optimistic],
  );

  const updateWindow = useCallback(
    (windowId, payload) => optimistic(
      (prev) => setWindows(prev.map((w) => (String(w.id) === String(windowId) ? { ...w, ...payload } : w))),
      () => pricingService.updatePricingWindow(eventId, windowId, payload),
    ),
    [eventId, optimistic],
  );

  const deleteWindow = useCallback(
    (windowId) => optimistic(
      // Soft delete: mark deleted (restorable UI) rather than vanishing.
      (prev) => setWindows(prev.map((w) => (String(w.id) === String(windowId)
        ? { ...w, deleted_at: new Date().toISOString() } : w))),
      () => pricingService.deletePricingWindow(eventId, windowId),
    ),
    [eventId, optimistic],
  );

  const restoreWindow = useCallback(
    (windowId) => optimistic(
      (prev) => setWindows(prev.map((w) => (String(w.id) === String(windowId)
        ? { ...w, deleted_at: null } : w))),
      () => pricingService.restorePricingWindow(eventId, windowId),
    ),
    [eventId, optimistic],
  );

  return {
    windows,
    total,
    loading,
    error,
    refetch,
    createWindow,
    updateWindow,
    deleteWindow,
    restoreWindow,
  };
}

export default usePricingWindows;

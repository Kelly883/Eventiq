import { useCallback, useEffect, useRef, useState } from 'react';
import { pricingService } from '../services/pricingService';

/**
 * Loads all pricing windows for an event (all pages) and exposes the
 * mutations. Fetch failures surface as `error` with a `refetch` retry —
 * callers must not render an empty state when `error` is set.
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

  const createWindow = useCallback(
    async (payload) => {
      const created = await pricingService.createPricingWindow(eventId, payload);
      await refetch();
      return created;
    },
    [eventId, refetch],
  );

  const updateWindow = useCallback(
    async (windowId, payload) => {
      const updated = await pricingService.updatePricingWindow(eventId, windowId, payload);
      await refetch();
      return updated;
    },
    [eventId, refetch],
  );

  const deleteWindow = useCallback(
    async (windowId) => {
      await pricingService.deletePricingWindow(eventId, windowId);
      await refetch();
    },
    [eventId, refetch],
  );

  const restoreWindow = useCallback(
    async (windowId) => {
      const restored = await pricingService.restorePricingWindow(eventId, windowId);
      await refetch();
      return restored;
    },
    [eventId, refetch],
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

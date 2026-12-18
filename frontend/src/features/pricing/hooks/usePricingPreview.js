import { useCallback, useEffect, useRef, useState } from 'react';
import { pricingService } from '../services/pricingService';

/**
 * Loads the backend pricing preview (GET /organizer/events/{id}/pricing/preview).
 * Failures surface as `error` with a `refetch` retry.
 */
export function usePricingPreview(eventId) {
  const [preview, setPreview] = useState(null);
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
      const result = await pricingService.getPricingPreview(eventId);
      if (requestRef.current !== requestId) return;
      setPreview(result);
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

  return { preview, loading, error, refetch };
}

export default usePricingPreview;

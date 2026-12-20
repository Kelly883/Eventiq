import { useCallback, useEffect, useState } from 'react';
import { deliveryService } from '../services/deliveryService';
import { TERMINAL_DELIVERY_STATUSES } from '../types';

/**
 * Delivery status for one ticket. Polls while non-terminal (default
 * 15s, matching the delivery-status throttle) and stops on terminal
 * status, error, or unmount.
 */
export function useDeliveryStatus(ticketId, pollMs = 15_000) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(Boolean(ticketId));
  const [error, setError] = useState(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!ticketId) {
      setStatus(null);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    let timer = null;
    const load = async () => {
      try {
        const result = await deliveryService.getDeliveryStatus(ticketId);
        if (cancelled) return;
        setStatus(result);
        setError(null);
        const value = result?.status ?? result?.delivery_status;
        if (pollMs > 0 && !TERMINAL_DELIVERY_STATUSES.includes(value)) {
          timer = setTimeout(load, pollMs);
        }
      } catch (err) {
        if (!cancelled) setError(err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [ticketId, pollMs, nonce]);

  const refetch = useCallback(() => setNonce((n) => n + 1), []);
  const resend = useCallback(async (overrides) => {
    const result = await deliveryService.resendDelivery(ticketId, overrides);
    refetch();
    return result;
  }, [ticketId, refetch]);

  return { status, loading, error, refetch, resend };
}

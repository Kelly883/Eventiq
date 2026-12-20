import { useCallback, useRef, useState } from 'react';
import { checkoutService } from '../services/checkoutService';

/**
 * Create a payment intent with a stable idempotency key per attempt:
 * retries of the same attempt replay server-side instead of creating a
 * second order; a successful intent rotates the key for the next one.
 */
export function usePaymentIntent() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const keyRef = useRef(null);

  const createPaymentIntent = useCallback(async (options = {}) => {
    if (!keyRef.current) {
      keyRef.current =
        options.idempotencyKey ??
        (globalThis.crypto?.randomUUID
          ? globalThis.crypto.randomUUID()
          : `intent-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    }
    setLoading(true);
    setError(null);
    try {
      const result = await checkoutService.createPaymentIntent({
        ...options,
        idempotencyKey: keyRef.current,
      });
      setData(result);
      keyRef.current = null;
      return result;
    } catch (err) {
      setError(err);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const reset = useCallback(() => {
    setData(null);
    setError(null);
    keyRef.current = null;
  }, []);

  return { data, loading, error, createPaymentIntent, reset };
}

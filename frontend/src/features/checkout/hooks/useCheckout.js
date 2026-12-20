import { useCallback, useState } from 'react';
import { checkoutService } from '../services/checkoutService';

/**
 * Verify-then-pay flow over checkoutService: server-priced cart
 * verification, then payment-intent creation. Amounts are always
 * derived server-side; this hook only carries state.
 */
export function useCheckout() {
  const [verification, setVerification] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const verify = useCallback(async (cart) => {
    setLoading(true);
    setError(null);
    try {
      const result = await checkoutService.verifyCart(cart);
      setVerification(result);
      return result;
    } catch (err) {
      setError(err);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const checkout = useCallback(async (options) => {
    setLoading(true);
    setError(null);
    try {
      return await checkoutService.createPaymentIntent(options);
    } catch (err) {
      setError(err);
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  return { verification, verify, checkout, loading, error };
}

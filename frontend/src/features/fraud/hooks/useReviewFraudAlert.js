import { useCallback, useState } from 'react';
import { fraudApi, fraudErrorMessage } from '../services/fraudApi';

/** Review mutation: submitting state + surfaced error, never silent. */
export function useReviewFraudAlert() {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const reviewAlert = useCallback(async (alertId, action, note) => {
    setSubmitting(true);
    setError(null);
    try {
      return await fraudApi.reviewAlert(alertId, action, note);
    } catch (err) {
      setError(fraudErrorMessage(err, 'Could not review this alert.'));
      throw err;
    } finally {
      setSubmitting(false);
    }
  }, []);

  return { reviewAlert, submitting, error };
}
